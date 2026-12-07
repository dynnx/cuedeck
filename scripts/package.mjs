// Zips extension/ into dist/cuedeck-<version>.zip for loading or sharing by hand.
// This does not upload anything anywhere.
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ext = path.join(root, 'extension');
const { version } = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
const zip = new JSZip();

function add(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (name === '.DS_Store') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) add(full);
    else zip.file(path.relative(ext, full).split(path.sep).join('/'), fs.readFileSync(full));
  }
}
add(ext);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', `cuedeck-${version}.zip`);
const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
fs.writeFileSync(out, buf);
console.log(`${path.relative(root, out)}  ${(buf.length / 1048576).toFixed(1)} MB, ${Object.keys(zip.files).length} files`);
