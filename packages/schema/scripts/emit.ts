/** `npm run schema:emit`: writes the JSON Schema copies the Python pipeline reads. */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emitSchemas } from '../src/emit.ts';

const dir = join(import.meta.dirname, '..', 'json');
mkdirSync(dir, { recursive: true });
for (const f of readdirSync(dir)) if (f.endsWith('.schema.json')) rmSync(join(dir, f));
for (const [name, content] of Object.entries(emitSchemas())) writeFileSync(join(dir, name), content);
console.log(`wrote ${Object.keys(emitSchemas()).length} schemas to ${dir}`);
