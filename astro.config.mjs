// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import { SITE_URL } from './src/lib/site.ts';

// https://astro.build/config
export default defineConfig({
  // Production origin: src/lib/site.ts (PUBLIC_SITE_URL overrides it per environment).
  site: SITE_URL,
  output: 'static',
  // Must match vercel.json: "trailingSlash": false, "cleanUrls": true
  trailingSlash: 'never',
  build: {
    format: 'file',
  },
  vite: {
    plugins: [tailwindcss()],
    build: {
      // Never inline scripts into the HTML: the Content-Security-Policy in vercel.json allows only
      // script files ('self'), with no 'unsafe-inline'. Keep 0 unless the CSP changes too.
      assetsInlineLimit: 0,
    },
  },
});
