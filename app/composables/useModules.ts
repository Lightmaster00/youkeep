import { computed } from 'vue';
import { spaces } from '~/spaces';
import type { ModuleId } from '~/utils/moduleRouting';

const ORDER: ModuleId[] = ['video', 'music', 'podcasts'];

export const useModules = () => {
  const modules = useState<Record<ModuleId, boolean>>('modules', () => ({ video: true, music: true, podcasts: true }));
  // The server lets nobody in without an account: no page is public.
  const loginRequired = useState<boolean>('login_required', () => false);
  // Administration is kept to the local network, and this admin is outside it.
  const adminClosed = useState<boolean>('admin_closed', () => false);
  // Forwards the cookies during SSR: what is on depends on who asks (child accounts).
  const requestFetch = useRequestFetch();
  const loaded = useState<boolean>('modules_loaded', () => false);

  const enabledModules = computed(() => ORDER.filter((id) => modules.value[id]));

  const isEnabled = (id: string): boolean => modules.value[id as ModuleId] !== false;

  const firstEnabledHome = computed(() => {
    const space = spaces.find((s) => modules.value[s.id as ModuleId] !== false);
    return space?.homeRoute ?? '/';
  });

  // On any failure everything is treated as enabled, so a transient error can
  // never lock an admin out; the server-side gate is the real enforcement.
  const refresh = async () => {
    try {
      const data = await requestFetch<Partial<Record<ModuleId | 'loginRequired' | 'adminClosed', boolean>>>('/api/settings/modules');
      loginRequired.value = data?.loginRequired === true;
      adminClosed.value = data?.adminClosed === true;
      modules.value = {
        video: data?.video !== false,
        music: data?.music !== false,
        podcasts: data?.podcasts !== false,
      };
    } catch {
      modules.value = { video: true, music: true, podcasts: true };
    } finally {
      loaded.value = true;
    }
  };

  const ensureLoaded = async () => {
    if (!loaded.value) await refresh();
  };

  return { modules, loginRequired, adminClosed, enabledModules, isEnabled, firstEnabledHome, refresh, ensureLoaded };
};
