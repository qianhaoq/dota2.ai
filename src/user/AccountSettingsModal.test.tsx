// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { bindAccount, exportUserData, getUserState } from '../user/userStore';
import { AccountMenu } from '../user/AccountMenu';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'zh', setLang: () => {} }) }));

const fetchProfile = vi.fn().mockResolvedValue(null);
const resolveVanity = vi.fn().mockResolvedValue(null);
vi.mock('../coach/api', async (orig) => ({
  ...(await orig<typeof import('../coach/api')>()),
  fetchPlayerProfile: (...a: unknown[]) => fetchProfile(...a),
  resolveVanityAccount: (...a: unknown[]) => resolveVanity(...a),
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  fetchProfile.mockReset();
  fetchProfile.mockResolvedValue(null);
  resolveVanity.mockReset();
  resolveVanity.mockResolvedValue(null);
});

const renderMenu = () => render(
  <MemoryRouter>
    <div className="cx">
      <AccountMenu />
    </div>
  </MemoryRouter>,
);

describe('AccountMenu & AccountSettingsModal', () => {
  it('renders no input before opening, binds accounts (including vanity URL), enforces 5-account limit, edits label, and switches primary', async () => {
    fetchProfile.mockResolvedValue({ account_id: 86745912, name: 'Yatoro', avatar: null, rank_tier: 80, source: 'opendota' });
    resolveVanity.mockResolvedValue('77777777');

    renderMenu();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '绑定账号' }));
    const dialog = screen.getByRole('dialog', { name: '我的 Dota 2 账号与数据' });

    // Bind main account by friend code + custom note.
    const accountInput = within(dialog).getByLabelText('好友码、SteamID64 或 Steam/OpenDota 链接');
    const noteInput = within(dialog).getByLabelText('备注（选填，如 大号 / 开黑号）');
    fireEvent.change(accountInput, { target: { value: '86745912' } });
    fireEvent.change(noteInput, { target: { value: '天梯大号' } });
    fireEvent.submit(accountInput.closest('form')!);

    await waitFor(() => expect(within(dialog).getByText('Yatoro')).toBeTruthy());
    expect(within(dialog).getByText('天梯大号')).toBeTruthy();
    expect(getUserState().primaryAccountId).toBe('86745912');

    // Bind second account via vanity URL.
    fireEvent.change(accountInput, { target: { value: 'https://steamcommunity.com/id/smurfvanity' } });
    fireEvent.submit(accountInput.closest('form')!);
    await waitFor(() => expect(resolveVanity).toHaveBeenCalledWith('smurfvanity', expect.any(AbortSignal)));
    await waitFor(() => expect(getUserState().accounts.map((a) => a.accountId)).toEqual(['86745912', '77777777']));

    // Switch primary to the alt account.
    fireEvent.click(within(dialog).getByRole('button', { name: '设为主号' }));
    expect(getUserState().primaryAccountId).toBe('77777777');

    // Fill up to 5 accounts -> form hides and limit notice appears.
    bindAccount('33333333', { setPrimary: false });
    bindAccount('44444444', { setPrimary: false });
    bindAccount('55555555', { setPrimary: false });
    await waitFor(() => expect(within(dialog).getByText('5 / 5')).toBeTruthy());
    expect(within(dialog).getByText(/已达到最多 5 个关联账号上限/)).toBeTruthy();
  });

  it('imports a valid backup JSON file, rejects invalid JSON, and requires two-step confirmation to reset local identity', async () => {
    bindAccount('11111111', { label: '备份号' });
    const backupJson = JSON.stringify(exportUserData(1795000000));
    window.localStorage.clear();

    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: '绑定账号' }));
    const dialog = screen.getByRole('dialog', { name: '我的 Dota 2 账号与数据' });
    const fileInput = within(dialog).getByLabelText('导入并合并 (JSON)') as HTMLInputElement;

    // Invalid file -> error alert.
    const badFile = { text: async () => '{"bad":true}' } as unknown as File;
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('不是有效的'));

    // Valid backup -> merges account cleanly.
    const goodFile = { text: async () => backupJson } as unknown as File;
    fireEvent.change(fileInput, { target: { files: [goodFile] } });
    await waitFor(() => expect(within(dialog).getByText('数据已导入并合并。')).toBeTruthy());
    expect(getUserState().primaryAccountId).toBe('11111111');

    // Two-step confirmation before clearing local identity.
    fireEvent.click(within(dialog).getByRole('button', { name: '清空本机绑定' }));
    expect(getUserState().primaryAccountId).toBe('11111111');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认清空？' }));
    expect(getUserState().primaryAccountId).toBeNull();
    expect(getUserState().accounts).toHaveLength(0);
  });
});
