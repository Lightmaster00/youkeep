import { describe, it, expect, vi, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import VideoCard from '../../app/components/VideoCard.vue';
import MusicTrackCard from '../../app/components/MusicTrackCard.vue';
import MusicTrackList from '../../app/components/MusicTrackList.vue';

const video = { id: 'vid1', title: 'A & B', duration: 61, view_count: 10, upload_date: '20240101', channel_title: 'C' };

afterEach(() => vi.restoreAllMocks());

describe('keyboard-operable cards', () => {
  it('VideoCard exposes a real link to the video in its title', async () => {
    const w = await mountSuspended(VideoCard, { props: { video } });
    const link = w.find('a.video-title-link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('/watch/vid1');
    expect(link.text()).toBe('A & B');
  });

  it('VideoCard keeps the link (and highlight) for search results and honours `to`', async () => {
    const w = await mountSuspended(VideoCard, { props: { video, searchQuery: 'b', to: '/watch/vid1?playlistId=p1' } });
    const link = w.find('a.video-title-link');
    expect(link.attributes('href')).toBe('/watch/vid1?playlistId=p1');
    expect(link.html()).toContain('<mark>B</mark>');
  });

  it('VideoCard renders no link when not clickable', async () => {
    const w = await mountSuspended(VideoCard, { props: { video, clickable: false } });
    expect(w.find('a.video-title-link').exists()).toBe(false);
  });

  it('MusicTrackCard plays from its title button (keyboard) and from a click on the card', async () => {
    const track = { id: 't1', title: 'Song', local_file_path: '/a.mp3' };
    const w = await mountSuspended(MusicTrackCard, { props: { track } });
    // No button role on the card: it holds a link and buttons of its own.
    expect(w.find('[role="button"]').exists()).toBe(false);
    const play = w.find('[data-testid="play-t1"]');
    expect(play.element.tagName).toBe('BUTTON');
    await play.trigger('click');
    await w.find('.media-card').trigger('click');
    expect(w.emitted('play')).toHaveLength(2);
  });

  it('MusicTrackList rows play from a real button (keyboard) and from a click on the row', async () => {
    const tracks = [{ id: 't1', title: 'Song', local_file_path: '/a.mp3' }];
    const w = await mountSuspended(MusicTrackList, { props: { tracks } });
    const row = w.find('li.mtl-row');
    // No button role on the row: it holds other buttons (like, add, more).
    expect(row.attributes('role')).toBeUndefined();
    const play = w.find('[data-testid="play-track-t1"]');
    expect(play.element.tagName).toBe('BUTTON');
    expect(play.text()).toContain('Song');
    await play.trigger('click');
    await row.trigger('click');
    expect(w.emitted('play')).toHaveLength(2);
  });
});
