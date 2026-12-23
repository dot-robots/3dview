import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: { entry: 'src/index.js', formats: ['es'], fileName: () => '3dview.js' },
    chunkSizeWarningLimit: 2000,
  },
});
