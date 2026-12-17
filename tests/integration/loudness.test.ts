import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import videoRoute from '../../server/api/videos/[id]/loudness.get';
import trackRoute from '../../server/api/music/tracks/[id]/loudness.get';
import { combineLoudness, getLoudness, isLoudnessWanted, loudnessDeps, measureFile, measureMissing, runMeter } from '../../server/utils/loudness';
import { getMusicDownloadsDir } from '../../server/utils/musicDownloader';
import { saveAdminDefaults, saveUserOverrides } from '../../server/utils/displayPrefsStore';
import { buildVideoPaths, entityFolderName } from '../../server/utils/videoPaths';
import { assertInTmp, createTestDb, insertChannel, insertUser, insertVideo, mockEvent } from '../helpers/testDb';

let root: string;
let db: Database.Database;
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const row = (kind: string, id: string) => db.prepare('SELECT lufs FROM media_loudness WHERE kind = ? AND media_id = ?').get(kind, id) as { lufs: number | null } | undefined;

function addVideo(id: string, onDisk = true) {
  const p = buildVideoPaths({ baseDir: path.join(root, 'v'), channelFolder: 'Chan', title: 'T', id });
  insertVideo(db, { id, channelId: 'c', title: 'T', localVideoPath: p.videoUrlFor('mp4') } as any);
  db.prepare("UPDATE videos SET download_status = 'completed', duration = 60 WHERE id = ?").run(id);
  if (onDisk) {
    fs.mkdirSync(p.dir, { recursive: true });
    fs.writeFileSync(path.join(p.dir, `${p.baseName}.mp4`), 'x');
  }
}
function addTrack(id: string, visibility = 'public') {
  db.prepare('INSERT OR IGNORE INTO music_artists (id, channel_id, name, visibility, created_at) VALUES (?, ?, ?, ?, 1)').run(`a-${visibility}`, `ch-${visibility}`, 'Band', visibility);
  db.prepare("INSERT INTO music_tracks (id, title, artist_id, duration, download_status, local_file_path, created_at) VALUES (?, 'S', ?, 100, 'completed', ?, 1)")
    .run(id, `a-${visibility}`, `/downloads-music/x/${id}.mp3`);
  const dir = path.join(getMusicDownloadsDir(), entityFolderName('Band', `a-${visibility}`));
  assertInTmp(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.mp3`), 'x');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-loud-'));
  assertInTmp(root);
  fs.mkdirSync(path.join(root, 'v'));
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('default_downloads_dir', path.join(root, 'v'));
  insertChannel(db, { id: 'c', title: 'Chan' });
});
afterEach(() => {
  loudnessDeps.meter = runMeter;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('measuring', () => {
  it('takes parts together by energy, and leaves silence and quiet parts out', () => {
    expect(combineLoudness([-14, -14, -14])).toBeCloseTo(-14);
    expect(combineLoudness([-14, -70, -14, -40])).toBeCloseTo(-14);
    expect(combineLoudness([-10, -20])).toBeGreaterThan(-13);
    expect(combineLoudness([-70])).toBeNull();
    expect(combineLoudness([])).toBeNull();
  });

  it('reads a short file whole and five minutes of a long one', async () => {
    const meter = vi.fn(async () => -14);
    loudnessDeps.meter = meter;
    await measureFile('/f', 600);
    expect(meter.mock.calls).toEqual([['/f', undefined, undefined]]);
    meter.mockClear();
    await measureFile('/f', 3600);
    expect(meter.mock.calls.map((c: any[]) => [c[1], c[2]])).toEqual([[330, 60], [1050, 60], [1770, 60], [2490, 60], [3210, 60]]);
  });

  it('measures the library once, and tries again what it could not reach', async () => {
    addVideo('video000001');
    addVideo('video000002', false);
    addTrack('track000001');
    const asked: string[] = [];
    loudnessDeps.meter = async (file) => { asked.push(path.basename(file)); return file.endsWith('.mp3') ? -8 : 'refused'; };
    expect(await measureMissing()).toBe(2);
    expect(row('video', 'video000001')).toEqual({ lufs: null });
    expect(row('video', 'video000002')).toBeUndefined();
    expect(row('music', 'track000001')).toEqual({ lufs: -8 });
    expect(await measureMissing()).toBe(0);
    expect(asked).toHaveLength(2);

    // No answer (no ffmpeg): nothing is recorded. A deleted item is forgotten.
    addTrack('track000002');
    db.prepare("DELETE FROM music_tracks WHERE id = 'track000001'").run();
    loudnessDeps.meter = async () => null;
    expect(await measureMissing()).toBe(0);
    expect(row('music', 'track000002')).toBeUndefined();
    expect(row('music', 'track000001')).toBeUndefined();
  });

  it('measures nothing when it is off for everyone', async () => {
    insertUser(db, { id: 'u', role: 'user' });
    saveAdminDefaults(db, { set: { evenVolume: false }, remove: [] });
    expect(isLoudnessWanted(db)).toBe(false);
    saveUserOverrides(db, 'u', { set: { evenVolume: true }, remove: [] });
    expect(isLoudnessWanted(db)).toBe(true);
  });

  it.runIf(hasFfmpeg)('tells a loud file from a quiet one with the real ffmpeg', async () => {
    const make = (name: string, filter: string, seconds: number) => {
      const file = path.join(root, name);
      expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `${filter}`, '-t', String(seconds), file]).status).toBe(0);
      return file;
    };
    const loud = make('loud.wav', 'sine=frequency=1000,volume=12dB', 5);
    const quiet = make('quiet.wav', 'sine=frequency=1000,volume=-12dB', 5);
    const a = (await measureFile(loud, 5))!;
    const b = (await measureFile(quiet, 5))!;
    expect(a - b).toBeCloseTo(24, 0);
    expect(await measureFile(make('none.wav', 'anullsrc', 3), 3)).toBeNull();
    fs.writeFileSync(path.join(root, 'broken.mp4'), 'nope');
    expect(await measureFile(path.join(root, 'broken.mp4'), 3)).toBeNull();
    expect(await runMeter(loud, 1, 2)).toBeCloseTo(a, 0);
  });
});

describe('what a player is told', () => {
  it('lowers loud files only', () => {
    const add = db.prepare("INSERT INTO media_loudness VALUES ('video', ?, ?, 1)");
    add.run('loud', -9.5);
    add.run('quiet', -24);
    add.run('silent', null);
    expect(getLoudness(db, 'video', 'loud')).toEqual({ lufs: -9.5, gainDb: -6.5 });
    expect(getLoudness(db, 'video', 'quiet')).toEqual({ lufs: -24, gainDb: 0 });
    expect(getLoudness(db, 'video', 'silent')).toEqual({ lufs: null, gainDb: 0 });
    expect(getLoudness(db, 'music', 'loud')).toEqual({ lufs: null, gainDb: 0 });
  });

  it('answers 404 for what the caller may not see', async () => {
    addVideo('video000001');
    addTrack('track000001', 'private');
    const call = (route: any, id: string) => route(mockEvent(undefined, { params: { id } }));
    expect(await call(videoRoute, 'video000001')).toEqual({ lufs: null, gainDb: 0 });
    await expect(call(videoRoute, 'nope')).rejects.toMatchObject({ statusCode: 404 });
    await expect(call(trackRoute, 'track000001')).rejects.toMatchObject({ statusCode: 404 });
  });
});
