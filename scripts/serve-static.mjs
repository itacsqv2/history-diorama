#!/usr/bin/env node
/**
 * Local stand-in for the static host, for tests only. It serves a built directory with the
 * header rules of `vercel.json` and answers single byte-range requests.
 *
 * It proves that our config and the app work together under these headers. It does not prove
 * how Vercel behaves: only a Vercel preview can show that (see issue #16).
 *
 * Usage: node scripts/serve-static.mjs --root app/dist --port 4183 [--mount /data/test/=app/e2e/fixtures/] [--gzip]
 * `--gzip` compresses text responses for a client that accepts it, as Vercel does, so a run that counts bytes
 * models the host (issue #240). Without it, every response is sent as it is on disk.
 * A mount serves an extra directory under a URL prefix, so test fixtures never enter the build.
 */
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.pbf': 'application/x-protobuf',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Compiles a `vercel.json` `source` pattern. Only the subset this repository uses is accepted:
 * literal path characters, the `(.*)` wildcard and the escaped dot `\.`. Anything else throws.
 * Like path-to-regexp's defaults on Vercel, matching ignores case and allows one trailing slash.
 * It is a close imitation, not Vercel's matcher: only a preview proves Vercel's behaviour.
 */
export function compileSource(source) {
  let re = '^';
  for (let i = 0; i < source.length; ) {
    if (source.startsWith('(.*)', i)) {
      re += '.*';
      i += 4;
    } else if (source.startsWith('\\.', i)) {
      re += '\\.';
      i += 2;
    } else if (/[A-Za-z0-9/_-]/.test(source[i])) {
      re += source[i];
      i += 1;
    } else {
      throw new Error(`vercel.json source "${source}": unsupported syntax at "${source.slice(i)}"`);
    }
  }
  return new RegExp(`${re}/?$`, 'i');
}

/** Headers for a URL path: every matching rule applies in order; a later rule overrides the same key. */
export function headersFor(rules, path) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const rule of rules) {
    if (!rule.re.test(path)) continue;
    for (const { key, value } of rule.headers) out[key.toLowerCase()] = value;
  }
  return out;
}

/**
 * Parses a `bytes=` range header for a file of `size` bytes. Returns:
 * - `{ start, end }` for one satisfiable range (answered with 206);
 * - `'full'` for a multi-part range with at least one satisfiable part: this server does not build
 *   multipart responses, so it ignores `Range` and sends 200 with the whole file, as RFC 9110 allows;
 * - `null` for a malformed or unsatisfiable range (answered with 416).
 */
export function parseRange(header, size) {
  const spec = header.trim();
  if (!spec.startsWith('bytes=')) return null;
  const parts = spec.slice(6).split(',').map((p) => parseOne(p.trim(), size));
  if (parts.length > 1) return parts.some((p) => p !== null) ? 'full' : null;
  return parts[0];
}

function parseOne(part, size) {
  const m = /^(\d*)-(\d*)$/.exec(part);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return null;
  return { start, end };
}

export function parseArgs(argv) {
  const args = { root: 'app/dist', port: 4183, mounts: [], gzip: false };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--gzip') {
      args.gzip = true;
      i -= 1; // a flag with no value
    } else if (flag === '--root') args.root = value;
    else if (flag === '--port') args.port = Number(value);
    else if (flag === '--mount') {
      const [prefix, dir] = value.split('=');
      args.mounts.push({ prefix, dir: resolve(dir) });
    } else throw new Error(`unknown flag ${flag}`);
  }
  return args;
}

/** File types the host compresses: text. Fonts, images and PMTiles are already compressed or binary. */
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.geojson', '.svg', '.txt']);

/**
 * True when `Accept-Encoding` allows gzip: `gzip` or `*` with a quality above 0. An explicit `gzip;q=0` wins
 * over `*` (RFC 9110, 12.5.3). An absent header or a malformed quality does not allow it.
 */
export function acceptsGzip(header) {
  if (!header) return false;
  let gzip;
  let star;
  for (const part of header.split(',')) {
    const [coding, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => /^\s*q\s*=\s*(\d(?:\.\d{0,3})?)\s*$/.exec(p)).find(Boolean);
    const weight = q ? Number(q[1]) : params.length === 0 ? 1 : NaN;
    if (Number.isNaN(weight)) continue;
    if (coding === 'gzip') gzip = weight;
    else if (coding === '*') star = weight;
  }
  return (gzip ?? star ?? 0) > 0;
}

/** True for the file types the host compresses: text. */
export function isCompressible(ext) {
  return COMPRESSIBLE.has(ext.toLowerCase());
}

/**
 * True when the response is gzipped: `--gzip` is on, the client accepts gzip, the file is text, and the request
 * is not a byte range (a range addresses the bytes on disk).
 */
export function shouldGzip({ gzip, acceptEncoding, ext, range }) {
  return gzip === true && range === undefined && isCompressible(ext) && acceptsGzip(acceptEncoding);
}

/** Compressed bodies, kept by file and modification time so a measured run never pays for compression. */
const gzipCache = new Map();
function gzipped(file, stat) {
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  let body = gzipCache.get(key);
  if (!body) {
    body = gzipSync(readFileSync(file), { level: 6 });
    gzipCache.set(key, body);
  }
  return body;
}

/** Maps a URL path to a file inside `dir`, or null if it would escape it. */
function inside(dir, rel) {
  const file = resolve(join(dir, rel));
  return file === dir || file.startsWith(dir + sep) ? file : null;
}

function locate(args, path) {
  for (const { prefix, dir } of args.mounts) {
    if (path.startsWith(prefix)) return inside(dir, path.slice(prefix.length));
  }
  const root = resolve(args.root);
  return inside(root, path.endsWith('/') ? `${path}index.html` : path);
}

/** Compresses every text file under `dir` now, so no measured request waits for gzip. */
function warmGzip(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) warmGzip(file);
    else if (entry.isFile() && isCompressible(extname(file))) gzipped(file, statSync(file));
  }
}

/** The server: the byte-range and header rules of `vercel.json`, and gzip when `args.gzip` is set. */
export function createStaticServer(args, rules) {
  if (args.gzip) {
    warmGzip(resolve(args.root));
    for (const { dir } of args.mounts) warmGzip(dir);
  }
  return createServer((req, res) => {
    let path;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const file = locate(args, path);
    let stat;
    try {
      stat = file ? statSync(file) : null;
    } catch {
      stat = null;
    }
    const ruleHeaders = headersFor(rules, path);
    if (!stat || !stat.isFile() || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(stat ? 405 : 404, ruleHeaders).end();
      return;
    }
    const headers = {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      // A compressing host says so on every text response, compressed or not, so a cache keeps them apart.
      ...(args.gzip && isCompressible(extname(file)) ? { vary: 'Accept-Encoding' } : {}),
      ...ruleHeaders,
    };
    const size = stat.size;
    const rangeHeader = req.headers.range;
    const range = rangeHeader === undefined ? 'full' : parseRange(rangeHeader, size);
    if (range !== 'full') {
      if (!range) {
        res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end();
        return;
      }
      const length = range.end - range.start + 1;
      res.writeHead(206, {
        ...headers,
        'content-range': `bytes ${range.start}-${range.end}/${size}`,
        'content-length': length,
      });
      if (req.method === 'HEAD') res.end();
      else createReadStream(file, { start: range.start, end: range.end }).pipe(res);
      return;
    }
    const ext = extname(file);
    if (shouldGzip({ gzip: args.gzip, acceptEncoding: req.headers['accept-encoding'], ext, range: rangeHeader })) {
      const body = gzipped(file, stat);
      res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(200, { ...headers, 'content-length': size });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = JSON.parse(readFileSync(join(repoRoot, 'vercel.json'), 'utf8'));
  const rules = config.headers.map((r) => ({ re: compileSource(r.source), headers: r.headers }));
  const server = createStaticServer(args, rules);
  server.listen(args.port, 'localhost', () => {
    console.log(`serve-static: ${resolve(args.root)} on http://localhost:${args.port}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
