import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const port = Number(process.env.PORT ?? 5406);
const types = {
  html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
  txt: 'text/plain', csv: 'text/csv', tsv: 'text/tab-separated-values', md: 'text/markdown',
  xml: 'application/xml', svg: 'image/svg+xml', ico: 'image/x-icon', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  wasm: 'application/wasm', pdf: 'application/pdf', zip: 'application/zip',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav',
};

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const fail = code => res.writeHead(code).end();
  if (!['HEAD', 'GET'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return fail(405);
  }
  try {
    // Check the decoded request path before URL or path normalization can erase "..".
    const path = decodeURIComponent(req.url.split(/[?#]/, 1)[0]);
    if (!path.startsWith('/') || /[\\\0]/.test(path) ||
        path.split('/').some(part => part.startsWith('.'))) return fail(403);
    const file = await realpath(join(root, path === '/' ? 'index.html' : path));
    // A symlink must not expose files outside the project or hidden metadata.
    if (relative(root, file).split(sep).some(part => part.startsWith('.'))) return fail(403);
    const info = await stat(file);
    if (!info.isFile()) return fail(404);
    const type = types[extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
    const utf = /^(text\/|application\/(json|manifest\+json|xml)|image\/svg)/.test(type);
    const content = req.method === 'GET' ? await readFile(file) : null;
    res.writeHead(200, {
      'Content-Type': type + (utf ? '; charset=utf-8' : ''),
      'Content-Length': content?.length ?? info.size,
    });
    res.end(content);
  } catch (error) {
    fail(error instanceof URIError ? 400 : error.code === 'EACCES' ? 403 : 404);
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`P076  http://127.0.0.1:${server.address().port}/`);
});
