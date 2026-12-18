// Servidor mínimo para probar en la compu: npm start → http://localhost:8765
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = fileURLToPath(new URL('.', import.meta.url))
const tipos = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

createServer(async (pedido, respuesta) => {
  try {
    const ruta = decodeURIComponent(new URL(pedido.url, 'http://x').pathname)
    const archivo = normalize(join(raiz, ruta.endsWith('/') ? ruta + 'index.html' : ruta))
    if (!archivo.startsWith(raiz.endsWith(sep) ? raiz : raiz + sep)) throw new Error('fuera de la carpeta')
    const contenido = await readFile(archivo)
    respuesta.writeHead(200, { 'Content-Type': `${tipos[extname(archivo)] ?? 'text/plain'}; charset=utf-8`, 'Cache-Control': 'no-store' })
    respuesta.end(contenido)
  } catch {
    respuesta.writeHead(404).end('No encontrado')
  }
}).listen(8765, '127.0.0.1', () => console.log('http://localhost:8765'))
