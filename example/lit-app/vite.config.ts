// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  server: {
    port: 5174,
    host: true,
    sourcemapIgnoreList: false,
    proxy: {
      // Forward gateway endpoints to the local gateway process.
      // This mirrors what nginx does in production, allowing the same
      // VITE_GATEWAY_URL=/ setting to work in both dev and prod.
      '/sse': {
        target: `http://localhost:${process.env['GATEWAY_PORT'] ?? '3001'}`,
        changeOrigin: true,
        // SSE requires no buffering
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('X-Forwarded-Proto', 'http');
          });
        },
      },
      '/message': {
        target: `http://localhost:${process.env['GATEWAY_PORT'] ?? '3001'}`,
        changeOrigin: true,
      },
      '/register-catalogs': {
        target: `http://localhost:${process.env['GATEWAY_PORT'] ?? '3001'}`,
        changeOrigin: true,
      },
      '/register-surface': {
        target: `http://localhost:${process.env['GATEWAY_PORT'] ?? '3001'}`,
        changeOrigin: true,
      },
      '/send': {
        target: `http://localhost:${process.env['GATEWAY_PORT'] ?? '3001'}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    sourcemap: true,
  },
  resolve: {
    preserveSymlinks: false,
    alias: [
      // Use array form — these take priority over package.json `exports`
      { find: 'freesail', replacement: path.resolve(__dirname, '../../packages/freesail/src') },
      { find: '@freesail/standard-catalog-lit', replacement: path.resolve(__dirname, '../../packages/@freesail/standard-catalog-lit/src') },
      { find: '@freesail/lit', replacement: path.resolve(__dirname, '../../packages/@freesail/lit/src') },
      { find: '@freesail/core', replacement: path.resolve(__dirname, '../../packages/@freesail/core/src') },
    ],
  },
});
