// The Zed extension keeps its own copies of the queries (Zed reads them from
// the extension, not from the grammar). They must match the grammar's.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const zed = join(root, '../zed-extension/languages/jotl');
let failed = false;
for (const name of ['highlights.scm', 'injections.scm']) {
  const ours = readFileSync(join(root, 'queries', name), 'utf8');
  const theirs = readFileSync(join(zed, name), 'utf8');
  if (ours !== theirs) {
    console.error(`packages/zed-extension/languages/jotl/${name} differs from queries/${name}; copy it over.`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log('zed-queries: the Zed extension’s queries match.');
