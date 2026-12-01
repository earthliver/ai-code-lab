import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { bundledPackages } from './build-tools/bundledPackages'

// какие пакеты попали в бандл — пишет track() для проверки лицензий (scripts/check-licenses.mjs)
const track = (target: string) => bundledPackages(target, __dirname, resolve(__dirname, '..', '..'))

// Все JS-зависимости лежат в devDependencies и собираются в бандл:
// node_modules в сборку не попадают (externalizeDeps касается только dependencies).
export default defineConfig({
  main: {
    plugins: [track('main')],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [track('preload')],
    build: {
      // песочница не загружает ESM-preload
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    server: { port: 5190, strictPort: true },
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } },
    },
    resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src') } },
    plugins: [react(), track('renderer')],
  },
})
