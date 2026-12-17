import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import InternetExposurePanel from '../../app/components/settings/InternetExposurePanel.vue';
import LoginPage from '../../app/pages/login.vue';
import SettingsPage from '../../app/pages/settings.vue';

let answers: Record<string, any>;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  answers = { '/api/admin/exposure': { https: false, proxyTrusted: false, loginRequired: false, adminsWithoutTwoFactor: ['boss'], adminLocalOnly: false } };
  fetchMock = vi.fn(async (url: string, opts?: any) => {
    const a = answers[url];
    return typeof a === 'function' ? a(opts) : a ?? {};
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const mount = async () => {
  const w = await mountSuspended(InternetExposurePanel, { props: { loginRequired: false } });
  await flushPromises();
  return w;
};

describe('InternetExposurePanel', () => {
  it('lists what is missing, and follows the sign-in switch', async () => {
    const w = await mount();
    const ok = (id: string) => w.find(`[data-testid="exposure-${id}"]`).attributes('data-ok');
    expect(['https', 'proxy', 'login', 'two-factor'].map(ok)).toEqual(['false', 'false', 'false', 'false']);
    expect(w.text()).toContain('Missing for: boss');
    await w.setProps({ loginRequired: true });
    expect(ok('login')).toBe('true');
  });

  it('hides the proxy line when there is nothing to fix', async () => {
    answers['/api/admin/exposure'] = { https: true, proxyTrusted: true, loginRequired: true, adminsWithoutTwoFactor: [], adminLocalOnly: true };
    const w = await mount();
    expect(w.find('[data-testid="exposure-proxy"]').exists()).toBe(false);
    expect(w.findAll('[data-ok="true"]')).toHaveLength(3);
    expect((w.find('[data-testid="admin-local-only-toggle"]').element as HTMLInputElement).checked).toBe(true);
  });

  it('puts the box back when the server refuses', async () => {
    answers['/api/admin/settings/admin-local-only'] = () => { throw { data: { statusMessage: 'Turn this on from your local network' } }; };
    const w = await mount();
    const box = w.find('[data-testid="admin-local-only-toggle"]');
    await box.setValue(true);
    await flushPromises();
    expect((box.element as HTMLInputElement).checked).toBe(false);
    answers['/api/admin/settings/admin-local-only'] = (o: any) => ({ enabled: o.body.enabled });
    await box.setValue(true);
    await flushPromises();
    expect((box.element as HTMLInputElement).checked).toBe(true);
  });
});

describe('first-run page', () => {
  const setupPage = async (status: object) => {
    answers['/api/auth/setup-status'] = status;
    answers['/api/auth/setup'] = { success: false };
    const w = await mountSuspended(LoginPage);
    await flushPromises();
    return w;
  };

  it('asks for the code only from outside, and sends it', async () => {
    expect((await setupPage({ setupRequired: true })).find('[data-testid="setup-code"]').exists()).toBe(false);
    const w = await setupPage({ setupRequired: true, setupCodeRequired: true });
    await w.find('#username').setValue('boss');
    await w.find('#password').setValue('first-admin-pw');
    await w.find('#confirmPassword').setValue('first-admin-pw');
    await w.find('[data-testid="setup-code"]').setValue(' AB12 ');
    await w.find('form').trigger('submit');
    await flushPromises();
    expect(fetchMock.mock.calls.find(([u]) => u === '/api/auth/setup')![1].body).toEqual({ username: 'boss', password: 'first-admin-pw', setupCode: 'AB12' });
  });
});

describe('settings from outside the local network', () => {
  it('says administration is closed instead of showing empty settings', async () => {
    const none = { downloading: 0, pending: 0 };
    answers['/api/admin/downloader/active-counts'] = { video: none, music: none, podcasts: none, total: 0, current: { kind: null, progress: null, speed: null } };
    useState('auth_user').value = { id: 'a', username: 'boss', role: 'admin', mustChangePassword: false };
    useState('admin_closed').value = true;
    const w = await mountSuspended(SettingsPage, { route: '/settings' });
    await flushPromises();
    expect(w.find('[data-testid="settings-closed"]').text()).toContain('local network');
    expect(w.find('[data-testid="settings-tabs"]').exists()).toBe(false);
    useState('admin_closed').value = false;
    await flushPromises();
    expect(w.find('[data-testid="settings-closed"]').exists()).toBe(false);
    expect(w.find('[data-testid="settings-tabs"]').exists()).toBe(true);
    useState('auth_user').value = null;
  });
});
