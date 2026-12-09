/**
 * `npm run test:py`: runs the Python tests (`python -m pytest pipeline/tests`) with the repository's venv.
 * It fails, never skips, when Python, the pinned version or the dependencies are missing (TESTING.md, "Python").
 * DIORAMA_PYTHON overrides the interpreter path.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const pinned = readFileSync(join(root, '.python-version'), 'utf8').trim();
const venv = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.DIORAMA_PYTHON || venv;

function fail(reason) {
  console.error(`test:py FAILED: ${reason}
One-time setup, from the repository root (TESTING.md, "Python"):
  python -m venv .venv          # with Python ${pinned}
  .venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
  .venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux`);
  process.exit(1);
}

const run = (args, opts = {}) => spawnSync(python, args, { cwd: root, encoding: 'utf8', ...opts });

if (!process.env.DIORAMA_PYTHON && !existsSync(venv)) fail(`no virtual environment at ${venv}`);
const version = run(['-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
if (version.error || version.status !== 0) fail(`cannot run ${python}`);
if (version.stdout.trim() !== pinned) fail(`${python} is Python ${version.stdout.trim()}, the pinned version is ${pinned}`);
const deps = run(['-c', 'import jsonschema, pytest']);
if (deps.status !== 0) fail(`dependencies missing in ${python}: ${deps.stderr.trim().split('\n').at(-1)}`);

const tests = run(['-m', 'pytest', 'pipeline/tests', '-p', 'no:cacheprovider'], {
  stdio: 'inherit',
  env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
});
process.exit(tests.status ?? 1);
