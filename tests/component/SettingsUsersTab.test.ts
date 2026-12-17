import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import SettingsUsersTab from '../../app/components/settings/SettingsUsersTab.vue';

let fetchMock: ReturnType<typeof vi.fn>;
let users: any[];
let putReply: () => unknown;

const me = { id: 'a1', username: 'boss', role: 'admin', created_at: 1, channelAccess: [] };
const bob = { id: 'u2', username: 'bob', role: 'user', created_at: 2, channelAccess: [] };
const admin2 = { id: 'a2', username: 'admin', role: 'admin', created_at: 3, channelAccess: [] };

beforeEach(() => {
  clearNuxtData();
  useState('auth_loading').value = false;
  useState<any>('auth_user').value = { id: 'a1', username: 'boss', role: 'admin' };
  users = [me, bob];
  putReply = () => ({ success: true });
  fetchMock = vi.fn(async (url: string, opts?: any) => {
    if (url === '/api/admin/users') return { users };
    if (url === '/api/channels') return { channels: [] };
    if (url === '/api/admin/stats') return {};
    if (url.startsWith('/api/admin/users/') && opts?.method === 'PUT') return putReply();
    return {};
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const mountTab = async () => {
  const w = await mountSuspended(SettingsUsersTab);
  await flushPromises();
  return w;
};

const card = (w: any, username: string) =>
  w.findAll('.user-card-premium').find((c: any) => c.find('h4').text() === username)!;

describe('SettingsUsersTab', () => {
  it('describes editing, not creating, in the Edit user form (#37)', async () => {
    const w = await mountTab();
    expect(w.find('[data-testid="user-form-desc"]').text()).toContain('Create accounts');
    await card(w, 'bob').find('button[title="Edit Profile"]').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Edit user');
    expect(w.find('[data-testid="user-form-desc"]').text()).not.toContain('Create accounts');
    expect(w.find('[data-testid="user-form-desc"]').text()).toContain("Change this person's role");
  });

  it('disables Delete for yourself and for the last admin', async () => {
    users = [me, bob];
    const w = await mountTab();
    expect(card(w, 'boss').find('[data-testid="user-delete"]').attributes('disabled')).toBeDefined();
    expect(card(w, 'bob').find('[data-testid="user-delete"]').attributes('disabled')).toBeUndefined();
  });

  it('disables Delete for yourself even when another admin remains', async () => {
    users = [me, bob, admin2];
    const w = await mountTab();
    const del = card(w, 'boss').find('[data-testid="user-delete"]');
    expect(del.attributes('disabled')).toBeDefined();
    expect(del.attributes('title')).toBe('You cannot delete your own account.');
    expect(card(w, 'admin').find('[data-testid="user-delete"]').attributes('disabled')).toBeUndefined();
  });

  it('does not protect an account just because it is named "admin"', async () => {
    users = [me, bob, admin2];
    const w = await mountTab();
    expect(card(w, 'admin').find('[data-testid="user-delete"]').attributes('disabled')).toBeUndefined();
  });

  it('disables Delete on the only admin even when it is someone else', async () => {
    useState<any>('auth_user').value = { id: 'zz', username: 'other', role: 'admin' };
    users = [me, bob];
    const w = await mountTab();
    expect(card(w, 'boss').find('[data-testid="user-delete"]').attributes('disabled')).toBeDefined();
  });

  it('hides Reset password for the signed-in admin only', async () => {
    const w = await mountTab();
    expect(card(w, 'boss').find('[data-testid="user-reset-password"]').exists()).toBe(false);
    expect(card(w, 'bob').find('[data-testid="user-reset-password"]').exists()).toBe(true);
  });

  it('never sends a password when editing yourself', async () => {
    const w = await mountTab();
    await card(w, 'boss').findAll('button').find((b: any) => b.text() === 'Edit')!.trigger('click');
    expect(w.find('#u_password').exists()).toBe(false);
    await w.find('form.user-form').trigger('submit');
    await flushPromises();
    const put = fetchMock.mock.calls.find(([u, o]) => u === '/api/admin/users/a1' && o?.method === 'PUT')!;
    expect(put[1].body.password).toBeUndefined();
  });

  it('shows the server message when the update is refused', async () => {
    putReply = () => { throw Object.assign(new Error('x'), { data: { statusMessage: 'You cannot remove your own admin role.' } }); };
    const w = await mountTab();
    await card(w, 'boss').findAll('button').find((b: any) => b.text() === 'Edit')!.trigger('click');
    await w.find('form.user-form').trigger('submit');
    await flushPromises();
    expect(w.text()).toContain('You cannot remove your own admin role.');
  });

  it('checks a typed password against the length rules before creating', async () => {
    const w = await mountTab();
    await w.find('#u_username').setValue('carol');
    await w.find('#u_password').setValue('short');
    await w.find('form.user-form').trigger('submit');
    await flushPromises();
    expect(w.text()).toContain('at least 8 characters');
    expect(fetchMock.mock.calls.some(([u, o]) => u === '/api/admin/users' && o?.method === 'POST')).toBe(false);
  });

  it('keeps the success message after saving', async () => {
    const w = await mountTab();
    await card(w, 'bob').findAll('button').find((b: any) => b.text() === 'Edit')!.trigger('click');
    await w.find('form.user-form').trigger('submit');
    await flushPromises();
    expect(w.text()).toContain('User updated successfully.');
  });

  it('makes a child account: channels, hours and minutes, with a warning while visitors get in', async () => {
    const previous = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, opts?: any) => {
      if (url === '/api/channels') return { channels: [{ id: 'c1', title: 'Cartoons' }] };
      if (url === '/api/admin/settings/require-login') return { enabled: false };
      return previous(url, opts);
    });
    users = [me, { ...bob, channelAccess: ['c1'], usedSecondsToday: 750, child: { music: true, podcasts: false, dailyMinutes: 60, from: 480, to: 1230 } }];
    const w = await mountTab();
    expect(card(w, 'bob').find('[data-testid="child-summary"]').text()).toBe('1 channel(s), 08:00 to 20:30. Today: 12 of 60 min');
    await card(w, 'bob').find('button[title="Edit Profile"]').trigger('click');
    expect(w.find('[data-testid="child-login-warning"]').exists()).toBe(true);
    expect((w.find('[data-testid="child-to"]').element as HTMLInputElement).value).toBe('20:30');
    await w.find('[data-testid="child-minutes"]').setValue('');
    await w.find('[data-testid="child-from"]').setValue('');
    await w.find('[data-testid="child-to"]').setValue('');
    await w.find('form').trigger('submit');
    await flushPromises();
    const put = fetchMock.mock.calls.find(([, o]) => o?.method === 'PUT')!;
    expect(put[1].body).toMatchObject({ role: 'user', channelAccess: ['c1'], child: { music: true, podcasts: false, dailyMinutes: null, from: null, to: null } });
  });
});
