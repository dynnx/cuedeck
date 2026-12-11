// "Teach me": a short animated lesson about one card. The AI (whatever provider is set, free ones
// included) writes a lesson script as data; CueDeck plays it on its own: text, equations and
// diagrams animate scene by scene while the browser's voice reads the narration. Nothing is a
// generated video, so lessons cost nothing beyond the AI call, and the offline lesson (no AI at
// all) still works from the card itself.
//
// Pure: prompts, the schema, checking and repairing what the model wrote, arithmetic checks of
// worked steps, the offline lesson and the beat timeline. The player is study/lesson.js.
// docs/LESSONS.md has the format.
import { VISUAL_SCHEMA, normalizeVisual, compileExpr } from './visuals.js';
import { stripHtml, decodeEntities, hash } from './util.js';

export const LESSON_VERSION = 1;
export const SCENE_KINDS = ['hook', 'explain', 'steps', 'example', 'visual', 'mistake', 'check', 'recap'];
export const SCENES_MAX = 9;
export const STEPS_MAX = 8;

const STEP_SCHEMA = { type: 'object', properties: { show: { type: 'string' }, say: { type: 'string' } }, required: ['show', 'say'], additionalProperties: false };
const SCENE_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: SCENE_KINDS },
    title: { type: 'string' },
    say: { type: 'string' },
    show: { type: 'string' },
    steps: { type: 'array', items: STEP_SCHEMA },
    visual: VISUAL_SCHEMA,
    question: { type: 'string' },
    choices: { type: 'array', items: { type: 'string' } },
    answer: { type: 'string' },
    why: { type: 'string' },
  },
  required: ['kind', 'title', 'say', 'show', 'steps', 'visual', 'question', 'choices', 'answer', 'why'],
  additionalProperties: false,
};
/** Flat and fully required, so it fits strict JSON-schema modes. */
export const LESSON_SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' }, scenes: { type: 'array', items: SCENE_SCHEMA } },
  required: ['title', 'scenes'],
  additionalProperties: false,
};

export const plainOf = (html) => decodeEntities(stripHtml(String(html ?? '').replace(/<br\s*\/?>/gi, '\n'))).replace(/[ \t]+/g, ' ').trim();

// ======================================================================= prompts

export const LESSON_SYSTEM = `You are a brilliant, warm tutor who makes short animated explainer lessons, like the best YouTube math and science teachers. You write the script; an app animates it on screen and a voice reads the narration.

Write ONE lesson that teaches the student the card's material so they truly understand it and can do it themselves, in about 1 to 2 minutes of narration. Return JSON only, matching the schema.

SCENES (4 to 8, in this order, skipping ones that don't fit):
1. "hook": why this matters or a question that makes the student curious. One or two sentences.
2. "explain": the core idea in plain words, building intuition before formulas.
3. "steps" (a method, a derivation, a process) or "example" (a worked example with real numbers): "steps" holds the lines, one per step, each with its own narration. Show the work, never skip a step. 2 to 8 steps.
4. "visual": only where a picture helps: a graph of the function, a flow of the process, a cycle, a timeline, a comparison. Fill "visual" (see its rules); otherwise every scene has {"kind":"none"} with empty strings and [] in "visual".
5. "mistake": the most common mistake or misconception, and how to avoid it.
6. "check": one multiple-choice question that tests understanding (not the card's exact wording). 3 or 4 "choices", "answer" is exactly one of them, "why" explains it in one or two sentences.
7. "recap": the one thing to remember, in a sentence.

FIELDS
- "title": a short on-screen heading for the scene (2 to 6 words).
- "say": the narration, spoken aloud: natural, friendly, short sentences, 1 to 3 per scene. Write math in words ("x squared plus 3"), never LaTeX or symbols the voice can't read.
- "show": the few words or the formula on screen (under 25 words). Math in LaTeX inside \\( … \\), e.g. "\\(a^2 + b^2 = c^2\\)". Don't repeat the narration word for word; show the key words.
- "steps": for "steps" and "example" scenes: [{"show": one line of work, in LaTeX when it's math, "say": what you do and why}], else [].
- Worked math must be exactly right: every line must follow from the one before, and the arithmetic must check out. Use "=" only between equal things.
- "question", "choices", "answer", "why": only in the "check" scene; elsewhere "" and [].
- Stay true to the card. Add only standard, correct knowledge of the subject; when the card is a plain fact (a date, a word), teach the context and a memory trick instead of inventing detail.
- Write in the card's language.`;

export function lessonUser(card, { deck = '', context = '', level = '' } = {}) {
  const lines = [
    deck ? `Deck: ${deck}` : '',
    `Card front (question): ${plainOf(card.front)}`,
    `Card back (answer): ${plainOf(card.back)}`,
    card.extra ? `More on the card: ${plainOf(card.extra)}` : '',
    card.wrong?.length ? `Wrong answers students give: ${card.wrong.slice(0, 4).join('; ')}` : '',
    context ? `Where it came from (transcript or notes): ${String(context).slice(0, 2500)}` : '',
    level ? `The student: ${level}` : '',
  ];
  return lines.filter(Boolean).join('\n') + '\n\nWrite the lesson.';
}

/** Asking the model to fix worked steps whose arithmetic is wrong. */
export function repairUser(lesson, problems) {
  return `This lesson has mistakes in its worked math:\n${problems.map((p) => '- ' + p.text).join('\n')}\n\nReturn the whole lesson again as JSON with every step correct. The lesson was:\n${JSON.stringify(lesson)}`;
}

// ======================================================================= checking what came back

const str = (v, max = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** Strips HTML the model may have added; LaTeX and plain text stay. */
const clean = (v, max) => str(decodeEntities(stripHtml(String(v ?? ''))), max);
const GREEK = { π: 'pi', Δ: 'Delta', δ: 'delta', θ: 'theta', α: 'alpha', β: 'beta', γ: 'gamma', λ: 'lambda', μ: 'mu', ω: 'omega', σ: 'sigma', ρ: 'rho', φ: 'phi' };
const MATH_FUNCS = new Set(['sin', 'cos', 'tan', 'log', 'ln', 'exp', 'sqrt', 'max', 'min']);

/** Plain-text math the model sometimes writes ("a = (v_f - v_i) / t", "KE = 1/2 m v^2") → \( LaTeX \),
 * so the stage shows subscripts, powers and fractions instead of underscores and slashes. Text that
 * already has LaTeX, or reads as a sentence, is left alone. */
export function asciiMath(s) {
  const t = String(s ?? '');
  if (!t || /\\\(|\\\[|\$/.test(t)) return t;
  // The formula: the whole line, or what follows a label ("Acceleration: a = …").
  const m = /^([^:]*:\s+)?([^:]*)$/.exec(t);
  if (!m) return t;
  const lead = m[1] || '', f = m[2];
  if (!/^[\w\s=+\-−*×·/^().,√π²³'Δδθαβγλμωσρφ]+$/.test(f)) return t;
  if (!/=/.test(f) && !/[A-Za-z0-9)]_[A-Za-z0-9]|\^|²|³|√|\bsqrt\(/.test(f)) return t;
  const prose = (f.match(/[A-Za-z]{3,}/g) || []).filter((w) => !MATH_FUNCS.has(w.toLowerCase()));
  if (prose.length > 3 || f.trim().split(/\s+/).length > 14) return t;
  return `${lead}\\(${texOf(f.trim())}\\)`;
}

function texOf(f) {
  let s = f.replace(/\s+/g, ' ').replace(/−/g, '-').replace(/[*×·]/g, ' \\cdot ').replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/[πΔδθαβγλμωσρφ]/g, (g) => `\\${GREEK[g]} `);
  s = s.replace(/(?:√|\bsqrt)\s*\(([^()]*)\)/g, '\\sqrt{$1}').replace(/√\s*([A-Za-z0-9.]+)/g, '\\sqrt{$1}');
  s = s.replace(/([A-Za-z0-9)])_([A-Za-z0-9]+)/g, '$1_{$2}');
  s = s.replace(/\^\(([^()]*)\)/g, '^{$1}').replace(/\^(-?[A-Za-z0-9.]+)/g, '^{$1}');
  // Words: functions as \sin…, other words (units, names) as upright text.
  s = s.replace(/(?<![\\{A-Za-z])([A-Za-z]{2,})(?![A-Za-z}])/g, (w) => (MATH_FUNCS.has(w.toLowerCase()) ? `\\${w.toLowerCase()} ` : `\\text{${w}}`));
  // Fractions, innermost first: (a + b) / c, x / y.
  const greek = Object.values(GREEK).join('|');
  const term = String.raw`(\([^()]*\)|\\text\{[^}]*\}|\\sqrt\{[^}]*\}|-?(?:\\(?:${greek}) ?)?[A-Za-z0-9.]*[A-Za-z0-9.](?:_\{[^}]*\})?(?:\^\{[^}]*\})?|\\(?:${greek}))`;
  const frac = new RegExp(`${term}\\s*/\\s*${term}`);
  const bare = (x) => (/^\(.*\)$/.test(x) ? x.slice(1, -1) : x);
  for (let i = 0; i < 6 && frac.test(s); i++) s = s.replace(frac, (_, a, b) => `\\frac{${bare(a)}}{${bare(b)}}`);
  return s.replace(/\s+/g, ' ').trim();
}

/** The voice reads this: no LaTeX, no markdown. */
export function speakable(s) {
  return str(s, 900)
    .replace(/\\\(|\\\)|\\\[|\\\]|\$\$?/g, '')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1 over $2')
    .replace(/\\sqrt\{([^}]*)\}/g, 'the square root of $1')
    .replace(/\^2\b/g, ' squared').replace(/\^3\b/g, ' cubed').replace(/\^\{?([^}\s]+)\}?/g, ' to the power $1')
    .replace(/\\(times|cdot)/g, ' times ').replace(/\\div/g, ' divided by ').replace(/\\pm/g, ' plus or minus ')
    .replace(/\\(le|leq)\b/g, ' is at most ').replace(/\\(ge|geq)\b/g, ' is at least ').replace(/\\neq\b/g, ' is not equal to ')
    .replace(/\\pi\b/g, 'pi').replace(/\\theta\b/g, 'theta').replace(/\\[a-zA-Z]+/g, ' ').replace(/[{}]/g, '')
    .replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
}

/** The model's JSON (string or object) → a lesson the player can trust, or null. */
export function normalizeLesson(raw, { card } = {}) {
  let j = raw;
  if (typeof j === 'string') {
    const m = /\{[\s\S]*\}/.exec(j);
    try { j = JSON.parse(m ? m[0] : j); } catch { return null; }
  }
  if (Array.isArray(j)) j = { scenes: j };
  const list = Array.isArray(j?.scenes) ? j.scenes : [];
  const scenes = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const kind = SCENE_KINDS.includes(s.kind) ? s.kind : 'explain';
    const sc = {
      kind,
      title: clean(s.title, 80),
      say: speakable(s.say),
      show: asciiMath(clean(s.show, 400)),
      steps: [],
      visual: null,
    };
    if (Array.isArray(s.steps)) {
      sc.steps = s.steps.filter((x) => x && (x.show || x.say)).slice(0, STEPS_MAX).map((x) => ({ show: asciiMath(clean(x.show, 200)), say: speakable(x.say) }));
    }
    if (s.visual && s.visual.kind && s.visual.kind !== 'none') {
      try { sc.visual = normalizeVisual(s.visual) || null; } catch { sc.visual = null; }
    }
    if (kind === 'check') {
      const choices = [...new Set((s.choices || []).map((c) => clean(c, 160)).filter(Boolean))].slice(0, 5);
      const answer = clean(s.answer, 160);
      const hit = choices.find((c) => c.toLowerCase() === answer.toLowerCase()) || choices.find((c) => answer && c.toLowerCase().startsWith(answer.toLowerCase().replace(/^[a-d][).]\s*/, '')));
      if (!clean(s.question) || choices.length < 2 || !hit) continue; // a check without a right answer is worse than none
      Object.assign(sc, { question: asciiMath(clean(s.question, 300)), choices: choices.map(asciiMath), answer: asciiMath(hit), why: speakable(s.why) });
    }
    if (kind === 'visual' && !sc.visual) sc.kind = 'explain';
    if ((sc.kind === 'steps' || sc.kind === 'example') && !sc.steps.length) sc.kind = 'explain';
    if (!sc.say && !sc.show && !sc.steps.length && !sc.visual && sc.kind !== 'check') continue;
    if (!sc.say) sc.say = speakable(sc.show || sc.title);
    scenes.push(sc);
    if (scenes.length >= SCENES_MAX) break;
  }
  if (scenes.length < 2) return null;
  return { v: LESSON_VERSION, title: clean(j.title, 100) || (card ? plainOf(card.front).slice(0, 80) : 'Lesson'), scenes };
}

// ======================================================================= arithmetic checks

/** LaTeX (or plain) math → the expression syntax compileExpr reads, with `v` as the variable; null if it can't. */
export function texToExpr(tex, v = 'x') {
  let s = String(tex ?? '').replace(/\\\(|\\\)|\\\[|\\\]|\$/g, '').replace(/\\left|\\right|\\,|\\;|\\!|\\ /g, '');
  for (let k = 0; k < 4; k++) s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '(($1)/($2))');
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)').replace(/\\(times|cdot)/g, '*').replace(/\\div/g, '/').replace(/\\pi/g, 'pi')
    .replace(/[{}]/g, (c) => (c === '{' ? '(' : ')')).replace(/(\d),(\d{3})\b/g, '$1$2').replace(/−/g, '-');
  if (/\\[a-zA-Z]/.test(s)) return null;
  if (v !== 'x') {
    if (/x/i.test(s)) return null;
    s = s.replace(new RegExp(`\\b${v}\\b|${v}(?=[\\d(])|(?<=[\\d)])${v}`, 'g'), 'x');
  }
  return s.trim() || null;
}

const evalAt = (expr, x) => { try { const f = compileExpr(expr); const y = f(x); return Number.isFinite(y) ? y : NaN; } catch { return NaN; } };
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)) || (Math.abs(a - b) < 0.006 && Math.max(Math.abs(a), Math.abs(b)) < 1000);

/**
 * Worked steps whose math doesn't hold. Two checks, both only where the line is clearly math:
 *  - arithmetic: "3 \times 4 = 12", every side of a chain equal;
 *  - a solved equation: when the last line is "x = 4" (any one letter), every earlier equation in
 *    that letter must hold at x = 4 (catches a wrong step in solving a linear equation).
 * → [{ scene, step, text }]
 */
export function mathProblems(lesson) {
  const out = [];
  for (const [si, sc] of (lesson?.scenes || []).entries()) {
    if (!sc.steps?.length) continue;
    const lines = sc.steps.map((st) => String(st.show || ''));
    const letters = (l) => [...new Set((texToExpr(l.replace(/\\[a-zA-Z]+/g, ' ')) || '').match(/(?<![a-z])[a-z](?![a-z])/gi) || [])].filter((c) => c !== 'e');
    // a solution at the end: "x = 4" or "x = -1.5"
    let sol = null;
    for (let k = lines.length - 1; k >= 0 && !sol; k--) {
      const m = /^\s*(?:\\\()?\s*([a-zA-Z])\s*=\s*(-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(?:\\\))?\s*\.?$/.exec(lines[k]);
      if (m) sol = { v: m[1], x: evalAt(m[2].replace(/\s/g, ''), 0) };
    }
    lines.forEach((line, k) => {
      if (!line.includes('=') || /[<>≤≥]|\\(le|ge|approx|neq|ne)\b|≈/.test(line)) return;
      const sides = line.replace(/\\\(|\\\)/g, '').split('=');
      if (sides.length < 2 || sides.some((p) => !p.trim())) return;
      const vs = letters(line);
      if (!vs.length) {
        const vals = sides.map((p) => { const e = texToExpr(p); return e ? evalAt(e, 0) : NaN; });
        if (vals.some(Number.isNaN)) return;
        if (vals.some((v) => !near(v, vals[0]))) out.push({ scene: si, step: k, text: `"${line}" is not true: ${sides.map((p, i) => `${p.trim()} is ${round(vals[i])}`).join(', ')}.` });
        return;
      }
      if (sol && vs.length === 1 && vs[0] === sol.v && Number.isFinite(sol.x)) {
        const vals = sides.map((p) => { const e = texToExpr(p, sol.v); return e ? evalAt(e, sol.x) : NaN; });
        if (vals.some(Number.isNaN)) return;
        if (vals.some((v) => !near(v, vals[0]))) out.push({ scene: si, step: k, text: `"${line}" does not hold for ${sol.v} = ${round(sol.x)}, the answer the steps reach.` });
      }
    });
  }
  return out;
}
const round = (n) => Math.round(n * 1e4) / 1e4;

// ======================================================================= without AI

/** "It's Paris." for a short answer; a sentence is said as it is, with one full stop. */
export const endStop = (s) => (/[.!?…]$/.test(String(s).trim()) ? String(s).trim() : `${String(s).trim()}.`);
export const answerLine = (a) => (String(a).trim().split(/\s+/).length <= 5 && !/[.!?]$/.test(String(a).trim()) ? `It's ${a}.` : `The answer: ${endStop(a)}`);

/**
 * A lesson from the card alone (the offline provider, or when the AI fails): the question, the
 * answer with the card's extra and diagram, a check question from the card's wrong answers (or
 * other cards' answers), and the recap. Plain, but it works for every card with no setup.
 */
export function offlineLesson(card, { pool = [], deck = '' } = {}) {
  const q = plainOf(card.type === 'cloze' ? String(card.front).replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '___') : card.front);
  const a = card.type === 'cloze' ? [...String(card.front).matchAll(/\{\{c\d+::(.*?)(::.*?)?\}\}/g)].map((m) => plainOf(m[1])).join(', ') : plainOf(card.back);
  const extra = plainOf(card.extra || '');
  const scenes = [
    { kind: 'hook', title: deck || 'The question', say: speakable(`Here's the question. ${q}`), show: q, steps: [], visual: null },
    { kind: 'explain', title: 'The answer', say: speakable(`The answer: ${a}.`), show: a, steps: [], visual: null },
  ];
  if (extra) scenes.push({ kind: 'explain', title: 'Why', say: speakable(extra), show: extra.slice(0, 220), steps: [], visual: null });
  if (card.visual && card.visual.kind && card.visual.kind !== 'none') {
    const v = normalizeVisual(card.visual);
    if (v) scenes.push({ kind: 'visual', title: v.title || 'Picture it', say: 'Here it is as a picture.', show: '', steps: [], visual: v });
  }
  const wrong = [...new Set([...(card.wrong || []), ...pool.filter((p) => p && p.toLowerCase() !== a.toLowerCase())])].filter((w) => w && w.toLowerCase() !== a.toLowerCase()).slice(0, 3);
  if (wrong.length && a.length <= 160) {
    const order = (t) => parseInt(hash(t), 36) % 997;
    const choices = [a, ...wrong].sort((x, y) => order(x) - order(y));
    scenes.push({ kind: 'check', title: 'Your turn', say: 'Your turn. Which one is right?', show: '', steps: [], visual: null, question: q, choices, answer: a, why: speakable(answerLine(a)) });
  }
  scenes.push({ kind: 'recap', title: 'Remember', say: speakable(`Remember: ${q.replace(/\?$/, '')}: ${endStop(a)}`), show: a, steps: [], visual: null });
  return { v: LESSON_VERSION, title: q.slice(0, 80), scenes, offline: true };
}

// ======================================================================= playing

/**
 * The lesson as beats, one narration each: a scene with steps is one beat per step (lines appear
 * one at a time), a check is a question beat (waits for an answer) and an answer beat.
 * → [{ scene, step, say, wait }]
 */
export function beats(lesson) {
  const out = [];
  (lesson?.scenes || []).forEach((sc, i) => {
    if (sc.steps?.length) {
      if (sc.say) out.push({ scene: i, step: -1, say: sc.say });
      sc.steps.forEach((st, k) => out.push({ scene: i, step: k, say: st.say || speakable(st.show) }));
    } else if (sc.kind === 'check') {
      out.push({ scene: i, step: 0, say: sc.say || 'Your turn.', wait: true });
      out.push({ scene: i, step: 1, say: sc.why || answerLine(sc.answer) });
    } else out.push({ scene: i, step: 0, say: sc.say });
  });
  return out;
}

/** Seconds a beat takes to read at `rate` (when there's no voice, or to show progress). */
export const beatSeconds = (b, rate = 1) => Math.max(2.2, (String(b?.say || '').split(/\s+/).filter(Boolean).length / 2.6) / rate + 0.6);
export const lessonSeconds = (lesson, rate = 1) => beats(lesson).reduce((t, b) => t + beatSeconds(b, rate), 0);

/** The cache key: a lesson stays with the card until its text changes. */
export const lessonKey = (card) => `${card.id}:${hash(`${card.front}\u0000${card.back}\u0000${card.extra || ''}`)}`;

/** A voice that sounds good: Google and "Natural"/"Premium"/"Enhanced" voices first, then the page's language. */
export function rankVoices(voices, lang = 'en') {
  const base = String(lang || 'en').toLowerCase().split('-')[0];
  const score = (v) => {
    let s = 0;
    const n = `${v.name} ${v.voiceURI}`;
    if (String(v.lang || '').toLowerCase().startsWith(base)) s += 100;
    if (/natural|neural|premium|enhanced|siri/i.test(n)) s += 40;
    if (/google/i.test(n)) s += 30;
    if (/samantha|daniel|karen|moira|ava|zoe|evan|aria|jenny|guy/i.test(n)) s += 12;
    if (/compact|eloquence|espeak|bad news|bells|boing|bubbles|cellos|whisper|zarvox|trinoids|organ|albert|jester|superstar|wobble|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|flo|eddy|reed|sandy/i.test(n)) s -= 60;
    if (v.default) s += 5;
    return s;
  };
  return [...voices].sort((a, b) => score(b) - score(a));
}

// ======================================================================= "one like it" and the tutor

export const PROBLEM_SCHEMA = {
  type: 'object',
  properties: {
    question: { type: 'string' },
    answer: { type: 'string' },
    steps: { type: 'array', items: STEP_SCHEMA },
  },
  required: ['question', 'answer', 'steps'],
  additionalProperties: false,
};
export const PROBLEM_SYSTEM = `You write practice problems for a student who just watched a lesson. Write ONE new problem like the lesson's (same skill, different numbers or a different example), at the same level. "question": the problem (math in LaTeX inside \\( … \\)). "answer": the final answer, short. "steps": the full worked solution, one line per step: {"show": the line, LaTeX for math, "say": what you do, in plain spoken words}. The math must be exactly right. Return JSON only.`;
export const problemUser = (lesson, card, avoid = []) => `The lesson: ${lesson.title}\nThe card: ${plainOf(card.front)} → ${plainOf(card.back)}\nThe lesson's steps: ${lesson.scenes.flatMap((s) => s.steps.map((x) => x.show)).join(' | ') || '(none)'}\n${avoid.length ? `Don't repeat these: ${avoid.join(' | ')}\n` : ''}Write the problem.`;

export function normalizeProblem(raw) {
  let j = raw;
  if (typeof j === 'string') { const m = /\{[\s\S]*\}/.exec(j); try { j = JSON.parse(m ? m[0] : j); } catch { return null; } }
  const p = { question: clean(j?.question, 400), answer: clean(j?.answer, 160), steps: (j?.steps || []).filter((x) => x && x.show).slice(0, STEPS_MAX).map((x) => ({ show: clean(x.show, 200), say: speakable(x.say) })) };
  if (!p.question || !p.answer) return null;
  p.problems = mathProblems({ scenes: [{ steps: p.steps }] });
  return p;
}

export const TUTOR_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };
export const TUTOR_SYSTEM = `You are a patient tutor. The student is watching a short lesson and asks a question about it. Answer in 1 to 4 short sentences a voice can read aloud (math in words, no LaTeX, no lists, no markdown), as JSON {"answer": "…"}. Be correct; if the question is off topic, answer briefly and steer back. If they seem confused, give a simpler explanation or a tiny example.`;
export function tutorUser(lesson, card, history, question) {
  const lines = [`Lesson: ${lesson.title}`, `Card: ${plainOf(card.front)} → ${plainOf(card.back)}`,
    `What the lesson says: ${lesson.scenes.map((s) => [s.title, s.say, ...s.steps.map((x) => x.show)].filter(Boolean).join(' ')).join(' / ').slice(0, 3000)}`];
  for (const m of history.slice(-6)) lines.push(`${m.who === 'me' ? 'Student' : 'Tutor'}: ${m.text}`);
  lines.push(`Student: ${question}`, 'Tutor:');
  return lines.join('\n');
}
/** The tutor's reply as plain spoken text (some models wrap it in JSON or markdown anyway). */
export function tutorText(raw) {
  let t = String(raw ?? '').trim();
  try { const j = JSON.parse(t); t = j.answer || j.reply || j.text || t; } catch { /* plain */ }
  return speakable(t).slice(0, 900);
}
