import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import initSqlJs from 'sql.js';
import JSZip from 'jszip';
import { buildApkg } from '../extension/lib/apkg.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const SAMPLE = [
  { id: 'a1', type: 'basic', front: 'What do mitochondria make?', back: 'ATP', hint: 'Energy', extra: 'The cell\'s energy currency.', context: 'Mitochondria make ATP.', t: 65, tags: ['biology'], image: PNG },
  { id: 'a2', type: 'cloze', front: 'Photosynthesis happens in the {{c1::chloroplast}} and needs {{c2::light}}.', back: 'Note', extra: '', t: 120, tags: [] },
  { id: 'a3', type: 'reversed', front: 'Osmosis', back: 'Movement of water across a membrane', extra: '', t: null, tags: ['terms'] },
];

test('buildApkg uses the design for the note types', async () => {
  const SQL = await initSqlJs();
  const bytes = await buildApkg({ SQL, JSZip, deckName: 'D', cards: SAMPLE.slice(0, 1), source: null, design: { accent: '#ff9500', align: 'left' } });
  const zip = await JSZip.loadAsync(bytes);
  const db = new SQL.Database(await zip.file('collection.anki2').async('uint8array'));
  const models = JSON.parse(db.exec('select models from col')[0].values[0][0]);
  assert.match(models[1733580000101].css, /--cd-accent: #ff9500/);
  assert.match(models[1733580000101].css, /--cd-align: left/);
});

test('buildApkg writes a valid schema-11 collection with media', async () => {
  const SQL = await initSqlJs();
  const bytes = await buildApkg({ SQL, JSZip, deckName: 'CueDeck::Cell Biology', cards: SAMPLE, source: { title: 'Cells', videoId: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk' }, baseTags: ['cuedeck'] });
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/sample.apkg', bytes);
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file('collection.anki2'));
  const media = JSON.parse(await zip.file('media').async('string'));
  assert.equal(Object.keys(media).length, 1);
  assert.match(media['0'], /^cuedeck-.*\.png$/);
  const db = new SQL.Database(await zip.file('collection.anki2').async('uint8array'));
  const notes = db.exec('select guid, flds, tags, mid from notes')[0].values;
  assert.equal(notes.length, 3);
  const cards = db.exec('select nid, ord, did from cards order by id')[0].values;
  // basic: 1 card, cloze c1+c2: 2 cards, reversed: 2 cards
  assert.equal(cards.length, 5);
  const col = db.exec('select ver, decks, models from col')[0].values[0];
  assert.equal(col[0], 11);
  const decks = JSON.parse(col[1]);
  assert.deepEqual(Object.values(decks).map((d) => d.name).sort(), ['CueDeck', 'CueDeck::Cell Biology', 'Default']);
  const models = JSON.parse(col[2]);
  assert.deepEqual(Object.values(models).map((m) => m.name).sort(), ['CueDeck Basic', 'CueDeck Both Ways', 'CueDeck Cloze']);
  assert.ok(notes[0][1].includes('\x1f'));
  // Fields in the documented order; new fields filled.
  const basic = notes.find((n) => n[3] === 1733580000101)[1].split('\x1f');
  assert.equal(basic.length, 9);
  assert.deepEqual(basic.slice(0, 6), ['What do mitochondria make?', 'ATP', 'Energy', 'The cell\'s energy currency.', '', 'Mitochondria make ATP.']);
  assert.match(basic[6], /^<img src="cuedeck-/);
  assert.equal(basic[8], 'yt:abcdefghijk@65-95');
  const clozeFlds = notes.find((n) => n[3] === 1733580000103)[1].split('\x1f');
  assert.equal(clozeFlds.length, 8);
  for (const m of Object.values(models)) {
    assert.match(m.css, /^\/\* cuedeck-template /);
    assert.deepEqual(m.flds.map((f) => f.ord), m.flds.map((_, i) => i));
  }
  assert.deepEqual(models[1733580000103].flds.map((f) => f.name), ['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.match(notes[0][2], / cuedeck biology /);
});
