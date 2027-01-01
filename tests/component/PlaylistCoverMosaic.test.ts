import { describe, it, expect } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import PlaylistCoverMosaic from '../../app/components/PlaylistCoverMosaic.vue';
import { trackCovers } from '../../shared/trackCovers';

const covers = ['a', 'b', 'c', 'd'].map((n) => `/downloads-music/${n}.jpg`);

describe('PlaylistCoverMosaic', () => {
  it('shows four covers, resized by the server', async () => {
    const w = await mountSuspended(PlaylistCoverMosaic, { props: { urls: covers } });
    expect(w.findAll('img').map((i) => i.attributes('src'))).toEqual(covers.map((c) => `${c}?w=320`));
  });

  it('never leaves a broken picture: one cover missing, then all of them', async () => {
    const w = await mountSuspended(PlaylistCoverMosaic, { props: { urls: covers } });
    await w.findAll('img')[0]!.trigger('error');
    expect(w.findAll('img').map((i) => i.attributes('src'))).toEqual([`${covers[1]}?w=640`]);
    for (let i = 0; i < 3; i++) await w.find('img').trigger('error');
    expect(w.find('img').exists()).toBe(false);
    expect(w.find('svg').exists()).toBe(true);
  });
});

describe('trackCovers', () => {
  it('takes different covers, one per artist first, at most four', () => {
    const track = (artist_id: string, n: number | null) => ({ artist_id, local_thumbnail_path: n === null ? null : `/${n}.jpg`, album_cover_url: null });
    expect(trackCovers([track('x', 1), track('x', 1), track('x', 2), track('y', 3), track('z', null)])).toEqual(['/1.jpg', '/3.jpg', '/2.jpg']);
    expect(trackCovers([1, 2, 3, 4, 5].map((n) => track('x', n)))).toHaveLength(4);
  });
});
