/**
 * The controls the system shows for what is playing: lock screen, headphones,
 * media keys, notification area (Media Session API). The page has one session
 * for three players (video, music, podcasts), so the last one that started
 * owns it: its controls replace all of the previous one's, and a player that
 * closes only clears the session when it still owns it.
 */

export type MediaSessionOwner = 'video' | 'music' | 'podcast';
export type MediaActions = Partial<Record<MediaSessionAction, (details: MediaSessionActionDetails) => void>>;

export interface MediaSessionInfo {
  title: string;
  artist?: string;
  album?: string;
  /** Address of the cover; left out when there is none. */
  artwork?: string | null;
}

const ACTIONS: MediaSessionAction[] = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto', 'stop'];

let owner: MediaSessionOwner | null = null;

function session(): MediaSession | null {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator && typeof MediaMetadata !== 'undefined' ? navigator.mediaSession : null;
}

function setActions(media: MediaSession, actions: MediaActions): void {
  for (const action of ACTIONS) {
    // A browser refuses the actions it does not know (throws).
    try { media.setActionHandler(action, actions[action] ?? null); } catch {}
  }
}

/** True when no player owns the session. */
export function isMediaSessionFree(): boolean {
  return owner === null;
}

/** `who` is what plays now. Called again when its title changes. */
export function claimMediaSession(who: MediaSessionOwner, info: MediaSessionInfo, actions: MediaActions): void {
  const media = session();
  if (!media) return;
  owner = who;
  media.metadata = new MediaMetadata({
    title: info.title,
    artist: info.artist ?? '',
    album: info.album ?? '',
    artwork: info.artwork ? [{ src: info.artwork, sizes: '512x512' }] : [],
  });
  setActions(media, actions);
}

/** Playing or paused, and where: the system moves the progress bar by itself in between. */
export function updateMediaSession(who: MediaSessionOwner, state: { playing: boolean; position: number; duration: number; rate?: number }): void {
  const media = session();
  if (!media || owner !== who) return;
  media.playbackState = state.playing ? 'playing' : 'paused';
  if (!media.setPositionState) return;
  const { position, duration } = state;
  try {
    if (Number.isFinite(duration) && duration > 0) {
      media.setPositionState({ duration, position: Math.min(duration, Math.max(0, position || 0)), playbackRate: state.rate || 1 });
    } else {
      media.setPositionState();
    }
  } catch {}
}

/** `who` has nothing to play any more. */
export function releaseMediaSession(who: MediaSessionOwner): void {
  const media = session();
  if (!media || owner !== who) return;
  owner = null;
  media.metadata = null;
  media.playbackState = 'none';
  setActions(media, {});
  try { media.setPositionState?.(); } catch {}
}
