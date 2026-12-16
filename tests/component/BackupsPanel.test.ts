import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import BackupsPanel from '../../app/components/settings/BackupsPanel.vue';
import { answerConfirm, pendingConfirm } from '../../app/composables/useConfirm';
import { useToast } from '../../app/composables/useToast';

const file = { name: 'youkeep-20261216-021000.db', size: 5 * 1024 ** 2, createdAt: Date.UTC(2026, 11, 16), beforeRestore: false };
let server: any;
let failing: string | null;
let fetchMock: ReturnType<typeof vi.fn>;
const writes = () => fetchMock.mock.calls.filter(([, o]) => o?.method).map(([u, o]) => [o.method, u, o.body]);

beforeEach(() => {
  server = { settings: { enabled: true, keep: 7, dir: '' }, defaultDir: '/app/data/backups', backups: [file], running: false, lastError: null, restorePreparedAt: null };
  failing = null;
  useToast().toasts.value = [];
  fetchMock = vi.fn(async (url: string, opts?: any) => {
    if (opts?.method && failing) { server.lastError = failing; throw Object.assign(new Error('x'), { data: { statusMessage: 'The backup failed.' } }); }
    if (url.endsWith('/settings')) server.settings = opts.body;
    if (url.endsWith('/restore')) server.restorePreparedAt = opts.method === 'POST' ? 1 : null;
    return structuredClone(server);
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const w = await mountSuspended(BackupsPanel);
  expect(fetchMock).not.toHaveBeenCalled();
  (w.element as HTMLDetailsElement).open = true;
  await w.trigger('toggle');
  await flushPromises();
  return w;
}

describe('database backups panel', () => {
  it('lists the backups with a download link, and saves the settings', async () => {
    const w = await open();
    const row = w.find('[data-testid="backup-row"]');
    expect(row.text()).toContain('5.0 MB');
    expect(row.find('a').attributes('href')).toBe(`/api/admin/backups/${file.name}`);
    await w.find('[data-testid="backups-keep"]').setValue(3);
    await w.find('[data-testid="backups-form"]').trigger('submit');
    await flushPromises();
    expect(writes()).toEqual([['POST', '/api/admin/backups/settings', { enabled: true, keep: 3, dir: '' }]]);
    w.unmount();
  });

  it('restores only after a confirmation, then says to restart and can cancel', async () => {
    const w = await open();
    await w.find('[data-testid="backup-restore"]').trigger('click');
    expect(pendingConfirm.value?.message).toContain('next time YouKeep restarts');
    answerConfirm(false);
    await flushPromises();
    expect(writes()).toEqual([]);
    await w.find('[data-testid="backup-restore"]').trigger('click');
    answerConfirm(true);
    await flushPromises();
    expect(writes()).toEqual([['POST', '/api/admin/backups/restore', { name: file.name }]]);
    expect(w.find('[data-testid="backups-pending"]').text()).toContain('restart YouKeep');
    await w.find('[data-testid="backups-cancel-restore"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="backups-pending"]').exists()).toBe(false);
    w.unmount();
  });

  it('shows why a backup failed', async () => {
    const w = await open();
    failing = 'not enough free space';
    await w.find('[data-testid="backups-run"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="backups-last-error"]').text()).toContain('not enough free space');
    w.unmount();
  });
});
