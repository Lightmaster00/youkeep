import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import YoutubeAccessSection from '../../app/components/settings/YoutubeAccessSection.vue';
import { useToast } from '../../app/composables/useToast';

let server: any;
let fail: string | null;
let fetchMock: ReturnType<typeof vi.fn>;
const posts = () => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST').map(([, o]) => o.body);
const toasts = () => useToast().toasts.value.map((t) => t.message);

beforeEach(() => {
  server = { proxy: 'http://me:••••@h:1', limitRate: '5M', sleepInterval: 3, sleepRequests: 0, cookies: { configured: false, savedAt: null } };
  fail = null;
  useToast().toasts.value = [];
  fetchMock = vi.fn(async (_url: string, opts?: any) => {
    if (fail) throw Object.assign(new Error('x'), { data: { statusMessage: fail } });
    if (opts?.method === 'POST') {
      const { cookies, ...rest } = opts.body;
      server = { ...server, ...rest, ...(cookies === undefined ? {} : { cookies: { configured: cookies !== '', savedAt: cookies ? 1 : null } }) };
    }
    return structuredClone(server);
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function mount() {
  const w = await mountSuspended(YoutubeAccessSection);
  await flushPromises();
  return w;
}
async function choose(w: any, text: string) {
  const input = w.find('[data-testid="cookies-file"]');
  Object.defineProperty(input.element, 'files', { value: [new File([text], 'cookies.txt')], configurable: true });
  await input.trigger('change');
  await vi.waitFor(() => expect(toasts().length).toBeGreaterThan(0));
  await flushPromises();
}

describe('YouTube access settings', () => {
  it('shows and saves the options', async () => {
    const w = await mount();
    expect((w.find('[data-testid="ytdlp-rate"]').element as HTMLInputElement).value).toBe('5M');
    await w.find('[data-testid="ytdlp-sleep-interval"]').setValue('');
    await w.find('[data-testid="youtube-access-form"]').trigger('submit');
    await flushPromises();
    expect(posts()).toEqual([{ proxy: 'http://me:••••@h:1', limitRate: '5M', sleepInterval: 0, sleepRequests: 0 }]);
    w.unmount();
  });

  it('sends the chosen file and offers to delete it', async () => {
    const w = await mount();
    expect(w.find('[data-testid="cookies-delete"]').exists()).toBe(false);
    await choose(w, 'jar');
    expect(posts()).toEqual([{ cookies: 'jar' }]);
    expect(w.find('[data-testid="cookies-status"]').text()).toMatch(/^Cookies added/);
    await w.find('[data-testid="cookies-delete"]').trigger('click');
    await flushPromises();
    expect(posts()[1]).toEqual({ cookies: '' });
    w.unmount();
  });

  it('shows why a file was refused, and keeps what was typed after a refused save', async () => {
    const w = await mount();
    fail = 'No YouTube cookie found.';
    await choose(w, 'nope');
    expect(toasts()).toContain('No YouTube cookie found.');
    await w.find('[data-testid="ytdlp-rate"]').setValue('fast');
    await w.find('[data-testid="youtube-access-form"]').trigger('submit');
    await flushPromises();
    expect((w.find('[data-testid="ytdlp-rate"]').element as HTMLInputElement).value).toBe('fast');
    w.unmount();
  });

  it('saves nothing while the stored values are unknown', async () => {
    fail = 'down';
    const w = await mount();
    expect(w.find('[data-testid="youtube-access-error"]').exists()).toBe(true);
    await w.find('[data-testid="youtube-access-form"]').trigger('submit');
    expect(posts()).toEqual([]);
    w.unmount();
  });
});
