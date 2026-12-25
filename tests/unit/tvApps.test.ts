import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readTvApps, tvAppPath } from '../../server/utils/tvApps';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-tv-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('readTvApps', () => {
  it('lists the packages present, with their version', () => {
    fs.writeFileSync(path.join(dir, 'youkeep-samsung.wgt'), 'zip');
    fs.writeFileSync(path.join(dir, 'tv-apps.json'), JSON.stringify({ version: '1.2.0', builtAt: '2026-12-26T00:00:00Z' }));
    expect(readTvApps(dir)).toEqual({ version: '1.2.0', builtAt: '2026-12-26T00:00:00Z', apps: [{ platform: 'samsung', file: 'youkeep-samsung.wgt', size: 3 }] });
  });

  it('copes with nothing there, empty files and a broken description', () => {
    fs.writeFileSync(path.join(dir, 'youkeep-lg.ipk'), '');
    fs.writeFileSync(path.join(dir, 'tv-apps.json'), '{not json');
    expect(readTvApps(dir)).toEqual({ version: null, builtAt: null, apps: [] });
    expect(readTvApps(path.join(dir, 'missing'))).toEqual({ version: null, builtAt: null, apps: [] });
  });
});

describe('tvAppPath', () => {
  it('only gives the two packages', () => {
    expect(tvAppPath('youkeep-lg.ipk', dir)).toBe(path.join(dir, 'youkeep-lg.ipk'));
    for (const bad of ['tv-apps.json', '../youkeep.db', 'youkeep-lg.ipk/..', '']) expect(tvAppPath(bad, dir)).toBeNull();
  });
});
