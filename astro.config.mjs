// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  // Production domain; update when the domain is connected in Vercel.
  site: 'https://kordon.live',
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
