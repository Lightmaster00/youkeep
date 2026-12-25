import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import MusicMiniPlayer from '../../app/components/MusicMiniPlayer.vue';
import PodcastMiniPlayer from '../../app/components/PodcastMiniPlayer.vue';
import VideoPlayer from '../../app/components/VideoPlayer.vue';
import { claimMediaSession, isMediaSessionFree, releaseMediaSession, updateMediaSession } from '../../app/utils/mediaSession';

// What the browser holds for the lock screen.
let handlers: Record<string, any>;
let position: any;
let media: any;
const track = (id: string) => ({ id, title: `Song ${id}`, artist_name: 'Band', local_file_path: `/m/${id}.mp3`, local_thumbnail_path: `/downloads-music/a/${id}.jpg`, has_clip: 0 });
const wired = () => Object.keys(handlers).filter((k) => handlers[k]).sort();

beforeEach(() => {
  window.localStorage.clear();
  handlers = {};
  position = undefined;
  media = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: (name: string, fn: any) => {
      if (name === 'stop') throw new TypeError('not supported'); // as some browsers do
      handlers[name] = fn;
    },
    setPositionState: (state: any) => { position = state; },
  };
  Object.defineProperty(navigator, 'mediaSession', { value: media, configurable: true });
  vi.stubGlobal('MediaMetadata', class { constructor(init: any) { Object.assign(this, init); } });
  vi.stubGlobal('$fetch', vi.fn(async () => ({})));
  // Playing without a real media engine: the events a browser would fire.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) { this.dispatchEvent(new Event('play')); });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event('pause')); });
  useState<any>('auth_user').value = null;
  useState('music_player_is_playing').value = false;
  useState('podcast_player_is_playing').value = false;
  useState('music_player_current_track').value = track('t1');
  useState('music_player_queue').value = [track('t1'), track('t2')];
  useState('music_player_current_index').value = 0;
  useState('podcast_player_current_episode').value = null;
});
afterEach(() => {
  for (const who of ['music', 'podcast', 'video'] as const) releaseMediaSession(who);
  useState('music_player_current_track').value = null;
  useState('podcast_player_current_episode').value = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as any).mediaSession;
});

describe('music on the lock screen', () => {
  it('appears when it plays, not when it is only loaded, and its buttons work', async () => {
    const w = await mountSuspended(MusicMiniPlayer);
    await flushPromises();
    expect(media.metadata).toBeNull();

    await w.find('.mini-player-play-btn').trigger('click');
    await flushPromises();
    expect(media.metadata).toMatchObject({ title: 'Song t1', artist: 'Band', artwork: [{ src: '/downloads-music/a/t1.jpg?w=480' }] });
    expect(media.playbackState).toBe('playing');
    expect(wired()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack', 'seekto']);

    handlers.nexttrack();
    await flushPromises();
    expect(media.metadata.title).toBe('Song t2');

    const el = w.find('video').element as HTMLVideoElement;
    Object.defineProperty(el, 'duration', { value: 200, configurable: true });
    el.dispatchEvent(new Event('loadedmetadata'));
    handlers.seekto({ seekTime: 50 });
    el.dispatchEvent(new Event('seeked'));
    expect(position).toEqual({ duration: 200, position: 50, playbackRate: 1 });

    handlers.pause();
    await flushPromises();
    expect(media.playbackState).toBe('paused');
    expect(media.metadata.title).toBe('Song t2'); // still there, to resume
    handlers.play();
    await flushPromises();
    expect(media.playbackState).toBe('playing');
    w.unmount();
    expect(media.metadata).toBeNull();
    expect(wired()).toEqual([]);
  });
});

describe('podcasts on the lock screen', () => {
  it('get the 15 s and 30 s jumps instead of next and previous, and the speed', async () => {
    useState('podcast_player_current_episode').value = { id: 'e1', title: 'Episode', show_title: 'Show', show_cover_url: 'https://x/c.jpg', duration: 600, local_file_path: '/p/e1.mp3' };
    useState('active_mini_player_type').value = 'podcast';
    const w = await mountSuspended(PodcastMiniPlayer);
    await flushPromises();
    await w.find('.podcast-mini-player-play-btn').trigger('click');
    await flushPromises();
    expect(media.metadata).toMatchObject({ title: 'Episode', artist: 'Show', artwork: [{ src: `/api/artwork?u=${encodeURIComponent('https://x/c.jpg')}` }] });
    expect(wired()).toEqual(['pause', 'play', 'seekbackward', 'seekforward', 'seekto']);
    handlers.seekforward();
    const el = w.find('audio').element as HTMLAudioElement;
    expect(el.currentTime).toBe(30);
    handlers.seekbackward();
    expect(el.currentTime).toBe(15);
    await w.find('.podcast-mini-player-rate').setValue('1.5');
    await flushPromises();
    expect(position).toMatchObject({ duration: 600, playbackRate: 1.5 });
    w.unmount();
  });
});

describe('several players', () => {
  it('a video takes over, and music that still plays comes back when the video closes', async () => {
    const music = await mountSuspended(MusicMiniPlayer);
    await flushPromises();
    await music.find('.mini-player-play-btn').trigger('click');
    await flushPromises();
    const video = await mountSuspended(VideoPlayer, { props: { video: { id: 'v1', title: 'Clip', channel_title: 'Chan', local_video_path: '/downloads/a.mp4' } } as any });
    expect(media.metadata.title).toBe('Song t1'); // the video is open, not playing

    video.find('video').element.dispatchEvent(new Event('play'));
    expect(media.metadata).toMatchObject({ title: 'Clip', artist: 'Chan' });
    expect(wired()).toEqual(['pause', 'play', 'seekbackward', 'seekforward', 'seekto']);
    const musicEl = music.find('video').element;
    musicEl.dispatchEvent(new Event('timeupdate'));
    expect(media.metadata.title).toBe('Clip');

    video.unmount();
    expect(media.metadata).toBeNull();
    musicEl.dispatchEvent(new Event('timeupdate'));
    expect(media.metadata.title).toBe('Song t1');
    expect(wired()).toContain('nexttrack');
    music.unmount();
  });

  it('only the owner changes the session', () => {
    claimMediaSession('music', { title: 'M' }, {});
    updateMediaSession('podcast', { playing: true, position: 1, duration: 2 });
    releaseMediaSession('podcast');
    expect(media.metadata.title).toBe('M');
    expect(media.playbackState).toBe('none');
    expect(isMediaSessionFree()).toBe(false);
  });

  it('an unknown length or an out-of-range position never throws', () => {
    claimMediaSession('music', { title: 'M' }, {});
    updateMediaSession('music', { playing: true, position: 5, duration: NaN });
    expect(position).toBeUndefined();
    updateMediaSession('music', { playing: true, position: 12, duration: 10 });
    expect(position).toEqual({ duration: 10, position: 10, playbackRate: 1 });
  });

  it('does nothing in a browser without it', () => {
    delete (navigator as any).mediaSession;
    expect(() => claimMediaSession('music', { title: 'M' }, {})).not.toThrow();
  });
});
