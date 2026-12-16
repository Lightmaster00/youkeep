import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import ArchiveCheckPanel from '../../app/components/settings/ArchiveCheckPanel.vue';
import { useToast } from '../../app/composables/useToast';

let server: any;
let fetchMock: ReturnType<typeof vi.fn>;
const writes = () => fetchMock.mock.calls.filter(([, o]) => o?.method).map(([u, o]) => [o.method, u, o.body]);
const file = (n: number, gone = 0) => ({ id: `v${n}`, title: `Video ${n}`, channel: 'Chan', state: 'missing', gone });

beforeEach(() => {
  server = {
    settings: { files: true, youtube: true }, running: null, lastFiles: { at: 1, checked: 20 }, lastYoutube: null,
    counts: { videos: 20, youtubeChecked: 0, fileProblems: 13, gone: 1, toConfirm: 0 },
    files: [...Array.from({ length: 12 }, (_, n) => file(n)), file(99, 1)],
    gone: [{ id: 'g', title: 'Lost one', channel: 'Chan', reason: 'private', since: 1 }],
  };
  useToast().toasts.value = [];
  fetchMock = vi.fn(async (url: string, opts?: any) => {
    if (url.endsWith('/settings')) throw Object.assign(new Error('x'), { data: { statusMessage: 'No.' } });
    if (url.endsWith('/check')) server.running = opts.method === 'POST' ? { kind: opts.body.kind, done: 3, total: 20, cancelling: false } : null;
    if (url.endsWith('/redownload')) {
      const ids: string[] = opts.body.ids;
      server.files = server.files.filter((f: any) => !ids.includes(f.id) || f.id === 'v1');
      return { ...structuredClone(server), queued: ids.filter((i) => i !== 'v1'), kept: ids.includes('v1') ? [{ id: 'v1', reason: 'Its folder cannot be reached.' }] : [] };
    }
    return structuredClone(server);
  });
  vi.stubGlobal('$fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const w = await mountSuspended(ArchiveCheckPanel);
  expect(fetchMock).not.toHaveBeenCalled();
  (w.element as HTMLDetailsElement).open = true;
  await w.trigger('toggle');
  await flushPromises();
  return w;
}

describe('archive check panel', () => {
  it('lists what was found; a video that is gone cannot be downloaded again', async () => {
    const w = await open();
    expect(w.findAll('[data-testid="archive-file"]')).toHaveLength(13);
    expect(w.findAll('[data-testid="archive-redownload"]')).toHaveLength(12);
    expect(w.find('[data-testid="archive-gone"]').text()).toContain('Made private');
    expect(w.find('[data-testid="archive-files-report"]').text()).toContain('13 missing or damaged');
    w.unmount();
  });

  it('downloads all again by groups of ten, and says why one stayed', async () => {
    const w = await open();
    await w.find('[data-testid="archive-redownload-all"]').trigger('click');
    await flushPromises();
    expect(writes().map(([, , b]) => b.ids.length)).toEqual([10, 2]);
    expect(w.text()).toContain('Its folder cannot be reached.');
    expect(useToast().toasts.value.map((t) => t.message)).toContain('11 videos are back in the download queue.');
    w.unmount();
  });

  it('starts and stops a check', async () => {
    const w = await open();
    await w.find('[data-testid="archive-check-files"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="archive-running"]').text()).toContain('3 of 20');
    expect(w.find('[data-testid="archive-check-youtube"]').attributes('disabled')).toBeDefined();
    await w.find('[data-testid="archive-cancel"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="archive-running"]').exists()).toBe(false);
    w.unmount();
  });

  it('a switch that could not be saved goes back', async () => {
    const w = await open();
    const box = w.find('[data-testid="archive-youtube-on"]');
    await box.setValue(false);
    await flushPromises();
    expect((box.element as HTMLInputElement).checked).toBe(true);
    w.unmount();
  });
});
