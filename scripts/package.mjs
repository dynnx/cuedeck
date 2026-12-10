// Zips extension/ into dist/cuedeck-<version>.zip for loading or sharing by hand (the release
// Action uploads the same zip). This does not upload anything anywhere.
//
// It stops without writing the zip when a file the extension loads is missing from it
// (scripts/extension-files.mjs; tests/package.test.js runs the same check).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFiles, missingReferences, makeZip } from './extension-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = path.join(root, 'extension');
const { version } = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));

const files = packageFiles(ext);
const missing = missingReferences(ext, files);
if (missing.length) {
  console.error('Not packaged: these files are referenced but missing from extension/:');
  for (const { from, ref } of missing) console.error(`  ${from}: ${ref}`);
  process.exit(1);
}

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', `cuedeck-${version}.zip`);
const buf = await makeZip(ext, { files });
fs.writeFileSync(out, buf);
console.log(`${path.relative(root, out)}  ${(buf.length / 1048576).toFixed(1)} MB, ${files.length} files`);
