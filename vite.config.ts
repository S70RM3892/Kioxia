import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages: https://s70rm3892.github.io/Kioxia/
const BASE = '/Kioxia/';

export default defineConfig({
  base: BASE,
  // 組み込み単語データのチャンク（遅延読み込み・初回投入時だけ使う）は大きいので警告の閾値を上げる
  build: { chunkSizeWarningLimit: 6000 },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: '単語道場',
        short_name: '単語道場',
        description: '京大英語に向けた英単語学習（多義語・和訳・英作文対応）',
        lang: 'ja',
        id: BASE,
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#121417',
        theme_color: '#121417',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,json,woff2}'],
        navigateFallback: `${BASE}index.html`,
        // 組み込みの単語データ（約 4,200 語・補助データ・例文つき）は 1 つの大きなチャンク。オフラインで初回投入できるよう必ず precache する
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
      },
    }),
  ],
});
