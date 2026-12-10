import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  fromQuizletText, fromQuizletPage, fromKahoot, kahootId, isKahootUrl, isQuizletUrl, parseCsv, fromRows, xlsxRows, toLibraryCards, textToHtml,
} from '../extension/lib/importers.js';
import { toKahootXlsx, toBlooketCsv, toGimkitCsv, toQuizletText } from '../extension/lib/exporters.js';
import { toQuizItems } from '../extension/lib/quiz.js';

let n = 0;
const uid = () => 'id' + ++n;

test('Quizlet export text: tabs and new lines (the default)', () => {
  const r = fromQuizletText('mitochondria\tpowerhouse of the cell\nribosome\tmakes proteins\n\n');
  assert.equal(r.cards.length, 2);
  assert.equal(r.cards[0].front, 'mitochondria');
  assert.equal(r.cards[1].back, 'makes proteins');
  assert.deepEqual(r.cards[0].tags, ['quizlet']);
});

test('Quizlet export text: other separators are found', () => {
  assert.equal(fromQuizletText('a - one\nb - two\nc - three').cards[2].back, 'three');
  assert.equal(fromQuizletText('a,one;b,two;c,three').cards.length, 3);
  assert.equal(fromQuizletText('cell: smallest unit of life\natom: smallest unit of matter').cards[1].front, 'atom');
  const custom = fromQuizletText('x||1##y||2', { termSep: '||', rowSep: '##' });
  assert.deepEqual(custom.cards.map((c) => c.back), ['1', '2']);
});

test('Quizlet export text: direction, escaping, skipped rows', () => {
  const r = fromQuizletText('a<b\tless\nlonely line\nx\ty', { direction: 'definition' });
  assert.equal(r.cards[0].front, 'less');
  assert.equal(r.cards[0].back, 'a&lt;b');
  assert.equal(r.skipped.length, 1);
  assert.equal(fromQuizletText('a\tb', { direction: 'both' }).cards[0].type, 'reversed');
});

test('Quizlet set page: cardSides in Next.js data, dehydrated Redux state, rank order, pictures', () => {
  const studiable = {
    studiableItems: [
      { id: 2, rank: 1, cardSides: [{ label: 'word', media: [{ type: 1, plainText: 'Calvin cycle' }] }, { label: 'definition', media: [{ type: 1, plainText: 'makes sugar' }, { type: 2, url: 'https://o.quizlet.com/x.jpg' }] }] },
      { id: 1, rank: 0, cardSides: [{ label: 'word', media: [{ type: 1, plainText: 'Chlorophyll' }] }, { label: 'definition', media: [{ type: 1, plainText: 'green pigment' }] }] },
    ],
  };
  const next = { props: { pageProps: { dehydratedReduxStateKey: JSON.stringify({ setPage: { set: { title: 'Photosynthesis', numTerms: 2 } }, studyModesCommon: { studiableData: studiable } }) } } };
  const r = fromQuizletPage({ title: 'Photosynthesis Flashcards | Quizlet', json: [JSON.stringify(next)] });
  assert.equal(r.title, 'Photosynthesis');
  assert.deepEqual(r.cards.map((c) => c.front), ['Chlorophyll', 'Calvin cycle']);
  assert.equal(r.cards[1].imageUrl, 'https://o.quizlet.com/x.jpg');
  assert.ok(r.pictures);
});

test('Quizlet set page: older word/definition map, and the page text as a fallback', () => {
  const old = { termIdToTermsMap: { 5: { word: 'H2O', definition: 'water', rank: 1 }, 4: { word: 'CO2', definition: 'carbon dioxide', rank: 0 } }, set: { title: 'Molecules', setId: 9 } };
  const r = fromQuizletPage({ json: [JSON.stringify(old)] });
  assert.deepEqual(r.cards.map((c) => c.front), ['CO2', 'H2O']);
  assert.equal(r.title, 'Molecules');
  const dom = fromQuizletPage({ title: 'Cells | Quizlet', json: ['not json'], pairs: [['nucleus', 'holds DNA'], ['nucleus', 'holds DNA']] });
  assert.equal(dom.cards.length, 1);
  assert.equal(dom.title, 'Cells');
});

test('Kahoot links', () => {
  const id = 'b11f3c16-64f9-496b-b5fd-075f2dd129f5';
  assert.equal(kahootId(`https://create.kahoot.it/details/biology/${id}`), id);
  assert.equal(kahootId(`https://create.kahoot.it/share/x/${id.toUpperCase()}`), id);
  assert.equal(kahootId('https://kahoot.it/?quizId=' + id), id);
  assert.equal(kahootId('no id here'), null);
  assert.ok(isKahootUrl(`https://create.kahoot.it/details/${id}`));
  assert.ok(isQuizletUrl('https://quizlet.com/123/x-flash-cards/'));
  assert.ok(!isQuizletUrl('https://example.com/quizlet.com/'));
});

// The shape of create.kahoot.it/rest/kahoots/<id>/card/?includeKahoot=true (checked against a
// public kahoot, December 2026), with made-up questions.
const KAHOOT = { card: {}, kahoot: { title: 'Plants', questions: [
  { type: 'quiz', question: 'Which gas do plants <b>take in</b>?', image: 'https://media.kahoot.it/a', imageMetadata: { origin: 'Getty Images' },
    choices: [{ answer: 'Oxygen', correct: false }, { answer: 'Carbon dioxide', correct: true }, { answer: 'Helium', correct: false }, { answer: 'Neon', correct: false }] },
  { type: 'multiple_select_quiz', question: 'What does photosynthesis need?', image: 'https://media.kahoot.it/b', imageMetadata: { origin: '' },
    choices: [{ answer: 'water', correct: true }, { answer: 'light', correct: true }, { answer: 'salt', correct: false }] },
  { type: 'open_ended', question: 'What sugar is made?', choices: [{ answer: 'glucose', correct: true }, { answer: 'sugar', correct: true }] },
  { type: 'quiz', question: 'Plants are green.', choices: [{ answer: 'True', correct: true }, { answer: 'False', correct: false }] },
  { type: 'jumble', question: 'Order the steps', choices: [{ answer: 'light hits leaf', correct: true }, { answer: 'water splits', correct: true }, { answer: 'sugar made', correct: true }] },
  { type: 'slider', question: 'How many chloroplasts per cell (about)?', choiceRange: { start: 0, end: 100, correct: 50, step: 1 } },
  { type: 'survey', question: 'How confident are you?', choices: [{ answer: 'Very', correct: true }] },
  { type: 'content', title: 'Slide', question: '' },
  { type: 'quiz', question: 'No right answer?', choices: [{ answer: 'a', correct: false }, { answer: 'b', correct: false }] },
] } };

test('Kahoot: every kind of question', () => {
  const r = fromKahoot(KAHOOT);
  assert.equal(r.title, 'Plants');
  assert.equal(r.cards.length, 6);
  const [q1, q2, q3, q4, q5, q6] = r.cards;
  assert.equal(q1.front, 'Which gas do plants <b>take in</b>?');
  assert.equal(q1.back, 'Carbon dioxide');
  assert.deepEqual(q1.wrong, ['Oxygen', 'Helium', 'Neon']);
  assert.equal(q1.imageUrl, undefined, 'stock photo left out');
  assert.equal(q2.back, 'water<br>light');
  assert.match(q2.front, /choose all that apply/);
  assert.equal(q2.imageUrl, 'https://media.kahoot.it/b');
  assert.equal(q3.back, 'glucose; sugar');
  assert.equal(q4.back, 'True');
  assert.match(q5.front, /^Put in order/);
  assert.equal(q5.back, 'light hits leaf → water splits → sugar made');
  assert.equal(q6.back, '50');
  assert.equal(r.skipped.length, 3);
  assert.match(r.skipped.map((s) => s.reason).join('|'), /poll/);
  assert.equal(fromKahoot(KAHOOT, { pictures: false }).pictures, false);
});

test('CSV parsing: quotes, line breaks, tabs, semicolons', () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi"""\n"two\nlines",x\n'), [['a', 'b, c', 'say "hi"'], ['two\nlines', 'x']]);
  assert.deepEqual(parseCsv('t\td\nx\ty'), [['t', 'd'], ['x', 'y']]);
  assert.deepEqual(parseCsv('t;d\nx;y'), [['t', 'd'], ['x', 'y']]);
});

const cards = [
  { id: '1', type: 'basic', front: 'Capital of France?', back: 'Paris' },
  { id: '2', type: 'basic', front: 'Capital of Spain?', back: 'Madrid' },
  { id: '3', type: 'basic', front: 'Capital of Italy?', back: 'Rome' },
  { id: '4', type: 'basic', front: 'Capital of Peru?', back: 'Lima' },
];
const items = toQuizItems(cards);

test('round trip: CueDeck\'s Blooket and Gimkit exports import back', () => {
  for (const [name, text] of [['blooket', toBlooketCsv(items)], ['gimkit', toGimkitCsv(items)]]) {
    const r = fromRows(parseCsv(text));
    assert.equal(r.cards.length, 4, name);
    assert.deepEqual(r.cards.map((c) => c.back), ['Paris', 'Madrid', 'Rome', 'Lima'], name);
    assert.equal(r.cards[0].wrong.length, 3, name);
    assert.ok(!r.cards[0].wrong.includes('Paris'), name);
    assert.deepEqual(r.cards[0].tags, [name]);
  }
});

test('round trip: CueDeck\'s Kahoot spreadsheet imports back', async () => {
  const buf = await toKahootXlsx(items, { JSZip });
  const rows = await xlsxRows(await JSZip.loadAsync(buf));
  const r = fromRows(rows);
  assert.deepEqual(r.cards.map((c) => c.back), ['Paris', 'Madrid', 'Rome', 'Lima']);
  assert.equal(r.cards[0].front, 'Capital of France?');
  assert.deepEqual(r.cards[0].tags, ['kahoot']);
});

test('round trip: CueDeck\'s Quizlet text imports back', () => {
  const r = fromQuizletText(toQuizletText(items));
  assert.deepEqual(r.cards.map((c) => c.back), ['Paris', 'Madrid', 'Rome', 'Lima']);
});

test('two-column sheets, header skipped', () => {
  const r = fromRows(parseCsv('Term,Definition\nATP,energy molecule\nDNA,genetic code\n,lonely'));
  assert.deepEqual(r.cards.map((c) => c.front), ['ATP', 'DNA']);
  assert.equal(r.skipped.length, 1);
});

test('into the library: ids, wrong answers, duplicates left out', () => {
  const parsed = fromKahoot(KAHOOT).cards;
  const { cards: out, duplicates } = toLibraryCards([...parsed, parsed[0]], { uid, existing: [{ front: 'What does photosynthesis need? <i>(choose all that apply)</i>', back: 'water<br>light' }] });
  assert.equal(duplicates, 2);
  assert.equal(out.length, 5);
  assert.ok(out.every((c) => c.id && c.selected === true && c.t === null));
  assert.deepEqual(out[0].wrong, ['Oxygen', 'Helium', 'Neon']);
  assert.equal(textToHtml('a\n<b>'), 'a<br>&lt;b&gt;');
});
