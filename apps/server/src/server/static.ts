import { existsSync, readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
/** Built Web console (`npm run build`); `/` and `/assets/*` are served from here. */
const webRoot = () => resolve('apps/web/dist');
/** The previous workspace page, kept until it is ported to the new console. */
const legacyRoot = () => resolve('apps/server/src/web');
const legacy: Record<string, string> = {
  '/workspace': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/client.js': 'client.js',
};
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const extension = (name: string) => name.slice(name.lastIndexOf('.'));
function send(res: ServerResponse, name: string, file: string, cache: string) {
  res.writeHead(200, {
    'Content-Type': types[extension(name)] ?? 'application/octet-stream',
    'Cache-Control': cache,
  });
  res.end(readFileSync(file));
}
/**
 * Serves the Web console and its assets. Returns false when the path is not a static one, so the
 * caller can continue with the API routes. Asset names are a single safe segment: no separators,
 * no dots-only names, no encoded characters.
 */
export function serveStatic(pathname: string, res: ServerResponse): boolean {
  if (pathname === '/') {
    const file = resolve(webRoot(), 'index.html');
    if (!existsSync(file)) {
      res.writeHead(503, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('The Web console is not built. Run `npm run build` in the Baton directory.');
      return true;
    }
    send(res, 'index.html', file, 'no-store');
    return true;
  }
  const asset = /^\/assets\/([A-Za-z0-9_-][A-Za-z0-9._-]*)$/.exec(pathname)?.[1];
  if (asset && extension(asset) in types) {
    const file = resolve(webRoot(), 'assets', asset);
    if (existsSync(file)) {
      // File names carry a content hash, so a changed file always has a new name.
      send(res, asset, file, 'public, max-age=31536000, immutable');
      return true;
    }
    return false;
  }
  if (pathname in legacy) {
    send(res, legacy[pathname], resolve(legacyRoot(), legacy[pathname]), 'no-store');
    return true;
  }
  return false;
}
