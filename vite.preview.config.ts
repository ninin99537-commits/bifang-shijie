import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

// 预览台构建：把 preview/index.html 连同真实 UI 打成静态包（preview-dist/），供截图与测量。
// 与扩展产物（dist/）互不影响。
export default defineConfig({
  root: resolve(__dirname, 'preview'),
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  base: './',
  build: {
    outDir: resolve(__dirname, 'preview-dist'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: resolve(__dirname, 'preview/index.html'),
    },
  },
});
