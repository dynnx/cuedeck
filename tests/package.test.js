// The extension zip (scripts/package.mjs, scripts/extension-files.mjs): every file the extension
// loads is in it, and nothing that isn't part of the extension.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { packageFiles, missingReferences, makeZip, storeContents } from '../scripts/extension-files.mjs';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../extension');

test('every file the extension references is packaged', () => {
  const missing = missingReferences(EXT);
  assert.deepEqual(missing, [], missing.map((m) => `${m.from}: ${m.ref}`).join('\n'));
});

test('the package is the extension and only the extension', () => {
  const files = packageFiles(EXT);
  assert.ok(files.includes('manifest.json'));
  assert.ok(files.includes('background.js'));
  for (const f of files) {
    assert.doesNotMatch(f, /(^|\/)\.|node_modules|(^|\/)tests?\/|\.test\.js$|Thumbs\.db/, f);
  }
  assert.ok(!files.includes('icons/icon.svg'), 'icon.svg is source art for scripts/make-icons.mjs');
});

test('the Chrome Web Store package has no GPL voice and no remote code address', async () => {
  const files = packageFiles(EXT, { store: true });
  assert.ok(!files.some((f) => f.startsWith('vendor/kokoro/')));
  assert.ok(files.includes('vendor/ort/ort-wasm-simd-threaded.asyncify.wasm'), 'Whisper still needs its runtime');
  const missing = missingReferences(EXT, files).map((m) => m.ref);
  assert.ok(missing.every((r) => r.includes('vendor/kokoro/')), missing.join(' '));
  const zip = await JSZip.loadAsync(await makeZip(EXT, { files, contents: storeContents, level: 1 }));
  for (const f of files.filter((x) => /\.m?js$/.test(x))) {
    assert.doesNotMatch(await zip.file(f).async('string'), /cdn\.jsdelivr\.net|unpkg\.com|cdnjs\./, f);
  }
});

function fixture(tree) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-pkg-'));
  for (const [f, text] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

test('missing files are found wherever they are referenced', () => {
  const dir = fixture({
    'manifest.json': JSON.stringify({
      icons: { 16: 'icons/16.png', 48: 'icons/48.png' },
      background: { service_worker: 'bg.js' },
      side_panel: { default_path: 'panel/index.html' },
      content_scripts: [{ js: ['content/a.js'], css: ['content/gone.css'] }],
    }),
    'icons/16.png': '',
    'bg.js': "const u = chrome.runtime.getURL('offscreen/page.html');\ncreateDocument({ url: 'offscreen/other.html' });",
    'content/a.js': '',
    'panel/index.html': '<link rel="stylesheet" href="../ui/base.css"><script type="module" src="app.js"></script><a href="https://example.com">x</a>',
    'panel/app.js': "import { a } from '../lib/a.js';\nimport { b } from './b.js';\nconst m = await import('../vendor/m.mjs');\nconst s = new URL('../preview/s.html', import.meta.url);\nconst cm = 'vendor/cmaps/';",
    'panel/style.css': '.x { background: url("img/bg.png") } .y { background: url(data:image/png;base64,AA==) }',
    'lib/a.js': '',
    'vendor/lib.min.js': 'import("./chunk.js");',
    '.DS_Store': '',
    'lib/.hidden': '',
  });
  try {
    const files = packageFiles(dir);
    assert.ok(!files.includes('.DS_Store') && !files.includes('lib/.hidden'));
    const got = missingReferences(dir, files).map((m) => `${m.from} -> ${m.ref}`).sort();
    assert.deepEqual(got, [
      'bg.js -> offscreen/other.html',
      'bg.js -> offscreen/page.html',
      'manifest.json -> content/gone.css',
      'manifest.json -> icons/48.png',
      'panel/app.js -> ../preview/s.html',
      'panel/app.js -> ../vendor/m.mjs',
      'panel/app.js -> ./b.js',
      'panel/app.js -> vendor/cmaps/',
      'panel/index.html -> ../ui/base.css',
      'panel/style.css -> img/bg.png',
      'vendor/lib.min.js -> ./chunk.js',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paths are matched case-sensitively', () => {
  const dir = fixture({ 'manifest.json': JSON.stringify({ icons: { 16: 'Icons/16.png' } }), 'icons/16.png': '' });
  try {
    assert.deepEqual(missingReferences(dir), [{ from: 'manifest.json', ref: 'Icons/16.png' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the zip has the files at its root, without folder entries', async () => {
  const dir = fixture({ 'manifest.json': '{}', 'lib/a.js': 'x', '.DS_Store': '' });
  try {
    const zip = await JSZip.loadAsync(await makeZip(dir, { level: 1 }));
    assert.deepEqual(Object.keys(zip.files).sort(), ['lib/a.js', 'manifest.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
