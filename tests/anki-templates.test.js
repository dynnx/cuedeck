import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModels, MODELS, TEMPLATE_VERSION, FIELDS, CARD_SCRIPT, cardToNote, clipValue, versionMarker, normalizeDesign,
} from '../extension/lib/anki-notes.js';
import { renderTemplate, renderCardHtml, sampleCards, fieldIsEmpty } from '../extension/lib/anki-render.js';
import { DEFAULTS } from '../extension/lib/settings.js';

const SOURCE = { title: 'Cells & <energy>', url: 'https://www.youtube.com/watch?v=abcdefghijk', videoId: 'abcdefghijk' };

test('note types: stable ids, names and field order', () => {
  const m = buildModels(DEFAULTS.design);
  assert.equal(m.basic.id, 1733580000101);
  assert.equal(m.reversed.id, 1733580000102);
  assert.equal(m.cloze.id, 1733580000103);
  assert.deepEqual([m.basic.name, m.reversed.name, m.cloze.name], ['CueDeck Basic', 'CueDeck Both Ways', 'CueDeck Cloze']);
  assert.deepEqual(m.basic.fields, ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.deepEqual(m.reversed.fields, ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.deepEqual(m.cloze.fields, ['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']);
  assert.deepEqual(m.reversed.templates.map((t) => t.name), ['Forward', 'Reverse']);
  assert.equal(m.cloze.type, 1);
  assert.equal(typeof TEMPLATE_VERSION, 'string');
  assert.deepEqual(MODELS.basic.fields, FIELDS.basic);
});

test('templates reference only real fields; cloze uses {{cloze:Text}} on both sides', () => {
  const special = new Set(['FrontSide', 'Tags', 'Deck', 'Subdeck', 'Card', 'Type']);
  for (const design of [DEFAULTS.design, { recall: 'off', clip: 'off', context: false, hintButton: false, showTags: false, showDeck: false }]) {
    for (const m of Object.values(buildModels(design))) {
      for (const t of m.templates) {
        for (const src of [t.qfmt, t.afmt]) {
          for (const [, tag] of src.matchAll(/\{\{([^}]*)\}\}/g)) {
            const name = tag.replace(/^[#^/]/, '').split(':').pop().trim();
            assert.ok(m.fields.includes(name) || special.has(name), `${m.name}: unknown field ${name}`);
          }
        }
      }
      if (m.type === 1) {
        assert.match(m.templates[0].qfmt, /\{\{cloze:Text\}\}/);
        assert.match(m.templates[0].afmt, /\{\{cloze:Text\}\}/);
      }
    }
  }
});

test('the card script is Anki-safe: no template braces, no ES2020 syntax, no network', () => {
  assert.ok(!CARD_SCRIPT.includes('{{') && !CARD_SCRIPT.includes('}}'));
  assert.ok(!/\?\.|\?\?/.test(CARD_SCRIPT.replace(/\/[^/\n]*\//g, '')), 'no optional chaining or nullish coalescing');
  assert.ok(!/fetch\(|XMLHttpRequest/.test(CARD_SCRIPT));
  assert.equal((CARD_SCRIPT.match(/<\/script/g) || []).length, 1);
  for (const key of ["k === 'h'", "k === 'c'", "k === 'w'"]) assert.ok(CARD_SCRIPT.includes(key));
  new Function(CARD_SCRIPT.replace(/^<script>|<\/script>$/g, '')); // parses
});

test('design is applied through the styling and the version marker', () => {
  const a = buildModels({ accent: '#ff3b30', fontSize: 'large', align: 'left' });
  assert.match(a.basic.css, /--cd-accent: #ff3b30/);
  assert.match(a.basic.css, /--cd-q: 28px/);
  assert.match(a.basic.css, /--cd-align: left/);
  assert.ok(a.basic.css.startsWith(versionMarker({ accent: '#ff3b30', fontSize: 'large', align: 'left' })));
  assert.notEqual(versionMarker(DEFAULTS.design), versionMarker({ accent: '#ff3b30' }));
  assert.equal(versionMarker({}), versionMarker(DEFAULTS.design));
  assert.ok(versionMarker().includes(TEMPLATE_VERSION));
  assert.equal(normalizeDesign({ accent: 'nope' }).accent, DEFAULTS.design.accent);
  assert.equal(normalizeDesign({ accent: '#F80' }).accent, '#ff8800');
  const off = buildModels({ recall: 'off', clip: 'off', context: false });
  assert.ok(!off.basic.templates[0].qfmt.includes('cd-recall"'));
  assert.ok(!off.basic.templates[0].afmt.includes('cd-clip"'));
  assert.ok(!off.basic.templates[0].afmt.includes('{{Context}}'));
});

test('cardToNote: field values for basic, reversed and cloze', () => {
  const basic = cardToNote({ id: 'x', type: 'basic', front: 'Q', back: 'A', hint: 'H', extra: 'E', context: 'He said "a < b"', t: 42.7, tags: [] }, { source: SOURCE });
  assert.deepEqual(Object.keys(basic.fields), FIELDS.basic);
  assert.equal(basic.fields.Hint, 'H');
  assert.equal(basic.fields.Context, 'He said &quot;a &lt; b&quot;');
  assert.equal(basic.fields.Clip, 'yt:abcdefghijk@42-72');
  assert.match(basic.fields.Source, /&amp;t=42s/);
  assert.equal(basic.model.name, 'CueDeck Basic');

  const old = cardToNote({ id: 'y', type: 'reversed', front: 'F', back: 'B', t: null }, { source: SOURCE });
  assert.deepEqual(Object.keys(old.fields), FIELDS.reversed);
  assert.equal(old.fields.Hint, '');
  assert.equal(old.fields.Context, '');
  assert.equal(old.fields.Clip, '');

  const cloze = cardToNote({ id: 'z', type: 'cloze', front: 'The {{c1::sun}}', back: 'b', extra: 'e', hint: 'h', t: 3 }, { source: { title: 'T', url: 'https://example.com/v.mp4' } });
  assert.deepEqual(Object.keys(cloze.fields), FIELDS.cloze);
  assert.equal(cloze.fields.Extra, 'b<br><br>e');
  assert.equal(cloze.fields.Clip, 'url:https://example.com/v.mp4#t=3');

  const noSrc = cardToNote({ id: 'q', type: 'basic', front: 'Q', back: 'A', t: 5 }, { source: SOURCE, includeSource: false });
  assert.equal(noSrc.fields.Clip, '');
  assert.equal(noSrc.fields.Source, '');
  assert.equal(clipValue(null, 4), '');
});

test('renderer: conditionals, special fields, FrontSide', () => {
  const tpl = { qfmt: '{{#A}}[{{A}}]{{/A}}{{^B}}noB{{/B}}<{{Subdeck}}|{{Tags}}|{{text:C}}>', afmt: '{{FrontSide}}<hr>{{B}}' };
  const fields = { A: 'x', B: '<br>', C: '<b>bold</b> &amp; more' };
  assert.equal(renderTemplate(tpl, fields, { side: 'q', deck: 'A::B', tags: ['t1', 't2'] }), '[x]noB<B|t1 t2|bold & more>');
  assert.equal(renderTemplate(tpl, fields, { side: 'a', deck: 'A::B', tags: [] }), '[x]noB<B||bold & more><hr><br>');
  assert.ok(fieldIsEmpty(' <div><br></div> '));
  assert.ok(!fieldIsEmpty('<img src=a>'));
  assert.throws(() => renderTemplate({ qfmt: '{{Nope}}', afmt: '' }, {}, { side: 'q' }), /unknown field/);
  assert.throws(() => renderTemplate({ qfmt: '{{#A}}x', afmt: '' }, { A: '' }, { side: 'q' }), /not closed/);
});

test('renderer: cloze front and back like Anki', () => {
  const tpl = { qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}' };
  const fields = { Text: 'A {{c1::sun}} and a {{c2::moon::sky}}.' };
  assert.equal(renderTemplate(tpl, fields, { side: 'q', clozeOrd: 1 }),
    'A <span class="cloze" data-cloze="sun" data-ordinal="1">[...]</span> and a <span class="cloze-inactive" data-ordinal="2">moon</span>.');
  assert.equal(renderTemplate(tpl, fields, { side: 'q', clozeOrd: 2 }),
    'A <span class="cloze-inactive" data-ordinal="1">sun</span> and a <span class="cloze" data-cloze="moon" data-ordinal="2">[sky]</span>.');
  assert.equal(renderTemplate(tpl, fields, { side: 'a', clozeOrd: 2 }),
    'A <span class="cloze-inactive" data-ordinal="1">sun</span> and a <span class="cloze" data-ordinal="2">moon</span>.');
});

test('renderCardHtml: every sample card, both sides, no template syntax left', () => {
  const { source, cards } = sampleCards();
  const kinds = new Set(cards.map((c) => c.type));
  assert.deepEqual([...kinds].sort(), ['basic', 'cloze', 'reversed']);
  assert.ok(cards.some((c) => /<ol>/.test(c.back)) && cards.some((c) => /<table>/.test(c.back)) && cards.some((c) => c.image));
  assert.ok(cards.some((c) => c.hint) && cards.some((c) => c.context));
  for (const card of cards) {
    for (const side of ['front', 'back']) {
      for (const night of [false, true]) {
        const html = renderCardHtml({ card, source, side, night });
        assert.ok(!html.includes('{{'), `${card.id} ${side}: leftover {{`);
        assert.match(html, /^<!doctype html>/);
        assert.match(html, new RegExp(`<body class="card card1${night ? ' nightMode night_mode' : ''}"><div id="qa">`));
        if (side === 'back') assert.match(html, /class="cd cd-back/);
        if (card.image && side === 'back') assert.ok(html.includes(card.image));
      }
    }
  }
  const cloze = cards.find((c) => c.type === 'cloze');
  assert.match(renderCardHtml({ card: cloze, source, side: 'front' }), /class="cloze" data-cloze="chloroplasts"/);
  assert.match(renderCardHtml({ card: cloze, source, side: 'back', ord: 1 }), /<body class="card card2">[\s\S]*class="cloze" data-ordinal="2">chlorophyll</);
  const rev = cards.find((c) => c.type === 'reversed');
  const revFront = renderCardHtml({ card: rev, source, side: 'front', ord: 1 });
  assert.match(revFront, /cd-rev">Reverse</);
  assert.match(revFront, /<div class="cd-q">Small pores/);
  const basicBack = renderCardHtml({ card: cards[0], source, side: 'back' });
  assert.match(basicBack, /cd-frontside[\s\S]*What does the light-dependent[\s\S]*id="answer"[\s\S]*<div class="cd-a"><b>ATP<\/b>/);
  assert.match(basicBack, /From the video/);
  assert.match(basicBack, /<span class="cd-clipd">yt:CueDeckDemo@222-252<\/span>/);
});
