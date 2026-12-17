import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import ChildTimeGuard from '../../app/components/ChildTimeGuard.vue';
import { useToast } from '../../app/composables/useToast';

let left: number | null;
let posts: number[];
let audio: HTMLAudioElement;
let paused: boolean;
let w: any;
const answer = () => ({ screenTime: { allowed: left !== 0, reason: left === 0 ? 'daily' : null, remainingSeconds: left, usedSeconds: 0, from: null } });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  left = 1000;
  posts = [];
  paused = false;
  useToast().toasts.value = [];
  vi.stubGlobal('$fetch', vi.fn(async (_url: string, o?: any) => {
    if (o?.method === 'POST') { posts.push(o.body.seconds); left = Math.max(0, left! - o.body.seconds); }
    return answer();
  }));
  audio = document.createElement('audio');
  Object.defineProperty(audio, 'paused', { get: () => paused });
  audio.pause = vi.fn(() => { paused = true; });
  document.body.append(audio);
  w = await mountSuspended(ChildTimeGuard);
  await flushPromises();
});
afterEach(() => { w.unmount(); audio.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const pass = async (seconds: number) => { for (let i = 0; i < seconds; i++) { vi.advanceTimersByTime(1000); await flushPromises(); } };

describe('child screen time in the app', () => {
  it('reports only what plays', async () => {
    await pass(31);
    expect(posts).toEqual([15, 15]);
    paused = true;
    await pass(120);
    expect(posts.reduce((a, b) => a + b, 0)).toBe(30);
  });

  it('warns at five minutes, then stops everything and covers the page', async () => {
    left = 320;
    await pass(50);
    expect(useToast().toasts.value.map((t) => t.message)).toEqual(['5 minutes left.']);
    expect(w.find('[data-testid="child-over"]').exists()).toBe(false);
    await pass(300);
    expect(audio.pause).toHaveBeenCalled();
    expect(w.find('[data-testid="child-over"]').text()).toContain('screen time for today');
    // Something started from the lock screen is stopped again.
    paused = false;
    audio.dispatchEvent(new Event('play'));
    expect(paused).toBe(true);
    // The parent gave more time: the page comes back by itself.
    left = 600;
    await pass(65);
    expect(w.find('[data-testid="child-over"]').exists()).toBe(false);
  });
});
