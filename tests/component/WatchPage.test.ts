import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import WatchPage from '../../app/pages/watch/[id].vue';
import { useToast } from '../../app/composables/useToast';
import { manualCopy } from '../../app/utils/clipboard';
import { buildView } from '../../shared/displayPrefs';

// The SSR-side fetch of the playlist panel must go through useRequestFetch
// (forwards the viewer's cookies); a separate mock proves it does.
const { requestFetchMock } = vi.hoisted(() => ({ requestFetchMock: vi.fn() }));
mockNuxtImport('useRequestFetch', () => () => requestFetchMock);

const fetchMock = vi.fn();
let videoReply: any;
let writeText: ReturnType<typeof vi.fn>;

const baseVideo = (extra: any = {}) => ({
  id: 'vid1', title: 'A video', channel_id: 'ch1', channel_title: 'Chan', visibility: 'public',
  publicly_shareable: 1, local_video_path: '/media/v/vid1.mkv', download_status: 'completed', ...extra,
});

beforeEach(() => {
  clearNuxtData();
  useToast().toasts.value.splice(0);
  manualCopy.value = null;
  videoReply = () => ({ video: baseVideo(), comments: [] });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, opts: any = {}) => {
    if (url.startsWith('/api/videos/vid1/share-link')) return { url: '/watch/vid1?token=tok', token: 'tok', publiclyShareable: false };
    if (url.startsWith('/api/videos/vid1/report')) return { success: true };
    if (url.startsWith('/api/videos/vid1')) return videoReply();
    if (url.startsWith('/api/videos')) return { videos: [] };
    if (url === '/api/playlists/personal' && !opts.method) {
      return { playlists: [
        { id: 'mine', title: 'Mine', visibility: 'private', owner_name: 'bob', contains_video: 0 },
        { id: 'theirs', title: 'Alice public', visibility: 'public', owner_name: 'alice', contains_video: 1 },
      ] };
    }
    return {};
  });
  vi.stubGlobal('$fetch', fetchMock);
  requestFetchMock.mockReset();
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  useState('auth_loading').value = false;
});
afterEach(() => {
  vi.unstubAllGlobals();
  useState('auth_user').value = null;
});

const as = (user: any) => { useState<any>('auth_user').value = user; };
const mountWatch = async (query: Record<string, string> = {}) => {
  const w = await mountSuspended(WatchPage, {
    route: { path: '/watch/vid1', query },
    global: { stubs: { VideoPlayer: true } },
    attachTo: document.body,
  });
  await flushPromises();
  return w;
};

describe('watch page share (R10)', () => {
  it('a member copies the plain link of a publicly shareable video', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    const w = await mountWatch();
    await w.find('[data-testid="watch-share"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/watch/vid1`);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('share-link'))).toBe(false);
    w.unmount();
  });

  it('hides Share from a member when the video is not publicly shareable', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    videoReply = () => ({ video: baseVideo({ publicly_shareable: 0, visibility: 'private' }) });
    const w = await mountWatch();
    expect(w.find('[data-testid="watch-share"]').exists()).toBe(false);
    w.unmount();
  });

  it('an admin copies the absolute share link from the server', async () => {
    as({ id: 'a1', username: 'boss', role: 'admin' });
    videoReply = () => ({ video: baseVideo({ publicly_shareable: 0, visibility: 'private' }) });
    const w = await mountWatch();
    await w.find('[data-testid="watch-share"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/watch/vid1?token=tok`);
    w.unmount();
  });

  it('falls back to a "Copy this link" dialog without a clipboard API (plain HTTP)', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    (document as any).execCommand = vi.fn(() => false);
    const w = await mountWatch();
    await w.find('[data-testid="watch-share"]').trigger('click');
    await flushPromises();
    expect(manualCopy.value?.text).toBe(`${window.location.origin}/watch/vid1`);
    w.unmount();
  });
});

describe('watch page share token', () => {
  it('a guest with a share link fetches the video with its token and hands it to the player', async () => {
    const w = await mountWatch({ token: 'share-tok' });
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toContain('/api/videos/vid1?token=share-tok');
    expect(w.findComponent({ name: 'VideoPlayer' }).props('token')).toBe('share-tok');
    w.unmount();
  });

  it('without a token, no token is sent', async () => {
    const w = await mountWatch();
    const videoCalls = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/videos/vid1'));
    expect(videoCalls).toContain('/api/videos/vid1');
    expect(videoCalls.some((u) => u.includes('token'))).toBe(false);
    expect(w.findComponent({ name: 'VideoPlayer' }).props('token')).toBe('');
    w.unmount();
  });
});

describe('watch page for guests (R9, #21)', () => {
  it('offers Log in with a redirect back when the video is not found', async () => {
    videoReply = () => { throw Object.assign(new Error('nf'), { statusCode: 404, data: { statusMessage: 'Video not found.' } }); };
    const w = await mountWatch({ token: 'x' });
    const link = w.find('[data-testid="watch-login-hint"] a');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe(`/login?redirect=${encodeURIComponent('/watch/vid1?token=x')}`);
    w.unmount();
  });

  it('shows no Log in prompt to a signed-in user', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    videoReply = () => { throw Object.assign(new Error('nf'), { statusCode: 404 }); };
    const w = await mountWatch();
    expect(w.find('[data-testid="watch-login-hint"]').exists()).toBe(false);
    w.unmount();
  });

  it('never shows Report (or Save) to a guest', async () => {
    const w = await mountWatch();
    await w.find('[data-testid="watch-more"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="watch-options-menu"]').exists()).toBe(true);
    expect(w.find('[data-testid="watch-report"]').exists()).toBe(false);
    expect(w.find('[data-testid="watch-options-menu"]').text()).not.toContain('Save');
    w.unmount();
  });
});

describe('watch page report and save (#8, #21)', () => {
  it('reports with the typed reason and confirms with a toast', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    const w = await mountWatch();
    await w.find('[data-testid="watch-more"]').trigger('click');
    await w.find('[data-testid="watch-report"]').trigger('click');
    await flushPromises();
    const reason = document.querySelector('[data-testid="report-reason"]') as HTMLTextAreaElement;
    reason.value = 'Wrong audio track';
    reason.dispatchEvent(new Event('input'));
    await flushPromises();
    (document.querySelector('[data-testid="report-submit"]') as HTMLButtonElement).click();
    await flushPromises();
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/videos/vid1/report');
    expect(call?.[1]).toMatchObject({ method: 'POST', body: { reason: 'Wrong audio track' } });
    expect(useToast().toasts.value.some((t) => t.type === 'success')).toBe(true);
    w.unmount();
  });

  it('the Save dialog lists only the user\'s own playlists, in an accessible dialog', async () => {
    as({ id: 'u1', username: 'bob', role: 'user' });
    const w = await mountWatch();
    await w.find('[data-testid="watch-more"]').trigger('click');
    const save = w.findAll('[role="menuitem"]').find((b) => b.text() === 'Save')!;
    await save.trigger('click');
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Mine');
    expect(dialog.textContent).not.toContain('Alice public');
    expect(dialog.querySelector('button[aria-label="Close"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    w.unmount();
  });
});

describe('watch page playlist panel (#2, #4)', () => {
  it('fetches the playlist with the request fetch and the share token', async () => {
    requestFetchMock.mockResolvedValue({
      playlist: { id: 'pl1', title: 'Shared list' },
      videos: [
        { id: 'vid1', title: 'A video', download_status: 'completed', position: 1 },
        { id: 'vid2', title: 'Next one', download_status: 'completed', position: 2 },
      ],
    });
    const w = await mountWatch({ playlistId: 'pl1', token: 'tok-pl' });
    expect(requestFetchMock).toHaveBeenCalledWith('/api/playlists/pl1', { params: { token: 'tok-pl' } });
    expect(w.text()).toContain('Shared list');
    expect(w.text()).toContain('Next one');
    w.unmount();
  });
});

describe('watch page sidebar: related videos', () => {
  const related = (type: string) => (type === 'short'
    ? [{ id: 's1', title: 'Other short', duration: 20, view_count: 1, upload_date: '20260101', is_short: 1 }]
    : [
      { id: 'r1', title: 'Related one', duration: 60, view_count: 1, upload_date: '20260101', is_short: 0 },
      { id: 'r2', title: 'Related two', duration: 60, view_count: 1, upload_date: '20260101', is_short: 0, local_thumbnail_path: '/downloads/c/r2.jpg' },
    ]);
  const relatedCalls = () => requestFetchMock.mock.calls.filter(([u]) => u === '/api/videos');

  it('a long video gets long videos only, each in the shared 16:9 frame, YouTube fallback mqdefault', async () => {
    requestFetchMock.mockImplementation(async (url: string, opts: any) => (url === '/api/videos' ? { videos: related(opts.params.type) } : {}));
    const w = await mountWatch();
    expect(relatedCalls().map(([, o]) => o.params.type)).toEqual(['video']);
    const frames = w.findAll('.recommendation-card .rec-thumbnail-wrapper');
    expect(frames).toHaveLength(2);
    for (const f of frames) expect(f.classes()).toEqual(expect.arrayContaining(['media-frame', 'media-frame--video']));
    const srcs = w.findAll('.recommendation-card img.rec-thumbnail-img').map((i) => i.attributes('src'));
    expect(srcs).toEqual([`/api/artwork?u=${encodeURIComponent('https://i.ytimg.com/vi/r1/mqdefault.jpg')}`, '/downloads/c/r2.jpg?w=320']);
    expect(w.findAll('.recommendation-card [data-testid="short-badge"]')).toHaveLength(0);
    w.unmount();
  });

  it('a Short gets other Shorts, as vertical frames with a SHORT badge', async () => {
    videoReply = () => ({ video: baseVideo({ is_short: 1 }), comments: [] });
    requestFetchMock.mockImplementation(async (url: string, opts: any) => (url === '/api/videos' ? { videos: related(opts.params.type) } : {}));
    const w = await mountWatch();
    expect(relatedCalls().map(([, o]) => o.params.type)).toEqual(['short']);
    expect(w.text()).toContain('Other short');
    expect(w.text()).not.toContain('Related one');
    expect(w.find('.recommendation-card .rec-thumbnail-wrapper').classes()).toContain('media-frame--short');
    expect(w.find('.recommendation-card [data-testid="short-badge"]').text()).toBe('SHORT');
    w.unmount();
  });

  it('a Short with no other Short falls back to long videos rather than an empty sidebar', async () => {
    videoReply = () => ({ video: baseVideo({ is_short: 1 }), comments: [] });
    requestFetchMock.mockImplementation(async (url: string, opts: any) => {
      if (url !== '/api/videos') return {};
      return { videos: opts.params.type === 'short' ? [{ id: 'vid1', title: 'A video', is_short: 1 }] : related('video') };
    });
    const w = await mountWatch();
    expect(relatedCalls().map(([, o]) => o.params.type)).toEqual(['short', 'video']);
    expect(w.text()).toContain('Related one');
    w.unmount();
  });
});

describe('watch page autoplay of suggestions', () => {
  const relatedOne = async (url: string) => (url === '/api/videos'
    ? { videos: [{ id: 'r1', title: 'Related one', duration: 60, view_count: 1, upload_date: '20260101', is_short: 0 }] }
    : {});
  const withAutoplay = (on: boolean) => {
    useState('display_prefs').value = buildView({ autoplaySuggestions: on }, null);
    useState('display_prefs_for').value = null;
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    useState('display_prefs').value = buildView({}, null);
    useState('display_prefs_for').value = undefined;
  });

  it('plays the first suggestion when the video ends and autoplay is on', async () => {
    requestFetchMock.mockImplementation(relatedOne);
    withAutoplay(true);
    const w = await mountWatch();
    const push = vi.spyOn(useRouter(), 'push');
    vi.useFakeTimers();
    w.findComponent({ name: 'VideoPlayer' }).vm.$emit('ended');
    expect(useToast().toasts.value.some((t: any) => String(t.message).includes('Related one'))).toBe(true);
    vi.advanceTimersByTime(1600);
    expect(push).toHaveBeenCalledWith('/watch/r1');
    w.unmount();
  });

  it('stays on the video when autoplay is off', async () => {
    requestFetchMock.mockImplementation(relatedOne);
    withAutoplay(false);
    const w = await mountWatch();
    const push = vi.spyOn(useRouter(), 'push');
    vi.useFakeTimers();
    w.findComponent({ name: 'VideoPlayer' }).vm.$emit('ended');
    vi.advanceTimersByTime(1600);
    expect(push).not.toHaveBeenCalled();
    w.unmount();
  });
});
