import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJson3, parseVtt, parseSrt, parseTtml, parsePlain, parseAny, parseTimedTextXml, parseInnertubeTranscript, paragraphs, toPromptText, sliceSegments, contextAround } from '../extension/lib/transcript.js';
import { chunkSegments, normalizeCard, isDuplicate, generateCards, mdToHtml, sentenceWith } from '../extension/lib/generate.js';
import { CARDS_SCHEMA, systemPrompt, REWRITES, rewritePrompt } from '../extension/lib/prompts.js';
import { parseCardsJson } from '../extension/lib/providers.js';
import { heuristicCards, hintFor } from '../extension/lib/heuristic.js';
import { fmtTime, parseTime, sanitizeHtml, cleanDeckName } from '../extension/lib/util.js';
import { toAnkiTsv, toTwoColumn, toMarkdown, TSV_FIELDS } from '../extension/lib/exporters.js';
import { cardToNote } from '../extension/lib/anki-notes.js';
import { DEFAULTS, mergeSettings } from '../extension/lib/settings.js';

// ---------- helpers ----------
function lecture(minutes, wordsPerSeg = 12) {
  const segs = [];
  const topics = ['mitochondria', 'ribosome', 'enzyme', 'photosynthesis', 'glycolysis', 'membrane', 'osmosis', 'nucleus'];
  for (let t = 0; t < minutes * 60; t += 4) {
    const k = topics[Math.floor(t / 90) % topics.length];
    segs.push({ start: t, end: t + 4, text: `The ${k} is an important part of the cell number ${t} and it ${'does work '.repeat(wordsPerSeg / 2 - 4)}.` });
  }
  return segs;
}

// ---------- time utils ----------
test('time format/parse round trip', () => {
  assert.equal(fmtTime(0), '0:00');
  assert.equal(fmtTime(65), '1:05');
  assert.equal(fmtTime(3725), '1:02:05');
  assert.equal(parseTime('1:02:05'), 3725);
  assert.equal(parseTime('12:05'), 725);
  assert.equal(parseTime('90s'), 90);
  assert.equal(parseTime('1h2m3s'), 3723);
  assert.equal(parseTime('abc'), null);
});

// ---------- parsers ----------
test('json3 (YouTube) skips rolling newline events', () => {
  const j = { events: [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello ' }, { utf8: 'world', tOffsetMs: 500 }] },
    { tStartMs: 1500, dDurationMs: 10, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: 'second &amp; line' }] },
    { tStartMs: 4000 },
  ] };
  const s = parseJson3(j);
  assert.equal(s.length, 2);
  assert.equal(s[0].text, 'Hello world');
  assert.equal(s[1].text, 'second & line');
  assert.equal(s[1].start, 2);
});

test('VTT with rolling duplicates and tags', () => {
  const vtt = `WEBVTT
Kind: captions

00:00:01.000 --> 00:00:03.000 align:start
<c>hello</c><00:00:01.500><c> there</c>

00:00:03.000 --> 00:00:05.000
hello there

00:00:05.000 --> 00:00:07.000
hello there general kenobi

NOTE comment

00:01:02.500 --> 00:01:04.000
[Music]`;
  const s = parseVtt(vtt);
  assert.deepEqual(s.map((x) => x.text), ['hello there', 'general kenobi']);
  assert.equal(s[0].start, 1);
});

test('SRT', () => {
  const s = parseSrt(`1\n00:00:01,000 --> 00:00:02,500\nFirst line\nsecond row\n\n2\n00:01:00,000 --> 00:01:02,000\nNext`);
  assert.equal(s.length, 2);
  assert.equal(s[0].text, 'First line second row');
  assert.equal(s[1].start, 60);
});

test('TTML ticks and clock times', () => {
  const x = `<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000"><body><div>
<p begin="10000000t" end="30000000t">One<br/>two</p><p begin="00:00:05.500" end="00:00:07.000">Three</p></div></body></tt>`;
  const s = parseTtml(x);
  assert.deepEqual(s.map((a) => [a.start, a.text]), [[1, 'One two'], [5.5, 'Three']]);
  assert.equal(parseAny(x).length, 2);
});

test('timedtext XML srv1 + srv3', () => {
  assert.equal(parseTimedTextXml('<transcript><text start="1.5" dur="2">Hi &amp;#39;there&amp;#39;</text></transcript>')[0].text, "Hi 'there'");
  assert.equal(parseTimedTextXml('<timedtext><body><p t="1000" d="500"><s>a</s><s> b</s></p></body></timedtext>')[0].text, 'a b');
});

test('plain text with and without timestamps', () => {
  const s = parsePlain('[0:05] Intro here\n1:10 - Next part\ncontinues here\n12:00\nPanel style text');
  assert.deepEqual(s.map((x) => x.start), [5, 70, 720]);
  assert.equal(s[1].text, 'Next part continues here');
  const n = parsePlain('Just some text.\nAnother line.');
  assert.equal(n[0].start, null);
});

test('innertube get_transcript response', () => {
  const j = { actions: [{ x: { initialSegments: [
    { transcriptSegmentRenderer: { startMs: '1000', endMs: '2500', snippet: { runs: [{ text: 'hey' }] } } },
    { transcriptSegmentRenderer: { startMs: '2500', endMs: '4000', snippet: { runs: [{ text: 'you' }] } } },
  ] } }] };
  assert.deepEqual(parseInnertubeTranscript(j).map((s) => s.text), ['hey', 'you']);
});

test('paragraph grouping keeps every segment and timing', () => {
  const segs = lecture(10);
  const paras = paragraphs(segs);
  assert.equal(paras.reduce((n, p) => n + p.segs.length, 0), segs.length);
  assert.ok(paras.length > 5 && paras.length < segs.length);
  assert.match(toPromptText(segs.slice(0, 10)), /^\[0:00\] /);
  assert.equal(sliceSegments(segs, 60, 120).every((s) => s.end >= 60 && s.start <= 120), true);
});

test('chunking a 6-hour lecture covers everything, in order, within budget', () => {
  const segs = lecture(360);
  const chunks = chunkSegments(segs, 5000);
  assert.ok(chunks.length > 10);
  assert.equal(chunks.reduce((n, c) => n + c.segs.length, 0), segs.length);
  for (let i = 1; i < chunks.length; i++) assert.ok(chunks[i].start >= chunks[i - 1].end - 0.001);
  assert.ok(chunks.every((c) => c.tokens <= 5000 + 200));
});

// ---------- model output handling ----------
test('parseCardsJson: fences, bare arrays, truncated output', () => {
  assert.equal(parseCardsJson('```json\n{"cards":[{"front":"a","back":"b"}]}\n```').length, 1);
  assert.equal(parseCardsJson('[{"front":"a","back":"b"}]').length, 1);
  const truncated = '{"cards":[{"type":"basic","front":"Q1 {with braces}","back":"A1","extra":"","t":"0:10","tags":["x"]},{"type":"basic","front":"Q2","back":"A2","extra":"","t":"0:20","tags":[]},{"type":"basic","front":"Q3","ba';
  const got = parseCardsJson(truncated);
  assert.deepEqual(got.map((c) => c.front), ['Q1 {with braces}', 'Q2']);
  assert.deepEqual(parseCardsJson({ cards: [{ front: 'x', back: 'y' }] }).length, 1);
  assert.deepEqual(parseCardsJson('no json here'), []);
});

test('normalizeCard: cloze handling, markdown, sanitising, time clamp', () => {
  const chunk = { start: 100, end: 200 };
  const c1 = normalizeCard({ type: 'cloze', front: 'The {{c1::mitochondria}} makes ATP', back: '', t: '1:50' }, chunk);
  assert.equal(c1.type, 'cloze');
  assert.equal(c1.t, 110);
  const c2 = normalizeCard({ type: 'cloze', front: 'No deletion here', back: 'answer' }, chunk);
  assert.equal(c2.type, 'basic');
  assert.equal(normalizeCard({ type: 'cloze', front: 'No deletion', back: '' }, chunk), null);
  const c3 = normalizeCard({ type: 'basic', front: 'What is **ATP**?', back: 'Energy <script>alert(1)</script><img src=x onerror=alert(1)>', t: '99:00' }, chunk);
  assert.equal(c3.front, 'What is <b>ATP</b>?');
  assert.equal(c3.back, 'Energy');
  assert.equal(c3.t, 100); // out-of-range timestamp falls back to chunk start
  assert.equal(normalizeCard({ front: 'Q', back: '' }, chunk), null);
  const c4 = normalizeCard({ type: 'basic', front: '2*3*4 = ?', back: '24' }, null);
  assert.equal(c4.front, '2*3*4 = ?');
});

test('schema: hint is a required string, prompt asks for it', () => {
  const item = CARDS_SCHEMA.properties.cards.items;
  assert.equal(item.properties.hint.type, 'string');
  assert.ok(item.required.includes('hint'));
  // OpenAI strict mode: every property required, no extras.
  assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
  assert.equal(item.additionalProperties, false);
  const sys = systemPrompt({ mode: 'deep', cardType: 'mixed' });
  assert.match(sys, /"hint":"…"/);
  assert.match(sys, /<table>/);
  assert.match(sys, /<ol>/);
  assert.match(systemPrompt({ mode: 'exam' }), /Comparisons/);
  assert.equal(REWRITES.hint, 'Add a hint');
  assert.match(rewritePrompt({ type: 'basic', front: 'Q', back: 'A', hint: 'H' }, 'fix'), /"hint":"H"/);
  assert.match(rewritePrompt({ type: 'basic', front: 'Q', back: 'A' }, 'hint'), /Never include the answer/);
});

test('parseCardsJson salvages truncated cards that start with "hint"', () => {
  const got = parseCardsJson('{"cards":[{"hint":"a gas","type":"basic","front":"Q1","back":"A1","extra":"","t":"","tags":[]},{"hint":"x","front":"Q2');
  assert.deepEqual(got.map((c) => [c.front, c.hint]), [['Q1', 'a gas']]);
});

test('normalizeCard: hint kept, sanitised, dropped when it repeats the answer', () => {
  const ok = normalizeCard({ type: 'basic', front: 'What gas do plants release?', back: 'Oxygen', hint: 'Think about **what we breathe**<script>x</script>' }, null);
  assert.equal(ok.hint, 'Think about <b>what we breathe</b>');
  assert.equal(normalizeCard({ type: 'basic', front: 'What gas?', back: 'Oxygen', hint: 'It is oxygen' }, null).hint, '');
  assert.equal(normalizeCard({ type: 'basic', front: 'What gas?', back: 'Oxygen.', hint: 'OXYGEN' }, null).hint, '');
  assert.equal(normalizeCard({ type: 'cloze', front: 'Plants release {{c1::oxygen}}', back: '', hint: 'a gas, not oxygen' }, null).hint, '');
  assert.equal(normalizeCard({ type: 'cloze', front: 'Plants release {{c1::oxygen}}', back: '', hint: 'a gas' }, null).hint, 'a gas');
  // Partial overlap with a longer answer is fine.
  assert.equal(normalizeCard({ type: 'basic', front: 'What is ATP?', back: 'The energy currency of the cell', hint: 'Think energy' }, null).hint, 'Think energy');
  // Missing hint/context become ''.
  const bare = normalizeCard({ type: 'basic', front: 'Q', back: 'A' }, null);
  assert.equal(bare.hint, '');
  assert.equal(bare.context, '');
});

test('context: transcript words around the card moment, cut at word boundaries', () => {
  const segs = [];
  for (let i = 0; i < 30; i++) segs.push({ start: i * 5, end: i * 5 + 5, text: `Sentence number ${i} has six words.` });
  const c = contextAround(segs, 50);
  // Segments overlapping [40, 75]: 8 through 15 (edges touch), whole sentences, no cut.
  assert.ok(c.startsWith('Sentence number 8 has'), c);
  assert.ok(c.endsWith('words.'));
  assert.ok(c.split(' ').length <= 60);
  assert.ok(!c.includes('…'));
  const long = contextAround(segs, 50, { before: 30, after: 60 });
  assert.ok(long.replace('…', '').split(' ').length <= 60);
  assert.ok(long.startsWith('…') || long.endsWith('…'));
  assert.equal(contextAround(segs, null), '');
  assert.equal(contextAround([{ start: null, end: null, text: 'x y z' }], 10), '');
  // Mid-sentence edges get an ellipsis.
  const mid = contextAround([{ start: 0, end: 3, text: 'Earlier words.' }, { start: 3, end: 5, text: 'and the start of a' }, { start: 5, end: 10, text: 'thought that ends' }, { start: 100, end: 105, text: 'Later.' }], 6, { before: 2, after: 2 });
  assert.equal(mid, '…and the start of a thought that ends…');
  // normalizeCard uses the chunk's segments.
  const card = normalizeCard({ type: 'basic', front: 'Q', back: 'A', t: '0:50' }, { start: 0, end: 150, segs });
  assert.equal(card.context, c);
  assert.equal(normalizeCard({ type: 'basic', front: 'Q', back: 'A', t: '0:50' }, { start: 0, end: 150 }).context, '');
});

test('mdToHtml: markdown tables and lists become HTML', () => {
  assert.equal(mdToHtml('| Type | Speed |\n|---|:--:|\n| **A** | fast |\n| B | slow |'),
    '<table><thead><tr><th>Type</th><th>Speed</th></tr></thead><tbody><tr><td><b>A</b></td><td>fast</td></tr><tr><td>B</td><td>slow</td></tr></tbody></table>');
  assert.equal(mdToHtml('Steps:\n1. Mix\n2. Heat\n3. Cool'), 'Steps:<ol><li>Mix</li><li>Heat</li><li>Cool</li></ol>');
  assert.equal(mdToHtml('- one\n- two\nafter'), '<ul><li>one</li><li>two</li></ul>after');
  assert.equal(mdToHtml('1. Only one item'), '1. Only one item');
  assert.equal(mdToHtml('a | b'), 'a | b');
  assert.equal(mdToHtml('line1\n\nline2'), 'line1<br><br>line2');
  // HTML written by the model keeps its structure without stray <br>s.
  assert.equal(mdToHtml('<table>\n<tr><th>X</th></tr>\n<tr><td onclick="x">1</td></tr>\n</table>'), '<table><tr><th>X</th></tr><tr><td>1</td></tr></table>');
  assert.equal(mdToHtml('<ol>\n<li>a</li>\n<li>b</li>\n</ol>'), '<ol><li>a</li><li>b</li></ol>');
});

test('sentenceWith finds the sentence holding the answer', () => {
  const text = 'Plants are green. Chlorophyll absorbs red and blue light. It reflects green.';
  assert.equal(sentenceWith(text, 'red and blue'), 'Chlorophyll absorbs red and blue light.');
  assert.equal(sentenceWith(text, 'ultraviolet'), '');
});

test('duplicate detection', () => {
  const pool = [{ front: 'What does the mitochondria produce?', back: 'ATP' }];
  assert.equal(isDuplicate({ front: 'What does the mitochondria produce', back: 'ATP.' }, pool), true);
  assert.equal(isDuplicate({ front: 'Where is DNA stored?', back: 'In the nucleus' }, pool), false);
});

test('sanitizeHtml keeps formatting, drops scripts and handlers', () => {
  assert.equal(sanitizeHtml('<b onclick="x()">bold</b><script>x</script><a href="https://a.b" onclick="y">l</a><a href="javascript:z">j</a>'),
    '<b>bold</b><a href="https://a.b">l</a><a>j</a>');
  assert.equal(sanitizeHtml('<img src="cuedeck-abc.jpg" onerror="x">'), '<img src="cuedeck-abc.jpg">');
  assert.equal(sanitizeHtml('<iframe src="x"></iframe>ok'), 'ok');
});

test('sanitizeHtml allows tables but strips their attributes and scripts', () => {
  assert.equal(sanitizeHtml('<table border="1" style="x"><thead><tr><th onclick="a()">H</th></tr></thead><tbody><tr><td class="c">1<script>bad()</script></td></tr></tbody></table>'),
    '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>');
  assert.equal(sanitizeHtml('<td><img src=x onerror=alert(1)></td><caption>c</caption><colgroup></colgroup>'), '<td></td>c');
});

// ---------- no-AI generator ----------
test('heuristic cards from a transcript', () => {
  const segs = [
    { start: 0, end: 5, text: 'Welcome back to the channel, please subscribe.' },
    { start: 5, end: 12, text: 'Photosynthesis is the process plants use to turn light into chemical energy.' },
    { start: 12, end: 20, text: 'The Calvin cycle fixes 6 molecules of carbon dioxide to build one glucose molecule.' },
    { start: 20, end: 28, text: 'Chlorophyll is a pigment that absorbs mostly red and blue light in the leaves.' },
  ];
  const cards = heuristicCards(segs, { perMinute: 10, cardType: 'mixed' });
  assert.ok(cards.length >= 2);
  assert.ok(!cards.some((c) => /subscribe/i.test(c.front)));
  assert.ok(cards.some((c) => c.type === 'cloze' && /\{\{c1::/.test(c.front)));
  // Hints that narrow the answer without giving it away, and transcript context.
  for (const c of cards) {
    assert.equal(typeof c.hint, 'string');
    assert.ok(c.hint.length > 0, 'every heuristic card has a hint');
    const answer = c.type === 'cloze' ? /\{\{c1::(.*?)\}\}/.exec(c.front)[1] : c.back;
    assert.ok(!c.hint.toLowerCase().includes(answer.toLowerCase()), 'hint does not contain the answer');
    assert.ok(c.context.length > 0);
  }
});

test('heuristic hints', () => {
  assert.equal(hintFor('photosynthesis'), 'Starts with "p" · 14 letters');
  assert.equal(hintFor('carbon dioxide'), 'Starts with "c" · 2 words');
  assert.equal(hintFor('30 percent'), 'A percentage');
  assert.equal(hintFor('6'), 'A number');
  assert.equal(hintFor('5 years'), 'A number of years');
  assert.equal(hintFor('ox'), '');
});

test('settings: editing merged settings never changes DEFAULTS or what was stored', () => {
  const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };
  const frozen = deepFreeze(structuredClone(DEFAULTS));
  // A new person (nothing stored): every inner object is their own, so the edits the settings
  // page makes work, and they don't throw on (or change) the frozen defaults.
  const s = mergeSettings(frozen, {});
  s.gen.count = 99;
  s.providers.gemini.apiKey = 'k';
  s.design.accent = '#ff0000';
  assert.equal(frozen.gen.count, DEFAULTS.gen.count);
  assert.equal(frozen.providers.gemini.apiKey, '');
  assert.notEqual(s.providers, frozen.providers);
  // Stored settings: merged in, and the result doesn't share objects with them either.
  const stored = { gen: { count: 5 }, extra: { a: [1] } };
  const m = mergeSettings(frozen, stored);
  assert.equal(m.gen.count, 5);
  assert.equal(m.gen.density, DEFAULTS.gen.density);
  m.extra.a.push(2);
  assert.deepEqual(stored.extra.a, [1]);
  // The real DEFAULTS stays as it was after a merge and an edit.
  const before = JSON.stringify(DEFAULTS);
  mergeSettings(DEFAULTS, {}).gen.mode = 'deep';
  assert.equal(JSON.stringify(DEFAULTS), before);
});

// ---------- full pipeline with a mocked OpenAI-compatible server ----------
function settingsFor(gen = {}) {
  const s = mergeSettings(DEFAULTS, {});
  s.provider = 'openai';
  s.providers.openai = { preset: 'openai', baseUrl: 'https://mock.local/v1', apiKey: 'k', model: 'm' };
  Object.assign(s.gen, gen);
  return s;
}

function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    return handler(url, body, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

const jsonRes = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });

test('generateCards: 3-hour video, every section processed, cards stream in, no cap', async () => {
  const segs = lecture(180);
  let n = 0;
  const m = mockFetch((url, body) => {
    const user = body.messages.at(-1).content;
    const first = /\[(\d+:\d{2}(?::\d{2})?)\]/.exec(user.split('TRANSCRIPT:')[1])[1];
    const cards = Array.from({ length: 5 }, () => {
      n++;
      return { type: 'basic', front: `Unique question number ${n} about topic ${n * 7}?`, back: `Answer ${n}`, extra: '', t: first, tags: ['bio'] };
    });
    return jsonRes({ choices: [{ message: { content: JSON.stringify({ cards }) } }] });
  });
  try {
    const streamed = [];
    const progress = [];
    const out = await generateCards({ segs, meta: { title: 'T' }, settings: settingsFor({ density: 'normal' }), onCards: (c) => streamed.push(...c), onProgress: (p) => progress.push(p) });
    assert.ok(m.calls.length >= 5, 'several sections');
    assert.equal(out.length, m.calls.length * 5);
    assert.equal(streamed.length, out.length);
    assert.equal(progress.at(-1).done, progress.at(-1).total);
    assert.ok(out.every((c) => c.t != null && c.t >= 0 && c.t <= 180 * 60));
    // request shape: JSON schema response format, system + user
    assert.equal(m.calls[0].body.response_format.type, 'json_schema');
    assert.equal(m.calls[0].body.messages[0].role, 'system');
  } finally { m.restore(); }
});

test('generateCards: retries 429, falls back when json_schema unsupported, exact count split', async () => {
  let call = 0;
  const m = mockFetch((url, body) => {
    call++;
    if (call === 1) return jsonRes({ error: { message: 'Rate limit' } }, 429, { 'retry-after': '0' });
    if (body.response_format?.type === 'json_schema') return jsonRes({ error: { message: "'response_format.type' json_schema is not supported" } }, 400);
    const want = +(/exactly (\d+) cards/.exec(body.messages.at(-1).content)?.[1] || 0);
    const cards = Array.from({ length: want }, (_, i) => ({ type: 'cloze', front: `Fact {{c1::${call}-${i}}} number ${call * 100 + i}`, back: '', extra: '', t: '', tags: [] }));
    return jsonRes({ choices: [{ message: { content: JSON.stringify({ cards }) } }] });
  });
  try {
    const out = await generateCards({ segs: lecture(30), settings: settingsFor({ amount: 'exact', count: 37, cardType: 'cloze' }) });
    assert.equal(out.length, 37);
    assert.ok(out.every((c) => c.type === 'cloze'));
    assert.ok(m.calls.some((c) => c.body.response_format?.type === 'json_object'));
  } finally { m.restore(); }
});

test('generateCards: bad key stops immediately with a hint', async () => {
  const m = mockFetch(() => jsonRes({ error: { message: 'Incorrect API key provided' } }, 401));
  try {
    await assert.rejects(generateCards({ segs: lecture(60), settings: settingsFor() }), (e) => /key/i.test(e.hint));
    assert.ok(m.calls.length <= 3, 'stops after the parallel first wave');
  } finally { m.restore(); }
});

test('generateCards: range limits what is sent', async () => {
  const m = mockFetch((url, body) => jsonRes({ choices: [{ message: { content: '{"cards":[]}' } }] }));
  try {
    await generateCards({ segs: lecture(20), settings: settingsFor(), range: { from: 300, to: 420 } });
    const text = m.calls.map((c) => c.body.messages.at(-1).content.split('TRANSCRIPT:')[1]).join('\n');
    const times = [...text.matchAll(/\[(\d+):(\d{2})\]/g)].map((x) => +x[1] * 60 + +x[2]);
    assert.ok(times.length && times.every((t) => t >= 290 && t <= 420));
  } finally { m.restore(); }
});

test('generateCards: no-AI provider works offline', async () => {
  const s = settingsFor();
  s.provider = 'offline';
  const out = await generateCards({ segs: [
    { start: 0, end: 10, text: 'Osmosis is the movement of water across a membrane from low to high solute concentration.' },
    { start: 10, end: 20, text: 'A cell placed in salt water loses 30 percent of its water within minutes.' },
  ], settings: s });
  assert.ok(out.length >= 1);
});

// ---------- exports ----------
test('Anki TSV export follows the CueDeck note-type field order', () => {
  const src = { title: 'Vid', videoId: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk' };
  const tsv = toAnkiTsv([
    { id: '1', type: 'basic', front: 'Q\twith tab', back: 'A', hint: 'Starts with a', extra: 'E', context: 'He said A & B.', t: 65, tags: ['x'] },
    { id: '2', type: 'cloze', front: 'The {{c1::sun}} is a star', back: '', extra: '', t: null, tags: [] },
    { id: '3', type: 'reversed', front: 'Term', back: 'Definition', extra: '', t: 5, tags: [] },
  ], { deckName: 'A::B', source: src, baseTags: ['cuedeck'] });
  const lines = tsv.trim().split('\n');
  assert.deepEqual(lines.slice(0, 5), ['#separator:tab', '#html:true', '#notetype column:1', '#deck column:2', '#tags column:3']);
  // Split a TSV row, honouring quoted cells.
  const parse = (line) => {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === '\t') { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  assert.deepEqual(TSV_FIELDS.basic, ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.deepEqual(TSV_FIELDS.cloze, ['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  const basic = parse(lines[5]);
  assert.equal(basic.length, 3 + TSV_FIELDS.basic.length);
  assert.deepEqual(basic.slice(0, 9), ['CueDeck Basic', 'A::B', 'cuedeck x', 'Q\twith tab', 'A', 'Starts with a', 'E', '', 'He said A &amp; B.']);
  assert.equal(basic[9], '');
  assert.match(basic[10], /watch\?v=abcdefghijk&amp;t=65s/);
  const cloze = parse(lines[6]);
  assert.equal(cloze.length, 3 + TSV_FIELDS.cloze.length);
  assert.deepEqual(cloze.slice(0, 5), ['CueDeck Cloze', 'A::B', 'cuedeck', 'The {{c1::sun}} is a star', '']);
  const rev = parse(lines[7]);
  assert.deepEqual(rev.slice(0, 5), ['CueDeck Both Ways', 'A::B', 'cuedeck', 'Term', 'Definition']);
  assert.equal(toTwoColumn([{ type: 'cloze', front: 'The {{c1::sun}} shines', back: '' }]), 'The ____ shines\tsun\n');
});

test('Markdown export includes hint and context', () => {
  const md = toMarkdown([{ type: 'basic', front: 'Q?', back: '<table><tr><th>A</th><th>B</th></tr></table>', hint: 'Think <b>energy</b>', extra: '', context: 'The cell burns sugar.', t: 3 }], { title: 'T' });
  assert.match(md, /\*\*A:\*\* A B/);
  assert.match(md, /^ {3}Hint: Think energy$/m);
  assert.match(md, /^ {3}> The cell burns sugar\.$/m);
});

test('cardToNote: stable guid, media fields, deck name cleaning', () => {
  const card = { id: 'abc', type: 'basic', front: 'Q', back: 'A', image: 'data:image/jpeg;base64,AAAA', tags: ['t 1'] };
  const a = cardToNote(card, { source: { videoId: 'v1' } });
  const b = cardToNote({ ...card, front: 'Edited Q' }, { source: { videoId: 'v1' } });
  assert.equal(a.guid, b.guid);
  assert.match(a.fields.Media, /^<img src="cuedeck-[a-z0-9]+\.jpg">$/);
  assert.deepEqual(a.tags, ['t_1']);
  assert.equal(cleanDeckName(' a :: "b"\n:: '), 'a::b');
});

test('normalizeCard: a hint that names a key term of the answer is dropped', () => {
  const back = '<b>ATP</b> and <b>NADPH</b>, with oxygen released as a by-product.';
  for (const hint of ['ATP and NADPH', 'One is ATP']) assert.equal(normalizeCard({ type: 'basic', front: 'What does the light stage make?', back, hint }, null).hint, '', hint);
  assert.equal(normalizeCard({ type: 'basic', front: 'Where?', back: 'The <b>chloroplast</b>.', hint: 'Chloroplast' }, null).hint, '');
  assert.equal(normalizeCard({ type: 'basic', front: 'Where?', back: 'Chloroplasts', hint: 'starts with chloroplast' }, null).hint, '');
  assert.equal(normalizeCard({ type: 'cloze', front: 'It happens in {{c1::chloroplasts}}', back: '', hint: 'Chloroplast' }, null).hint, '');
  // A hint about the topic, not the answer, stays.
  assert.equal(normalizeCard({ type: 'basic', front: 'Where?', back: 'The <b>chloroplast</b>.', hint: 'A green organelle' }, null).hint, 'A green organelle');
});
