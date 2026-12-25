import fs from 'fs';
import path from 'path';

/**
 * The free Samsung and LG TV apps the Docker image carries (see the
 * Dockerfile and docs/TV_APPS.md), offered for download on the /tv page.
 * Outside the image, TV_APPS_DIR can point at a folder holding the same files.
 */
export const TV_APP_FILES = {
  samsung: 'youkeep-samsung.wgt',
  lg: 'youkeep-lg.ipk',
} as const;
export type TvPlatform = keyof typeof TV_APP_FILES;

export interface TvAppsInfo {
  version: string | null;
  builtAt: string | null;
  apps: { platform: TvPlatform; file: string; size: number }[];
}

export function tvAppsDir(): string {
  return process.env.TV_APPS_DIR || path.join(process.cwd(), 'tv-apps');
}

/** The packages present (and their version), for the /tv page. */
export function readTvApps(dir = tvAppsDir()): TvAppsInfo {
  let version: string | null = null;
  let builtAt: string | null = null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'tv-apps.json'), 'utf8'));
    if (typeof meta?.version === 'string' && meta.version.length <= 40) version = meta.version;
    if (typeof meta?.builtAt === 'string' && !Number.isNaN(Date.parse(meta.builtAt))) builtAt = meta.builtAt;
  } catch {
    // No description: the files may still be there.
  }
  const apps: TvAppsInfo['apps'] = [];
  for (const platform of Object.keys(TV_APP_FILES) as TvPlatform[]) {
    const file = TV_APP_FILES[platform];
    try {
      const stat = fs.statSync(path.join(dir, file));
      if (stat.isFile() && stat.size > 0) apps.push({ platform, file, size: stat.size });
    } catch {
      // Not in this image.
    }
  }
  return { version, builtAt, apps };
}

/** The path of a package by its file name; null for any other name. */
export function tvAppPath(name: string, dir = tvAppsDir()): string | null {
  const known = Object.values(TV_APP_FILES) as string[];
  if (!known.includes(name)) return null;
  return path.join(dir, name);
}
