import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import MusicMiniPlayer from '../../app/components/MusicMiniPlayer.vue';
import VideoPlayer from '../../app/components/VideoPlayer.vue';
import { buildView } from '../../shared/displayPrefs';
import { useSleepTimer } from '../../app/composables/useSleepTimer';
import { useMusicPlayer } from '../../app/composables/useMusicPlayer';

let timer: ReturnType<typeof useSleepTimer>;
const wrappers: { unmount(): void }[] = [];
const track = (id: string) => ({ id, title: id, artist_name: 'Band', local_file_path: `/m/${id}.mp3` });
const playing = (el: HTMLMediaElement) => {
  let paused = false;
  Object.defineProperty(el, 'paused', { configurable: true, get: () => paused });
  el.pause = vi.fn(() => { paused = true; el.dispatchEvent(new Event('pause')); });
  return el;
};

async function music() {
  const w = await mountSuspended(MusicMiniPlayer, { attachTo: document.body });
  wrappers.push(w);
  useMusicPlayer().play(track('a'), [track('a'), track('b')]);
  await flushPromises();
  return { w, el: playing(w.find('video').element as HTMLMediaElement) };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('$fetch', vi.fn(async () => ({})));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  wrappers.push(await mountSuspended(defineComponent({ setup() { timer = useSleepTimer(); return () => h('i'); } })));
  timer.cancel();
});
afterEach(() => {
  timer.cancel();
  while (wrappers.length) wrappers.pop()!.unmount();
  useState('music_player_current_track').value = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sleep timer', () => {
  it('lowers the volume at the end, pauses, then gives the volume back', async () => {
    const { w, el } = await music();
    await w.find('[data-testid="sleep-timer"]').trigger('click');
    const options = w.findAll('[data-testid="sleep-timer-menu"] button');
    expect(options.map((o) => o.text())).toEqual(['End of this song', '15 minutes', '30 minutes', '45 minutes', '60 minutes', '90 minutes']);
    await options[1]!.trigger('click');
    expect(w.find('[data-testid="sleep-timer"]').attributes('aria-label')).toBe('Sleep timer: stops in 15 minutes');

    vi.advanceTimersByTime(14 * 60_000);
    expect(el.volume).toBe(1);
    vi.advanceTimersByTime(55_000);
    expect(el.volume).toBeCloseTo(0.5, 1);
    expect(el.pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_500);
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(timer.active.value).toBe(false);
    expect(el.volume).toBe(1);
  });

  it('stops at the end of the song once, then the queue goes on as usual', async () => {
    const { w, el } = await music();
    const player = useMusicPlayer();
    timer.startAtEnd();
    el.dispatchEvent(new Event('ended'));
    await flushPromises();
    expect(player.currentTrack.value?.id).toBe('a');
    expect(player.isPlaying.value).toBe(false);
    expect(timer.active.value).toBe(false);
    el.dispatchEvent(new Event('ended'));
    expect(player.currentTrack.value?.id).toBe('b');
    expect(w.exists()).toBe(true);
  });

  it('a new choice replaces the previous one, and it can be turned off', async () => {
    const { w, el } = await music();
    timer.start(15);
    timer.start(60);
    vi.advanceTimersByTime(16 * 60_000);
    expect(el.pause).not.toHaveBeenCalled();
    await w.find('[data-testid="sleep-timer"]').trigger('click');
    await w.find('[data-testid="sleep-timer-off"]').trigger('click');
    vi.advanceTimersByTime(60 * 60_000);
    expect(el.pause).not.toHaveBeenCalled();
  });

  it('the fade does not move the volume the viewer chose, and a Short stops looping for "end of this video"', async () => {
    const w = await mountSuspended(VideoPlayer, { props: { video: { id: 'v1', title: 'V', is_short: 1, local_video_path: '/d/v.mp4' }, subtitles: [] }, attachTo: document.body });
    wrappers.push(w);
    const el = playing(w.find('video').element as HTMLMediaElement);
    const slider = w.find('.volume-slider');
    await slider.setValue('0.8');
    expect(el.volume).toBeCloseTo(0.8);
    timer.start(15);
    vi.advanceTimersByTime(15 * 60_000 - 5_000);
    el.dispatchEvent(new Event('volumechange'));
    await flushPromises();
    expect(el.volume).toBeCloseTo(0.4, 1);
    expect((slider.element as HTMLInputElement).value).toBe('0.8');
    // Something else lowered the element: the slider follows.
    timer.cancel();
    el.volume = 0.3;
    el.dispatchEvent(new Event('volumechange'));
    await flushPromises();
    expect((slider.element as HTMLInputElement).value).toBe('0.3');

    expect((el as HTMLVideoElement).loop).toBe(true);
    timer.startAtEnd();
    await flushPromises();
    expect((el as HTMLVideoElement).loop).toBe(false);
  });

  it('plays a loud song lower, without moving the slider, unless the user turned it off', async () => {
    const fetch = vi.fn(async (url: string) => (url === '/api/music/tracks/a/loudness' ? { lufs: -10, gainDb: -6 } : { lufs: -20, gainDb: 0 }));
    vi.stubGlobal('$fetch', fetch);
    const { w, el } = await music();
    expect(el.volume).toBeCloseTo(0.5, 1);
    expect((w.find('.mini-player-volume').element as HTMLInputElement).value).toBe('1');
    useMusicPlayer().next();
    await flushPromises();
    expect(el.volume).toBe(1);

    useState<any>('display_prefs').value = buildView({}, { evenVolume: false });
    useMusicPlayer().prev();
    await flushPromises();
    expect(el.volume).toBe(1);
    useState<any>('display_prefs').value = buildView({}, null);
  });
});
