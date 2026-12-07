// Pruebas de paridad JS ↔ Python y de no repintado, en Node (v18+):
//   node tests/parity.test.mjs
// Opcional: CAE_FULL=<carpeta de dev/make_fixtures.py --full> para ver la primera vela distinta.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runParity, runNoRepaint } from './parity-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, 'fixtures', 'parity.json'), 'utf8'));
const fullDir = process.env.CAE_FULL;
const full = (name) => {
  const f = fullDir && join(fullDir, `${name}.json`);
  return f && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const log = (s) => console.log(s);

console.log(`Paridad con la referencia Python (numpy ${fixture.numpy}, pandas ${fixture.pandas})`);
const f1 = await runParity(fixture, log, full);
console.log('\nNo repintado (recálculo con historial truncado)');
const f2 = runNoRepaint(log);
const total = f1 + f2;
console.log(total ? `\n✗ ${total} comprobaciones fallidas` : '\n✓ Todo idéntico: mismos resultados que Python y cero repintado');
process.exit(total ? 1 : 0);
