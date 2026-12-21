import { useAuth } from './useAuth';
import { useToast } from './useToast';

interface WatchLaterState {
  owner: string | null;
  loaded: boolean;
  ids: Record<string, true>;
}

let loading: Promise<void> | null = null;

// The signed-in user's "Watch later" ids, loaded once and kept for the
// session (dropped when the user changes). Toggling is optimistic: the menu
// changes at once and goes back, with a toast, if the server refuses.
export function useWatchLater() {
  const { user } = useAuth();
  const toast = useToast();
  const { t } = useI18n();
  const state = useState<WatchLaterState>('watch_later', () => ({ owner: null, loaded: false, ids: {} }));

  function current(): WatchLaterState {
    const owner = user.value?.id ?? null;
    if (state.value.owner !== owner) state.value = { owner, loaded: false, ids: {} };
    return state.value;
  }

  async function ensureLoaded() {
    const s = current();
    if (s.loaded || !s.owner) return;
    loading ??= $fetch<{ ids: string[] }>('/api/playlists/watch-later/ids')
      .then((res) => {
        const now = current();
        if (now.owner !== s.owner) return;
        now.ids = Object.fromEntries((res?.ids ?? []).map((id) => [id, true as const]));
        now.loaded = true;
      })
      .catch(() => { /* the menu just offers "Watch later" */ })
      .finally(() => { loading = null; });
    await loading;
  }

  function has(videoId: string): boolean {
    return current().ids[videoId] === true;
  }

  async function toggle(videoId: string) {
    const s = current();
    const wasIn = has(videoId);
    if (wasIn) delete s.ids[videoId];
    else s.ids[videoId] = true;
    try {
      if (wasIn) await $fetch(`/api/playlists/watch-later/${encodeURIComponent(videoId)}`, { method: 'DELETE' });
      else await $fetch('/api/playlists/watch-later', { method: 'POST', body: { videoId } });
      toast.success(t(wasIn ? 'watchLater.removed' : 'watchLater.added'));
    } catch {
      if (wasIn) s.ids[videoId] = true;
      else delete s.ids[videoId];
      toast.error(t('watchLater.failed'));
    }
  }

  // Records a removal made elsewhere (the Watch later page).
  function forget(videoId: string) {
    delete current().ids[videoId];
  }

  return { ensureLoaded, has, toggle, forget };
}
