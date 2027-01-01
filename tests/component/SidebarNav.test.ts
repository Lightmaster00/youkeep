import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import DefaultLayout from '../../app/layouts/default.vue';
import { buildView } from '../../shared/displayPrefs';

const fetchMock = vi.fn();
let modulesResponse = { video: true, music: true, podcasts: true };

function setUp(role: 'admin' | 'user', modules = { video: true, music: true, podcasts: true }, hidden: string[] = []) {
  useState('auth_loading').value = false;
  useState('auth_user').value = { id: 'u1', username: 'tester', role };
  modulesResponse = modules;
  useState('modules').value = modules;
  useState('modules_loaded').value = true;
  useState('display_prefs').value = buildView({ hiddenNavLinks: hidden } as any, null);
  useState('display_prefs_for').value = 'u1';
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    if (url === '/api/settings/content-search-mode') return { mode: 'per_space' };
    if (url === '/api/settings/modules') return modulesResponse;
    return {};
  });
  vi.stubGlobal('$fetch', fetchMock);
});
// Unmounted after its test, so an old layout does not react to the next route.
let mounted: { unmount: () => void } | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

async function mountLayout() {
  const w = await mountSuspended(DefaultLayout);
  mounted = w;
  await flushPromises();
  return w;
}

type Wrapper = Awaited<ReturnType<typeof mountLayout>>;
const tabs = (w: Wrapper) => w.findAll('.space-tab');
const tabNames = (w: Wrapper) => w.findAll('.space-tab-label').map((s) => s.text());
const openTab = (w: Wrapper) => w.findAll('.space-tab[aria-current="true"]').map((a) => a.attributes('data-space'));
const linkTargets = (w: Wrapper) => w.findAll('.space-link').map((a) => a.attributes('href'));
async function visit(path: string) {
  await useRouter().push(path);
  await flushPromises();
}

describe('default layout navigation', () => {
  beforeEach(() => visit('/'));

  it('renders one tab per space, each opening the first page of its space', async () => {
    setUp('user');
    const w = await mountLayout();
    expect(tabNames(w)).toEqual(['Watch', 'Listen', 'Podcasts']);
    expect(tabs(w).map((a) => a.attributes('href'))).toEqual(['/', '/music', '/podcasts']);
    expect(openTab(w)).toEqual(['video']);
  });

  it('lists the pages of the open space only', async () => {
    setUp('user');
    const w = await mountLayout();
    expect(linkTargets(w)).toEqual(['/', '/videos', '/shorts', '/channels', '/subscriptions', '/playlists', '/playlists/watch-later']);
    await visit('/music/discover');
    expect(openTab(w)).toEqual(['music']);
    expect(linkTargets(w)).toEqual(['/music', '/music/discover', '/music/liked', '/music/playlists', '/music/recent', '/music/history']);
    expect(w.findAll('.space-link').map((a) => a.text())).toEqual(['Library', 'Discover', 'Liked songs', 'Playlists', 'Recent', 'History']);
    await visit('/podcasts');
    expect(linkTargets(w)).toEqual(['/podcasts', '/podcasts/discover', '/podcasts/subscribed', '/podcasts/recent', '/podcasts/history']);
  });

  it('keeps the links of the space on a page below one of them, and marks the exact page only', async () => {
    setUp('user');
    const w = await mountLayout();
    await visit('/playlists/watch-later');
    expect(w.findAll('.space-link.active').map((a) => a.attributes('href'))).toEqual(['/playlists/watch-later']);
    await visit('/playlists/abc');
    expect(linkTargets(w)).toContain('/playlists');
  });

  it('shows no page links above a video, the account or the settings', async () => {
    setUp('user');
    const w = await mountLayout();
    for (const path of ['/watch/abc', '/account', '/settings']) {
      await visit(path);
      expect(linkTargets(w), path).toEqual([]);
      expect(tabs(w), path).toHaveLength(3);
    }
  });

  it('removes a link hidden in the display preferences', async () => {
    setUp('user', { video: true, music: true, podcasts: true }, ['/shorts']);
    const w = await mountLayout();
    expect(linkTargets(w)).not.toContain('/shorts');
    expect(linkTargets(w)).toContain('/channels');
  });

  it('hides the pages that need an account from a guest', async () => {
    setUp('user');
    useState('auth_user').value = null;
    useState('display_prefs_for').value = null;
    const w = await mountLayout();
    expect(tabs(w)).toHaveLength(3);
    expect(linkTargets(w)).toEqual(['/', '/videos', '/shorts', '/channels', '/subscriptions', '/playlists']);
  });

  it('hides a disabled module from a user', async () => {
    setUp('user', { video: true, music: false, podcasts: true });
    const w = await mountLayout();
    expect(tabNames(w)).toEqual(['Watch', 'Podcasts']);
  });

  it('shows a disabled module dimmed and marked Off to an admin', async () => {
    setUp('admin', { video: true, music: false, podcasts: true });
    const w = await mountLayout();
    expect(tabs(w)).toHaveLength(3);
    expect(tabs(w)[1]!.classes()).toContain('is-off');
    expect(tabs(w)[1]!.find('.space-tab-off').text()).toBe('Off');
    expect(tabs(w)[1]!.attributes('aria-label')).toBe('Listen (off)');
    expect(tabs(w)[0]!.classes()).not.toContain('is-off');
  });

  it('opens the first enabled space on a page outside the spaces when Video is disabled', async () => {
    setUp('user', { video: false, music: true, podcasts: true });
    await visit('/account');
    const w = await mountLayout();
    expect(tabNames(w)).toEqual(['Listen', 'Podcasts']);
    expect(openTab(w)).toEqual(['music']);
  });
});
