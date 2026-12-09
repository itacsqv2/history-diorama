#!/usr/bin/env node
/**
 * Local stand-in for the static host, for tests only. It serves a built directory with the
 * header rules of `vercel.json` and answers single byte-range requests.
 *
 * It proves that our config and the app work together under these headers. It does not prove
 * how Vercel behaves: only a Vercel preview can show that (see issue #16).
 *
 * Usage: node scripts/serve-static.mjs --root app/dist --port 4183 [--mount /data/test/=app/e2e/fixtures/]
 * A mount serves an extra directory under a URL prefix, so test fixtures never enter the build.
 */
import { createReadStream, readFileSync, statSync } from 'node:fs';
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
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.pbf': 'application/x-protobuf',
};

/**
 * Compiles a `vercel.json` `source` pattern. Only the subset this repository uses is accepted:
 * literal path characters, the `(.*)` wildcard and the escaped dot `\.`. Anything else throws, so
 * the local server can never silently disagree with Vercel's path-to-regexp matcher.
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
  return new RegExp(`${re}$`);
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

/** Parses one `bytes=` range. Returns null for a range this server cannot satisfy (answered with 416). */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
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

function parseArgs(argv) {
  const args = { root: 'app/dist', port: 4183, mounts: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--root') args.root = value;
    else if (flag === '--port') args.port = Number(value);
    else if (flag === '--mount') {
      const [prefix, dir] = value.split('=');
      args.mounts.push({ prefix, dir: resolve(dir) });
    } else throw new Error(`unknown flag ${flag}`);
  }
  return args;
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

function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = JSON.parse(readFileSync(join(repoRoot, 'vercel.json'), 'utf8'));
  const rules = config.headers.map((r) => ({ re: compileSource(r.source), headers: r.headers }));

  const server = createServer((req, res) => {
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
      ...ruleHeaders,
    };
    const size = stat.size;
    const rangeHeader = req.headers.range;
    if (rangeHeader !== undefined) {
      const range = parseRange(rangeHeader, size);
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
    res.writeHead(200, { ...headers, 'content-length': size });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  });
  server.listen(args.port, 'localhost', () => {
    console.log(`serve-static: ${resolve(args.root)} on http://localhost:${args.port}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
