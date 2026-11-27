// Development only: serves the dashboard in a normal browser with mock data (see preview/index.html).
// Run `npm run build` first, then `npm run preview`.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 5179;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.map': 'application/json' };

createServer((req, res) => {
	const url = new URL(req.url ?? '/', 'http://localhost');
	const rel = url.pathname === '/' ? 'preview/index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
	const file = normalize(join(root, rel));
	if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
		res.writeHead(404).end('Not found');
		return;
	}
	res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
	createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Dashboard preview: http://localhost:${port}`));
