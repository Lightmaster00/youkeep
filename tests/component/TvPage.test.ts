import { describe, it, expect, beforeEach } from 'vitest';
import { clearNuxtData, useState } from '#imports';
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime';
import TvPage from '../../app/pages/tv.vue';

let tvApps: unknown = { version: '1.0.0', builtAt: null, apps: [{ platform: 'samsung', file: 'youkeep-samsung.wgt', size: 50763 }, { platform: 'lg', file: 'youkeep-lg.ipk', size: 214956 }] };
registerEndpoint('/api/tv-apps', () => tvApps);

describe('TV page', () => {
  beforeEach(() => {
    clearNuxtData();
    useState<any>('auth_user').value = { id: 'u1', username: 'bob', role: 'user', mustChangePassword: false };
  });
  it('offers the Samsung and LG packages this server carries', async () => {
    const w = await mountSuspended(TvPage, { route: '/tv' });
    const install = w.find('[data-testid="tv-install"]');
    expect(install.exists()).toBe(true);
    const samsung = w.find('[data-testid="tv-app-samsung"] a');
    expect(samsung.attributes('href')).toBe('/api/tv-apps/youkeep-samsung.wgt');
    expect(samsung.text()).toMatch(/50/);
    expect(w.find('[data-testid="tv-app-lg"] a').attributes('href')).toBe('/api/tv-apps/youkeep-lg.ipk');
    expect(install.text()).toContain('1.0.0');
  });

  it('points to GitHub when the server carries none', async () => {
    tvApps = { version: null, builtAt: null, apps: [] };
    const w = await mountSuspended(TvPage, { route: '/tv' });
    expect(w.find('[data-testid="tv-not-offered"] a').attributes('href')).toContain('/releases/tag/tv-apps');
  });

  it('leaves the downloads out when the TV QR code led here', async () => {
    const w = await mountSuspended(TvPage, { route: '/tv?code=BCDF-GHJK' });
    expect(w.find('[data-testid="tv-install"]').exists()).toBe(false);
  });
});
