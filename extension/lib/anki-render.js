// Card preview: renders a CueDeck card through the real note type templates with a small,
// faithful copy of Anki's template engine, so the panel and the settings page show cards
// exactly as Anki will. previewInto() shows the result in the sandbox page
// (preview/sandbox.html), which, like Anki desktop, reuses one page and runs the card's script.
import { buildModels, cardToNote, clozeNumbers } from './anki-notes.js';
import { escapeHtml, decodeEntities } from './util.js';

// ---------------------------------------------------------------- template engine
// Anki treats a field as empty when it holds only whitespace, <br> and <div> tags.
export function fieldIsEmpty(s) {
  return /^(?:\s|&nbsp;|<\/?(?:br|div)\b[^>]*>)*$/i.test(String(s ?? ''));
}

function parseTemplate(src) {
  const root = { kind: 'root', children: [] };
  const stack = [root];
  const re = /\{\{([\s\S]*?)\}\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > last) stack[stack.length - 1].children.push({ kind: 'text', text: src.slice(last, m.index) });
    last = re.lastIndex;
    const tag = m[1].trim();
    if (tag[0] === '#' || tag[0] === '^') {
      const node = { kind: tag[0] === '#' ? 'if' : 'unless', name: tag.slice(1).trim(), children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else if (tag[0] === '/') {
      const name = tag.slice(1).trim();
      const top = stack[stack.length - 1];
      if (top.kind === 'root' || top.name !== name) throw new Error(`Template problem: {{/${name}}} without a matching opener`);
      stack.pop();
    } else if (tag[0] === '!') {
      // comment
    } else {
      const parts = tag.split(':');
      stack[stack.length - 1].children.push({ kind: 'field', name: parts.pop().trim(), filters: parts.map((p) => p.trim()) });
    }
  }
  if (last < src.length) stack[stack.length - 1].children.push({ kind: 'text', text: src.slice(last) });
  if (stack.length > 1) throw new Error(`Template problem: {{#${stack[stack.length - 1].name}}} is not closed`);
  return root;
}

// Parse "{{c1::answer::hint}}" (nested allowed) into a tree.
function parseCloze(text) {
  const root = { ord: 0, children: [], hint: null };
  const stack = [root];
  const re = /\{\{c(\d+)::|\}\}|::/g;
  let last = 0;
  let m;
  const push = (s) => {
    if (!s) return;
    const top = stack[stack.length - 1];
    if (top.hint != null) top.hint += s;
    else top.children.push(s);
  };
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index));
    last = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1]) {
      const node = { ord: +m[1], children: [], hint: null };
      if (top.hint != null) top.hint += m[0]; else top.children.push(node);
      if (top.hint == null) stack.push(node);
    } else if (m[0] === '}}') {
      if (stack.length > 1) stack.pop(); else push('}}');
    } else if (stack.length > 1 && top.hint == null) {
      top.hint = '';
    } else push('::');
  }
  push(text.slice(last));
  return root;
}

function clozeText(node, ord, side) {
  return node.children.map((c) => {
    if (typeof c === 'string') return c;
    const inner = clozeText(c, ord, side);
    if (c.ord !== ord) return `<span class="cloze-inactive" data-ordinal="${c.ord}">${inner}</span>`;
    if (side === 'a') return `<span class="cloze" data-ordinal="${c.ord}">${inner}</span>`;
    const shown = c.hint ? `[${c.hint}]` : '[...]';
    return `<span class="cloze" data-cloze="${escapeHtml(clozeText(c, ord, 'a'))}" data-ordinal="${c.ord}">${shown}</span>`;
  }).join('');
}

function stripHtmlKeepText(s) {
  return decodeEntities(String(s).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\[sound:[^\]]*\]/g, '');
}

function applyFilter(name, value, ctx) {
  switch (name) {
    case 'text': return stripHtmlKeepText(value);
    case 'cloze': return clozeText(parseCloze(value), ctx.clozeOrd, ctx.side);
    case 'hint':
      return fieldIsEmpty(value) ? '' : `<a class="hint" href="#" onclick="this.style.display='none';document.getElementById('hint${ctx.hintId}').style.display='block';return false;">Show hint</a><div id="hint${ctx.hintId}" class="hint" style="display:none">${value}</div>`;
    case 'type': return '';
    default: return value;
  }
}

function renderNodes(nodes, ctx) {
  let out = '';
  for (const n of nodes) {
    if (n.kind === 'text') out += n.text;
    else if (n.kind === 'if' || n.kind === 'unless') {
      const empty = fieldIsEmpty(lookup(n.name, ctx, false));
      if ((n.kind === 'if') !== empty) out += renderNodes(n.children, ctx);
    } else {
      let v = lookup(n.name, ctx, true);
      for (const f of [...n.filters].reverse()) v = applyFilter(f, v, ctx);
      out += v;
    }
  }
  return out;
}

function lookup(name, ctx, strict) {
  if (name in ctx.fields) return ctx.fields[name];
  if (name in ctx.special) return ctx.special[name];
  if (strict) throw new Error(`Template problem: unknown field {{${name}}}`);
  return '';
}

/**
 * Render one side of a note the way Anki does.
 * @param {{qfmt:string, afmt:string}} template
 * @param {object} fields   field name -> html
 * @param {{side:'q'|'a', ord?:number, clozeOrd?:number, tags?:string[], deck?:string, cardName?:string, noteType?:string}} o
 */
export function renderTemplate(template, fields, o) {
  const ctx = {
    fields,
    side: 'q',
    clozeOrd: o.clozeOrd || (o.ord || 0) + 1,
    hintId: 0,
    special: {
      Tags: (o.tags || []).join(' '),
      Deck: o.deck || 'Default',
      Subdeck: String(o.deck || 'Default').split('::').pop(),
      Card: o.cardName || 'Card 1',
      Type: o.noteType || '',
      CardFlag: '',
    },
  };
  const q = renderNodes(parseTemplate(template.qfmt).children, ctx);
  if (o.side !== 'a') return q;
  ctx.side = 'a';
  ctx.special.FrontSide = q;
  return renderNodes(parseTemplate(template.afmt).children, ctx);
}

// ---------------------------------------------------------------- full card documents
const REPLAY = '<svg class="playImage" viewBox="0 0 64 64" version="1.1"><circle cx="32" cy="32" r="29"/><path d="M56.502,32.301l-37.502,20.101l0.329,-40.804l37.173,20.703Z"/></svg>';

function mediaForPreview(fields, media) {
  const out = { ...fields };
  for (const md of media) {
    for (const k of Object.keys(out)) {
      out[k] = out[k]
        .split(`[sound:${md.name}]`).join(`<a class="replay-button soundLink" href="#" onclick="var a=this.nextElementSibling;a.currentTime=0;a.play();return false;">${REPLAY}</a><audio src="${md.dataUrl}" preload="none"></audio>`)
        .split(md.name).join(md.dataUrl);
    }
  }
  return out;
}

// Like Anki desktop's reviewer page: a little margin, images never wider than the card.
const ANKI_PAGE_CSS = `html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 22px 18px 30px; overflow-wrap: break-word; }
html.cd-night { background: #17181b; }
img { max-width: 100%; max-height: 95vh; }
#qa { min-height: 1px; }`;

/**
 * A full HTML document for one side of a card, as Anki would show it.
 * @returns {string}
 */
export function renderCardHtml({ card, source, design, side = 'front', ord = 0, night = false, deck = 'CueDeck' } = {}) {
  const note = cardToNote(card || {}, { source, includeSource: true, includeMedia: true, baseTags: ['cuedeck'], design });
  const model = note.model;
  const isCloze = model.type === 1;
  let tIndex = 0;
  let clozeOrd = ord + 1;
  if (isCloze) {
    const nums = clozeNumbers(note.fields.Text);
    if (nums.length && !nums.includes(clozeOrd)) clozeOrd = nums[0];
  } else tIndex = Math.min(Math.max(0, ord), model.templates.length - 1);
  const tpl = model.templates[tIndex];
  const html = renderTemplate(tpl, mediaForPreview(note.fields, note.media), {
    side: side === 'back' ? 'a' : 'q', ord: isCloze ? clozeOrd - 1 : tIndex, clozeOrd,
    // Anki stores a note's tags sorted.
    tags: [...note.tags].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })), deck, cardName: tpl.name, noteType: model.name,
  });
  const n = isCloze ? clozeOrd : tIndex + 1;
  return `<!doctype html>
<html class="${night ? 'cd-night' : ''}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base target="_blank">
<title>Card preview</title>
<style>${ANKI_PAGE_CSS}
${model.css}</style>
</head>
<body class="card card${n}${night ? ' nightMode night_mode' : ''}"><div id="qa">${html}</div></body></html>`;
}

// ---------------------------------------------------------------- live preview in an iframe
const SANDBOX = new URL('../preview/sandbox.html', import.meta.url).href;
const frames = new WeakMap();

/**
 * Show a card in an <iframe> (loads the sandbox page on first use). Resizes the iframe to the
 * card's height unless opts.fixedHeight. Resolves once the card is shown.
 */
export function previewInto(iframe, opts = {}) {
  const html = renderCardHtml(opts);
  let st = frames.get(iframe);
  if (!st) {
    st = { loaded: null, waiters: [], fixed: false };
    frames.set(iframe, st);
    const onMessage = (e) => {
      if (!iframe.isConnected && !iframe.contentWindow) { window.removeEventListener('message', onMessage); return; }
      if (e.source !== iframe.contentWindow) return;
      const d = e.data || {};
      if (d.type === 'cd-preview-height' && typeof d.height === 'number') {
        if (!st.fixed) iframe.style.height = Math.ceil(d.height) + 'px';
        st.waiters.splice(0).forEach((r) => r());
      }
    };
    window.addEventListener('message', onMessage);
  }
  st.fixed = !!opts.fixedHeight;
  if (!st.loaded || iframe.src !== SANDBOX) {
    st.loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
    if (!iframe.title) iframe.title = 'Card preview';
    iframe.src = SANDBOX;
  }
  return st.loaded.then(() => new Promise((resolve) => {
    st.waiters.push(resolve);
    iframe.contentWindow?.postMessage({ type: 'cd-preview', html }, '*');
    setTimeout(resolve, 1500);
  }));
}

// ---------------------------------------------------------------- demo content
// A small diagram drawn here (no network), used as the sample card's image.
const DIAGRAM = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="720" height="340" viewBox="0 0 720 340" font-family="-apple-system, Segoe UI, Roboto, sans-serif">
<rect width="720" height="340" fill="#ffffff"/>
<ellipse cx="330" cy="178" rx="236" ry="118" fill="#eef6e9" stroke="#5f9e4a" stroke-width="4"/>
<ellipse cx="330" cy="178" rx="222" ry="105" fill="none" stroke="#9ccb88" stroke-width="2"/>
${[[200, 135], [282, 190], [370, 128], [450, 192]].map(([x, y]) => [0, 1, 2, 3, 4].map((i) => `<rect x="${x}" y="${y + i * 13}" width="62" height="11" rx="5.5" fill="#86c46b" stroke="#4d8a3a" stroke-width="1.5"/>`).join('')).join('')}
<path d="M262 168 L282 200 M344 200 L370 160 M432 160 L450 205" stroke="#4d8a3a" stroke-width="3" fill="none"/>
<line x1="432" y1="134" x2="560" y2="62" stroke="#1d1d1f" stroke-width="1.5"/>
<circle cx="432" cy="134" r="4.5" fill="#1d1d1f"/>
<text x="568" y="58" font-size="19" font-weight="600" fill="#1d1d1f">Thylakoid</text>
<text x="568" y="81" font-size="15" fill="#6e6e73">light reactions</text>
<line x1="250" y1="250" x2="150" y2="306" stroke="#1d1d1f" stroke-width="1.5"/>
<circle cx="250" cy="250" r="4.5" fill="#1d1d1f"/>
<text x="24" y="312" font-size="19" font-weight="600" fill="#1d1d1f">Stroma</text>
<text x="24" y="333" font-size="15" fill="#6e6e73">Calvin cycle</text>
</svg>`);

export function sampleCards() {
  const source = { title: 'Photosynthesis, explained', url: 'https://www.youtube.com/watch?v=CueDeckDemo', videoId: 'CueDeckDemo' };
  const cards = [
    {
      id: 'demo-1', type: 'basic', t: 222, tags: ['biology', 'photosynthesis'], selected: true,
      front: 'What does the light-dependent stage of photosynthesis produce?',
      back: '<b>ATP</b> and <b>NADPH</b>, with oxygen released as a by-product.',
      hint: 'Two energy carriers and one gas.',
      extra: 'ATP and NADPH carry the captured light energy to the Calvin cycle, which uses it to build sugar from CO₂.',
      context: 'So once the light hits the thylakoid membrane, the energy gets stored in two molecules, ATP and NADPH. And the water that was split along the way? That is where the oxygen we breathe comes from.',
    },
    {
      id: 'demo-2', type: 'cloze', t: 95, tags: ['biology'], selected: true,
      front: 'Photosynthesis takes place in the {{c1::chloroplasts}}, where the pigment {{c2::chlorophyll::a green pigment}} absorbs red and blue light.',
      back: '', hint: '',
      extra: 'Green light is mostly reflected, which is why leaves look green.',
      context: 'Inside every leaf cell you will find dozens of chloroplasts, and they are packed with chlorophyll, a pigment that soaks up red and blue light but bounces green light back.',
    },
    {
      id: 'demo-3', type: 'reversed', t: 410, tags: ['terms'], selected: true,
      front: 'Stomata', back: 'Small pores in a leaf that let CO₂ in and water vapour out.',
      hint: '', extra: 'Plants close them on hot, dry days to save water.', context: '',
    },
    {
      id: 'demo-4', type: 'basic', t: 515, tags: ['biology', 'calvin_cycle'], selected: true,
      front: 'What are the three stages of the Calvin cycle?',
      back: '<ol><li><b>Fixation</b>: RuBisCO attaches CO₂ to RuBP.</li><li><b>Reduction</b>: ATP and NADPH turn 3-PGA into G3P.</li><li><b>Regeneration</b>: most G3P is recycled to rebuild RuBP.</li></ol>',
      hint: 'Fix, reduce, regenerate.', extra: 'One in six G3P molecules leaves the cycle to make glucose.',
      context: 'The Calvin cycle runs in three steps. First carbon fixation, where RuBisCO grabs the CO₂. Then reduction, powered by ATP and NADPH. Finally the cycle regenerates RuBP so it can start again.',
    },
    {
      id: 'demo-5', type: 'basic', t: 742, tags: ['biology', 'adaptations'], selected: true,
      front: 'How do C3, C4 and CAM plants fix carbon?',
      back: '<table><tr><th></th><th>First product</th><th>Stomata open</th><th>Example</th></tr><tr><td>C3</td><td>3-PGA</td><td>Day</td><td>Wheat</td></tr><tr><td>C4</td><td>Oxaloacetate</td><td>Day</td><td>Maize</td></tr><tr><td>CAM</td><td>Oxaloacetate</td><td>Night</td><td>Cactus</td></tr></table>',
      hint: '', extra: 'C4 and CAM plants waste less water and energy in <mark>hot, dry climates</mark>.',
      context: 'C4 plants like maize separate the steps in space, CAM plants like cacti separate them in time, opening their stomata only at night.',
    },
    {
      id: 'demo-6', type: 'basic', t: 168, tags: ['biology'], selected: true, image: DIAGRAM,
      front: 'Where in the chloroplast does each stage happen?',
      back: 'Light reactions: the <b>thylakoid membranes</b>.<br>Calvin cycle: the <b>stroma</b>.',
      hint: '', extra: 'The overall reaction: <code>6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂</code>', context: '',
    },
    {
      id: 'demo-7', type: 'basic', t: 610, tags: ['biology', 'limiting_factors'], selected: true,
      front: 'How does the rate of photosynthesis change as light gets brighter?',
      back: 'It rises steadily, then <b>levels off</b> once another factor, such as CO₂, limits it.',
      hint: 'Think about what else the plant needs.', extra: '',
      context: 'Turn up the light and the plant photosynthesises faster, but only up to a point. After that the curve flattens out, because now carbon dioxide or temperature is holding it back.',
      visual: { kind: 'line', title: 'Light intensity and photosynthesis', x: 'Light intensity (klx)', y: 'Rate (relative)', expr: '', range: '',
        items: [['0', '0'], ['5', '30'], ['10', '55'], ['15', '74'], ['20', '86'], ['25', '92'], ['30', '94'], ['35', '95']].map(([label, value]) => ({ label, value, group: '' })) },
    },
    {
      id: 'demo-8', type: 'basic', t: 530, tags: ['biology', 'calvin_cycle'], selected: true,
      front: 'Why is the Calvin cycle called a cycle?',
      back: 'Its last stage <b>rebuilds RuBP</b>, the molecule its first stage needs, so it can run again.',
      hint: 'Look at what the last step makes.', extra: '',
      context: 'Finally the cycle regenerates RuBP so it can start again.',
      visual: { kind: 'cycle', title: 'Calvin cycle', x: '', y: '', expr: '', range: '',
        items: [{ label: 'Carbon fixation', value: '', group: '' }, { label: 'Reduction to G3P', value: '', group: '' }, { label: 'RuBP regenerated', value: '', group: '' }] },
    },
  ];
  return { source, cards };
}
