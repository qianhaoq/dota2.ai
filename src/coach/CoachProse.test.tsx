// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CoachProse, renderInlineProse } from './CoachProse';

afterEach(() => cleanup());

describe('CoachProse & renderInlineProse', () => {
  it('renders paragraphs, normalized headings (#..###), unordered & ordered lists, bold, and inline code safely without HTML injection', () => {
    const md = [
      '## Key takeaways',
      '',
      'Hold **Primal Roar** and buy `black_king_bar` before 25:00.',
      '',
      '### Next steps',
      '- Smoke with **Lion** at 18:30',
      '* Push mid tier 1 after kills',
      '',
      '1. Check `item_blink` timing',
      '2. Save buyback after 30:00',
      '',
      'Raw HTML <img src=x onerror=alert(1)> stays escaped.',
    ].join('\n');

    const { container } = render(<CoachProse text={md} lang="en" />);

    // Headings normalized starting from h3 (no heading-level skips under h2)
    expect(container.querySelector('h3')?.textContent).toBe('Key takeaways');
    expect(container.querySelector('h4')?.textContent).toBe('Next steps');

    // Bold and inline code rendered cleanly
    expect(Array.from(container.querySelectorAll('strong')).map((el) => el.textContent)).toEqual(['Primal Roar', 'Lion']);
    expect(Array.from(container.querySelectorAll('code.cp-code')).map((el) => el.textContent)).toEqual(['black_king_bar', 'item_blink']);

    // Bullet and numbered lists
    expect(Array.from(container.querySelectorAll('ul.cp-list li')).map((el) => el.textContent)).toEqual([
      'Smoke with Lion at 18:30',
      'Push mid tier 1 after kills',
    ]);
    expect(Array.from(container.querySelectorAll('ol.cp-list li')).map((el) => el.textContent)).toEqual([
      'Check item_blink timing',
      'Save buyback after 30:00',
    ]);

    // Zero HTML injection
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');

    // Without onJumpTime, clocks stay plain text (no buttons)
    expect(container.querySelectorAll('button.ag-clock-jump')).toHaveLength(0);
  });

  it('turns match clocks into clickable jump buttons when onJumpTime is provided, without parsing clocks inside inline code', () => {
    const jumps: number[] = [];
    render(
      <CoachProse
        text={'**30:26** 那波团战先手失败，注意 `fight:11 12:34` 与 36:05 阵亡。'}
        lang="zh"
        onJumpTime={(sec) => jumps.push(sec)}
      />,
    );

    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['30:26', '36:05']);
    expect(buttons[0].getAttribute('title')).toBe('在战术地图上查看 30:26 附近轨迹');
    expect(buttons[0].className).toBe('ag-clock-jump');

    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(jumps).toEqual([30 * 60 + 26, 36 * 60 + 5]);

    // Inline code preserved verbatim with no clock button inside it
    const code = document.querySelector('code.cp-code')!;
    expect(code.textContent).toBe('fight:11 12:34');
    expect(code.querySelector('button')).toBeNull();
  });

  it('renderInlineProse renders inline formatting without wrapping in a <p> element', () => {
    const jumps: number[] = [];
    const { container } = render(
      <span data-testid="inline">
        {renderInlineProse('Hold **BKB** at 22:15 (`item_black_king_bar`)', {
          onJumpTime: (s) => jumps.push(s),
          jumpTitle: (c) => `See ${c}`,
        })}
      </span>,
    );
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('BKB');
    expect(container.querySelector('code')?.textContent).toBe('item_black_king_bar');
    const btn = screen.getByRole('button', { name: 'See 22:15' });
    fireEvent.click(btn);
    expect(jumps).toEqual([22 * 60 + 15]);
  });
});
