import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJson3, parseVtt, parseSrt, parseTtml, parsePlain, parseAny, parseTimedTextXml, parseInnertubeTranscript, paragraphs, toPromptText, sliceSegments } from '../extension/lib/transcript.js';
import { chunkSegments, normalizeCard, isDuplicate, generateCards } from '../extension/lib/generate.js';
import { parseCardsJson } from '../extension/lib/providers.js';
import { heuristicCards } from '../extension/lib/heuristic.js';
import { fmtTime, parseTime, sanitizeHtml, cleanDeckName } from '../extension/lib/util.js';
import { toAnkiTsv, toTwoColumn } from '../extension/lib/exporters.js';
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
test('Anki TSV export with headers and stock note types', () => {
  const tsv = toAnkiTsv([
    { id: '1', type: 'basic', front: 'Q\twith tab', back: 'A', extra: 'E', t: 65, tags: ['x'] },
    { id: '2', type: 'cloze', front: 'The {{c1::sun}} is a star', back: '', extra: '', t: null, tags: [] },
  ], { deckName: 'A::B', source: { title: 'Vid', videoId: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk' }, baseTags: ['cuedeck'] });
  const lines = tsv.trim().split('\n');
  assert.equal(lines[0], '#separator:tab');
  assert.equal(lines[5], 'Basic\tA::B\t"Q\twith tab"\t"A<br><br>E<br><br><a href=""https://www.youtube.com/watch?v=abcdefghijk&amp;t=65s"">Vid</a> · 1:05"\tcuedeck x');
  assert.match(lines[6], /^Cloze\tA::B\tThe \{\{c1::sun\}\} is a star\t/);
  assert.equal(toTwoColumn([{ type: 'cloze', front: 'The {{c1::sun}} shines', back: '' }]), 'The ____ shines\tsun\n');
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
