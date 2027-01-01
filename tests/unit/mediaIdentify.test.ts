import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guessKind, identifyDeps, identifyFile, readDate, readFileName, readTags } from '../../server/utils/mediaIdentify';
import { planFile, readProbe, type ProbedFile } from '../../server/utils/mediaProbe';

const probe = (over: Partial<ProbedFile> = {}): ProbedFile => ({ duration: 200, video: null, audio: { codec: 'mp3' }, coverIndex: null, subtitles: [], tags: {}, ...over });
const film = (over: Partial<ProbedFile> = {}) => probe({ video: { codec: 'h264', width: 1920, height: 1080 }, ...over });
const song = (over: object = {}) => ({
  kind: 'song', wrapperType: 'track', trackId: 7, trackName: 'Lose Yourself', artistName: 'Eminem', collectionId: 9, collectionName: '8 Mile', trackNumber: 1,
  trackTimeMillis: 201_000, releaseDate: '2002-10-29T08:00:00Z', primaryGenreName: 'Hip-Hop/Rap', artworkUrl100: 'https://a.test/100x100bb.jpg', ...over,
});

beforeEach(() => {
  vi.restoreAllMocks();
  for (const key of ['youtubeVideo', 'youtubeSearch', 'songs', 'episodes'] as const) vi.spyOn(identifyDeps, key as any).mockResolvedValue(key === 'youtubeVideo' ? null : []);
});

describe('readFileName', () => {
  it.each([
    ['03 - Artist - Song.mp3', { trackNumber: 3, parts: ['Artist', 'Song'] }],
    ['Artist - Album - 04 - Song.flac', { trackNumber: 4, parts: ['Artist', 'Album', 'Song'] }],
    ['Show - S02E07 - The one.mp3', { season: 2, episode: 7, parts: ['Show', 'The one'] }],
    ['A talk [dQw4w9WgXcQ].mkv', { youtubeId: 'dQw4w9WgXcQ', parts: ['A talk'] }],
    ['My_trip_2009.avi', { parts: ['My trip 2009'] }],
    ['The.Long.Film.1080p.BluRay.x264.mkv', { parts: ['The Long Film'] }],
    ['VID_20240612.mp4', { date: '2024-06-12', parts: [] }],
    ['Track 05.mp3', { parts: [] }],
    ['99999999.mp3', { date: '', parts: [] }],
  ])('%s', (name, expected) => {
    expect(readFileName(name)).toMatchObject(expected);
  });

  it('keeps a number that belongs to the artist or the title', () => {
    expect(readFileName('50 Cent - In Da Club.mp3').parts).toEqual(['50 Cent', 'In Da Club']);
    expect(readFileName('99 Luftballons.mp3').parts).toEqual(['99 Luftballons']);
    expect(readFileName('07 Hello.mp3')).toMatchObject({ trackNumber: 7, parts: ['Hello'] });
  });
});

describe('readTags', () => {
  it('reads dates as far as they are known', () => {
    expect(['2019', '2019-05-02', '20190502', '2019-05-02T10:00:00Z', '2019-13-40', 'soon', ''].map(readDate)).toEqual(['2019', '2019-05-02', '2019-05-02', '2019-05-02', '2019', '', '']);
  });

  it('ignores names that say nothing', () => {
    expect(readTags('music', { title: 'Track 3', artist: 'Unknown Artist' })).toMatchObject({ title: '', owner: '' });
    expect(readTags('music', { title: 'A', artist: 'X feat. Y', album_artist: 'Various Artists', track: '3/12', genre: 'Pop; Rock' })).toMatchObject({ owner: 'X', trackNumber: 3, genre: 'Pop' });
  });
});

it('guesses the kind, and says when only the length tells', () => {
  const kind = (p: ProbedFile, name = 'a.mp3') => guessKind(p, name, readFileName(name));
  expect(kind(film())).toEqual({ kind: 'video', sure: true });
  expect(kind(probe())).toEqual({ kind: 'music', sure: true });
  expect(kind(probe({ tags: { genre: 'Podcast' } }))).toEqual({ kind: 'podcast', sure: true });
  expect(kind(probe({ duration: 3600 }))).toEqual({ kind: 'podcast', sure: false });
});

describe('music', () => {
  it('trusts complete tags and only completes them online', async () => {
    vi.mocked(identifyDeps.songs).mockResolvedValue([song()]);
    const found = await identifyFile('x.mp3', probe({ tags: { title: 'Lose Yourself', artist: 'Eminem', genre: 'Rap' } }), null);
    expect(found).toMatchObject({ kind: 'music', doubt: null, source: 'tags', meta: { title: 'Lose Yourself', owner: 'Eminem', album: '8 Mile', genre: 'Rap', trackNumber: 1, date: '2002' }, extra: { collectionId: '9' } });
  });

  it('files a bare file name only when title, artist and length agree', async () => {
    vi.mocked(identifyDeps.songs).mockResolvedValue([song()]);
    expect(await identifyFile('eminem - lose yourself.mp3', probe(), null)).toMatchObject({ doubt: null, source: 'itunes', meta: { title: 'Lose Yourself', owner: 'Eminem' } });
    expect(await identifyFile('Lose Yourself - Eminem.mp3', probe(), null)).toMatchObject({ doubt: null, source: 'itunes', meta: { title: 'Lose Yourself', owner: 'Eminem' } });
    const other = await identifyFile('eminem - lose yourself.mp3', probe({ duration: 320 }), null);
    expect(other).toMatchObject({ doubt: 'guessed', source: null });
    expect(other.candidates).toHaveLength(1);
  });

  it('asks when nothing is known, and survives a catalogue that does not answer', async () => {
    expect(await identifyFile('Track 01.mp3', probe(), null)).toMatchObject({ meta: { title: '', owner: '' }, candidates: [] });
    vi.mocked(identifyDeps.songs).mockRejectedValue(new Error('down'));
    expect(await identifyFile('A - B.mp3', probe(), null)).toMatchObject({ doubt: 'guessed', meta: { title: 'B', owner: 'A' } });
  });
});

describe('videos', () => {
  const info = { id: 'dQw4w9WgXcQ', title: 'The talk', channel: 'Chan', channel_id: `UC${'a'.repeat(22)}`, upload_date: '20200102', view_count: 5, duration: 200, description: 'About' };

  it('recognises the video named by the file or its tags', async () => {
    vi.mocked(identifyDeps.youtubeVideo).mockResolvedValue(info);
    const expected = { doubt: null, source: 'youtube', meta: { title: 'The talk', owner: 'Chan', date: '2020-01-02', description: 'About' }, extra: { youtubeId: 'dQw4w9WgXcQ', channelId: info.channel_id } };
    expect(await identifyFile('whatever [dQw4w9WgXcQ].mp4', film(), null)).toMatchObject(expected);
    expect(await identifyFile('x.mp4', film({ tags: { comment: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }), null)).toMatchObject(expected);
  });

  it('accepts a search result of the same title and length only', async () => {
    vi.mocked(identifyDeps.youtubeSearch).mockResolvedValue([{ id: 'dQw4w9WgXcQ', title: 'The talk', channel: 'Chan', duration: 201 }]);
    vi.mocked(identifyDeps.youtubeVideo).mockResolvedValue(info);
    expect(await identifyFile('The talk.mp4', film(), null)).toMatchObject({ source: 'youtube', meta: { owner: 'Chan' } });
    const other = await identifyFile('The talk.mp4', film({ duration: 900 }), null);
    expect(other).toMatchObject({ source: null, meta: { title: 'The talk', owner: '' } });
    expect(other.candidates.map((c) => c.id)).toEqual(['dQw4w9WgXcQ']);
  });

  it('tells a Short by its shape and length', async () => {
    const upright = { codec: 'h264', width: 1080, height: 1920 };
    expect((await identifyFile('a b.mp4', film({ duration: 30, video: upright }), null)).meta.isShort).toBe(true);
    expect((await identifyFile('a b.mp4', film({ duration: 900, video: upright }), null)).meta.isShort).toBe(false);
  });
});

it('finds a podcast episode, adverts included in its length', async () => {
  vi.mocked(identifyDeps.episodes).mockResolvedValue([{ trackId: 1, trackName: 'The one', collectionName: 'The Show', trackTimeMillis: 1_850_000, releaseDate: '2021-03-04T05:00:00Z', description: 'D', artworkUrl600: 'https://a.test/c.jpg' }]);
  expect(await identifyFile('the show - S01E02 - the one.mp3', probe({ duration: 1800 }), null)).toMatchObject({
    kind: 'podcast', doubt: null, source: 'itunes', meta: { title: 'The one', owner: 'The Show', season: 1, episode: 2, date: '2021-03-04', description: 'D' },
  });
});

describe('planFile', () => {
  const video = (codec: string, audio: string | null, ext: string) => planFile('video', film({ video: { codec, width: 1, height: 1 }, audio: audio ? { codec: audio } : null }), ext);

  it('keeps what browsers play, repacks what they nearly play, converts the rest', () => {
    expect(video('h264', 'aac', 'mp4')).toEqual({ ext: 'mp4', args: null });
    expect(video('vp9', 'opus', 'webm')).toEqual({ ext: 'webm', args: null });
    expect(video('h264', 'aac', 'mkv').args).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'copy']));
    expect(video('h264', 'ac3', 'mkv').args).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'aac']));
    expect(video('mpeg4', 'mp3', 'avi').args).toEqual(expect.arrayContaining(['libx264', '-c:a', 'copy']));
  });

  it('never loses quality on lossless music', () => {
    const audio = (codec: string, ext: string) => planFile('music', probe({ audio: { codec } }), ext);
    expect(audio('flac', 'flac').args).toBeNull();
    expect(audio('mp3', 'mp3').args).toBeNull();
    expect(audio('alac', 'm4a')).toMatchObject({ ext: 'flac' });
    expect(audio('pcm_s16be', 'aiff')).toMatchObject({ ext: 'flac' });
    expect(audio('wmav2', 'wma')).toMatchObject({ ext: 'm4a' });
    expect(audio('aac', 'aac').args).toEqual(expect.arrayContaining(['copy']));
  });
});

it('reads ffprobe: the picture of a song is not a video, a phone video is turned', () => {
  const read = readProbe({ streams: [{ codec_type: 'audio', codec_name: 'mp3' }, { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }], format: { duration: '12.5', tags: { TITLE: 'A' } } });
  expect(read).toMatchObject({ video: null, coverIndex: 0, duration: 12.5, tags: { title: 'A' } });
  const phone = readProbe({ streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }, { codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'fre' } }], format: {} });
  expect(phone).toMatchObject({ video: { width: 1080, height: 1920 }, duration: null, subtitles: [{ index: 0, lang: 'fr' }] });
});
