interface CoverTrack { local_thumbnail_path?: string | null; album_cover_url?: string | null; artist_id?: string | null }

/**
 * The covers that stand for a list of tracks: up to four different ones, one
 * per artist first, so that a mix shows its variety.
 */
export function trackCovers(tracks: CoverTrack[]): string[] {
  const seen = new Set<string>();
  const artists = new Set<string>();
  const first: string[] = [];
  const rest: string[] = [];
  for (const track of tracks) {
    const cover = track.local_thumbnail_path || track.album_cover_url;
    if (!cover || seen.has(cover)) continue;
    seen.add(cover);
    const artist = track.artist_id ?? '';
    (artists.has(artist) ? rest : first).push(cover);
    artists.add(artist);
    if (first.length === 4) break;
  }
  return [...first, ...rest].slice(0, 4);
}
