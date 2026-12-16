import { describe, it, expect } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import VideoPlayer from '../../app/components/VideoPlayer.vue';

const mountWith = (local_video_path: string) => mountSuspended(VideoPlayer, {
  props: { video: { id: 'v1', title: 'T', local_video_path, local_thumbnail_path: '/downloads/c/v1.webp' }, subtitles: [] },
});

describe('an audio-only video', () => {
  it('keeps its thumbnail on screen; a real video does not', async () => {
    const cover = (await mountWith('/downloads/c/v1.m4a')).find('[data-testid="audio-only-cover"]');
    expect(cover.attributes('src')).toBe('/downloads/c/v1.webp');
    expect((await mountWith('/downloads/c/v1.mp4')).find('[data-testid="audio-only-cover"]').exists()).toBe(false);
  });
});
