import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import config from '../../vercel.json';
import inventory from '../../app/src/credits/inventory.json';
import { acceptsGzip, compileSource, createStaticServer, headersFor, parseArgs, parseRange, shouldGzip } from '../../scripts/serve-static.mjs';

/** Issue #16: vercel.json is the only place the host's behaviour is configured. */

const rules = config.headers.map((r) => ({ re: compileSource(r.source), headers: r.headers }));
const at = (path: string) => headersFor(rules, path);

const CSP =
  "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

describe('vercel.json', () => {
  it('never deploys a push: git deployments are off', () => {
    expect(config.git).toEqual({ deploymentEnabled: false });
  });

  it('builds the npm workspaces from the root into app/dist with no framework preset', () => {
    expect(config.framework).toBeNull();
    expect(config.installCommand).toBe('npm ci');
    expect(config.buildCommand).toBe('npm run build');
    expect(config.outputDirectory).toBe('app/dist');
  });

  it('sends the CSP and security headers on every path', () => {
    for (const path of ['/', '/index.html', '/assets/index-abc.js', '/data/polities-1500.pmtiles', '/data/x.json', `/${inventory.software.file}`]) {
      const h = at(path);
      expect(h['content-security-policy']).toBe(CSP);
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(h['permissions-policy']).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    }
  });

  it('the CSP allows no blob:, eval, inline script or other origin', () => {
    expect(CSP).not.toMatch(/blob:|unsafe-eval|https?:|\*/);
    expect(CSP).toMatch(/script-src 'self';/);
  });

  it('caches hashed assets for a year as immutable, and nothing else', () => {
    expect(at('/assets/index-abc.js')['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(at('/')['cache-control']).toBeUndefined();
    expect(at('/index.html')['cache-control']).toBeUndefined();
    // Issue #38: the licence file keeps its name across builds, so it must not be cached as immutable.
    expect(at(`/${inventory.software.file}`)['cache-control']).toBeUndefined();
  });

  it('serves .pmtiles under /data as untransformed octet-stream, nested paths included', () => {
    for (const path of ['/data/polities-1500.pmtiles', '/data/era/polities-0-1000.pmtiles']) {
      expect(at(path)['content-type']).toBe('application/octet-stream');
      expect(at(path)['cache-control']).toBe('public, max-age=86400, no-transform');
    }
    expect(at('/data/x.pmtiles.json')['content-type']).toBeUndefined();
    expect(at('/other/x.pmtiles')['content-type']).toBeUndefined();
  });

  it('serves the licence and ODbL notice files as UTF-8 text; only those rules and the .pmtiles rule set a Content-Type', () => {
    // Issue #45: the file holds non-ASCII text, so the charset must not be left to the host's default.
    expect(inventory.software.file).toBe('third-party-licenses.txt');
    expect(at(`/${inventory.software.file}`)['content-type']).toBe('text/plain; charset=utf-8');
    expect(at('/other.txt')['content-type']).toBeUndefined();
    // #61: the notice beside the OpenStreetMap extract holds "©".
    expect(at('/data/osm/NOTICE.txt')['content-type']).toBe('text/plain; charset=utf-8');
    expect(at('/')['content-type']).toBeUndefined();
    // The catch-all rule sets no Content-Type (lead condition on #45).
    const catchAll = config.headers.find((r) => r.source === '/(.*)');
    expect(catchAll?.headers.map((h) => h.key.toLowerCase())).not.toContain('content-type');
    const typed = config.headers.filter((r) => r.headers.some((h) => h.key.toLowerCase() === 'content-type')).map((r) => r.source);
    expect(typed.sort()).toEqual(['/data/(.*)\\.pmtiles', '/data/osm/NOTICE\\.txt', '/third-party-licenses\\.txt']);
  });

  it('gives data indexes under /data a short cache', () => {
    expect(at('/data/index.json')['cache-control']).toBe('public, max-age=300');
    expect(at('/data/era/index.json')['cache-control']).toBe('public, max-age=300');
    expect(at('/index.json')['cache-control']).toBeUndefined();
  });
});

describe('.vercelignore', () => {
  // Hobby caps one CLI upload at 100 MB in total; spike/ alone is about 101 MB.
  const path = new URL('../../.vercelignore', import.meta.url);
  const patterns = () =>
    readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  /** Unanchored on purpose: they match at any depth, and no build input lives in such a folder. */
  const ANY_DEPTH = ['node_modules/', 'dist/', 'fixtures/'];
  /** Build inputs, and the directories the app imports from. */
  const BUILD_INPUTS = ['package.json', 'package-lock.json', '.nvmrc', 'tsconfig.json', 'app/', 'app/src/', 'app/public/', 'packages/', 'packages/time/src/'];

  it('exists and keeps spike, raw data, test output and research out of the upload, anchored at the root', () => {
    expect(existsSync(path)).toBe(true);
    for (const entry of ['/spike/', '/data/raw/', '/data/cache/', '/test-results/', '/playwright-report/', '/docs/research/', '/.venv/']) {
      expect(patterns(), entry).toContain(entry);
    }
  });

  it('anchors every pattern except the ones meant for any depth', () => {
    for (const p of patterns()) {
      if (!ANY_DEPTH.includes(p)) expect(p, p).toMatch(/^\//);
    }
    for (const p of ANY_DEPTH) expect(patterns(), p).toContain(p);
  });

  it('matches no build input at the root or inside app/ and packages/', () => {
    for (const p of patterns()) {
      const name = p.replace(/^\//, '');
      for (const input of BUILD_INPUTS) {
        const segments = input.split('/').filter(Boolean).map((s, i, all) => (i < all.length - 1 || input.endsWith('/') ? `${s}/` : s));
        // An anchored pattern matches only from the root; an unanchored one matches any path segment.
        const hit = p.startsWith('/') ? input.startsWith(name) : segments.includes(name);
        expect(hit, `${p} vs ${input}`).toBe(false);
      }
    }
  });
});

describe('serve-static gzip (#240)', () => {
  const base = { gzip: true, acceptEncoding: 'gzip, deflate, br', ext: '.geojson', range: undefined };

  it('reads Accept-Encoding with its quality values', () => {
    expect(acceptsGzip('gzip')).toBe(true);
    expect(acceptsGzip('br, gzip;q=0.8')).toBe(true);
    expect(acceptsGzip('GZIP;Q=1')).toBe(true);
    expect(acceptsGzip('*')).toBe(true);
    expect(acceptsGzip('*;q=0.5')).toBe(true);
    expect(acceptsGzip('gzip;q=0')).toBe(false);
    expect(acceptsGzip('gzip;q=0.000')).toBe(false);
    expect(acceptsGzip('gzip;q=0, *')).toBe(false); // an explicit gzip beats the wildcard
    expect(acceptsGzip('*;q=0')).toBe(false);
    expect(acceptsGzip('gzip;q=abc')).toBe(false);
    expect(acceptsGzip('identity, br')).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
    expect(acceptsGzip('')).toBe(false);
  });

  it('compresses text for a client that accepts gzip, as the host does', () => {
    for (const ext of ['.html', '.js', '.mjs', '.css', '.json', '.geojson', '.svg', '.txt', '.JS']) {
      expect(shouldGzip({ ...base, ext }), ext).toBe(true);
    }
  });

  it('leaves binary and already compressed files, ranges, and clients that refuse gzip alone', () => {
    for (const ext of ['.pmtiles', '.woff2', '.png', '.webp', '.pbf', '']) expect(shouldGzip({ ...base, ext }), ext).toBe(false);
    expect(shouldGzip({ ...base, range: 'bytes=0-15' })).toBe(false);
    expect(shouldGzip({ ...base, acceptEncoding: 'gzip;q=0' })).toBe(false);
    expect(shouldGzip({ ...base, acceptEncoding: undefined })).toBe(false);
  });

  it('is off unless the server was started with --gzip', () => {
    expect(shouldGzip({ ...base, gzip: false })).toBe(false);
    expect(parseArgs(['--root', 'x', '--port', '1']).gzip).toBe(false);
    expect(parseArgs(['--root', 'x', '--gzip', '--port', '1'])).toMatchObject({ gzip: true, root: 'x', port: 1 });
  });

  describe('over HTTP', () => {
    const dir = mkdtempSync(join(tmpdir(), 'serve-static-'));
    const body = JSON.stringify({ features: Array.from({ length: 200 }, (_, i) => ({ id: i, name: 'a coastline' })) });
    let url = '';
    const servers: Server[] = [];
    const start = async (gzip: boolean) => {
      const server = createStaticServer({ root: dir, port: 0, mounts: [], gzip }, rules);
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
      return `http://localhost:${(server.address() as AddressInfo).port}`;
    };
    const get = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
        http.get(url + path, { headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        }).on('error', reject);
      });

    beforeAll(async () => {
      writeFileSync(join(dir, 'land.geojson'), body);
      writeFileSync(join(dir, 'tiles.pmtiles'), Buffer.alloc(4096, 7));
      url = await start(true);
    });
    afterAll(async () => {
      for (const s of servers) await new Promise((resolve) => s.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    });

    it('sends gzip with Vary to a client that accepts it, and the bytes decompress to the file', async () => {
      const r = await get('/land.geojson', { 'accept-encoding': 'gzip, br' });
      expect(r.headers['content-encoding']).toBe('gzip');
      expect(r.headers.vary).toBe('Accept-Encoding');
      expect(Number(r.headers['content-length'])).toBe(r.body.length);
      expect(r.body.length).toBeLessThan(body.length / 4);
      expect(gunzipSync(r.body).toString()).toBe(body);
    });

    it('sends the plain file, still with Vary, when gzip is refused or not offered', async () => {
      for (const headers of [{ 'accept-encoding': 'gzip;q=0' }, { 'accept-encoding': 'identity' }, {}] as Record<string, string>[]) {
        const r = await get('/land.geojson', headers);
        expect(r.headers['content-encoding'], JSON.stringify(headers)).toBeUndefined();
        expect(r.headers.vary).toBe('Accept-Encoding');
        expect(r.body.toString()).toBe(body);
      }
    });

    it('sends a byte range of the file on disk, never gzip', async () => {
      const r = await get('/land.geojson', { 'accept-encoding': 'gzip', range: 'bytes=0-9' });
      expect(r.status).toBe(206);
      expect(r.headers['content-encoding']).toBeUndefined();
      expect(r.body.toString()).toBe(body.slice(0, 10));
    });

    it('leaves a binary file alone and does not say Vary for it', async () => {
      const r = await get('/tiles.pmtiles', { 'accept-encoding': 'gzip' });
      expect(r.headers['content-encoding']).toBeUndefined();
      expect(r.headers.vary).toBeUndefined();
      expect(r.body.length).toBe(4096);
    });

    it('is the plain server without --gzip', async () => {
      url = await start(false);
      const r = await get('/land.geojson', { 'accept-encoding': 'gzip' });
      expect(r.headers['content-encoding']).toBeUndefined();
      expect(r.headers.vary).toBeUndefined();
      expect(r.body.toString()).toBe(body);
    });
  });
});

describe('serve-static helpers', () => {
  it('matches like path-to-regexp defaults: any case, optional trailing slash', () => {
    expect(at('/ASSETS/index-abc.js')['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(at('/data/index.json/')['cache-control']).toBe('public, max-age=300');
  });

  it('rejects source syntax it cannot match the way Vercel does', () => {
    expect(() => compileSource('/data/:path*')).toThrow(/unsupported/);
    expect(() => compileSource('/(.+)')).toThrow(/unsupported/);
  });

  it('parses single byte ranges', () => {
    expect(parseRange('bytes=0-15', 1024)).toEqual({ start: 0, end: 15 });
    expect(parseRange('bytes=1000-', 1024)).toEqual({ start: 1000, end: 1023 });
    expect(parseRange('bytes=-24', 1024)).toEqual({ start: 1000, end: 1023 });
    expect(parseRange('bytes=1000-5000', 1024)).toEqual({ start: 1000, end: 1023 });
  });

  it('refuses ranges it cannot satisfy, which the server answers with 416', () => {
    for (const bad of ['bytes=1024-', 'bytes=5-2', 'bytes=-0', 'bytes=-', 'bytes=2000-,3000-', 'items=0-1', 'bytes=x-1']) {
      expect(parseRange(bad, 1024), bad).toBeNull();
    }
  });

  it('ignores a satisfiable multi-part range, which the server answers with 200 and the whole file', () => {
    expect(parseRange('bytes=0-1,4-5', 1024)).toBe('full');
    expect(parseRange('bytes=0-1,5000-', 1024)).toBe('full');
  });
});
