import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function pdfCMaps(): Plugin {
  const dir = fileURLToPath(new URL('./node_modules/pdfjs-dist/cmaps/', import.meta.url))
  const files = new Map(readdirSync(dir).filter(name => name.endsWith('.bcmap'))
    .map(name => ['cmaps/' + name, dir + name]))
  files.set('cmaps/LICENSE.txt', dir + 'LICENSE')
  return {
    name: 'local-pdf-cmaps',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = files.get(req.url?.slice(1) ?? '')
        if (!path) return next()
        res.setHeader('Content-Type', path.endsWith('LICENSE') ? 'text/plain' : 'application/octet-stream')
        res.end(readFileSync(path))
      })
    },
    generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfCMaps()],
})
