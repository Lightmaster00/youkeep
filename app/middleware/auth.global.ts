import { moduleForPagePath } from '~/utils/moduleRouting';
import { shouldApplyLanding } from '~/utils/displayPrefs';
import { safeRedirectPath } from '~/utils/safeRedirect';
import { isPublicRoute } from '~/utils/sessionExpiry';
import { applyUserLanguage } from '~/plugins/uiLanguage';

export default defineNuxtRouteMiddleware(async (to, from) => {
  const auth = useAuth();
  const modules = useModules();

  // If running on server, or if user check hasn't run yet, fetch current session
  if (import.meta.server || auth.loading.value) {
    await auth.fetchUser();
  }

  // The plugin's watcher cannot do this on the server (watchers are inert
  // during SSR and the plugin runs before the session is known): apply the
  // saved language here so the first HTML is already in it.
  await applyUserLanguage(useNuxtApp());

  // No page matches this path: let it through so app/error.vue renders the
  // 404 (a guest must not be sent to the login page for a typo).
  if (to.matched.length === 0) return;

  const { ensureLoaded, isEnabled, firstEnabledHome, loginRequired } = modules;
  await ensureLoaded();

  // If not logged in and trying to reach a protected page (every page but the
  // login one when visitors must sign in; a share link keeps working)
  const open = isPublicRoute(to.path, to.query) && (!loginRequired.value || to.path === '/login' || !!to.query.token);
  if (!auth.isLoggedIn.value && !open) {
    // Come back here after signing in.
    const back = safeRedirectPath(to.fullPath);
    return navigateTo(back && back !== '/' ? { path: '/login', query: { redirect: back } } : '/login');
  }

  // If already logged in and trying to access the login page
  if (auth.isLoggedIn.value && to.path === '/login') {
    return navigateTo(safeRedirectPath(to.query.redirect) || '/');
  }

  // An admin forces two-factor: an account without it goes to its setup page,
  // the same pattern as the temporary password (the account page is reachable).
  if (auth.user.value?.totpSetupRequired && to.path !== '/account') {
    return navigateTo('/account');
  }

  // Protect admin dashboard pages from standard users
  if (to.path.startsWith('/admin') && !auth.isAdmin.value) {
    return navigateTo('/');
  }

  // A disabled module is invisible to non-admins: send them to the first
  // enabled module's home. Cross-module pages (/search, /account, ...) belong
  // to no module and are never redirected.
  const owner = moduleForPagePath(to.path);
  if (owner && !auth.isAdmin.value && !isEnabled(owner)) {
    return navigateTo(firstEnabledHome.value);
  }

  // Load the display preferences for the current user (also on the server, so
  // the density attribute is part of the first HTML response).
  await useDisplayPrefs().ensureLoaded();

  // Landing space: when entering the app at '/', start on the user's chosen
  // space, once per browser tab session. Client only (sessionStorage); it runs
  // after every redirect above, so those still win.
  if (import.meta.client && shouldApplyLanding(to.path, to.query)) {
    const target = await useLanding().consumeLandingTarget();
    if (target) return navigateTo(target);
  }
});
