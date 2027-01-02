import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(root, 'src', 'engine', 'worker.js');
const dest = join(root, 'public', 'engine', 'worker.js');

await mkdir(dirname(dest), { recursive: true });
await copyFile(src, dest);
console.log('synced src/engine/worker.js -> public/engine/worker.js');
