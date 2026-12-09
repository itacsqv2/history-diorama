import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import thirdPartyLicences, {
  bundledFiles,
  collectPackages,
  inlinedPackages,
  licenceAllowed,
  missingFrom,
  packageDirOf,
  problems,
  readEntries,
  readInventory,
  render,
  type Entry,
  type Software,
} from '../../scripts/third-party-licences.mjs';

/** Issue #38: the build ships the licence of every npm package it bundles (design 3.4). */

const ROOT = resolve(import.meta.dirname, '../..');
const NM = join(ROOT, 'node_modules').replace(/\\/g, '/');
const { software, fontPackages } = readInventory();

/** A package folder under a temporary `node_modules`, with the given files. */
function fakePackage(files: Record<string, string>, manifest: object = { name: 'fake', version: '1.0.0', license: 'MIT' }) {
  const dir = join(mkdtempSync(join(tmpdir(), 'diorama-licences-')), 'node_modules', 'fake');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'src', 'index.js'), 'export default 1;');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function entry(overrides: Partial<Entry>): Entry {
  return { name: 'fake', version: '1.0.0', licence: 'MIT', dir: '', text: 'MIT text', notices: [], inside: new Set(), ...overrides };
}

describe('third-party licences: what the build ships', () => {
  it('finds the package of a bundled module, and none for the app’s own files', () => {
    expect(packageDirOf(`${NM}/react/cjs/react.production.js`)).toBe(`${NM}/react`);
    expect(packageDirOf(`${NM}/maplibre-gl/dist/maplibre-gl-worker.mjs?url`)).toBe(`${NM}/maplibre-gl`);
    expect(packageDirOf(join(ROOT, 'app/src/main.tsx'))).toBeUndefined();
    expect(packageDirOf(join(ROOT, 'packages/time/src/index.ts'))).toBeUndefined();
  });

  it('reads the packages MapLibre inlines in its prebuilt main file and worker from their source maps', () => {
    const main = inlinedPackages(`${NM}/maplibre-gl/dist/maplibre-gl.mjs`);
    const worker = inlinedPackages(`${NM}/maplibre-gl/dist/maplibre-gl-worker.mjs`);
    expect(main).toEqual(expect.arrayContaining(['earcut', 'pbf', 'kdbush', '@mapbox/tiny-sdf', 'zustand']));
    expect(worker).toEqual(expect.arrayContaining(['earcut', 'pbf', '@maplibre/geojson-vt', 'murmurhash-js']));
    expect(inlinedPackages(`${NM}/react/index.js`)).toEqual([]);
  });

  it('takes chunk modules as they are and resolves asset sources against the Vite root', () => {
    const bundle = {
      'a.js': { type: 'chunk' as const, moduleIds: ['/x/node_modules/react/index.js', '\0vite/preload-helper.js'] },
      'w.mjs': { type: 'asset' as const, originalFileNames: ['../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs'] },
      'licences.txt': { type: 'asset' as const, originalFileNames: [] },
    };
    expect(bundledFiles(bundle, join(ROOT, 'app')).map((f) => f.replace(/\\/g, '/'))).toEqual([
      '/x/node_modules/react/index.js', '\0vite/preload-helper.js', `${NM}/maplibre-gl/dist/maplibre-gl-worker.mjs`]);
  });

  it('credits the worker asset’s inlined packages to MapLibre, and Vite’s helpers to Vite', () => {
    const found = collectPackages([`${NM}/maplibre-gl/dist/maplibre-gl-worker.mjs`, '\0vite/preload-helper.js'], ROOT);
    const dirs = found.map((f) => f.dir);
    expect(dirs).toEqual(expect.arrayContaining([`${NM}/maplibre-gl`, `${NM}/earcut`, `${NM}/vite`]));
    const version = JSON.parse(readFileSync(`${NM}/maplibre-gl/package.json`, 'utf-8')).version;
    expect(found.find((f) => f.dir === `${NM}/earcut`)?.inside).toEqual(new Set([`maplibre-gl ${version}`]));
  });

  it('fails on a virtual module it cannot map to a package', () => {
    expect(() => collectPackages(['\0some-plugin/helper.js'], ROOT)).toThrow('is not mapped to a package');
  });
});

describe('third-party licences: checks', () => {
  it('allows the listed licences, and an OR expression when one alternative is allowed', () => {
    expect(software.allowed).toEqual(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0']);
    for (const ok of ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '(MIT OR Apache-2.0)', 'GPL-3.0 OR MIT']) {
      expect(licenceAllowed(ok, software.allowed), ok).toBe(true);
    }
    for (const refused of ['GPL-3.0', 'LGPL-2.1', 'OFL-1.1', 'UNLICENSED', '(MIT AND GPL-3.0)', 'Apache-2.0 WITH LLVM-exception', '']) {
      expect(licenceAllowed(refused, software.allowed), refused).toBe(false);
    }
  });

  it('refuses a licence outside the allowlist, and OFL-1.1 outside the shipped font packages', () => {
    expect(problems([entry({ name: 'gpl-thing', licence: 'GPL-3.0' })], software, fontPackages)).toEqual([
      'gpl-thing 1.0.0: licence GPL-3.0 is not allowed']);
    expect(problems([entry({ name: 'some-font', licence: 'OFL-1.1' })], software, fontPackages)).toEqual([
      'some-font 1.0.0: licence OFL-1.1 is not allowed']);
    expect(fontPackages).toContain('@fontsource/inter');
    expect(problems([entry({ name: '@fontsource/inter', licence: 'OFL-1.1' })], software, fontPackages)).toEqual([]);
    expect(problems([entry({ licence: '' })], software, fontPackages)).toEqual(['fake 1.0.0: no licence in package.json']);
  });

  it('fails a package with no licence text, unless software.texts pins one for its exact version', () => {
    const dir = fakePackage({ 'README.md': 'no licence here' });
    const [bare] = readEntries([{ dir, inside: new Set() }], software);
    expect(bare.text).toBe('');
    expect(problems([bare], software, fontPackages)).toEqual([
      'fake 1.0.0: no licence text found; add it to software.texts in inventory.json, pinned to this version']);

    const kept: Software = { ...software, texts: { fake: { ...software.texts.pmtiles, version: '1.0.0' } } };
    const [pinned] = readEntries([{ dir, inside: new Set() }], kept, ROOT);
    expect(pinned.text).toContain('Copyright 2021 Protomaps LLC');
    const stale: Software = { ...software, texts: { fake: { ...software.texts.pmtiles, version: '0.9.0' } } };
    expect(readEntries([{ dir, inside: new Set() }], stale, ROOT)[0].text).toBe('');
  });

  it('includes LICENSE and NOTICE files, with CRLF line ends normalised', () => {
    const dir = fakePackage({ 'LICENSE-APACHE': 'Apache text\r\nline 2', 'LICENSE-MIT': 'MIT text', NOTICE: 'Fake Corp notice' },
      { name: 'fake', version: '1.0.0', license: 'MIT OR Apache-2.0' });
    const [e] = readEntries([{ dir, inside: new Set() }], software);
    expect(e.text).toBe('Apache text\nline 2\n\nMIT text');
    expect(e.notices).toEqual(['Fake Corp notice']);
    const text = render([e]);
    expect(text).toContain('fake 1.0.0\nLicence: MIT OR Apache-2.0\n\nApache text\nline 2\n\nMIT text\n\nNOTICE:\n\nFake Corp notice\n');
    expect(missingFrom(text, [e])).toEqual([]);
  });

  it('reports a package missing from the written file, or listed without its text or NOTICE', () => {
    const a = entry({ name: 'a', text: 'A licence' });
    const b = entry({ name: 'b', text: 'B licence', notices: ['B notice'] });
    expect(missingFrom(render([a, b]), [a, b])).toEqual([]);
    expect(missingFrom(render([a]), [a, b])).toEqual(['b 1.0.0']);
    expect(missingFrom(render([a, { ...b, notices: [] }]), [a, b])).toEqual(['b 1.0.0']);
    expect(missingFrom(render([a, { ...b, text: 'other' }]), [a, b])).toEqual(['b 1.0.0']);
    // The package list at the top is not enough: the entry needs its own section.
    expect(missingFrom(render([a]).replace('Packages: 1', 'Packages: 1\n  b 1.0.0'), [a, b])).toEqual(['b 1.0.0']);
  });

  it('the plugin fails the build on a refused licence instead of writing the file', () => {
    const dir = fakePackage({ LICENSE: 'GPL text' }, { name: 'fake', version: '1.0.0', license: 'GPL-3.0' });
    const plugin = thirdPartyLicences() as unknown as {
      configResolved(c: { root: string }): void;
      generateBundle(this: object, o: object, b: object): void;
    };
    plugin.configResolved({ root: ROOT });
    const emitted: string[] = [];
    const context = {
      error: (message: string) => {
        throw new Error(message);
      },
      emitFile: (file: { fileName: string }) => emitted.push(file.fileName),
    };
    const bundle = { 'a.js': { type: 'chunk', moduleIds: [join(dir, 'src', 'index.js')] } };
    expect(() => plugin.generateBundle.call(context, {}, bundle)).toThrow('fake 1.0.0: licence GPL-3.0 is not allowed');
    expect(emitted).toEqual([]);
  });
});

describe('third-party licences: the real build', () => {
  it('writes the file from every package of the module graph, the lazy MapLibre chunk and its worker included', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'diorama-licences-build-'));
    const graph: string[] = [];
    let worker: string | undefined;
    await build({
      root: join(ROOT, 'app'),
      configFile: join(ROOT, 'app', 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true, copyPublicDir: false },
      plugins: [{
        name: 'record-graph',
        generateBundle(_o: unknown, bundle: Rolldown.OutputBundle) {
          for (const [file, item] of Object.entries(bundle)) {
            if (item.type === 'chunk') graph.push(...item.moduleIds);
            else graph.push(...item.originalFileNames);
            if (/^assets\/maplibre-gl-worker-.*\.mjs$/.test(file)) worker = file;
          }
        },
      }],
    });
    expect(worker, 'the MapLibre worker is an asset of the build').toBeDefined();

    const text = readFileSync(join(outDir, software.file), 'utf-8');
    const headings = new Set(text.split('\n').filter((_line, i, all) => all[i - 1] === '='.repeat(79)));
    const version = (name: string) => JSON.parse(readFileSync(join(NM, name, 'package.json'), 'utf-8')).version;
    // Independent of the plugin's own walk: the package named after the last node_modules/ of every path.
    const bundled = new Set(graph.map((id) => id.replace(/\\/g, '/').split('?')[0]).filter((id) => id.includes('node_modules/'))
      .map((id) => id.slice(id.lastIndexOf('node_modules/') + 13).split('/')).map((p) => (p[0].startsWith('@') ? `${p[0]}/${p[1]}` : p[0])));
    expect(bundled.size).toBeGreaterThan(10);
    for (const name of [...bundled, 'vite', 'rolldown', 'earcut', 'pbf', 'murmurhash-js', '@maplibre/geojson-vt']) {
      expect(headings, name).toContain(`${name} ${version(name)}`);
    }
    for (const name of ['maplibre-gl', 'pmtiles', 'fflate', 'react', 'react-dom', 'scheduler', 'd3-zoom', '@fontsource/inter']) {
      expect(bundled, `${name} is in the module graph`).toContain(name);
    }
    expect(text).toContain('Copyright 2021 Protomaps LLC');
    expect(text).toContain('Copyright (c) 2023, MapLibre contributors');
  }, 120_000);
});
