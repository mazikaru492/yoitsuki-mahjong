import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import room from './api/room.js';

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/tiles.js', ['tiles.js', 'text/javascript']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/app-icon-192.png', ['app-icon-192.png', 'image/png']],
  ['/app-icon-512.png', ['app-icon-512.png', 'image/png']],
]);
const port = Number(process.env.PORT || 3000);
createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/api/room') {
    const options = { method: req.method, headers: req.headers };
    if (req.method === 'POST') Object.assign(options, { body: req, duplex: 'half' });
    const response = await room.fetch(new Request('http://localhost/api/room', options));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    return res.end(Buffer.from(await response.arrayBuffer()));
  }
  const file = files.get(pathname);
  if (!file) return res.writeHead(404).end();
  res.setHeader('Content-Type', file[1].startsWith('image/') ? file[1] : `${file[1]}; charset=utf-8`);
  res.end(await readFile(new URL(`./public/${file[0]}`, import.meta.url)));
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
