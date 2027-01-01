// npx vite build --config trial/vite.config.js   -> phone/trial/gate/
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import languages from '../i18n/plugin.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  root: here('..'),
  base: '/gate/',
  publicDir: false,
  plugins: [languages(), react(), tailwindcss()],
  build: { outDir: here('../../phone/trial/gate'), emptyOutDir: true, rollupOptions: { input: here('./index.html') } },
});
