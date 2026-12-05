import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  optimizeDeps: { include: ['idb', 'zod'] },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['softly-forward.svg'],
      manifest: {
        name: 'Softly Forward',
        short_name: 'Softly Forward',
        description: 'A local-first personal productivity app.',
        theme_color: '#f6f5f0',
        background_color: '#f6f5f0',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: '/softly-forward.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,ico,png,woff2,wav,ogg}'],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
