// @vitest-environment jsdom
import React, { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatRail, type ChatHandle } from './ChatRail';

const sse = (frames: object[]) => new Response(
  frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''),
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
);

function stubChatFetch(onChat: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/chat')) return onChat(url, init);
    return new Response(null, { status: 204 });
  }));
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ChatRail PR-E upgrades', () => {
  it.each([
    ['timeout', 'timed out'],
    ['byok_rate_limited', 'your API key (429)'],
    ['model_rate_limited', 'model provider is rate limiting'],
    ['model_unavailable', 'model is unavailable'],
    ['byok_invalid_key', 'your API key (401/403)'],
    ['byok_insufficient_balance', 'Your model account is out of credit'],
    ['model_out_of_credit', "The site's model has insufficient credit"],
  ])('explains %s without attributing it to another account and retries once', async (code, reason) => {
    const ask = vi.fn().mockImplementationOnce(() => sse([{ error: code }, { done: true }]))
      .mockImplementation(() => sse([{ text: 'Recovered' }, { done: true }]));
    stubChatFetch(ask);
    render(<ChatRail matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} open />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'What changed?' } });
    fireEvent.submit(box.closest('form')!);
    expect((await screen.findByRole('alert')).textContent).toContain(reason);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('Recovered');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('stopping a quota retry restores the blocked question at its original playhead and preserves the next draft',async()=>{
    const bodies:any[]=[];
    stubChatFetch((_u,init)=>{
      bodies.push(JSON.parse(String(init?.body)));
      if(bodies.length===1) return sse([{error:'unavailable',reason:'model_out_of_credit',retry_in_sec:300},{done:true}]);
      if(bodies.length===2) return new Promise((_resolve,reject)=>{
        init?.signal?.addEventListener('abort',()=>reject(new DOMException('Stopped','AbortError')));
      });
      return sse([{text:'Check the stun.'},{done:true}]);
    });
    let cursor={time:1647.4,focus:'beastmaster'};
    render(<ChatRail matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} open
      replay={{cursor:()=>cursor,describe:c=>c.focus+' at '+c.time,revisit:vi.fn(),
        onStart:vi.fn(),onAnswer:vi.fn(),onDismiss:vi.fn(),placeholder:'Ask here'}}/>);
    const box=screen.getByPlaceholderText('Ask here') as HTMLTextAreaElement;
    fireEvent.change(box,{target:{value:'Was that early?'}});
    fireEvent.submit(box.closest('form')!);
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toContain("The site's model has insufficient credit.");
    expect(alert.querySelector('time')).toBeTruthy();
    cursor={time:2100.7,focus:'sven'};
    fireEvent.change(box,{target:{value:'Next question'}});
    fireEvent.click(screen.getByRole('button',{name:'Retry'}));
    fireEvent.click(await screen.findByRole('button',{name:'Stop'}));
    const retry=await screen.findByRole('button',{name:'Retry'});
    expect(screen.getByText('beastmaster at 1647.4')).toBeTruthy();
    expect(box.value).toBe('Next question');
    fireEvent.click(retry);
    await screen.findByText('Check the stun.');
    expect(bodies.map(b=>b.playhead)).toEqual(Array(3).fill({time:1647.4,focus:'beastmaster'}));
    expect(bodies.map(b=>b.question)).toEqual(Array(3).fill('Was that early?'));
    expect(box.value).toBe('Next question');
  });
  it('renders Markdown prose with clickable clock jumps calling onJumpTime', async () => {
    const jumps: number[] = [];
    stubChatFetch(() => sse([
      { text: '## Fight note\n\n- Hold **Primal Roar** at 30:26\n- Buy `black_king_bar`', unverified: [] },
      { done: true },
    ]));

    render(
      <ChatRail
        matchId="9100904020"
        hero="beastmaster"
        lang="en"
        suggestions={['What went wrong?']}
        onJumpTime={(s) => jumps.push(s)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'What went wrong?' }));
    const clockBtn = await screen.findByRole('button', { name: /Jump to 30:26/ });
    expect(document.querySelector('.ag-answer strong')?.textContent).toBe('Primal Roar');
    expect(document.querySelector('.ag-answer code')?.textContent).toBe('black_king_bar');
    expect(document.querySelectorAll('.ag-answer ul li')).toHaveLength(2);
    fireEvent.click(clockBtn);
    expect(jumps).toEqual([30 * 60 + 26]);
  });

  it('closes narrow drawer on backdrop click, Escape key, and header close button', () => {
    const onCollapse = vi.fn();
    const { container } = render(
      <ChatRail
        matchId="9100904020"
        hero="beastmaster"
        lang="en"
        suggestions={[]}
        open={true}
        drawer={true}
        onCollapse={onCollapse}
      />,
    );

    const backdrop = container.querySelector('.ag-chat-backdrop') as HTMLElement;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop);
    expect(onCollapse).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCollapse).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Close coach drawer' }));
    expect(onCollapse).toHaveBeenCalledTimes(3);
  });

  it('isolates sessions on lang/hero/model change: aborts in-flight SSE, ignores late frames, and resets turns/context/note', async () => {
    let signal: AbortSignal | undefined;
    let rejectLate!: (e: unknown) => void;
    stubChatFetch((_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => { rejectLate = reject; });
    });

    const { rerender } = render(
      <ChatRail matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} />,
    );
    const box = screen.getByRole('textbox', { name: 'Ask the coach' });
    fireEvent.change(box, { target: { value: 'Old English question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(signal).toBeTruthy());
    expect(signal!.aborted).toBe(false);
    expect(screen.getByText('Old English question')).toBeTruthy();

    // Switch language: aborts old request and resets turns/context/note.
    rerender(
      <ChatRail matchId="9100904020" hero="beastmaster" lang="zh" suggestions={[]} />,
    );
    expect(signal!.aborted).toBe(true);
    expect(screen.queryByText('Old English question')).toBeNull();

    // Even if old promise rejects late with a non-Abort error, it must be ignored in the new session.
    rejectLate(new Error('late network error'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('enforces 500-char wire budget including ref suffix without truncating (about ...) and shows remaining char hint', async () => {
    const sentBodies: any[] = [];
    stubChatFetch((_u, init) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return sse([{ text: 'Checked.', unverified: [] }, { done: true }]);
    });

    let handle: ChatHandle | null = null;
    const Harness: React.FC = () => {
      const ref = useRef<ChatHandle>(null);
      handle = {
        ask: (l, r) => ref.current?.ask(l, r),
        prefill: q => ref.current?.prefill(q),
        send: (q) => ref.current?.send(q) ?? false,
        focus: () => ref.current?.focus(),
      };
      return <ChatRail ref={ref} matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} />;
    };
    render(<Harness />);

    const refStr = 'cast:beastmaster:primal_roar:6';
    const expectedSuffix = `\n(about ${refStr})`;
    const maxAllowed = 500 - expectedSuffix.length;

    act(() => { handle!.ask('27:27', [refStr]); });
    expect(screen.getByText('27:27')).toBeTruthy();
    expect(screen.getByText(`${maxAllowed} chars left`)).toBeTruthy();

    const box = screen.getByRole('textbox', { name: 'Ask the coach' });
    // Over budget by 1 char: blocked client-side with clear alert, never slicing off the ref suffix.
    fireEvent.change(box, { target: { value: 'a'.repeat(maxAllowed + 1) } });
    expect(screen.getByText('1 chars over limit')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.getByRole('alert').textContent).toContain(`under ${maxAllowed} characters`);
    expect(sentBodies).toHaveLength(0);

    // Exactly at maxAllowed chars: sent intact with exact `\n(about ...)` suffix totaling 500 chars.
    const exactQuestion = 'b'.repeat(maxAllowed);
    fireEvent.change(box, { target: { value: exactQuestion } });
    expect(screen.getByText('0 chars left')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(sentBodies).toHaveLength(1));
    expect(sentBodies[0].question).toBe(`${exactQuestion}${expectedSuffix}`);
    expect(sentBodies[0].question.length).toBe(500);
  });

  it('Stop restores question and context back into draft and focuses the input', async () => {
    stubChatFetch((_u, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }));

    let handle: ChatHandle | null = null;
    const Harness: React.FC = () => {
      const ref = useRef<ChatHandle>(null);
      handle = {
        ask: (l, r) => ref.current?.ask(l, r),
        prefill: q => ref.current?.prefill(q),
        send: (q) => ref.current?.send(q) ?? false,
        focus: () => ref.current?.focus(),
      };
      return <ChatRail ref={ref} matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} />;
    };
    render(<Harness />);

    act(() => { handle!.ask('30:26', ['fight:11']); });
    expect(screen.getByText('30:26')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Ask the coach' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Should I have waited for BKB?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    const stopBtn = await screen.findByRole('button', { name: 'Stop' });
    expect(box.value).toBe('');
    fireEvent.click(stopBtn);

    await waitFor(() => expect(box.value).toBe('Should I have waited for BKB?'));
    expect(screen.getByText('30:26')).toBeTruthy();
    expect(document.querySelectorAll('.ag-turn')).toHaveLength(0);
    expect(document.activeElement).toBe(box);
  });

  it('Stop preserves a newly typed draft and newly selected context instead of overwriting them', async () => {
    stubChatFetch((_u, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }));

    let handle: ChatHandle | null = null;
    const Harness: React.FC = () => {
      const ref = useRef<ChatHandle>(null);
      handle = {
        ask: (l, r) => ref.current?.ask(l, r),
        prefill: q => ref.current?.prefill(q),
        send: (q) => ref.current?.send(q) ?? false,
        focus: () => ref.current?.focus(),
      };
      return <ChatRail ref={ref} matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} />;
    };
    render(<Harness />);

    act(() => { handle!.ask('30:26', ['fight:11']); });
    const box = screen.getByRole('textbox', { name: 'Ask the coach' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'First question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    const stopBtn = await screen.findByRole('button', { name: 'Stop' });
    // User starts drafting a replacement question and attaches a new moment before clicking Stop.
    act(() => { handle!.ask('27:27', ['cast:beastmaster:primal_roar:6']); });
    fireEvent.change(box, { target: { value: 'New question in progress' } });
    fireEvent.click(stopBtn);

    await waitFor(() => expect(document.querySelectorAll('.ag-turn')).toHaveLength(0));
    expect(box.value).toBe('New question in progress');
    expect(screen.getByText('27:27')).toBeTruthy();
    expect(screen.queryByText('30:26')).toBeNull();
  });

  it('renders localized Retry button beside error and replaces failed turn in-place preserving context ref', async () => {
    let attempt = 0;
    const sentBodies: any[] = [];
    stubChatFetch((_u, init) => {
      attempt += 1;
      sentBodies.push(JSON.parse(String(init?.body)));
      if (attempt === 1) return new Response(JSON.stringify({ code: 'failed' }), { status: 500, headers: { 'content-type': 'application/json' } });
      return sse([{ text: 'Retry succeeded at 30:26.', unverified: [] }, { done: true }]);
    });

    let handle: ChatHandle | null = null;
    const Harness: React.FC = () => {
      const ref = useRef<ChatHandle>(null);
      handle = {
        ask: (l, r) => ref.current?.ask(l, r),
        prefill: q => ref.current?.prefill(q),
        send: (q) => ref.current?.send(q) ?? false,
        focus: () => ref.current?.focus(),
      };
      return <ChatRail ref={ref} matchId="9100904020" hero="beastmaster" lang="en" suggestions={[]} />;
    };
    render(<Harness />);

    act(() => { handle!.ask('30:26', ['fight:11']); });
    expect(screen.getByText('30:26')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Ask the coach' });
    fireEvent.change(box, { target: { value: 'Why did we lose this fight?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    const retryBtn = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert').textContent).toBe('No answer came back. Try again.');
    expect(document.querySelectorAll('.ag-turn')).toHaveLength(1);

    fireEvent.click(retryBtn);
    expect(await screen.findByText('Retry succeeded at 30:26.')).toBeTruthy();
    expect(document.querySelectorAll('.ag-turn')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[1].question).toBe('Why did we lose this fight?\n(about fight:11)');
  });

  it('omits the decorative AI Q&A header badge and focuses the composer via ChatHandle.focus()', () => {
    let handle: ChatHandle | null = null;
    const Harness: React.FC = () => {
      const ref = useRef<ChatHandle>(null);
      handle = {
        ask: (l, r) => ref.current?.ask(l, r),
        prefill: q => ref.current?.prefill(q),
        send: (q) => ref.current?.send(q) ?? false,
        focus: () => ref.current?.focus(),
      };
      return <ChatRail ref={ref} matchId="9100904020" hero="beastmaster" lang="zh" suggestions={[]} />;
    };
    const { container } = render(<Harness />);

    expect(container.querySelector('.ag-chat-badge')).toBeNull();
    expect(screen.queryByText('AI 追问')).toBeNull();
    const box = screen.getByRole('textbox', { name: '问教练' });
    expect(document.activeElement).not.toBe(box);
    act(() => { handle!.focus(); });
    expect(document.activeElement).toBe(box);
  });

  it('gives .ag-chat-log role="log" + tabIndex=0, and traps Tab/Shift+Tab + restores opener focus on narrow drawer close', () => {
    const Harness: React.FC = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>Open coach</button>
          {open && (
            <ChatRail
              matchId="9100904020"
              hero="beastmaster"
              lang="en"
              suggestions={['Why did we lose?']}
              drawer={true}
              open={open}
              onCollapse={() => setOpen(false)}
            />
          )}
        </div>
      );
    };
    const { container } = render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open coach' });
    opener.focus();
    expect(document.activeElement).toBe(opener);

    fireEvent.click(opener);
    const log = screen.getByRole('log', { name: 'Ask the coach' });
    expect(log.getAttribute('tabindex')).toBe('0');
    const closeBtn = screen.getByRole('button', { name: 'Close coach drawer' });
    const textarea = screen.getByRole('textbox', { name: 'Ask the coach' });
    // Focus moved inside drawer on open.
    expect(container.querySelector('#coach-rail')?.contains(document.activeElement)).toBe(true);

    // Shift+Tab from first focusable wraps to last focusable (textarea, since Ask button is disabled when draft is empty).
    closeBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(textarea);

    // Tab from last focusable wraps back to first focusable (close button).
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes the drawer and restores focus to the opener button.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Ask the coach' })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('suspends drawer focus trap and Escape close while a higher-level modal dialog is open, then resumes once closed', () => {
    const Harness: React.FC = () => {
      const [drawerOpen, setDrawerOpen] = React.useState(true);
      const [modalOpen, setModalOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setModalOpen(true)}>Open quick jump</button>
          {drawerOpen && (
            <ChatRail
              matchId="9100904020"
              hero="beastmaster"
              lang="en"
              suggestions={[]}
              drawer={true}
              open={drawerOpen}
              onCollapse={() => setDrawerOpen(false)}
            />
          )}
          {modalOpen && (
            <div role="dialog" aria-modal="true" aria-label="Jump to match or player">
              <input aria-label="Quick jump input" />
              <button type="button" onClick={() => setModalOpen(false)}>Close quick jump</button>
            </div>
          )}
        </div>
      );
    };
    const { container } = render(<Harness />);
    expect(screen.getByRole('complementary', { name: 'Ask the coach' })).toBeTruthy();

    // Open higher-level modal outside the drawer and focus its input.
    fireEvent.click(screen.getByRole('button', { name: 'Open quick jump' }));
    const modalInput = screen.getByRole('textbox', { name: 'Quick jump input' });
    modalInput.focus();
    expect(document.activeElement).toBe(modalInput);

    // Tab, Shift+Tab, and Escape must NOT steal focus back to the drawer or close the drawer underneath.
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(modalInput);
    expect(container.querySelector('#coach-rail')?.contains(document.activeElement)).toBe(false);

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(modalInput);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('complementary', { name: 'Ask the coach' })).toBeTruthy();

    // Once the higher-level modal unmounts, drawer Tab trap and Escape close resume normally.
    fireEvent.click(screen.getByRole('button', { name: 'Close quick jump' }));
    const closeDrawerBtn = screen.getByRole('button', { name: 'Close coach drawer' });
    const textarea = screen.getByRole('textbox', { name: 'Ask the coach' });
    closeDrawerBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(textarea);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeDrawerBtn);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Ask the coach' })).toBeNull();
  });

  it('keeps a signed follow-up in the current review only, with no disclosure on remount', async () => {
    const sentBodies: any[] = [];
    let call = 0;
    stubChatFetch((_url, init) => {
      call += 1;
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')));
      if (call === 1) {
        return sse([
          { text: 'At 36:05 you had 2915 HP.', unverified: [], turn_manifest: 'v1.turn1.sig1' },
          { done: true },
        ]);
      }
      return sse([
        { text: 'Yes, 2915 HP before Axe jumped.', unverified: [], turn_manifest: 'v1.turn2.sig2' },
        { done: true },
      ]);
    });

    const { unmount } = render(
      <ChatRail matchId="9100904020" hero="beastmaster" lang="en" suggestions={['How did I die?']} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'How did I die?' }));
    await screen.findByText('At 36:05 you had 2915 HP.');
    expect(sessionStorage.getItem('dota2ai.chat.v1:9100904020|beastmaster|en|')).toBeNull();
    expect(screen.getByText('At 36:05 you had 2915 HP.')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Ask the coach' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Confirm my HP at 36:05?' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByText('Yes, 2915 HP before Axe jumped.');
    expect(sentBodies[1].history).toEqual([
      { q: 'How did I die?', a: 'At 36:05 you had 2915 HP.', clean: true, turn_manifest: 'v1.turn1.sig1' },
    ]);
    unmount();
    render(<ChatRail matchId="9100904020" hero="beastmaster" lang="en" suggestions={['New review']} />);
    expect(screen.queryByText('At 36:05 you had 2915 HP.')).toBeNull();
    expect(screen.queryByText('Yes, 2915 HP before Axe jumped.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New review' }));
    await screen.findByText('Yes, 2915 HP before Axe jumped.');
    expect(sentBodies[2].history).toEqual([]);
  });

  it('isolates sessionStorage when switching matchId without leaking match A turns into match B', async () => {
    stubChatFetch(() => sse([
      { text: 'Match A answer.', unverified: [], turn_manifest: 'v1.matchA.sigA' },
      { done: true },
    ]));
    const { rerender } = render(
      <ChatRail matchId="1111111111" hero="beastmaster" lang="en" suggestions={['Q in A']} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Q in A' }));
    await screen.findByText('Match A answer.');

    // Switching to match B must show clean empty history and must NOT write match A's turns under match B's key.
    rerender(
      <ChatRail matchId="2222222222" hero="beastmaster" lang="en" suggestions={['Q in B']} />,
    );
    expect(screen.queryByText('Match A answer.')).toBeNull();
    expect(sessionStorage.getItem('dota2ai.chat.v1:2222222222|beastmaster|en|')).toBeNull();
    expect(sessionStorage.getItem('dota2ai.chat.v1:1111111111|beastmaster|en|')).toBeNull();
  });
});
