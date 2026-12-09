import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '../../vercel.json';
import { compileSource, headersFor, parseRange } from '../../scripts/serve-static.mjs';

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
    for (const path of ['/', '/index.html', '/assets/index-abc.js', '/data/polities-1500.pmtiles', '/data/x.json']) {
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
  });

  it('serves .pmtiles under /data as untransformed octet-stream, nested paths included', () => {
    for (const path of ['/data/polities-1500.pmtiles', '/data/era/polities-0-1000.pmtiles']) {
      expect(at(path)['content-type']).toBe('application/octet-stream');
      expect(at(path)['cache-control']).toBe('public, max-age=86400, no-transform');
    }
    expect(at('/data/x.pmtiles.json')['content-type']).toBeUndefined();
    expect(at('/other/x.pmtiles')['content-type']).toBeUndefined();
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
  const lines = () => readFileSync(path, 'utf8').split(/\r?\n/).map((l) => l.trim());

  it('exists and keeps spike, raw data, test output and research out of the upload', () => {
    expect(existsSync(path)).toBe(true);
    for (const entry of ['spike/', 'data/raw/', 'data/cache/', 'test-results/', 'playwright-report/', 'docs/research/', '.venv/', 'fixtures/']) {
      expect(lines(), entry).toContain(entry);
    }
  });

  it('keeps every build input', () => {
    for (const entry of lines().filter((l) => l && !l.startsWith('#'))) {
      expect(entry, entry).not.toMatch(/^\/?(app|packages|package(-lock)?\.json|tsconfig|\.nvmrc)/);
    }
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
