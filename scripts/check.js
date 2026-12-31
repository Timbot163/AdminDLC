import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['src', 'scripts', 'site', 'test'];

function collect(directory, files = []) {
  if (!fs.existsSync(directory)) return files;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) collect(fullPath, files);
    else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) files.push(fullPath);
  }
  return files;
}

const files = TARGETS.flatMap((target) => collect(path.join(ROOT, target)));
let failed = 0;

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    console.error(`✗ ${path.relative(ROOT, file)}`);
    console.error(result.stderr.trim());
  }
}

if (failed > 0) {
  console.error(`Проверка синтаксиса не пройдена: ${failed} файл(ов).`);
  process.exit(1);
}

console.log(`Синтаксис в порядке: проверено ${files.length} файл(ов).`);
