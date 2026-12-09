/**
 * `npm run test:py`: runs the Python tests (`python -m pytest pipeline/tests`) with the repository's venv.
 * It fails, never skips, when Python, the pinned version or the dependencies are missing (TESTING.md, "Python").
 * The checks live in `scripts/python.mjs`, shared with the `data*` scripts. DIORAMA_PYTHON overrides the interpreter path.
 */
import { runPython } from './python.mjs';

process.exit(runPython('test:py', ['-m', 'pytest', 'pipeline/tests', '-p', 'no:cacheprovider']));
