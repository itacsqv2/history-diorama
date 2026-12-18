import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '../../vercel.json';
import inventory from '../../app/src/credits/inventory.json';
import { compileSource, headersFor, parseRange, shouldGzip } from '../../scripts/serve-static.mjs';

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

  it('serves the licence file as UTF-8 text; only that rule and the .pmtiles rule set a Content-Type', () => {
    // Issue #45: the file holds non-ASCII text, so the charset must not be left to the host's default.
    expect(inventory.software.file).toBe('third-party-licenses.txt');
    expect(at(`/${inventory.software.file}`)['content-type']).toBe('text/plain; charset=utf-8');
    expect(at('/other.txt')['content-type']).toBeUndefined();
    expect(at('/')['content-type']).toBeUndefined();
    // The catch-all rule sets no Content-Type (lead condition on #45).
    const catchAll = config.headers.find((r) => r.source === '/(.*)');
    expect(catchAll?.headers.map((h) => h.key.toLowerCase())).not.toContain('content-type');
    const typed = config.headers.filter((r) => r.headers.some((h) => h.key.toLowerCase() === 'content-type')).map((r) => r.source);
    expect(typed.sort()).toEqual(['/data/(.*)\\.pmtiles', '/third-party-licenses\\.txt']);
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

  it('compresses text for a client that accepts gzip, as the host does', () => {
    for (const ext of ['.html', '.js', '.mjs', '.css', '.json', '.geojson', '.svg', '.txt', '.JS']) {
      expect(shouldGzip({ ...base, ext }), ext).toBe(true);
    }
  });

  it('leaves binary and already compressed files, ranges, and clients without gzip alone', () => {
    for (const ext of ['.pmtiles', '.woff2', '.png', '.webp', '.pbf', '']) expect(shouldGzip({ ...base, ext }), ext).toBe(false);
    expect(shouldGzip({ ...base, range: 'bytes=0-15' })).toBe(false);
    expect(shouldGzip({ ...base, acceptEncoding: 'identity' })).toBe(false);
    expect(shouldGzip({ ...base, acceptEncoding: undefined })).toBe(false);
  });

  it('is off unless the server was started with --gzip', () => {
    expect(shouldGzip({ ...base, gzip: false })).toBe(false);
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
