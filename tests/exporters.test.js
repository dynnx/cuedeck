import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { toQuizletText, toBlooketCsv, toGimkitCsv, toKahootXlsx, kahootRows, BLOOKET_HEADERS, GIMKIT_HEADERS, KAHOOT_HEADERS } from '../extension/lib/exporters.js';
import { arrange } from '../extension/lib/quiz.js';

const ITEMS = [
  { question: 'What is lim x→1 (x²−1)/(x−1)?', correct: '2', wrong: ['1', '0', '3'], kind: 'number' },
  { question: 'Who said "I think, therefore I am"?', correct: 'Descartes', wrong: ['Kant, Immanuel', 'Hume', 'Locke'], kind: 'term' },
  { question: 'Line one\nline two', correct: 'True', wrong: ['False'], kind: 'bool' },
];

// A small RFC 4180 CSV parser for checking the files.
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

// Well-formedness: balanced tags, quoted attributes, known entities, one root.
function assertWellFormed(xml, name) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  const stack = [];
  let roots = 0;
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  for (const m of body.matchAll(re)) {
    const [, close, tag, , self, text, stray] = m;
    if (stray) assert.fail(`${name}: stray "<" at ${m.index}`);
    if (text != null) {
      assert.ok(!/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(text), `${name}: bad entity in ${text.slice(0, 40)}`);
      if (!stack.length) assert.ok(!text.trim(), `${name}: text outside the root`);
      continue;
    }
    if (close) { assert.equal(stack.pop(), tag, `${name}: </${tag}> closes the wrong element`); continue; }
    if (!stack.length) roots++;
    if (!self) stack.push(tag);
  }
  assert.equal(stack.length, 0, `${name}: unclosed ${stack.join(', ')}`);
  assert.equal(roots, 1, `${name}: one root element`);
}

test('Quizlet: tab between term and definition, new line between cards, no stray tabs or breaks', () => {
  const out = toQuizletText([...ITEMS, { question: 'a\tb', correct: 'c\nd', wrong: [] }]);
  const lines = out.trimEnd().split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'What is lim x→1 (x²−1)/(x−1)?\t2');
  assert.equal(lines[2], 'Line one line two\tTrue');
  assert.equal(lines[3], 'a b\tc d');
  for (const l of lines) assert.equal(l.split('\t').length, 2);
});

test('Blooket: exact template rows, 26 columns, answer numbers, escaping', () => {
  const csv = toBlooketCsv(ITEMS, { timeLimit: 30 });
  assert.ok(csv.startsWith('"Blooket\nImport Template",,,,,,,,,,,,,,,,,,,,,,,,,\n'));
  assert.ok(csv.includes('\nQuestion #,Question Text,Answer 1,Answer 2,"Answer 3\n(Optional)","Answer 4\n(Optional)","Time Limit (sec)\n(Max: 300 seconds)","Correct Answer(s)\n(Only include Answer #)",,,,,,,,,,,,,,,,,,\n'));
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2 + ITEMS.length);
  assert.ok(rows.every((r) => r.length === 26));
  assert.deepEqual(rows[1].slice(0, 8), BLOOKET_HEADERS);
  ITEMS.forEach((it, i) => {
    const r = rows[2 + i];
    const { options, correct } = arrange(it);
    assert.equal(r[0], String(i + 1));
    assert.equal(r[1], it.question.replace(/\n/g, ' '));
    assert.deepEqual(r.slice(2, 6), [0, 1, 2, 3].map((k) => options[k] ?? ''));
    assert.equal(r[6], '30');
    assert.equal(r[7], String(correct + 1));
    assert.equal(r[2 + correct], it.correct);
  });
  // Quotes and commas are escaped.
  assert.ok(csv.includes('"Who said ""I think, therefore I am""?"'));
  assert.ok(csv.includes('"Kant, Immanuel"'));
  // Time limit is capped at Blooket's 300 s.
  assert.equal(parseCsv(toBlooketCsv(ITEMS.slice(0, 1), { timeLimit: 900 }))[2][6], '300');
});

test('Gimkit: exact template rows (CRLF), correct answer in its own column', () => {
  const csv = toGimkitCsv(ITEMS);
  assert.ok(csv.startsWith('Gimkit Spreadsheet Import Template,,,,\r\nQuestion,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3\r\n'));
  const rows = parseCsv(csv);
  assert.deepEqual(rows[1], GIMKIT_HEADERS);
  assert.deepEqual(rows[2], [ITEMS[0].question, '2', '1', '0', '3']);
  assert.deepEqual(rows[3], [ITEMS[1].question, 'Descartes', 'Kant, Immanuel', 'Hume', 'Locke']);
  assert.deepEqual(rows[4], ['Line one line two', 'True', 'False', '', '']);
  assert.ok(!/[^\r]\n/.test(csv), 'CRLF line ends only');
});

test('Kahoot: headers in row 8 (B–H), questions from row 9, numbers in A, time and answer numbers', () => {
  const rows = kahootRows(ITEMS, { timeLimit: 30 });
  assert.deepEqual(rows.get(8).map(([c, v]) => [c, v]), KAHOOT_HEADERS.map((hd, i) => ['BCDEFGH'[i], hd]));
  assert.equal(KAHOOT_HEADERS[0], 'Question - 120 max length');
  const r9 = Object.fromEntries(rows.get(9).map(([c, v]) => [c, v]));
  const { options, correct } = arrange(ITEMS[0]);
  assert.equal(r9.A, 1);
  assert.equal(r9.B, ITEMS[0].question);
  assert.deepEqual([r9.C, r9.D, r9.E, r9.F], options);
  assert.equal(r9.G, 30);
  assert.equal(r9.H, correct + 1);
  // An unsupported time limit falls back to 20 s.
  assert.equal(Object.fromEntries(kahootRows(ITEMS, { timeLimit: 7 }).get(9).map(([c, v]) => [c, v])).G, 20);
});

test('Kahoot .xlsx unzips, every part is well-formed XML, cells sit in the right columns', async () => {
  const bytes = await toKahootXlsx(ITEMS, { JSZip, timeLimit: 20 });
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(!Object.values(zip.files).some((f) => f.dir), 'no folder entries');
  const parts = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml', 'xl/styles.xml', 'docProps/core.xml', 'docProps/app.xml'];
  for (const p of parts) {
    const f = zip.file(p);
    assert.ok(f, `missing ${p}`);
    assertWellFormed(await f.async('string'), p);
  }
  const ct = await zip.file('[Content_Types].xml').async('string');
  for (const p of ['/xl/workbook.xml', '/xl/worksheets/sheet1.xml', '/xl/sharedStrings.xml', '/xl/styles.xml']) assert.ok(ct.includes(`PartName="${p}"`), p);
  const sst = await zip.file('xl/sharedStrings.xml').async('string');
  const strings = [...sst.matchAll(/<si><t xml:space="preserve">([\s\S]*?)<\/t><\/si>/g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const cells = {};
  for (const m of sheet.matchAll(/<c r="([A-Z]+\d+)"(?: s="\d+")?( t="s")?><v>([^<]*)<\/v><\/c>/g)) cells[m[1]] = m[2] ? strings[+m[3]] : +m[3];
  assert.equal(cells.B8, 'Question - 120 max length');
  assert.equal(cells.C8, 'Answer 1 - 75 max length');
  assert.equal(cells.F8, 'Answer 4 - 75 max length');
  assert.equal(cells.G8, 'Time limit');
  assert.equal(cells.H8, 'Correct answer(s)');
  assert.equal(cells.A9, 1);
  assert.equal(cells.B9, ITEMS[0].question);
  assert.equal(cells.G9, 20);
  const { options, correct } = arrange(ITEMS[0]);
  assert.equal(cells['CDEF'[correct] + '9'], '2');
  assert.equal(cells.H9, correct + 1);
  assert.equal(cells.B10, ITEMS[1].question);
  // Two options only: columns E and F stay empty.
  assert.equal(cells.B11, 'Line one line two');
  assert.ok(!('E11' in cells) && !('F11' in cells));
  // Rows in order, cells in column order.
  const rowNums = [...sheet.matchAll(/<row r="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(rowNums, [...rowNums].sort((a, b) => a - b));
});
