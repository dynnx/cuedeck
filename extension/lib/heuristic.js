// Rule-based card maker used when no AI is configured. It finds definitional sentences
// ("X is a …", "X refers to …") and information-dense sentences (numbers, rare terms,
// proper nouns) and turns them into definition and cloze cards.
import { paragraphs, contextAround } from './transcript.js';
import { fmtTime } from './util.js';

const STOP = new Set(`a about above after again against all am an and any are as at be because been before being below
between both but by can could did do does doing down during each few for from further had has have having he her here
hers herself him himself his how i if in into is it its itself just like me more most my myself no nor not now of off
on once only or other our ours ourselves out over own really right same she should so some such than that the their
theirs them themselves then there these they this those through to too under until up very was we were what when where
which while who whom why will with would you your yours yourself yourselves okay ok um uh yeah gonna wanna going thing
things kind sort lot get got go know mean see say said actually basically also well one two even much many way make
want need look let us still thats dont doesnt im youre were theyre its weve ive youve cant wont isnt arent didnt`.split(/\s+/));

const DEF_PATTERNS = [
  /^(.{3,60}?)\s+(?:is|are)\s+(?:defined as|called|known as)\s+(.{5,200})$/i,
  /^(.{3,60}?)\s+(?:refers to|means|stands for)\s+(.{5,200})$/i,
  /^(?:we call|this is called|that's called|it's called|is called)\s+(.{3,60})$/i,
  /^(.{3,50}?)\s+(?:is|are)\s+(?:a|an|the)\s+(.{8,200})$/i,
];

function sentences(text) {
  // Caption text may lack punctuation; fall back to ~25-word windows.
  const raw = text.replace(/\s+/g, ' ').split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"'(\p{Lu}])/u);
  const out = [];
  for (const s of raw) {
    const words = s.split(' ');
    if (words.length <= 40) out.push(s.trim());
    else for (let i = 0; i < words.length; i += 25) out.push(words.slice(i, i + 25).join(' '));
  }
  return out.filter((s) => s.split(' ').length >= 6);
}

// A hint that narrows the answer without giving it away.
// "photosynthesis" -> 'Starts with "p" · 14 letters'; "carbon dioxide" -> 'Starts with "c" · 2 words';
// "30 percent" -> 'A percentage'; "6" -> 'A number'.
export function hintFor(answer) {
  const a = String(answer ?? '').trim();
  if (!a) return '';
  if (/^\d/.test(a)) {
    if (/%|percent/i.test(a)) return 'A percentage';
    const unit = /\b(km|kg|mph|years?|degrees?|million|billion|thousand)\b/i.exec(a)?.[1];
    if (unit && /^(million|billion|thousand)$/i.test(unit)) return `A number in the ${unit.toLowerCase()}s`;
    if (unit) return `A number of ${/^(km|kg|mph)$/i.test(unit) ? unit : unit.toLowerCase().replace(/s?$/, 's')}`;
    return 'A number';
  }
  const words = a.split(/\s+/);
  const first = words[0][0].toLowerCase();
  if (words.length > 1) return `Starts with "${first}" · ${words.length} words`;
  const letters = (a.match(/\p{L}/gu) || []).length;
  if (letters < 3) return '';
  return `Starts with "${first}" · ${letters} letters`;
}

// For definition answers: the first content word and the length, e.g. 'Begins "process …" · 9 words'.
function defHint(def) {
  const words = def.split(/\s+/).filter(Boolean);
  const first = words.find((w) => !/^(a|an|the|to|of|is|are|that|which)$/i.test(w)) || words[0] || '';
  if (words.length < 3) return '';
  return `Begins "${first.replace(/[^\p{L}\p{N}'-]/gu, '').toLowerCase()} …" · ${words.length} words`;
}

// Start time of the caption line where sentence s begins (falls back to the paragraph start).
function sentenceStart(p, s) {
  const lead = s.split(' ').slice(0, 3).join(' ').toLowerCase();
  const seg = p.segs?.find((x) => x.text.toLowerCase().includes(lead));
  return seg?.start ?? p.start;
}

function tokenize(s) {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
}

export function heuristicCards(segs, { perMinute = 1, exact = null, cardType = 'mixed' } = {}) {
  const paras = paragraphs(segs, 30);
  const all = [];
  for (const p of paras) for (const s of sentences(p.text)) all.push({ s, t: sentenceStart(p, s) });
  if (!all.length) return [];

  // Document frequency for keyword weight.
  const freq = new Map();
  for (const { s } of all) for (const w of new Set(tokenize(s))) if (!STOP.has(w) && w.length > 3) freq.set(w, (freq.get(w) || 0) + 1);

  const scored = all.map(({ s, t }) => {
    let score = 0;
    let def = null;
    for (const re of DEF_PATTERNS) {
      const m = re.exec(s.replace(/[.!?]+$/, ''));
      if (m) { def = m; score += 4; break; }
    }
    if (/\b\d+(?:[.,]\d+)?\s*(?:%|percent|km|kg|mph|years?|degrees?|million|billion|thousand)?\b/i.test(s)) score += 1.5;
    if (/\b(because|therefore|so that|which means|the reason|causes?|leads? to|results? in)\b/i.test(s)) score += 1.5;
    if (/\b(important|key|remember|main|essential|crucial|first|second|finally)\b/i.test(s)) score += 1;
    const toks = tokenize(s);
    const kw = toks.filter((w) => !STOP.has(w) && w.length > 3);
    score += kw.reduce((a, w) => a + (freq.get(w) > 1 && freq.get(w) < all.length / 3 ? 0.4 : 0), 0);
    if (/\b(subscribe|sponsor|like this video|comment below|patreon|link in the description)\b/i.test(s)) score -= 10;
    if (/^(so|and|but|um|uh|okay|alright)\b/i.test(s)) score -= 0.5;
    return { s, t, score, def, kw };
  });

  const minutes = Math.max(1, ((segs[segs.length - 1]?.end ?? 0) - (segs[0]?.start ?? 0)) / 60);
  const want = exact || Math.max(3, Math.round(minutes * perMinute));
  const picked = scored.filter((x) => x.score > 1).sort((a, b) => b.score - a.score).slice(0, want).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));

  const ctx = (t) => contextAround(segs, t);
  const cards = [];
  for (const x of picked) {
    const tLabel = x.t != null ? fmtTime(x.t) : '';
    if (x.def && x.def[2] && cardType !== 'cloze') {
      const term = x.def[1].replace(/^(so|and|but|now|well),?\s+/i, '').trim();
      const def = x.def[2].trim().replace(/[.!?]+$/, '');
      if (term.split(' ').length <= 6) {
        cards.push({ type: cardType === 'reversed' || cardType === 'mixed' ? 'reversed' : 'basic', front: `What is ${term}?`.replace(/^What is (a|an|the) /i, 'What is $1 '), back: def, hint: defHint(def), extra: '', context: ctx(x.t), t: tLabel, tags: [] });
        if (cards[cards.length - 1].type === 'reversed') cards[cards.length - 1].front = term;
        continue;
      }
    }
    // Cloze the best keyword (a number if present, else the most "specific" word).
    const num = /\b\d+(?:[.,]\d+)?(?:\s*(?:%|percent|km|kg|mph|years?|degrees?|million|billion|thousand))?/i.exec(x.s);
    let target = num?.[0];
    if (!target) {
      const best = x.kw.filter((w) => (freq.get(w) || 0) >= 1).sort((a, b) => (freq.get(a) || 99) - (freq.get(b) || 99) || b.length - a.length)[0];
      if (best) {
        const m = new RegExp(`\\b${best.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').exec(x.s);
        target = m?.[0];
      }
    }
    if (!target) continue;
    const text = x.s.replace(target, `{{c1::${target}}}`);
    const hint = hintFor(target);
    if (cardType === 'basic' || cardType === 'reversed') {
      cards.push({ type: 'basic', front: x.s.replace(target, '_____'), back: target, hint, extra: '', context: ctx(x.t), t: tLabel, tags: [] });
    } else {
      cards.push({ type: 'cloze', front: text, back: '', hint, extra: '', context: ctx(x.t), t: tLabel, tags: [] });
    }
  }
  return cards;
}

// A statement card ("X is Y." on the front, loose elaboration on the back) turned into a cloze
// that deletes its key term, without AI. Returns { type: 'cloze', front, back, extra } or null
// when no deletion is clearly safe. Tried in order: a bold term, a math result after "is"/"=",
// a number in the predicate, the short subject of "X is/are/means …".
export function statementToCloze(card) {
  const front = String(card?.front ?? '').trim().replace(/\s+/g, ' ');
  if (!front || /\{\{c\d+::/.test(front)) return null;
  const done = (f) => {
    const back = String(card.back ?? '').trim();
    const extra = [back, String(card.extra ?? '').trim()].filter(Boolean).join('<br>');
    return { type: 'cloze', front: f, back: '', extra };
  };
  // 1. The bold key term.
  const bold = /<(b|strong)>([^<]{1,60})<\/\1>/i.exec(front);
  if (bold) return done(front.replace(bold[0], `{{c1::${bold[2]}}}`));
  // 2. A math result: "… is \( 2x \)." / "… = \( 4 \)".
  const math = /(\b(?:is|are|equals|gives|=)\s*)(\\\(.{1,80}?\\\))(\s*[.!]?)$/.exec(front);
  if (math) return done(front.slice(0, math.index) + math[1] + `{{c1::${math[2]}}}` + math[3]);
  if (/<[a-z]/i.test(front)) return null; // other markup: too easy to break
  const plain = front.replace(/[.!]+$/, '');
  const verb = /^(.{2,60}?)\s+(is|are|was|were|means|equals|refers to|stands for|is called|are called)\s+(.+)$/i.exec(plain);
  if (!verb) return null;
  // 3. A number in the predicate ("A right angle is 90 degrees").
  const num = /(?:^|\s)(-?\d+(?:[.,]\d+)?(?:\s*(?:%|percent|degrees?|km|kg|m|s))?)(?=$|[\s,.;])/i.exec(verb[3]);
  const tail = front.slice(plain.length);
  if (num) {
    const at = verb[1].length + 1 + verb[2].length + 1 + num.index + (num[0].length - num[1].length);
    return done(plain.slice(0, at) + `{{c1::${num[1]}}}` + plain.slice(at + num[1].length) + tail);
  }
  // 4. The short subject: "Osmosis is the movement of water …" → "{{c1::Osmosis}} is …".
  const art = /^(the|a|an)\s+/i.exec(verb[1]);
  const subject = art ? verb[1].slice(art[0].length) : verb[1];
  const n = subject.split(/\s+/).length;
  if (n > 4 || /^(it|this|that|these|those|there|they|he|she|we|you|i)$/i.test(subject)) return null;
  return done(`${art ? art[0] : ''}{{c1::${subject}}}${plain.slice(verb[1].length)}${tail}`);
}
