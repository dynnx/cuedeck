// What goes into the extension zip (scripts/package.mjs, the release Action, the Safari build),
// and a check that every file the extension loads is in it: files named in manifest.json, the
// src/href of every page, relative imports, chrome.runtime.getURL paths and other extension paths
// in the code, and url()s in the CSS. Paths are compared case-sensitively, as Chrome on Linux and
// Windows' zip tools do, so "Icons/16.png" against icons/16.png is caught on a Mac too.
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

// Source art for scripts/make-icons.mjs; nothing in the extension loads it.
export const LEAVE_OUT = new Set(['icons/icon.svg']);
const junk = (name) => name.startsWith('.') || name === 'Thumbs.db' || name === 'desktop.ini' || name.endsWith('~');

/** The files to ship, as sorted "dir/file" paths relative to `ext`. */
export function packageFiles(ext, { store = false } = {}) {
  const out = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (junk(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(ext, full).split(path.sep).join('/');
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && !LEAVE_OUT.has(rel)) out.push(rel);
    }
  })(ext);
  return (store ? out.filter((f) => !STORE_LEAVES_OUT.some((d) => f.startsWith(d))) : out).sort();
}

// The Chrome Web Store package. It has no natural lesson voice: its phonemizer contains eSpeak NG
// (GPL-3.0), and extension/study/kokoro-voice.js falls back to the computer's voice without it.
const STORE_LEAVES_OUT = ['vendor/kokoro/'];

// transformers.js names a CDN as where its WebAssembly would come from by default. CueDeck always
// points it at vendor/ort, but the store's review looks for remote code, so the address goes too.
const CDN = /https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@\$\{[^}]*\}\/dist\//g;

/** A file's contents as the store package has them. */
export function storeContents(file, data) {
  return file === 'vendor/transformers.min.js' ? Buffer.from(data.toString('utf8').replace(CDN, '/vendor/ort/')) : data;
}

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|$)/i; // https:, data:, chrome:, mailto:, //host, #id

function manifestRefs(m) {
  const refs = [];
  const add = (v) => { if (typeof v === 'string') refs.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(add); };
  add(m.icons);
  add(m.action?.default_icon);
  add(m.action?.default_popup);
  add(m.side_panel?.default_path);
  add(m.background?.service_worker);
  add(m.background?.scripts);
  add(m.background?.page);
  for (const cs of m.content_scripts || []) { add(cs.js); add(cs.css); }
  add(m.options_ui?.page);
  add(m.options_page);
  add(m.devtools_page);
  add(m.chrome_url_overrides);
  add(m.sandbox?.pages);
  for (const w of m.web_accessible_resources || []) add((w.resources || []).filter((r) => !r.includes('*')));
  return refs;
}

// Each returns [ref, base] pairs: base 'file' resolves next to the file, 'root' from the extension root.
function htmlRefs(text) {
  const refs = [];
  for (const [, , v] of text.matchAll(/\s(src|href)\s*=\s*["']([^"']*)["']/gi)) refs.push([v, 'file']);
  return refs;
}

function cssRefs(text) {
  const refs = [];
  for (const [, v] of text.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/g)) refs.push([v, 'file']);
  for (const [, v] of text.matchAll(/@import\s+["']([^"']+)["']/g)) refs.push([v, 'file']);
  return refs;
}

function jsRefs(text, topDirs, vendored) {
  const refs = [];
  const spec = (v) => { if (/^\.{1,2}\//.test(v)) refs.push([v, 'file']); };
  for (const [, v] of text.matchAll(/\b(?:import|export)\b[^'"`;()]*?\bfrom\s*["']([^"']+)["']/g)) spec(v);
  for (const [, v] of text.matchAll(/\bimport\s*["']([^"']+)["']/g)) spec(v);
  for (const [, v] of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) spec(v);
  if (vendored) return refs; // minified libraries: only their real imports
  for (const [, v] of text.matchAll(/new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url/g)) spec(v);
  for (const [, v] of text.matchAll(/getURL\(\s*["']([^"']+)["']/g)) refs.push([v, 'root']);
  // Other extension paths in strings: 'offscreen/offscreen.html', 'vendor/pdfjs/cmaps/', '../options/options.html#sync'.
  // A folder ("dir/") counts only when its top folder is one of the extension's.
  for (const [, v] of text.matchAll(/["']((?:\.{1,2}\/)*[\w-]+\/[\w./-]*?(?:\.(?:html|m?js|css|json|png|jpe?g|gif|svg|webp|wasm|bcmap|txt)|\/)(?:[?#][^"']*)?)["']/g)) {
    if (/^\.{1,2}\//.test(v)) refs.push([v, 'file']);
    else if (!v.endsWith('/') || topDirs.has(v.split('/')[0])) refs.push([v, 'root']);
  }
  return refs;
}

/**
 * Every reference that doesn't resolve to a packaged file (or, for "dir/", to a folder with files
 * in it): [{ from, ref }], empty when all is well. `files` defaults to packageFiles(ext).
 */
export function missingReferences(ext, files = packageFiles(ext)) {
  const have = new Set(files);
  const dirs = new Set(files.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/') + '/')));
  const topDirs = new Set([...dirs].filter((d) => d.split('/').length === 2).map((d) => d.slice(0, -1)));
  const missing = [];
  const seen = new Set();
  const resolve = (from, ref, base) => {
    if (EXTERNAL.test(ref)) return;
    const clean = ref.replace(/[?#].*$/, '');
    if (!clean) return;
    const joined = clean.startsWith('/') ? clean.slice(1) : path.posix.join(base === 'root' ? '' : path.posix.dirname(from), clean);
    const norm = path.posix.normalize(joined);
    const ok = !norm.startsWith('..') && (clean.endsWith('/') ? dirs.has(norm.endsWith('/') ? norm : norm + '/') : have.has(norm));
    if (!ok && !seen.has(from + '\n' + ref)) { seen.add(from + '\n' + ref); missing.push({ from, ref }); }
  };

  if (!have.has('manifest.json')) return [{ from: '(package)', ref: 'manifest.json' }];
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  for (const ref of manifestRefs(manifest)) resolve('manifest.json', ref, 'root');

  for (const f of files) {
    const ext_ = path.extname(f);
    if (!['.html', '.htm', '.css', '.js', '.mjs'].includes(ext_)) continue;
    const text = fs.readFileSync(path.join(ext, f), 'utf8');
    const refs = ext_ === '.css' ? cssRefs(text)
      : ext_.startsWith('.htm') ? htmlRefs(text)
        : jsRefs(text, topDirs, f.startsWith('vendor/'));
    for (const [ref, base] of refs) resolve(f, ref, base);
  }
  return missing;
}

/** The zip: packaged files at its root (manifest.json at the top, as Chrome expects). */
export async function makeZip(ext, { files = packageFiles(ext), level = 9, contents = (f, data) => data } = {}) {
  const zip = new JSZip();
  for (const f of files) zip.file(f, contents(f, fs.readFileSync(path.join(ext, f))), { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level } });
}
