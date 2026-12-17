import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import SmartPlaylistModal from '../../app/components/SmartPlaylistModal.vue';
import PlaylistPage from '../../app/pages/playlists/[id].vue';

let fetch: ReturnType<typeof vi.fn>;
const sent = (method: string) => fetch.mock.calls.filter(([url, o]) => o?.method === method && !String(url).endsWith('smart-preview')).map(([url, o]) => [url, o.body]);

beforeEach(() => {
  fetch = vi.fn(async (url: string) => {
    if (url.endsWith('smart-preview')) return { count: 7 };
    if (url === '/api/channels') return { channels: [{ id: 'c1', title: 'Émile' }, { id: 'c2', title: 'Other' }] };
    if (url === '/api/channels/categories') return { categories: [{ name: 'Gaming', count: 2 }] };
    if (url === '/api/playlists/personal/p1') return { playlist: { id: 'p1', title: 'Smart one', visibility: 'private', owner_name: 'alice', rules: { channels: ['c2'], sort: 'oldest', limit: 75 } }, videos: [{ id: 'v1', title: 'V', channel_title: 'C', duration: 60 }] };
    return {};
  });
  vi.stubGlobal('$fetch', fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe('smart playlist form', () => {
  it('picks a channel, shows how many videos match, and creates the playlist', async () => {
    const w = await mountSuspended(SmartPlaylistModal, { props: { show: true, kind: 'video' } });
    await flushPromises();
    const channels = w.find('#smart-video-channels');
    await channels.trigger('focus');
    await channels.setValue('emi');
    expect(w.findAll('[role="option"]').map((o) => o.text())).toEqual(['Émile']);
    await w.find('[role="option"]').trigger('mousedown');
    expect(w.find('.chip-picker-chip').text()).toContain('Émile');
    await w.find('[data-testid="smart-max"]').setValue('20');
    await vi.waitFor(() => expect(w.find('[data-testid="smart-count"]').text()).toBe('7 videos'));
    await w.find('#smart-video-title').setValue(' Short ones ');
    await w.find('form').trigger('submit');
    await flushPromises();
    expect(sent('POST')).toEqual([['/api/playlists/personal', { title: 'Short ones', rules: expect.objectContaining({ channels: ['c1'], maxMinutes: 20, minMinutes: null, watched: 'unwatched' }) }]]);
    expect(w.emitted('saved')).toHaveLength(1);
  });
});

describe('smart playlist page', () => {
  it('edits its rules; nothing is removed by hand and there is no sharing', async () => {
    useState<any>('auth_loading').value = false;
    useState<any>('auth_user').value = { id: 'u1', username: 'alice', role: 'user' };
    const w = await mountSuspended(PlaylistPage, { route: { path: '/playlists/p1', params: { id: 'p1' } } as any });
    await flushPromises();
    expect(w.find('.visibility-tag').text()).toBe('Smart');
    expect(w.findAll('.video-row')).toHaveLength(1);
    expect(w.findAll('.btn-remove-video')).toHaveLength(0);
    await w.find('[data-testid="edit-rules"]').trigger('click');
    await flushPromises();
    expect(w.find('.chip-picker-chip').text()).toContain('Other');
    expect((w.find('#smart-video-title').element as HTMLInputElement).value).toBe('Smart one');
    await w.find('[data-testid="smart-form"]').trigger('submit');
    await flushPromises();
    expect(sent('PUT')).toEqual([['/api/playlists/personal/p1', { title: 'Smart one', rules: expect.objectContaining({ channels: ['c2'], sort: 'oldest', limit: 75 }) }]]);
  });
});
