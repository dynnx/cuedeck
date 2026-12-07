import { test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from '../extension/lib/anki-connect.js';

function withFetch(impl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => { globalThis.fetch = orig; });
}

test('AnkiConnect reply is returned', () => withFetch(
  async () => new Response('{"result": 6, "error": null}'),
  async () => assert.equal(await client().call('version'), 6)));

test('another program on the port is named, not "unexpected reply"', () => withFetch(
  async () => new Response('<!DOCTYPE HTML><html><body>Error code: 501 Unsupported method (POST)</body></html>', { status: 501 }),
  async () => {
    await assert.rejects(client('http://127.0.0.1:8765').call('version'), (e) => {
      assert.match(e.message, /Another program is using port 8765/);
      assert.match(e.hint, /quit and reopen Anki/);
      return true;
    });
  }));

test('nothing listening says to open or restart Anki', () => withFetch(
  async () => { throw new TypeError('Failed to fetch'); },
  async () => {
    await assert.rejects(client().call('version'), (e) => {
      assert.match(e.message, /Can't reach Anki/);
      assert.match(e.hint, /2055492159/);
      return true;
    });
  }));

// ---- note type sync (mocked AnkiConnect, never the real one)
import { syncModels, addCards, toStock } from '../extension/lib/anki-connect.js';
import { buildModels, versionMarker, cardToNote } from '../extension/lib/anki-notes.js';

function fakeAnki(state) {
  const calls = [];
  const handlers = {
    requestPermission: () => ({ permission: 'granted', requireApikey: false, version: 6 }),
    version: () => 6,
    deckNames: () => ['Default'],
    createDeck: () => 1,
    modelNames: () => Object.keys(state),
    modelFieldNames: ({ modelName }) => [...state[modelName].fields],
    modelFieldAdd: ({ modelName, fieldName, index }) => { state[modelName].fields.splice(index, 0, fieldName); return null; },
    modelStyling: ({ modelName }) => ({ css: state[modelName].css }),
    modelTemplates: ({ modelName }) => state[modelName].tpl || Object.fromEntries(state[modelName].templates.map((n) => [n, { Front: '', Back: '' }])),
    updateModelTemplates: () => null,
    updateModelStyling: ({ model }) => { state[model.name].css = model.css; return null; },
    createModel: ({ modelName, inOrderFields, css, cardTemplates }) => { state[modelName] = { fields: [...inOrderFields], css, templates: cardTemplates.map((t) => t.Name) }; return {}; },
    storeMediaFile: ({ filename }) => filename,
    canAddNotesWithErrorDetail: ({ notes }) => notes.map(() => ({ canAdd: true })),
    addNotes: ({ notes }) => notes.map((_, i) => 1000 + i),
  };
  const fetch = async (_url, init) => {
    const { action, params } = JSON.parse(init.body);
    calls.push({ action, params });
    if (/Remove|Rename|delete/i.test(action)) throw new Error('destructive call ' + action);
    const h = handlers[action];
    return new Response(JSON.stringify(h ? { result: h(params || {}), error: null } : { result: null, error: 'unsupported action ' + action }));
  };
  return { fetch, calls };
}

test('syncModels adds missing fields in place and updates templates + styling', async () => {
  const state = {
    'CueDeck Basic': { fields: ['Front', 'Back', 'Extra', 'Media', 'Source', 'My notes'], css: '.card{}', templates: ['Card 1'] },
    'CueDeck Both Ways': { fields: ['Front', 'Back', 'Extra', 'Media', 'Source'], css: '', templates: ['Forward', 'Reverse'] },
    Basic: { fields: ['Front', 'Back'], css: '', templates: ['Card 1'] },
  };
  const { fetch, calls } = fakeAnki(state);
  await withFetch(fetch, async () => {
    const res = await syncModels({ design: { accent: '#34c759' } });
    assert.deepEqual(res.updated, ['CueDeck Basic', 'CueDeck Both Ways']);
    assert.deepEqual(res.missing, ['CueDeck Cloze']);
  });
  // New fields slot in after their neighbours; the user's own field stays.
  assert.deepEqual(state['CueDeck Basic'].fields, ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip', 'My notes']);
  assert.deepEqual(state['CueDeck Both Ways'].fields, ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  const tpl = calls.filter((c) => c.action === 'updateModelTemplates').map((c) => c.params.model);
  assert.deepEqual(tpl.map((m) => m.name), ['CueDeck Basic', 'CueDeck Both Ways']);
  assert.deepEqual(Object.keys(tpl[1].templates), ['Forward', 'Reverse']);
  const models = buildModels({ accent: '#34c759' });
  assert.equal(tpl[0].templates['Card 1'].Front, models.basic.templates[0].qfmt);
  const sty = calls.filter((c) => c.action === 'updateModelStyling').map((c) => c.params.model);
  assert.deepEqual(sty.map((m) => m.name), ['CueDeck Basic', 'CueDeck Both Ways']);
  assert.ok(sty[0].css.includes(versionMarker({ accent: '#34c759' })));
  assert.ok(!calls.some((c) => c.action === 'createModel'));
  assert.ok(!calls.some((c) => c.params?.modelName === 'Basic' || c.params?.model?.name === 'Basic'), 'leaves other note types alone');
});

test('syncModels skips note types whose marker already matches', async () => {
  const design = { fontSize: 'large' };
  const m = buildModels(design);
  const state = {
    'CueDeck Basic': { fields: [...m.basic.fields], css: m.basic.css, templates: ['Card 1'] },
    'CueDeck Cloze': { fields: [...m.cloze.fields], css: 'old', templates: ['Cloze'] },
  };
  const { fetch, calls } = fakeAnki(state);
  const res = await withFetch(fetch, () => syncModels({ design }));
  assert.deepEqual(res.updated, ['CueDeck Cloze']);
  assert.ok(!calls.some((c) => c.action === 'modelFieldAdd'));
  assert.deepEqual(calls.filter((c) => c.action === 'updateModelTemplates').map((c) => c.params.model.name), ['CueDeck Cloze']);
  // A second sync finds everything current.
  const again = await withFetch(fakeAnki(state).fetch, () => syncModels({ design }));
  assert.deepEqual(again.updated, []);
});

test('addCards creates missing CueDeck types it needs and sends the new fields', async () => {
  const state = { 'CueDeck Basic': { fields: ['Front', 'Back', 'Extra', 'Media', 'Source'], css: '', templates: ['Card 1'] } };
  const { fetch, calls } = fakeAnki(state);
  const cards = [
    { id: '1', type: 'basic', front: 'Q', back: 'A', hint: 'H', context: 'ctx', t: 10 },
    { id: '2', type: 'cloze', front: 'The {{c1::sun}}', back: '', t: 20 },
  ];
  const res = await withFetch(fetch, () => addCards({ deckName: 'CueDeck::T', cards, source: { title: 'T', videoId: 'abcdefghijk', url: 'https://youtu.be/abcdefghijk' }, baseTags: ['cuedeck'], includeSource: true, includeMedia: true }));
  assert.equal(res.added, 2);
  const created = calls.filter((c) => c.action === 'createModel').map((c) => c.params);
  assert.deepEqual(created.map((p) => p.modelName), ['CueDeck Cloze']);
  assert.equal(created[0].isCloze, true);
  assert.deepEqual(created[0].inOrderFields, ['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.ok(calls.some((c) => c.action === 'updateModelTemplates' && c.params.model.name === 'CueDeck Basic'));
  // Fields are fixed before templates that use them are written.
  const order = calls.map((c) => c.action);
  assert.ok(order.lastIndexOf('modelFieldAdd') < order.indexOf('updateModelTemplates'));
  const notes = calls.find((c) => c.action === 'addNotes').params.notes;
  assert.equal(notes[0].fields.Hint, 'H');
  assert.equal(notes[0].fields.Clip, 'yt:abcdefghijk@10-40');
  assert.equal(notes[1].modelName, 'CueDeck Cloze');
});

test('toStock maps the new fields onto Anki\'s built-in types', () => {
  const src = { title: 'T', videoId: 'abcdefghijk', url: 'https://youtu.be/abcdefghijk' };
  const b = toStock(cardToNote({ id: '1', type: 'basic', front: 'Q', back: 'A', hint: 'H', extra: 'E', context: 'C', t: 1 }, { source: src }));
  assert.equal(b.modelName, 'Basic');
  assert.deepEqual(Object.keys(b.fields), ['Front', 'Back']);
  assert.match(b.fields.Front, /^Q<br>.*Hint: H/);
  assert.match(b.fields.Back, /^A<br><br>E<br><br>.*From the video: “C”.*youtube/);
  const r = toStock(cardToNote({ id: '2', type: 'reversed', front: 'F', back: 'B', hint: 'H' }, {}));
  assert.equal(r.modelName, 'Basic (and reversed card)');
  assert.equal(r.fields.Front, 'F');
  const c = toStock(cardToNote({ id: '3', type: 'cloze', front: '{{c1::x}}', back: '', hint: 'H', context: 'C' }, {}));
  assert.deepEqual(Object.keys(c.fields), ['Text', 'Back Extra']);
  assert.match(c.fields['Back Extra'], /Hint: H[\s\S]*From the video/);
});

test('syncModels reports note types that are already current', async () => {
  const design = { fontSize: 'large' };
  const m = buildModels(design);
  const state = { 'CueDeck Basic': { fields: [...m.basic.fields], css: m.basic.css, templates: ['Card 1'] } };
  const res = await withFetch(fakeAnki(state).fetch, () => syncModels({ design }));
  assert.deepEqual(res.updated, []);
  assert.deepEqual(res.current, ['CueDeck Basic']);
});

test('templates the user edited in Anki are kept unless forced; forcing saves a copy first', async () => {
  const old = buildModels({ accent: '#ff3b30' }).basic;
  const edited = { 'Card 1': { Front: old.templates[0].qfmt + '<div>{{MyNotes}}</div>', Back: old.templates[0].afmt } };
  const state = { 'CueDeck Basic': { fields: [...old.fields, 'MyNotes'], css: old.css, templates: ['Card 1'], tpl: edited } };
  const a = fakeAnki(state);
  const res = await withFetch(a.fetch, () => syncModels({ design: { accent: '#34c759' } }));
  assert.deepEqual(res.customised, ['CueDeck Basic']);
  assert.deepEqual(res.updated, []);
  assert.ok(!a.calls.some((c) => /^update/.test(c.action)), 'nothing overwritten');
  const b = fakeAnki(state);
  const forced = await withFetch(b.fetch, () => syncModels({ design: { accent: '#34c759' }, force: true }));
  assert.deepEqual(forced.updated, ['CueDeck Basic']);
  const copy = b.calls.find((c) => c.action === 'createModel')?.params;
  assert.equal(copy?.modelName, 'CueDeck Basic (my version)');
  assert.match(copy.cardTemplates[0].Front, /MyNotes/);
  assert.ok(!/cuedeck-t/.test(copy.css));
  const order = b.calls.map((c) => c.action);
  assert.ok(order.indexOf('createModel') < order.indexOf('updateModelTemplates'));
});

test('an unedited note type from an older design is updated, not reported as customised', async () => {
  const old = buildModels({ accent: '#ff3b30' }).basic;
  const tpl = { 'Card 1': { Front: old.templates[0].qfmt, Back: old.templates[0].afmt } };
  const state = { 'CueDeck Basic': { fields: [...old.fields], css: old.css, templates: ['Card 1'], tpl } };
  const res = await withFetch(fakeAnki(state).fetch, () => syncModels({ design: { accent: '#34c759' } }));
  assert.deepEqual(res.updated, ['CueDeck Basic']);
  assert.deepEqual(res.customised, []);
});

test('adding fields asks first; declining changes nothing', async () => {
  const state = { 'CueDeck Basic': { fields: ['Front', 'Back', 'Extra', 'Media', 'Source'], css: '', templates: ['Card 1'] } };
  const { fetch, calls } = fakeAnki(state);
  let asked = null;
  await withFetch(fetch, async () => {
    await assert.rejects(syncModels({ confirmFields: async (list) => { asked = list; return false; } }), (e) => e.cancelled === true);
  });
  assert.deepEqual(asked, [{ name: 'CueDeck Basic', fields: ['Hint', 'Diagram', 'Context', 'Clip'] }]);
  assert.ok(!calls.some((c) => c.action === 'modelFieldAdd' || /^update/.test(c.action)));
});
