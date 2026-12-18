import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import DevicesSection from '../../app/components/settings/DevicesSection.vue';
import InternetExposurePanel from '../../app/components/settings/InternetExposurePanel.vue';

const phone = (id: string, name: string) => ({ id, name, platform: 'android', createdAt: 0, lastUsedAt: null });
let devices: any[];
let pairAnswer: () => any;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  devices = [phone('a', 'Old phone')];
  pairAnswer = () => ({ code: 'c0de', expiresAt: Date.now() + 300_000 });
  fetchMock = vi.fn(async (url: string, opts?: any) => {
    if (url === '/api/account/devices/pair') return pairAnswer();
    if (url === '/api/account/devices') return { devices: [...devices] };
    if (url === '/api/admin/settings/app-only' && opts?.method === 'POST') return { enabled: opts.body.enabled, loginRequired: true };
    return {};
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const mount = async () => {
  const w = await mountSuspended(DevicesSection);
  await flushPromises();
  return w;
};
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await flushPromises(); };

describe('DevicesSection', () => {
  it('shows a QR code, then says when the phone arrives', async () => {
    const w = await mount();
    expect(w.findAll('[data-testid="device-row"]')).toHaveLength(1);
    await w.find('[data-testid="pair-start"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="pairing-qr"] svg').exists()).toBe(true);
    expect(w.find('[data-testid="pairing-left"]').text()).toContain('5:00');
    await pass(3000);
    expect(w.find('[data-testid="pairing"]').exists()).toBe(true);
    devices.push(phone('b', 'Pixel 9'));
    await pass(3000);
    expect(w.find('[data-testid="pairing"]').exists()).toBe(false);
    expect(w.find('[data-testid="devices-message"]').text()).toContain('Pixel 9');
    const calls = fetchMock.mock.calls.length;
    await pass(30_000);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('hides an expired code and offers a new one', async () => {
    const w = await mount();
    await w.find('[data-testid="pair-start"]').trigger('click');
    await flushPromises();
    await pass(301_000);
    expect(w.find('[data-testid="pairing-qr"]').exists()).toBe(false);
    expect(w.find('[data-testid="pair-start"]').exists()).toBe(true);
  });

  it('explains a refusal', async () => {
    pairAnswer = () => { throw { data: { statusMessage: 'Two-factor is on: sign in to the site again with your code, then show the QR code.' } }; };
    const w = await mount();
    await w.find('[data-testid="pair-start"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="devices-message"]').text()).toContain('then show the QR code');
  });
});

it('"site and app only" tells the page that visitors must sign in', async () => {
  const w = await mountSuspended(InternetExposurePanel, { props: { loginRequired: false } });
  await flushPromises();
  await w.find('[data-testid="app-only-toggle"]').setValue(true);
  await flushPromises();
  expect(w.emitted('loginRequired')).toEqual([[true]]);
  expect((w.find('[data-testid="app-only-toggle"]').element as HTMLInputElement).checked).toBe(true);
});
