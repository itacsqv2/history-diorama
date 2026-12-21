/**
 * Runs the pipeline's Python with the repository's venv: `node scripts/python.mjs <label> <python args...>`.
 * `test:py`, `data`, `data:fixtures` and `data:refresh` share it (TESTING.md, "Python").
 *
 * Before running, it checks that the interpreter starts, is the pinned version, imports every pinned
 * dependency at exactly the version in `pipeline/requirements.txt` (`pipeline/pins.py`), and that GDAL
 * (through pyogrio) has the PMTiles driver. Any failure prints
 * `<label> FAILED`, the setup steps, and exits 1, so verify stops instead of skipping.
 * DIORAMA_PYTHON overrides the interpreter path.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');
const pinned = readFileSync(join(root, 'pipeline', '.python-version'), 'utf8').trim();
const venv = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

const IMPORTS = 'import jsonschema, pytest, numpy, shapely, pyogrio, pmtiles, mapbox_vector_tile, pygplates';
const PMTILES = "import pyogrio, sys; sys.exit(0 if 'w' in pyogrio.list_drivers().get('PMTiles', '') else 3)";

export function runPython(label, args) {
  const python = process.env.DIORAMA_PYTHON || venv;
  const fail = (reason) => {
    console.error(`${label} FAILED: ${reason}
One-time setup, from the repository root (TESTING.md, "Python"):
  python -m venv .venv          # with Python ${pinned}
  .venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
  .venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux`);
    return 1;
  };
  const run = (a, opts = {}) => spawnSync(python, a, { cwd: root, encoding: 'utf8', ...opts });

  if (!process.env.DIORAMA_PYTHON && !existsSync(venv)) return fail(`no virtual environment at ${venv}`);
  const version = run(['-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
  if (version.error || version.status !== 0) return fail(`cannot run ${python}`);
  if (version.stdout.trim() !== pinned) return fail(`${python} is Python ${version.stdout.trim()}, the pinned version is ${pinned}`);
  const deps = run(['-c', IMPORTS]);
  if (deps.status !== 0) return fail(`dependencies missing in ${python}: ${deps.stderr.trim().split('\n').at(-1)}`);
  const pins = run(['-m', 'pipeline.pins']);
  if (pins.status !== 0) return fail(`installed packages differ from pipeline/requirements.txt:\n  ${pins.stderr.trim().split('\n').join('\n  ')}\nRerun the pip install line below.`);
  if (run(['-c', PMTILES]).status !== 0) return fail(`GDAL in ${python} has no writable PMTiles driver (pyogrio)`);

  const result = run(args, { stdio: 'inherit', env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } });
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [label, ...args] = process.argv.slice(2);
  if (!label || args.length === 0) {
    console.error('usage: node scripts/python.mjs <label> <python args...>');
    process.exit(2);
  }
  process.exit(runPython(label, args));
}
