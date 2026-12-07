// Writes tests/fixtures/sync-sample.json: a whole cuedeck-sync.json (docs/SYNC.md) made by the
// extension's own sync code, for the iPhone app's tests to decode.
//
//   node scripts/make-sync-fixture.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleCards } from '../extension/lib/anki-render.js';
import { buildLocalDoc, mergeDocs } from '../extension/lib/sync.js';
import { DEFAULTS } from '../extension/lib/settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

export function fixtureDoc() {
  const { source, cards } = sampleCards();
  const pick = (id) => cards.find((c) => c.id === id);
  const set = {
    id: 'set-photosynthesis', key: 'yt:CueDeckDemo', deckName: '',
    source: { kind: 'youtube', ...source, channel: 'Science Explained' },
    createdAt: FIXTURE_NOW - 3600000, updatedAt: FIXTURE_NOW - 60000,
    // basic with a cycle diagram, both ways, cloze with c1 and c2 (c2 has a hint)
    cards: [pick('demo-8'), pick('demo-3'), pick('demo-2'), { ...pick('demo-1'), selected: false }],
  };
  const local = buildLocalDoc([set], {
    template: DEFAULTS.anki.deck, design: DEFAULTS.design, designUpdated: FIXTURE_NOW - 3600000,
    tombstones: { 'set-deleted': FIXTURE_NOW - 86400000 }, now: FIXTURE_NOW,
  });
  return mergeDocs(local, null, FIXTURE_NOW).doc;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(ROOT, 'tests', 'fixtures', 'sync-sample.json');
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(fixtureDoc(), null, 2) + '\n');
  console.log(out);
}
