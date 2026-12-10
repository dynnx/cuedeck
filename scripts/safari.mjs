// Builds CueDeck for Safari on iPhone and iPad: a copy of extension/ with a Safari manifest,
// then Apple's converter wraps it in an Xcode project (an app that carries the extension).
//
//   node scripts/safari.mjs            → build/safari/extension + build/safari/CueDeck/CueDeck.xcodeproj
//
// Safari has no side panel, offscreen documents, tab audio capture, context menus or keyboard
// commands, so the panel opens as the toolbar popup, and cards leave as .apkg files through the
// share sheet ("Open in AnkiMobile") instead of AnkiConnect. Content scripts can't run in the
// page's own world either, so content/hook.js (which watches the page's caption downloads) stays out.
//
// The iPhone app (ios/) carries build/safari/extension too; the converter's project is the
// stand-alone alternative. It is made once and reused (it points at build/safari/extension);
// --fresh makes it again, which is needed when extension/ gains a new top-level file or folder.
import { copyFileSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFiles } from './extension-files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'build', 'safari');
const EXT = path.join(OUT, 'extension');
const BUNDLE = process.env.CUEDECK_BUNDLE_ID || 'io.github.dynnx.cuedeck';

rmSync(EXT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const f of packageFiles(path.join(ROOT, 'extension'))) {
  mkdirSync(path.dirname(path.join(EXT, f)), { recursive: true });
  copyFileSync(path.join(ROOT, 'extension', f), path.join(EXT, f));
}

const mPath = path.join(EXT, 'manifest.json');
const m = JSON.parse(readFileSync(mPath, 'utf8'));
delete m.side_panel;
delete m.sandbox;
delete m.commands;
delete m.minimum_chrome_version;
if (m.content_security_policy) delete m.content_security_policy.sandbox;
if (m.options_ui) delete m.options_ui.open_in_tab;
// No MAIN-world content scripts in Safari: hook.js would patch only its own isolated copy of fetch.
m.content_scripts = m.content_scripts.filter((cs) => cs.world !== 'MAIN');
for (const cs of m.content_scripts) delete cs.match_about_blank;
const unsupported = new Set(['sidePanel', 'offscreen', 'tabCapture', 'contextMenus', 'declarativeNetRequestWithHostAccess']);
m.permissions = m.permissions.filter((p) => !unsupported.has(p));
m.action = { ...m.action, default_popup: 'sidepanel/index.html?popup=1' };
m.browser_specific_settings = { safari: { strict_min_version: '17.0' } };
writeFileSync(mPath, JSON.stringify(m, null, 2) + '\n');

// No Anki desktop on a phone: default to .apkg files.
const sPath = path.join(EXT, 'lib', 'settings.js');
const s = readFileSync(sPath, 'utf8');
const patched = s.replace("method: 'connect', // 'connect' | 'apkg'", "method: 'apkg', // 'connect' | 'apkg' (Safari build: apkg)");
if (patched === s) throw new Error('settings.js: anki.method default not found');
writeFileSync(sPath, patched);

// Things only the Chrome build needs.
for (const p of ['offscreen']) rmSync(path.join(EXT, p), { recursive: true, force: true });

const project = path.join(OUT, 'CueDeck', 'CueDeck.xcodeproj');
if (!existsSync(project) || process.argv.includes('--fresh')) {
  rmSync(path.join(OUT, 'CueDeck'), { recursive: true, force: true });
  execFileSync('xcrun', ['safari-web-extension-converter', EXT,
    '--project-location', OUT, '--app-name', 'CueDeck', '--bundle-identifier', BUNDLE,
    '--ios-only', '--swift', '--no-open', '--no-prompt', '--force'], { stdio: 'inherit' });
}
// Top-level files and folders the project doesn't know about are left out of the app.
const projectText = ['project.xcproj', 'project.pbxproj'].map((f) => path.join(project, f)).filter(existsSync).map((p) => readFileSync(p, 'utf8')).join('\n');
const unknown = readdirSync(EXT).filter((name) => !projectText.includes(`extension/${name}"`) && !projectText.includes(`extension/${name};`));
if (projectText && unknown.length) console.warn(`Not in the Xcode project: ${unknown.join(', ')}. Run again with --fresh.`);
// The converter capitalises the app's id from its name ("…CueDeck") but not the extension's;
// iOS needs the extension's id to start with the app's.
for (const f of ['project.xcproj', 'project.pbxproj']) {
  const p = path.join(project, f);
  if (!existsSync(p)) continue;
  const text = readFileSync(p, 'utf8');
  writeFileSync(p, text.replace(/("?PRODUCT_BUNDLE_IDENTIFIER"?\s*[:=]\s*"?)([\w.-]+?)(\.Extension)?("?[,;])/g, (m, a, id, ext, z) => `${a}${BUNDLE}${ext || ''}${z}`));
}
console.log(`Safari extension: ${EXT}\nXcode project: ${project}`);
