import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import TotpSection from '../../app/components/settings/TotpSection.vue';

const CODES = ['AAAAAAAAAA', 'BBBBBBBBBB'];
let disableReply: () => unknown;

beforeEach(() => {
  disableReply = () => ({ success: true });
  vi.stubGlobal('$fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/start')) return { secret: 'ABCDEF', otpauthUrl: 'otpauth://totp/x?secret=ABCDEF', recoveryCodes: CODES };
    if (url.endsWith('/enable')) return { success: true };
    if (url.endsWith('/disable')) return disableReply();
    return {};
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('TotpSection', () => {
  it('shows the recovery codes once two-factor is enabled', async () => {
    const w = await mountSuspended(TotpSection, { props: { enabled: false, setupRequired: true } });
    expect(w.find('[data-testid="totp-setup-required"]').exists()).toBe(true);
    await w.find('[data-testid="totp-start-password"]').setValue('pw');
    await w.find('[data-testid="totp-start-form"]').trigger('submit');
    await flushPromises();
    expect(w.find('[data-testid="totp-qr"] svg').exists()).toBe(true);
    await w.find('[data-testid="totp-enable-code"]').setValue('123456');
    await w.find('[data-testid="totp-enable-form"]').trigger('submit');
    await flushPromises();
    expect(w.emitted('changed')).toHaveLength(1);
    await w.setProps({ enabled: true, setupRequired: false });
    expect(w.findAll('[data-testid="recovery-code"]').map((c: any) => c.text())).toEqual(CODES);
  });

  it('shows why turning it off was refused', async () => {
    disableReply = () => { throw Object.assign(new Error('x'), { data: { statusMessage: 'The password is not correct.' } }); };
    const w = await mountSuspended(TotpSection, { props: { enabled: true } });
    await w.find('[data-testid="totp-disable-form"]').trigger('submit');
    await flushPromises();
    const msg = w.find('[data-testid="totp-message"]');
    expect(msg.text()).toBe('The password is not correct.');
    expect(msg.attributes('role')).toBe('alert');
  });
});
