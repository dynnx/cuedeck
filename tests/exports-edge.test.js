// Export edge cases that would corrupt a deck on its way into another app: CSV escaping and
// spreadsheet formulas, Kahoot's limits (120/75 characters, 4 answers), Unicode and math, Anki's
// field separator. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import initSqlJs from 'sql.js';
import { toQuizletText, toBlooketCsv, toGimkitCsv, toKahootXlsx, kahootRows, toTwoColumn, toAnkiTsv } from '../extension/lib/exporters.js';
import { toQuizItems, arrange, KAHOOT_LIMITS } from '../extension/lib/quiz.js';
import { buildApkg } from '../extension/lib/apkg.js';

// RFC 4180 parser (quoted cells may hold commas, quotes and line breaks).
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r') { /* CRLF */ } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const item = (question, correct, wrong, kind = 'term') => ({ id: question, question, correct, wrong, kind });

// ------------------------------------------------------------------ CSV: escaping and formulas

test('CSV: commas, quotes, line breaks and edge spaces survive a round trip in Blooket and Gimkit', () => {
  const items = [
    item('He said "stop", then "go"', 'a, b, and c', ['"quoted"', ' padded ', 'line\r\nbreak']),
    item('Tab\there', 'x', ['y', 'z']),
  ];
  const g = parseCsv(toGimkitCsv(items));
  assert.deepEqual(g[2], ['He said "stop", then "go"', 'a, b, and c', '"quoted"', 'padded', 'line break']);
  assert.deepEqual(g[3], ['Tab here', 'x', 'y', 'z', '']);
  const b = parseCsv(toBlooketCsv(items));
  assert.equal(b.length, 4);
  assert.ok(b.every((r) => r.length === 26));
  assert.equal(b[2][1], 'He said "stop", then "go"');
});

test('CSV: cells a spreadsheet would run as a formula (= + - @) are kept as text; numbers stay numbers', () => {
  const items = [
    item('=HYPERLINK("http://evil.example","click")', '@SUM(A1:A9)', ['+cmd|\' /C calc\'!A0', '-2+3', '=1+1']),
    item('What is 5 − 8?', '-3', ['3', '+3', '-13'], 'number'),
    item('Slope of y = −2x?', '−2', ['2', '-0.5'], 'number'),
  ];
  for (const csv of [toGimkitCsv(items), toBlooketCsv(items)]) {
    const cells = parseCsv(csv).slice(2).flat().filter(Boolean);
    for (const c of cells) assert.ok(!/^[=+\-@]/.test(c) || /^[+-]\d+(\.\d+)?$/.test(c), `runs as a formula: ${c}`);
  }
  const g = parseCsv(toGimkitCsv(items));
  assert.deepEqual(g[2], ['\'=HYPERLINK("http://evil.example","click")', '\'@SUM(A1:A9)', '\'+cmd|\' /C calc\'!A0', '\'-2+3', '\'=1+1']);
  assert.deepEqual(g[3], ['What is 5 − 8?', '-3', '3', '+3', '-13'], 'plain numbers are left alone');
  assert.deepEqual(g[4].slice(0, 2), ['Slope of y = −2x?', '−2'], 'a Unicode minus is not a formula');
});

test('CSV: Unicode, math and emoji pass through unchanged', () => {
  const items = [item('∫₀¹ x² dx = ? 🧮', '⅓', ['½', '¼', 'x³/3']), item('שלום — مرحبا — 你好', 'é (é)', ['ß', 'Ω'])];
  const g = parseCsv(toGimkitCsv(items));
  assert.deepEqual(g[2], ['∫₀¹ x² dx = ? 🧮', '⅓', '½', '¼', 'x³/3']);
  assert.deepEqual(g[3], ['שלום — مرحبا — 你好', 'é (é)', 'ß', 'Ω', '']);
  assert.equal(toQuizletText(items).split('\n')[0], '∫₀¹ x² dx = ? 🧮\t⅓');
});

// ------------------------------------------------------------------ four answers at most

test('more than 3 wrong answers: Kahoot, Blooket and Gimkit keep 4 answers with the right one among them', () => {
  const many = item('Which is a noble gas?', 'Neon', ['Oxygen', 'Nitrogen', 'Carbon', 'Iron', 'Gold']);
  const { options, correct } = arrange(many);
  assert.ok(options.length <= 4, 'arrange gives at most 4 options');
  assert.equal(options[correct], 'Neon');
  const k = Object.fromEntries(kahootRows([many]).get(9).map(([c, v]) => [c, v]));
  assert.ok(k.H >= 1 && k.H <= 4);
  assert.equal(k['CDEF'[k.H - 1]], 'Neon');
  const b = parseCsv(toBlooketCsv([many]))[2];
  assert.equal(b[2 + (+b[7] - 1)], 'Neon');
  assert.ok(+b[7] <= 4);
  assert.equal(parseCsv(toGimkitCsv([many]))[2].length, 5);
});

// ------------------------------------------------------------------ Kahoot limits

test('Kahoot: every question fits 120 characters and every answer 75, or the card is skipped with a reason', () => {
  const long = 'word '.repeat(40).trim();
  const cards = [
    { id: '1', type: 'basic', front: 'What does the mitochondrion make (also called the powerhouse of the cell, in most textbooks)?', back: 'ATP' },
    { id: '2', type: 'basic', front: long + '?', back: 'x' },
    { id: '3', type: 'basic', front: 'Define osmosis.', back: 'Water moving across a membrane. It goes from low to high solute concentration, which balances the two sides.' },
    { id: '4', type: 'basic', front: 'Explain.', back: long },
    { id: '5', type: 'basic', front: 'What makes glucose?', back: 'Photosynthesis' },
    { id: '6', type: 'basic', front: 'What makes NADPH?', back: 'Light reactions' },
    { id: '7', type: 'basic', front: 'Where is DNA?', back: 'Nucleus' },
  ];
  const items = toQuizItems(cards, { limits: KAHOOT_LIMITS, pool: cards });
  for (const it of items) {
    assert.ok(it.question.length <= 120, it.question);
    for (const a of [it.correct, ...it.wrong]) assert.ok(a.length <= 75, a);
  }
  const skipped = Object.fromEntries(items.skipped.map((s) => [s.id, s.reason]));
  assert.match(skipped['2'], /over 120/);
  assert.match(skipped['4'], /over 75/);
  const rows = kahootRows(items);
  for (const [n, cells] of rows) {
    if (n < 9) continue;
    const c = Object.fromEntries(cells.map(([col, v]) => [col, v]));
    assert.ok(String(c.B).length <= 120);
    for (const col of 'CDEF') assert.ok(String(c[col] ?? '').length <= 75);
    assert.ok(c.H >= 1 && c.H <= 4);
  }
});

test('Kahoot .xlsx: text that looks like a formula, XML specials and control characters stay plain text', async () => {
  const items = [item('=1+1 & <b>bold</b> "q" ]]>', '@x', ['-y', 'a\u0007b', 'ok￾'])];
  const zip = await JSZip.loadAsync(await toKahootXlsx(items, { JSZip }));
  const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const sst = await zip.file('xl/sharedStrings.xml').async('string');
  assert.ok(!/<f>/.test(sheet), 'no formula cells');
  assert.ok(sst.includes('=1+1 &amp; &lt;b&gt;bold&lt;/b&gt; &quot;q&quot; ]]&gt;'));
  assert.ok(sst.includes('>ab<') && sst.includes('>ok<'), 'control characters are dropped, not written');
  for (const m of sheet.matchAll(/<c r="[B-F]9"[^>]*>/g)) assert.match(m[0], /t="s"/);
});

// ------------------------------------------------------------------ text exports

test('two columns: a carriage return inside a card doesn\'t start a new row', () => {
  const out = toTwoColumn([{ type: 'basic', front: 'Line\r\nbreak\rhere', back: 'A\tB' }, { type: 'cloze', front: 'The {{c1::sun}} is a {{c2::star::kind}}.' }]);
  const rows = out.trimEnd().split(/\r\n|\r|\n/);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.split('\t').length === 2));
  assert.equal(rows[1], 'The ____ is a ____.\tsun, star');
});

test('Anki text file: quotes, tabs and line breaks in a field stay in their column', () => {
  const tsv = toAnkiTsv([{ id: 'a', type: 'basic', front: 'Say "hi"\tthere', back: 'Line 1\nLine 2', hint: '', tags: [] }], { deckName: 'D' });
  const row = tsv.trimEnd().split('\n').filter((l) => !l.startsWith('#')).join('\n');
  assert.ok(row.startsWith('CueDeck Basic\tD\t'));
  assert.ok(row.includes('"Say ""hi""\tthere"'));
  assert.ok(row.includes('"Line 1\nLine 2"'));
});

test('.apkg: a stray unit separator in a card doesn\'t shift the note\'s fields', async () => {
  const SQL = await initSqlJs();
  const cards = [{ id: 'a', type: 'basic', front: 'Front\x1fwith separator', back: 'Back ∑ 🧪', hint: '', extra: '', t: null, tags: [] }];
  const zip = await JSZip.loadAsync(await buildApkg({ SQL, JSZip, deckName: 'D', cards, source: null }));
  const db = new SQL.Database(await zip.file('collection.anki2').async('uint8array'));
  const flds = db.exec('select flds from notes')[0].values[0][0].split('\x1f');
  assert.equal(flds.length, 9, 'CueDeck Basic has 9 fields');
  assert.equal(flds[0], 'Front with separator');
  assert.equal(flds[1], 'Back ∑ 🧪');
});

test('a phone card\'s own wrong answers (a multiple-choice assignment) are used, not replaced by the deck\'s', () => {
  const cards = [
    { id: 'ios-a-1', type: 'basic', front: 'Which planet is largest?', back: 'Jupiter', wrong: ['Saturn', 'Neptune', 'Earth', 'Mars'] },
    { id: 'ios-a-2', type: 'basic', front: 'Which is the red planet?', back: 'Mars', wrong: ['Mars', '', 'Venus'] },
    { id: 'ios-a-3', type: 'basic', front: 'Closest planet to the Sun?', back: 'Mercury' },
  ];
  const items = toQuizItems(cards, { pool: cards });
  const by = Object.fromEntries(items.map((it) => [it.id, it]));
  assert.deepEqual(by['ios-a-1'].wrong, ['Saturn', 'Neptune', 'Earth'], 'the first three of its own');
  assert.equal(by['ios-a-1'].from, 'card');
  assert.equal(by['ios-a-2'].wrong[0], 'Venus', 'the right answer and blanks are never wrong answers');
  assert.ok(by['ios-a-2'].wrong.length >= 2, 'gaps are filled from the deck');
  assert.ok(!by['ios-a-3'].wrong.includes('Mercury'));
  // AI answers only fill what the card's own leave open.
  const cached = { ...cards[1], quiz: { q: by['ios-a-2'].question, a: 'Mars', wrong: ['Venus', 'Pluto', 'Moon'] } };
  const ai = toQuizItems([cached], { distractors: 'ai', pool: cards })[0];
  assert.deepEqual(ai.wrong, ['Venus', 'Pluto', 'Moon']);
  assert.equal(ai.from, 'card');
  // Quizlet: no wrong answers at all.
  assert.deepEqual(toQuizItems(cards, { distractors: 'none' })[0].wrong, []);
});
