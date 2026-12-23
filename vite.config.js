import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: { entry: { '3dview': 'src/index.js', image: 'src/image.js' }, formats: ['es'], fileName: (format, name) => `${name}.js` },
    chunkSizeWarningLimit: 2000,
  },
});
