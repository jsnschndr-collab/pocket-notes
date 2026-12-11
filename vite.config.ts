import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The app is served from https://<user>.github.io/pocket-notes/, so every path is under /pocket-notes/.
const BASE = '/pocket-notes/';

export default defineConfig({
  base: BASE,
  plugins: [
    VitePWA({
      // 'prompt': a new version waits until the app is next opened (or the user taps "Update"),
      // so an update never reloads the page while someone is typing.
      registerType: 'prompt',
      includeAssets: ['favicon.ico', 'logo.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        id: BASE,
        name: 'Pocket Notes',
        short_name: 'Pocket Notes',
        description: 'Simple notes that work offline and sync between your phone and computer.',
        lang: 'en-CA',
        theme_color: '#16A34A',
        background_color: '#F6FBF4',
        display: 'standalone',
        start_url: BASE,
        scope: BASE,
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: `${BASE}index.html`,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
