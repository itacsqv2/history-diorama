import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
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
  unknownScriptAssets,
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
    const range = JSON.parse(readFileSync(`${NM}/maplibre-gl/package.json`, 'utf-8')).dependencies.earcut;
    expect(found.find((f) => f.dir === `${NM}/earcut`)?.inside).toEqual(new Set([`maplibre-gl ${version} (declares ${range})`]));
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

  it('the self-check of render reports an entry missing from the text, or listed without its text or NOTICE', () => {
    const a = entry({ name: 'a', text: 'A licence' });
    const b = entry({ name: 'b', text: 'B licence', notices: ['B notice'] });
    expect(missingFrom(render([a, b]), [a, b])).toEqual([]);
    expect(missingFrom(render([a]), [a, b])).toEqual(['b 1.0.0']);
    expect(missingFrom(render([a, { ...b, notices: [] }]), [a, b])).toEqual(['b 1.0.0']);
    expect(missingFrom(render([a, { ...b, text: 'other' }]), [a, b])).toEqual(['b 1.0.0']);
    // The package list at the top is not enough: the entry needs its own section.
    expect(missingFrom(render([a]).replace('Packages: 1', 'Packages: 1\n  b 1.0.0'), [a, b])).toEqual(['b 1.0.0']);
  });

  it('keeps a software.cut text up to its marker, and fails when the marker is missing', () => {
    const dir = fakePackage({ 'LICENSE.md': '# Core\nMIT text\n\n# Licenses of bundled dependencies\nOther text' });
    const cut: Software = { ...software, cut: { fake: '# Licenses of bundled dependencies' } };
    expect(readEntries([{ dir, inside: new Set() }], cut)[0].text).toBe('# Core\nMIT text');
    const absent: Software = { ...software, cut: { fake: '# Not there' } };
    expect(() => readEntries([{ dir, inside: new Set() }], absent)).toThrow('software.cut marker "# Not there" is not in its licence text');
  });

  it('ignores a licence directory and reads only licence files', () => {
    const dir = fakePackage({ LICENSE: 'MIT text' });
    mkdirSync(join(dir, 'licenses'));
    expect(readEntries([{ dir, inside: new Set() }], software)[0].text).toBe('MIT text');
  });

  it('names script assets with no source file, which the scan cannot see into', () => {
    const bundle = {
      'assets/w.mjs': { type: 'asset' as const, originalFileNames: ['../node_modules/x/w.mjs'] },
      'assets/worker-abc.js': { type: 'asset' as const, originalFileNames: [] },
      'assets/blob.mjs': { type: 'asset' as const },
      'third-party-licenses.txt': { type: 'asset' as const, originalFileNames: [] },
      'assets/index.js': { type: 'chunk' as const },
    };
    expect(unknownScriptAssets(bundle)).toEqual(['assets/worker-abc.js', 'assets/blob.mjs']);
  });

  it('shows an OR licence without its outer parentheses', () => {
    const text = render([entry({ licence: '(MIT OR Apache-2.0)' })]);
    expect(text).toContain('  fake 1.0.0 (MIT OR Apache-2.0)\n');
    expect(text).toContain('Licence: MIT OR Apache-2.0\n');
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

  it('scans a worker bundle its worker plugin recorded, and still fails on one it did not (#56)', () => {
    type Hooks = { configResolved(c: { root: string }): void; generateBundle(this: object, o: object, b: object): void };
    const dir = fakePackage({ LICENSE: 'GPL text' }, { name: 'fake', version: '1.0.0', license: 'GPL-3.0' });
    const plugin = thirdPartyLicences();
    const client = plugin as unknown as Hooks;
    const worker = plugin.api.worker() as unknown as Hooks;
    client.configResolved({ root: ROOT });
    const context = {
      error: (message: string) => {
        throw new Error(message);
      },
      emitFile: () => {},
    };
    // The worker build ends first and bundles a package; the client build sees only a script asset.
    worker.generateBundle.call(context, {}, { 'assets/engine.worker-abc.js': { type: 'chunk', fileName: 'assets/engine.worker-abc.js', moduleIds: [join(dir, 'src', 'index.js')] } });
    const bundle = {
      'assets/index.js': { type: 'chunk', moduleIds: [`${NM}/react/index.js`] },
      'assets/engine.worker-abc.js': { type: 'asset', originalFileNames: [] },
    };
    // The package inside the worker is checked: its refused licence fails the client build.
    expect(() => client.generateBundle.call(context, {}, bundle)).toThrow('fake 1.0.0: licence GPL-3.0 is not allowed');
    const unrecorded = { ...bundle, 'assets/other-worker.js': { type: 'asset', originalFileNames: [] } };
    expect(() => client.generateBundle.call(context, {}, unrecorded)).toThrow('script assets with no source file: assets/other-worker.js');
  });
});

describe('third-party licences: the real build', () => {
  it('lists exactly the packages the emitted source maps and MapLibre’s prebuilt files name', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'diorama-licences-build-'));
    await build({
      root: join(ROOT, 'app'),
      configFile: join(ROOT, 'app', 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true, copyPublicDir: false, sourcemap: true },
    });
    const assets = readdirSync(join(outDir, 'assets'));
    expect(assets.some((f) => /^maplibre-gl-worker-.*\.mjs$/.test(f)), 'the MapLibre worker is an asset of the build').toBe(true);

    // Expected set, independent of the plugin's module scan: the packages the emitted source maps name...
    const fromPath = (source: string) => {
      const p = source.slice(source.lastIndexOf('node_modules/') + 13).split('/');
      return p[0].startsWith('@') ? `${p[0]}/${p[1]}` : p[0];
    };
    const expected = new Set(assets.filter((f) => f.endsWith('.map'))
      .flatMap((f) => JSON.parse(readFileSync(join(outDir, 'assets', f), 'utf-8')).sources as string[])
      .map((src) => src.replace(/\\/g, '/')).filter((src) => src.includes('node_modules/')).map(fromPath));
    expect(expected).toContain('maplibre-gl');
    // ...the packages MapLibre's prebuilt main file and worker carry, read from MapLibre's own maps...
    for (const file of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs']) {
      for (const name of inlinedPackages(`${NM}/maplibre-gl/dist/${file}`)) expected.add(name);
    }
    // ...the font packages whose files the build copies, and the Vite and Rolldown helpers, which no source map names.
    for (const name of fontPackages) {
      if (assets.some((f) => f.startsWith(`${name.split('/')[1]}-`))) expected.add(name);
    }
    expected.add('vite').add('rolldown');

    const text = readFileSync(join(outDir, software.file), 'utf-8');
    const headings = text.split('\n').filter((_line, i, all) => all[i - 1] === '='.repeat(79));
    const version = (name: string) => JSON.parse(readFileSync(join(NM, name, 'package.json'), 'utf-8')).version;
    expect(headings.sort()).toEqual([...expected].map((name) => `${name} ${version(name)}`).sort());
    for (const name of ['maplibre-gl', 'pmtiles', 'fflate', 'react', 'react-dom', 'scheduler', 'd3-zoom', 'earcut', '@fontsource/inter']) {
      expect(expected, name).toContain(name);
    }
    expect(text).toContain('Copyright 2021 Protomaps LLC');
    expect(text).toContain('Copyright (c) 2023, MapLibre contributors');
    // software.cut: Vite's own licence stays, the licences of its Node dependencies do not.
    expect(text).toContain('Vite is released under the MIT license');
    expect(text).not.toContain('# Licenses of bundled dependencies');
    expect(text).toMatch(/^Inlined in: maplibre-gl \S+ \(declares \^3\.\d+\.\d+\)$/m);
  }, 120_000);
});
