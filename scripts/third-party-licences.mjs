/**
 * Third-party software notices (issue #38, design 3.4). A Vite plugin that writes
 * `third-party-licenses.txt` into the build: name, version, licence, full licence text and any NOTICE
 * file of every npm package whose code or files ship in the build.
 *
 * The list comes from the build itself, never from a hand-kept list:
 *
 * - every module of every chunk (JS and the CSS it imports), lazy chunks included;
 * - every emitted asset that comes from a package, such as the MapLibre worker (`?url`) and font files;
 * - Vite's and Rolldown's helper code, which the bundle carries as virtual modules;
 * - every package inlined in a prebuilt file the build ships, read from the `sources` of the file's
 *   sibling `.map`. MapLibre's `maplibre-gl.mjs` and worker inline earcut, pbf and 16 more this way.
 *
 * The build fails when a package's licence is not allowed (`software.allowed` in
 * `app/src/credits/inventory.json`; OFL-1.1 only for a shipped font package), when no licence text is
 * found, when the bundle emits a script asset of unknown origin, or when a `software.cut` marker is
 * missing. A self-check also fails it when the rendered file lacks an entry. A package that ships no
 * licence file needs an entry in `software.texts`, pinned to its exact version, with the text kept in
 * the repository. `software.cut` keeps a licence text only up to a marker: Vite's LICENSE.md goes on
 * with the licences of its own Node dependencies, which never reach the browser.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const INVENTORY_PATH = join(repoRoot, 'app', 'src', 'credits', 'inventory.json');

const LICENCE_FILE = /^(licen[sc]e|copying)(\.|-|$)/i;
const NOTICE_FILE = /^notice(\.|$)/i;
/** Separates entries in the written file. Licence texts use dashed rules, so this one uses `=`. */
const RULE = '='.repeat(79);

/** `path` with `/` separators and without a query, for any module id or file name. */
const clean = (path) => path.replace(/\\/g, '/').split('?')[0];

/** The directory of the package that owns `file` under `node_modules`, or undefined for the app's own files. */
export function packageDirOf(file) {
  const path = clean(file);
  if (path.startsWith('\0') || !path.includes('/node_modules/')) return undefined;
  for (let dir = dirname(path); dir.includes('/node_modules/'); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf-8')).name) return dir.replace(/\\/g, '/');
  }
  return undefined;
}

/** Where Node would find package `name` installed for code in `fromDir`. */
export function installedDir(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    if (basename(dir) !== 'node_modules') {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return candidate.replace(/\\/g, '/');
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** Names of the packages inlined in a prebuilt `file`, from the `sources` of its sibling `.map`. */
export function inlinedPackages(file) {
  const map = `${clean(file)}.map`;
  if (!existsSync(map)) return [];
  const names = new Set();
  for (const source of JSON.parse(readFileSync(map, 'utf-8')).sources ?? []) {
    const at = source.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const parts = source.slice(at + 'node_modules/'.length).split('/');
    names.add(parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]);
  }
  return [...names].sort();
}

/**
 * Virtual modules that bundle code of a package: Vite's preload helper and module preload polyfill,
 * and Rolldown's runtime. Any other virtual module fails the build until it is added here.
 */
export const VIRTUAL_PACKAGES = { '\0vite/': 'vite', '\0rolldown/': 'rolldown' };

/**
 * The files a Rollup or Rolldown bundle is made of, as absolute paths or virtual ids: every module of
 * every chunk, and the source file of every asset (relative to the Vite `root`).
 */
export function bundledFiles(bundle, root) {
  const files = [];
  for (const item of Object.values(bundle)) {
    if (item.type === 'chunk') files.push(...item.moduleIds);
    else files.push(...(item.originalFileNames ?? []).map((name) => resolve(root, name)));
  }
  return files;
}

/**
 * Emitted `.js` or `.mjs` assets with no source file, such as a worker bundle: the client build cannot
 * see their modules, so the plugin must have recorded them from the worker build (`api.worker`).
 */
export function unknownScriptAssets(bundle) {
  return Object.entries(bundle)
    .filter(([file, item]) => item.type === 'asset' && /\.m?js$/.test(file) && (item.originalFileNames ?? []).length === 0)
    .map(([file]) => file);
}

/**
 * The packages the `files` come from, as `{ dir, inside }`: each package itself, and the packages
 * inlined in its prebuilt files (`inside` names the prebuilt package and the range it declares). Throws when a virtual module
 * is unknown or an inlined package is not installed. `root` is where Vite and Rolldown are installed.
 */
export function collectPackages(files, root = repoRoot) {
  /** @type {Map<string, { dir: string, inside: Set<string> }>} */
  const dirs = new Map();
  const add = (dir, inside) => {
    const entry = dirs.get(dir) ?? { dir, inside: new Set() };
    if (inside) entry.inside.add(inside);
    dirs.set(dir, entry);
  };
  for (const file of files) {
    if (file.startsWith('\0')) {
      const prefix = Object.keys(VIRTUAL_PACKAGES).find((p) => file.startsWith(p));
      if (!prefix) throw new Error(`virtual module ${JSON.stringify(file)} is not mapped to a package in VIRTUAL_PACKAGES`);
      const dir = installedDir(VIRTUAL_PACKAGES[prefix], root);
      if (!dir) throw new Error(`${VIRTUAL_PACKAGES[prefix]} is not installed: its licence cannot be read`);
      add(dir);
      continue;
    }
    const dir = packageDirOf(file);
    if (!dir) continue;
    add(dir);
    const { name, version, dependencies = {} } = readManifest(dir);
    for (const inlined of inlinedPackages(file)) {
      if (inlined === name) continue;
      const found = installedDir(inlined, dir);
      if (!found) throw new Error(`${name} ${version} inlines ${inlined}, which is not installed: its licence cannot be read`);
      const range = dependencies[inlined];
      add(found, `${name} ${version} (${range ? `declares ${range}` : 'declares no range'})`);
    }
  }
  return [...dirs.values()];
}

function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'));
}

/** A text file with `\n` line ends and no surrounding blank lines. */
const readText = (path) => readFileSync(path, 'utf-8').replace(/\r\n?/g, '\n').trim();

/** An SPDX expression without its outer parentheses, for display. */
const bare = (expression) => expression.replace(/^\((.*)\)$/, '$1');

/** The SPDX licence of a manifest: `license` as a string, or the legacy `license.type`. */
function licenceOf(manifest) {
  const value = manifest.license;
  if (typeof value === 'string') return value.trim();
  if (value && typeof value.type === 'string') return value.type.trim();
  return '';
}

/**
 * The package entries of `found`, sorted by name, with licence text and NOTICE files read from the
 * installed package, or from `software.texts` when the package ships no licence file. A text with a
 * `software.cut` marker is kept up to the marker; throws when the marker is missing.
 */
export function readEntries(found, software, root = repoRoot) {
  const entries = new Map();
  for (const { dir, inside } of found) {
    const manifest = readManifest(dir);
    const key = `${manifest.name}@${manifest.version}`;
    const known = entries.get(key);
    if (known) {
      for (const i of inside) known.inside.add(i);
      continue;
    }
    const names = readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile()).sort();
    const licenceFiles = names.filter((n) => LICENCE_FILE.test(n));
    let text = licenceFiles.map((n) => readText(join(dir, n))).join('\n\n');
    const kept = software.texts[manifest.name];
    if (!text && kept && kept.version === manifest.version) text = readText(join(root, kept.file));
    const marker = software.cut?.[manifest.name];
    if (marker !== undefined) {
      const at = text.indexOf(marker);
      if (at < 0) throw new Error(`${manifest.name} ${manifest.version}: software.cut marker ${JSON.stringify(marker)} is not in its licence text`);
      text = text.slice(0, at).trim();
    }
    entries.set(key, {
      name: manifest.name,
      version: manifest.version,
      licence: licenceOf(manifest),
      dir,
      text,
      notices: names.filter((n) => NOTICE_FILE.test(n)).map((n) => readText(join(dir, n))),
      inside: new Set(inside),
    });
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/**
 * Whether an SPDX expression is allowed: a single ID in `allowed`, or `A OR B` with at least one
 * allowed alternative. `AND`, `WITH` and anything else are refused.
 */
export function licenceAllowed(expression, allowed) {
  const ids = expression.replace(/^\((.*)\)$/, '$1').split(/\s+OR\s+/);
  if (ids.some((id) => !/^[A-Za-z0-9.+-]+$/.test(id))) return false;
  return ids.some((id) => allowed.includes(id));
}

/** What is wrong with `entries`: a refused licence or a missing licence text, one line each. */
export function problems(entries, software, fontPackages) {
  const out = [];
  for (const e of entries) {
    const allowed = fontPackages.includes(e.name) ? [...software.allowed, 'OFL-1.1'] : software.allowed;
    if (!e.licence) out.push(`${e.name} ${e.version}: no licence in package.json`);
    else if (!licenceAllowed(e.licence, allowed)) out.push(`${e.name} ${e.version}: licence ${e.licence} is not allowed`);
    if (!e.text) out.push(`${e.name} ${e.version}: no licence text found; add it to software.texts in inventory.json, pinned to this version`);
    if ([e.text, ...e.notices].some((t) => t.includes(RULE))) out.push(`${e.name} ${e.version}: its text contains the entry separator`);
  }
  return out;
}

/** The heading line of an entry in the written file. */
export const heading = (e) => `${e.name} ${e.version}`;

/** The text of `third-party-licenses.txt`. */
export function render(entries) {
  const lines = [
    'DIORAMA: third-party software',
    '',
    'This build of DIORAMA ships code and files from the npm packages below. Each keeps its own licence.',
    'For each package: name, version, licence (SPDX), the licence text, and its NOTICE file when it has one.',
    'The build writes this file from the modules it bundled. Datasets are credited in the app.',
    '"Inlined in" marks a package that ships inside another package\'s prebuilt file, with the range that',
    'package declares. The version shown is the installed copy, which may differ from the one built in.',
    '',
    `Packages: ${entries.length}`,
    ...entries.map((e) => `  ${heading(e)} (${bare(e.licence)})`),
  ];
  for (const e of entries) {
    lines.push('', RULE, heading(e), `Licence: ${bare(e.licence)}`);
    if (e.inside.size > 0) {
      lines.push(`Inlined in: ${[...e.inside].sort().join(', ')}`, 'Version shown: the installed copy, which may differ from the one built in.');
    }
    lines.push('', e.text);
    for (const notice of e.notices) lines.push('', 'NOTICE:', '', notice);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Self-check of `render`: entries with no section that carries their heading, licence text and NOTICE
 * files. It cannot find a package the scan missed; the real-build test in
 * `app/test/third-party-licences.test.ts` checks that independently.
 */
export function missingFrom(text, entries) {
  const sections = text.split(`\n${RULE}\n`).slice(1);
  return entries
    .filter((e) => !sections.some((s) => s.startsWith(`${heading(e)}\n`) && s.includes(e.text) && e.notices.every((n) => s.includes(n))))
    .map(heading);
}

/** The `software` block and shipped font packages of the inventory. */
export function readInventory(path = INVENTORY_PATH) {
  const inventory = JSON.parse(readFileSync(path, 'utf-8'));
  const software = inventory.software;
  const fontPackages = inventory.fonts.filter((f) => f.status === 'shipped' && f.package).map((f) => f.package);
  return { software, fontPackages };
}

/**
 * The Vite plugin. It runs once per client build, after every chunk and asset is known.
 *
 * A worker Vite bundles itself (`new Worker(new URL(...))`, such as the engine worker of #56) reaches the
 * client bundle as a script asset with no source file. Its own build is a separate Rolldown run that ends
 * first: the plugin `worker()` returns goes into `worker.plugins` and records the modules of each worker
 * chunk, and the client build scans them as its own. A script asset that no worker build recorded still
 * fails the build.
 */
export default function thirdPartyLicences({ inventory = INVENTORY_PATH } = {}) {
  let root = process.cwd();
  /** Worker chunk file name to the modules it bundles. */
  const workers = new Map();
  return {
    name: 'diorama:third-party-licences',
    apply: 'build',
    api: {
      worker() {
        return {
          name: 'diorama:third-party-licences-worker',
          apply: 'build',
          generateBundle(_options, bundle) {
            for (const item of Object.values(bundle)) if (item.type === 'chunk') workers.set(item.fileName, item.moduleIds);
          },
        };
      },
    },
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      const { software, fontPackages } = readInventory(inventory);
      const unknown = unknownScriptAssets(bundle);
      const fromWorkers = unknown.filter((file) => workers.has(file)).flatMap((file) => workers.get(file));
      const unseen = unknown.filter((file) => !workers.has(file));
      if (unseen.length > 0) this.error(`third-party licences: script assets with no source file: ${unseen.join(', ')}`);
      const entries = readEntries(collectPackages([...bundledFiles(bundle, root), ...fromWorkers]), software);
      if (entries.length === 0) this.error('third-party licences: the build bundled no npm package; the scan is broken');
      const wrong = problems(entries, software, fontPackages);
      if (wrong.length > 0) this.error(`third-party licences:\n  ${wrong.join('\n  ')}`);
      const text = render(entries);
      const missing = missingFrom(text, entries);
      if (missing.length > 0) this.error(`third-party licences: self-check failed, missing from ${software.file}: ${missing.join(', ')}`);
      this.emitFile({ type: 'asset', fileName: software.file, source: text });
    },
  };
}
