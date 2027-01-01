// https://nuxt.com/docs/api/configuration/nuxt-config

// Changes on every build (or set YOUKEEP_BUILD_ID): the service worker is
// registered as /sw.js?v=<buildId>, so each build installs a fresh worker with
// its own cache and drops the previous build's files.
const buildId = process.env.YOUKEEP_BUILD_ID || Date.now().toString(36);

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  modules: ['@nuxtjs/i18n'],
  devtools: { enabled: true },
  i18n: {
    strategy: 'no_prefix',
    defaultLocale: 'en',
    locales: [
      { code: 'en', language: 'en-US', name: 'English', file: 'en.json' },
      { code: 'fr', language: 'fr-FR', name: 'Français', file: 'fr.json' },
      { code: 'es', language: 'es-ES', name: 'Español', file: 'es.json' },
      { code: 'de', language: 'de-DE', name: 'Deutsch', file: 'de.json' },
      { code: 'pt', language: 'pt-BR', name: 'Português', file: 'pt.json' },
      { code: 'it', language: 'it-IT', name: 'Italiano', file: 'it.json' },
      { code: 'zh', language: 'zh-CN', name: '中文', file: 'zh.json' },
      { code: 'ja', language: 'ja-JP', name: '日本語', file: 'ja.json' },
      { code: 'ru', language: 'ru-RU', name: 'Русский', file: 'ru.json' }
    ],
    langDir: 'locales',
    vueI18n: 'i18n.config.ts',
    detectBrowserLanguage: { useCookie: true, cookieKey: 'yk_ui_lang', fallbackLocale: 'en', redirectOn: 'root' },
    compilation: { strictMessage: false }
  },
  css: ['@fontsource-variable/inter', '@fontsource-variable/geist', '~/assets/css/main.css'],
  hooks: {
    // Nitro types the answer of every internal route (231 of them) for
    // $fetch/useFetch. With that many, TypeScript gives up on calls like
    // `$fetch('/api/videos')` (TS2589, "type instantiation is excessively
    // deep"), and at different places from one run to the next. The site
    // gives its own types to what it fetches, so the route table is left out.
    'nitro:init'(nitro) {
      nitro.hooks.hook('types:extend', (types) => {
        types.routes = {};
      });
    },
  },
  runtimeConfig: {
    public: {
      buildId
    }
  },
  nitro: {
    externals: {
      external: ['better-sqlite3']
    }
  },
  app: {
    head: {
      title: 'YouKeep',
      meta: [
        { name: 'theme-color', content: '#0B0B0D' },
        // A private, self-hosted app: keep every page out of search engines.
        { name: 'robots', content: 'noindex, nofollow' },
        // The standard name (the apple- one alone is deprecated); iOS still
        // reads apple-mobile-web-app-status-bar-style below.
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' }
      ],
      link: [
        // Raise the number when the logo changes: browsers keep an icon for as long as its address is the same.
        { rel: 'manifest', href: '/manifest.webmanifest?v=3' },
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico?v=3' },
        { rel: 'icon', type: 'image/svg+xml', href: '/icon.svg?v=3' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png?v=3' }
      ]
    }
  }
})


