import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  itemsToLines, stripRunning, isPageNumber, joinLines, linesToBlocks, buildDocument, pdfSegments,
  cleanMetaTitle, titleFromFileName, pageLabel, readPdf, renderPdfPages, SCANNED_MESSAGE,
} from '../extension/lib/pdf.js';
import { paragraphs, toPromptText, toPlainText, sliceSegments, isPaged } from '../extension/lib/transcript.js';
import { chunkSegments, normalizeCard, generateCards, docWording, pageFromT, runMode, rewriteCard } from '../extension/lib/generate.js';
import { systemPrompt, userPrompt, rewritePrompt, repairPrompt } from '../extension/lib/prompts.js';
import { DEFAULTS } from '../extension/lib/settings.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/calculus-notes.pdf');

// A fake page: lines top to bottom, 12 pt body, 14.4 pt line spacing, header at the top and footer at the bottom.
function fakePage(n, body, { header = 'MATH 101 · Calculus lecture notes', footer = String(n), height = 792 } = {}) {
  const lines = [];
  if (header) lines.push({ text: header, y: 760, size: 9 });
  let y = 700;
  for (const para of body) {
    for (const [i, text] of para.entries()) {
      const size = typeof text === 'object' ? text.size : 12;
      lines.push({ text: typeof text === 'object' ? text.text : text, y, size });
      y -= i === para.length - 1 ? 30 : 14.4;
    }
  }
  if (footer) lines.push({ text: footer, y: 30, size: 9 });
  return { n, height, lines };
}

const CALC = [
  [[{ text: 'Limits', size: 20 }], ['The limit of f(x) as x approaches a is the value f(x) gets close to', 'as x gets close to a.'], ['A two-sided limit exists only when both one-sided limits exist', 'and are equal.']],
  [[{ text: 'Derivatives', size: 20 }], ['A function with a derivative at a point is called differ-', 'entiable there. Every differentiable function is continuous.'], ['The power rule: the derivative of x to the n is n x to the n minus 1.']],
  [[{ text: 'Integrals', size: 20 }], ['The definite integral of f from a to b is the signed area under', 'the graph of f between a and b.']],
  [['The Fundamental Theorem of Calculus says the integral equals F(b) minus F(a)', 'for any antiderivative F of f.']],
];

// ---------------------------------------------------------------- text items → lines
test('text items join into lines by baseline, end-of-line marks and gaps', () => {
  const tf = (size, x, y) => [size, 0, 0, size, x, y];
  const lines = itemsToLines([
    { str: 'The', transform: tf(12, 72, 700), width: 20 },
    { str: 'derivative', transform: tf(12, 96, 700), width: 55 }, // gap: a space goes in
    { str: ' of f', transform: tf(12, 151, 700), width: 25, hasEOL: true },
    { str: '', transform: tf(12, 72, 686), hasEOL: true }, // empty marker
    { str: 'is a ', transform: tf(12, 72, 686), width: 22 },
    { str: '2', transform: tf(8, 94, 690), width: 4 }, // superscript: same line
    { str: 'Heading', transform: tf(20, 72, 640), width: 80 }, // baseline jump: new line
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['The derivative of f', 'is a 2', 'Heading']);
  assert.equal(lines[2].size, 20);
  assert.equal(lines[0].y, 700);
});

// ---------------------------------------------------------------- headers, footers, page numbers
test('running headers, footers and page numbers are removed; body text is kept', () => {
  const pages = CALC.map((body, i) => fakePage(i + 1, body, { footer: `Page ${i + 1} of 4` }));
  pages[2].lines.push({ text: '— 3 —', y: 18, size: 9 }); // a second page-number style
  const out = stripRunning(pages);
  const all = out.flatMap((p) => p.lines.map((l) => l.text));
  assert.ok(!all.some((t) => /MATH 101/.test(t)), 'header gone');
  assert.ok(!all.some((t) => /^Page \d/.test(t)), 'footer gone');
  assert.ok(!all.includes('— 3 —'), 'page number gone');
  assert.ok(all.includes('Limits') && all.includes('for any antiderivative F of f.'), 'body kept');
});

test('a line that repeats inside the page body is not a header', () => {
  const body = (n) => [[`Text of page ${n} goes here.`, 'and carries on to a second line.'], ['Remember: practise every day.'], [`More words for page ${n}.`, 'Another line.'], ['The last paragraph.']];
  const pages = [1, 2, 3, 4].map((n) => fakePage(n, body(n), { header: '', footer: '' }));
  const out = stripRunning(pages);
  assert.equal(out.flatMap((p) => p.lines).filter((l) => l.text === 'Remember: practise every day.').length, 4);
});

test('short documents keep their headers but still lose page numbers', () => {
  const pages = [1, 2].map((n) => fakePage(n, [['Some body text on this page.']], { header: 'Unit 1 notes', footer: String(n) }));
  const out = stripRunning(pages).flatMap((p) => p.lines.map((l) => l.text));
  assert.equal(out.filter((t) => t === 'Unit 1 notes').length, 2);
  assert.ok(!out.includes('1') && !out.includes('2'));
});

test('page numbers in the usual forms', () => {
  for (const t of ['3', '- 12 -', 'Page 4', 'page 4 of 20', '17 / 40', 'xiv', 'p. 9', 'Slide 3']) assert.ok(isPageNumber(t), t);
  for (const t of ['3 apples', 'Chapter 3', 'Figure 2.1', 'x squared']) assert.ok(!isPageNumber(t), t);
});

// ---------------------------------------------------------------- hyphens and paragraphs
test('hyphens at line ends are undone only when they split a word', () => {
  assert.equal(joinLines('is called differ-', 'entiable there'), 'is called differentiable there');
  assert.equal(joinLines('the Euler-', 'Lagrange equation'), 'the Euler-Lagrange equation');
  assert.equal(joinLines('from 1990-', '1995'), 'from 1990-1995');
  assert.equal(joinLines('ends here', 'and goes on'), 'ends here and goes on');
  assert.equal(joinLines('a dash -', 'then more'), 'a dash - then more');
});

test('lines become paragraphs at bigger gaps; larger text is a heading', () => {
  const page = fakePage(1, CALC[1], { header: '', footer: '' });
  const blocks = linesToBlocks(page.lines, { body: 12 });
  assert.deepEqual(blocks, [
    { text: 'Derivatives', heading: true },
    { text: 'A function with a derivative at a point is called differentiable there. Every differentiable function is continuous.', heading: false },
    { text: 'The power rule: the derivative of x to the n is n x to the n minus 1.', heading: false },
  ]);
  // Bullets start their own block.
  const bullets = linesToBlocks([
    { text: 'Three rules:', y: 700, size: 12 }, { text: '• the sum rule', y: 685.6, size: 12 }, { text: '• the product rule', y: 671.2, size: 12 },
  ], { body: 12 });
  assert.equal(bullets.length, 3);
});

// ---------------------------------------------------------------- whole document, title, scanned
test('a document: pages of paragraphs, title from metadata, else the largest text, else the file name', () => {
  const raw = CALC.map((body, i) => fakePage(i + 1, body));
  const doc = buildDocument(raw, { metaTitle: 'Microsoft Word - Calculus Notes.docx', fileName: 'calc_week1.pdf' });
  assert.equal(doc.title, 'Calculus Notes');
  assert.equal(doc.numPages, 4);
  assert.equal(doc.scanned, false);
  assert.deepEqual(doc.pages.map((p) => p.n), [1, 2, 3, 4]);
  assert.match(doc.pages[1].text, /^Derivatives\n\nA function .* differentiable there/);
  assert.ok(!/MATH 101/.test(doc.pages.map((p) => p.text).join(' ')));

  assert.equal(buildDocument(raw, { metaTitle: 'untitled', fileName: 'x.pdf' }).title, 'Limits');
  const plain = CALC.map((body, i) => fakePage(i + 1, body.map((para) => para.map((l) => (typeof l === 'object' ? l.text : l)))));
  assert.equal(buildDocument(plain, { metaTitle: '', fileName: 'calc_week1.pdf' }).title, 'calc week1');
  assert.equal(cleanMetaTitle('lecture3.pdf'), 'lecture3');
  assert.equal(cleanMetaTitle('IMG_2041'), '');
  assert.equal(titleFromFileName('Organic_Chemistry ch2.pdf'), 'Organic Chemistry ch2');
});

test('a PDF with no text layer is reported as scanned, with empty pages', () => {
  const raw = [1, 2, 3].map((n) => ({ n, height: 792, lines: n === 2 ? [{ text: '12', y: 30, size: 9 }] : [] }));
  const doc = buildDocument(raw, { fileName: 'scan.pdf' });
  assert.equal(doc.scanned, true);
  assert.deepEqual(doc.pages.map((p) => p.text), ['', '', '']);
  assert.deepEqual(doc.emptyPages, [1, 2, 3]);
  assert.equal(SCANNED_MESSAGE, 'This PDF is scanned images; no text to read.');
  // Some pages scanned: those are listed, the rest is used.
  const mixed = buildDocument([fakePage(1, CALC[0]), { n: 2, height: 792, lines: [] }, fakePage(3, CALC[2])], {});
  assert.equal(mixed.scanned, false);
  assert.deepEqual(mixed.emptyPages, [2]);
});

// ---------------------------------------------------------------- pages → segments → prompt
test('pages become segments with the page where a transcript has its time', () => {
  const segs = pdfSegments([{ n: 3, text: 'Limits\n\nThe limit of f(x)…\n\nA two-sided limit…' }, { n: 4, text: '' }, { n: 5, text: 'Derivatives are slopes.' }]);
  assert.deepEqual(segs, [
    { start: 3, end: 3, page: 3, text: 'Limits' },
    { start: 3, end: 3, page: 3, text: 'The limit of f(x)…' },
    { start: 3, end: 3, page: 3, text: 'A two-sided limit…' },
    { start: 5, end: 5, page: 5, text: 'Derivatives are slopes.' },
  ]);
  assert.ok(isPaged(segs));
  // Blocks with headings keep the flag.
  assert.equal(pdfSegments([{ n: 1, text: 'x', blocks: [{ text: 'Limits', heading: true }, { text: 'Body.', heading: false }] }])[0].heading, true);
  assert.equal(pageLabel(3), 'p. 3');
  assert.equal(pageLabel(3, 7), 'pp. 3–7');
});

test('the prompt labels paragraphs [p. N]; paragraphs never span pages; page ranges slice', () => {
  const segs = pdfSegments(buildDocument(CALC.map((b, i) => fakePage(i + 1, b))).pages);
  const paras = paragraphs(segs);
  assert.ok(paras.every((p) => p.segs.every((s) => s.page === p.page)));
  const text = toPromptText(segs);
  assert.match(text, /^\[p\. 1\] Limits\n\[p\. 1\] The limit of f\(x\)/);
  assert.match(text, /\[p\. 4\] The Fundamental Theorem/);
  assert.ok(!/\[\d+:\d\d\]/.test(text), 'no m:ss labels');
  assert.match(toPlainText(segs), /\[p\. 2\] Derivatives/);
  const mid = sliceSegments(segs, 2, 3);
  assert.deepEqual([...new Set(mid.map((s) => s.page))], [2, 3]);
  // Long documents chunk like long videos: at paragraph (page) boundaries.
  const long = pdfSegments(Array.from({ length: 120 }, (_, i) => ({ n: i + 1, text: `Page ${i + 1} explains idea number ${i + 1} in detail. `.repeat(20) })));
  const chunks = chunkSegments(long, 3000);
  assert.ok(chunks.length > 5);
  assert.equal(chunks[0].start, 1);
  assert.equal(chunks.at(-1).end, 120);
  for (let i = 1; i < chunks.length; i++) assert.ok(chunks[i].start > chunks[i - 1].end, 'no page split across sections');
});

// ---------------------------------------------------------------- prompt wording and cards
test('prompts for a document say "document", never "video" or "transcript", and ask for the page', () => {
  const gen = { ...DEFAULTS.gen, mode: 'math', visuals: 'auto' };
  const all = [
    docWording(systemPrompt(gen)),
    docWording(systemPrompt({ ...gen, mode: 'language', language: 'English' })),
    docWording(systemPrompt({ ...gen, mode: 'standard' })),
    docWording(userPrompt({ meta: { title: 'Calculus notes' }, chunkText: '[p. 1] Limits', chunkIndex: 0, chunkCount: 3, range: 'pages 1–4', covered: ['a → b'] })),
    docWording(rewritePrompt({ type: 'basic', front: 'Q', back: 'A', tLabel: '3' }, 'fix', 'context text')),
    docWording(repairPrompt([{ card: { type: 'basic', front: 'Q', back: 'A' }, problems: ['x'] }], 'context')),
  ].join('\n');
  const left = [...all.matchAll(/.{0,40}\b(?:videos?|transcripts?)\b.{0,20}/gi)].map((m) => m[0]);
  assert.deepEqual(left, []);
  assert.match(all, /DOCUMENT: Calculus notes/);
  assert.match(all, /DOCUMENT TEXT:\n\[p\. 1\] Limits/);
  assert.match(all, /\[p\. N\] label/);
});

test('cards from a document carry the page (inside the section) and t: null', () => {
  const chunk = { segs: pdfSegments([{ n: 4, text: 'The derivative of x squared is 2x. It is the slope of the tangent.' }, { n: 5, text: 'More.' }]), start: 4, end: 5 };
  const c = normalizeCard({ type: 'basic', front: 'What is the derivative of x squared?', back: '2x', t: 'p. 4' }, chunk, { doc: true });
  assert.equal(c.page, 4);
  assert.equal(c.t, null);
  assert.match(c.context, /derivative of x squared is 2x/);
  assert.equal(normalizeCard({ type: 'basic', front: 'Q?', back: 'A', t: '99' }, chunk, { doc: true }).page, 4, 'outside the section: first page');
  assert.equal(normalizeCard({ type: 'basic', front: 'Q?', back: 'A', t: '' }, chunk, { doc: true }).page, 4);
  assert.equal(pageFromT({ t: '[p. 5]' }, chunk), 5);
  assert.equal(pageFromT({ t: 5 }, null), 5);
});

test('No-AI cards from a PDF: pages, no times; Automatic picks math for calculus text', async () => {
  const segs = pdfSegments(buildDocument(CALC.map((b, i) => fakePage(i + 1, b)), { metaTitle: 'Week 1' }).pages);
  const settings = { ...structuredClone(DEFAULTS), provider: 'offline' };
  const cards = await generateCards({ segs, meta: { title: 'Week 1', kind: 'pdf' }, settings });
  assert.ok(cards.length >= 3, `${cards.length} cards`);
  for (const c of cards) {
    assert.equal(c.t, null);
    assert.ok(Number.isInteger(c.page) && c.page >= 1 && c.page <= 4, `page ${c.page}`);
  }
  const ranged = await generateCards({ segs, meta: { title: 'Week 1', kind: 'pdf' }, settings, range: { from: 2, to: 2 } });
  assert.ok(ranged.length && ranged.every((c) => c.page === 2), JSON.stringify(ranged.map((c) => c.page)));
  // Auto mode reads the document text (no title hint here).
  assert.equal(runMode({ mode: 'auto' }, { meta: { title: 'Week 1' }, segs: pdfSegments([{ n: 1, text: 'The derivative of x squared is 2x. Find the limit as x approaches 2 of x squared minus 4 over x minus 2. The slope of the tangent equals the derivative. Integrals give area; the integral of 2x is x squared plus C. The power rule, the chain rule and the quotient rule. '.repeat(3) }]) }), 'math');
});

test('a document card rewrite keeps its page and sends document wording', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ cards: [{ type: 'basic', front: 'What is the derivative of x squared?', back: '2x', hint: '', extra: '', t: '4', tags: [] }] }) }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const settings = structuredClone(DEFAULTS);
    settings.provider = 'openai';
    settings.providers.openai = { ...settings.providers.openai, preset: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'm' };
    const out = await rewriteCard({ card: { id: 'a', type: 'basic', front: 'Derivative of x²?', back: '2x', t: null, page: 4 }, how: 'fix', settings, context: 'The derivative of x squared is 2x.' });
    assert.equal(out[0].page, 4);
    assert.equal(out[0].t, null);
    const text = calls[0].messages.map((m) => m.content).join('\n');
    assert.ok(!/\b(?:video|transcript)s?\b/i.test(text), text.match(/.{0,30}\b(?:video|transcript).{0,20}/i)?.[0]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------- the real pdf.js on a real file
test('readPdf reads the fixture PDF in Node: title, pages, no header or page numbers, hyphen undone', async () => {
  const warn = console.warn; // pdf.js warns that it can't draw in Node (no canvas); text is fine
  console.warn = () => {};
  try {
    const progress = [];
    const doc = await readPdf(readFileSync(FIXTURE), { fileName: 'calculus-notes.pdf', onProgress: (p) => progress.push(p.done) });
    assert.equal(doc.title, 'Calculus 1: Limits and Derivatives');
    assert.equal(doc.numPages, 3);
    assert.equal(doc.scanned, false);
    assert.deepEqual(progress, [0, 1, 2, 3]);
    const all = doc.pages.map((p) => p.text).join('\n\n');
    assert.ok(!/MATH 101/.test(all), 'running header removed');
    assert.ok(!doc.pages.some((p) => /(^|\n)\d+$/.test(p.text)), 'page numbers removed');
    assert.match(all, /called differentiable there/);
    assert.match(doc.pages[1].text, /^The derivative\n\n/);
    assert.deepEqual(doc.pages[0].blocks.slice(0, 2), [{ text: 'Limits and Derivatives', heading: true }, { text: 'What a limit is', heading: true }]);
    const segs = pdfSegments(doc.pages);
    assert.deepEqual([...new Set(segs.map((s) => s.page))], [1, 2, 3]);
  } finally {
    console.warn = warn;
  }
});

test('readPdf: a PDF with only drawings is scanned; junk bytes give a clear error', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const doc = await readPdf(drawingOnlyPdf(), { fileName: 'scan.pdf' });
    assert.equal(doc.scanned, true);
    assert.deepEqual(doc.pages, [{ n: 1, text: '', blocks: [] }]);
    await assert.rejects(readPdf(new TextEncoder().encode('not a pdf at all'), {}), /could not read this file as a PDF/);
  } finally {
    console.warn = warn;
  }
});

// A one-page PDF whose content is a single drawn line (no text), with a correct xref table.
function drawingOnlyPdf() {
  const content = '0 0 m 200 200 l S';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

test('renderPdfPages: a page that cannot be drawn is skipped; cancelling mid-page is a cancel', async () => {
  const bytes = readFileSync(FIXTURE);
  const fakeDocument = (getContext) => ({ createElement: () => ({ width: 0, height: 0, getContext }) });
  const had = globalThis.document;
  try {
    // No page can be drawn: nothing is handed on, and the rest of the PDF still loads.
    globalThis.document = fakeDocument(() => { throw new Error('Canvas exceeds max size'); });
    const seen = [], skipped = [];
    await renderPdfPages(bytes, [1, 2], { each: async (n) => seen.push(n), skip: (n) => skipped.push(n) });
    assert.deepEqual(seen, []);
    assert.deepEqual(skipped, [1, 2], 'each skipped page is reported, so progress counts reach the end');
    // Cancelled while a page is being drawn: an AbortError, not the drawing's own error.
    const ac = new AbortController();
    globalThis.document = fakeDocument(() => { ac.abort(); throw new Error('Worker was destroyed'); });
    await assert.rejects(renderPdfPages(bytes, [1, 2], { signal: ac.signal, each: async () => {} }), (e) => e.name === 'AbortError');
  } finally {
    if (had === undefined) delete globalThis.document; else globalThis.document = had;
  }
});
