import { defineConfig } from 'vite';

// `vite build`: the elements, in dist/. `vite build --mode engine`: the 3D engine on its own, in dist-engine/.
export default defineConfig(({ mode }) => ({
  build: {
    outDir: mode === 'engine' ? 'dist-engine' : 'dist',
    lib: {
      entry: mode === 'engine' ? { engine: 'src/engine.js' } : { '3dview': 'src/index.js', image: 'src/image.js' },
      formats: ['es'],
      fileName: (format, name) => `${name}.js`,
    },
    chunkSizeWarningLimit: 2000,
  },
}));
