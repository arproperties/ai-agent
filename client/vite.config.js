import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import openDist from './openDist.js';
import languages from './i18n/plugin.js';

export default defineConfig({
  plugins: [
    languages(), // first: the words of every screen are looked up in the reader's language
    react(),
    tailwindcss(),
    VitePWA({
      // The worker is written by hand in src/sw.js rather than generated: it has to
      // receive notifications while the app is closed, which a generated one cannot do.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'autoUpdate',
      includeAssets: ['icons/apple-touch-icon.png', 'icons/favicon.svg'],
      manifest: {
        name: 'Riley',
        short_name: 'Riley',
        description: 'Property management: leases, tenants, repairs and cleaning',
        theme_color: '#ffffff',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // The list of files the worker precaches. (The /api rule that used to live here is
      // now a line in src/sw.js, because a hand-written worker sets up its own routes.)
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['**/node_modules/**/*', '**/pdf.worker.min-*.js', '**/maplibre-gl*.js', '**/Where-*.js'], // over a megabyte each, and only for signing a lease and for the staff map
      },
      // So notifications can be tried on localhost during development, not only once live.
      devOptions: { enabled: true, type: 'module', suppressWarnings: true },
    }),
    openDist(), // last: lets the web server read what was built
  ],
  build: {
    rollupOptions: {
      output: {
        // The web server sends a .mjs file without saying it is a script, and a browser then refuses it: the signing
        // page could not show the lease. Named .js, it is sent as one.
        assetFileNames: (f) => (f.names?.[0]?.endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
  server: {
    // Drawings are drawn by server/drawingCore.js, shared with the server: let the dev server read it.
    fs: { allow: ['..'] },
    proxy: { '/api': { target: 'http://localhost:3001', changeOrigin: true } },
  },
});
