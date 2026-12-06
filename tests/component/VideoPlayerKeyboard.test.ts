// Keyboard shortcuts of VideoPlayer (number-key seeking, J/L skip, </> speed).
// Non-obvious mechanics this file depends on:
// - happy-dom never fires `loadedmetadata`, so the element's duration stays at
//   its default; each test defines `duration`/`currentTime`/`playbackRate` as
//   accessors over plain backing variables before triggering any key.
// - The component listens for keydown on `.video-player-container` (tabindex=0),
//   not on the <video> element, so triggers go there.
// - handleKeydown ignores events with ctrl/meta/alt and events originating from
//   inputs/textareas; both behaviours are asserted below.
import { describe, it, expect, beforeEach } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import VideoPlayer from '../../app/components/VideoPlayer.vue';

const video = { id: 'v1', title: 'T', local_video_path: '/downloads/v1.mp4', duration: 0 };

let duration = 0;
let time = 0;
let rate = 1;

beforeEach(() => {
  duration = 0;
  time = 0;
  rate = 1;
});

async function mountPlayer() {
  const w = await mountSuspended(VideoPlayer, { props: { video } });
  const el = w.find('video').element as HTMLVideoElement;
  Object.defineProperty(el, 'duration', { configurable: true, get: () => duration });
  Object.defineProperty(el, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (v: number) => { time = v; },
  });
  Object.defineProperty(el, 'playbackRate', {
    configurable: true,
    get: () => rate,
    set: (v: number) => { rate = v; },
  });
  const container = w.find('.video-player-container');
  return {
    w,
    press: async (key: string, init: Record<string, unknown> = {}) => {
      await container.trigger('keydown', { key, ...init });
    },
  };
}

describe('VideoPlayer keyboard shortcuts', () => {
  it('number keys seek to their percentage of the duration', async () => {
    duration = 100;
    const { press } = await mountPlayer();
    await press('5');
    expect(time).toBe(50);
    await press('0');
    expect(time).toBe(0);
    await press('9');
    expect(time).toBe(90);
  });

  it('number keys do nothing before the duration is known', async () => {
    duration = NaN; // metadata not loaded yet
    const { press } = await mountPlayer();
    await press('5');
    expect(time).toBe(0);
  });

  it('J and L skip backwards/forwards like the arrow keys, clamped at zero', async () => {
    duration = 100;
    const { press } = await mountPlayer();
    await press('l');
    expect(time).toBe(10);
    await press('j');
    expect(time).toBe(0);
    await press('j'); // clamped, never negative
    expect(time).toBe(0);
  });

  it('. and , step the playback speed through the preset list', async () => {
    duration = 100;
    const { press } = await mountPlayer();
    await press('.');
    expect(rate).toBe(1.25);
    await press('>');
    expect(rate).toBe(1.5);
    await press(',');
    expect(rate).toBe(1.25);
    await press('<');
    expect(rate).toBe(1);
  });

  it('speed stepping is clamped at both ends of the list', async () => {
    duration = 100;
    const { press } = await mountPlayer();
    for (let i = 0; i < 12; i++) await press('.');
    expect(rate).toBe(2); // stays at the top preset
    for (let i = 0; i < 12; i++) await press(',');
    expect(rate).toBe(0.25); // and at the bottom one
  });

  it('ignores keys combined with ctrl/meta/alt so browser shortcuts keep working', async () => {
    duration = 100;
    const { press } = await mountPlayer();
    await press('l', { ctrlKey: true });
    await press('5', { metaKey: true });
    await press('.', { altKey: true });
    expect(time).toBe(0);
    expect(rate).toBe(1);
  });

  it('ignores keys typed inside form fields', async () => {
    duration = 100;
    const { w } = await mountPlayer();
    // The container is the listener; an event originating from a real <input>
    // inside it bubbles up and must be ignored by handleKeydown.
    const input = document.createElement('input');
    w.find('.video-player-container').element.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }));
    await Promise.resolve();
    expect(time).toBe(0);
  });
});