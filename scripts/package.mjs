// Zips extension/ into dist/cuedeck-<version>.zip for loading or sharing by hand (the release
// Action uploads the same zip). This does not upload anything anywhere.
//
// --store writes dist/cuedeck-store-<version>.zip instead, the one for the Chrome Web Store
// (docs/STORE.md): the same extension without the natural lesson voice and with no CDN address in it.
//
// It stops without writing the zip when a file the extension loads is missing from it
// (scripts/extension-files.mjs; tests/package.test.js runs the same check).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFiles, missingReferences, makeZip, storeContents } from './extension-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = path.join(root, 'extension');
const { version } = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));

const store = process.argv.includes('--store');
const files = packageFiles(ext, { store });
// The voice's files are missing from the store package on purpose; kokoro-voice.js checks for them.
const missing = missingReferences(ext, files).filter((m) => !(store && m.ref.includes('vendor/kokoro/')));
if (missing.length) {
  console.error('Not packaged: these files are referenced but missing from extension/:');
  for (const { from, ref } of missing) console.error(`  ${from}: ${ref}`);
  process.exit(1);
}

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', `cuedeck-${store ? 'store-' : ''}${version}.zip`);
const buf = await makeZip(ext, { files, contents: store ? storeContents : undefined });
fs.writeFileSync(out, buf);
console.log(`${path.relative(root, out)}  ${(buf.length / 1048576).toFixed(1)} MB, ${files.length} files`);
