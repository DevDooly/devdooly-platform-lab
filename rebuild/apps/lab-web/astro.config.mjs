import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import { pagesRecording } from './scripts/recording.mjs';

const pages = process.env.LAB_PAGES === '1' ? pagesRecording() : null;
const proxy = { '/api': 'http://127.0.0.1:8080' };
export default defineConfig({
  base: pages ? '/devdooly-platform-lab/rebuild/' : '/',
  integrations: [react(), ...(pages ? [pages.integration] : [])],
  devToolbar: { enabled: false },
  server: { host: '127.0.0.1', port: 4321 },
  vite: {
    define: { __LAB_CAPTURED_AT__: JSON.stringify(pages?.capturedAt ?? null) },
    ...(pages ? {} : { server: { proxy }, preview: { proxy } }),
  },
});
