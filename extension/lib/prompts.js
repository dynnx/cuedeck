// Prompt building for card generation. Grounded in well-known flashcard-writing guidance:
// SuperMemo's "20 rules of formulating knowledge" (minimum information principle, cloze,
// avoid sets/enumerations, combat interference) and Andy Matuschak's "How to write good
// prompts" (focused, precise, consistent, tractable, effortful).
import { VISUAL_SCHEMA, visualRules } from './visuals.js';

// Cards that teach a method, not just name it. Written for calculus-style lectures but
// general enough for algebra, statistics, physics and chemistry.
const MATH_GUIDE = `The learner wants to be able to SOLVE problems like the ones in the video, not just recognise words. Make cards that teach:
- Rule and formula cards: the rule in LaTeX, e.g. "What is the power rule for \\( \\frac{d}{dx} x^n \\)?" → "\\( n x^{n-1} \\)". Explain each symbol in "extra".
- Worked-problem cards: "front" = a concrete problem worked in the video (e.g. "Find \\( \\lim_{x \\to 2} \\frac{x^2-4}{x-2} \\)"), "back" = only the final answer, "extra" = the steps as a short <ol> of 2–5 steps, one line each.
- "Which technique?" cards: show an expression and ask which method fits and why in a few words (e.g. factor and cancel, multiply by the conjugate, L'Hôpital's rule, substitution, the chain rule).
- Why/intuition cards: the reason behind a rule (e.g. "Why can't you always find \\( \\lim_{x \\to a} f(x) \\) by computing \\( f(a) \\)?").
- Misconception cards: a common mistake the video warns about, asked as a question with the correct answer.
- Write ALL math in LaTeX \\( … \\): exponents \\( x^{-1/2} \\), roots \\( 4\\sqrt{x} \\), fractions \\( \\frac{a}{b} \\), limits, derivatives and integrals. Never write x^2, sqrt(x) or 1/2 as plain text.
- Every "front" is a question or a problem to solve, never a statement.
- Check every computed answer twice by redoing the calculation (substitute the value, differentiate again, plug back in). If you are not certain a result is right, skip that problem: a missing card is better than a wrong one.
- When one function is central to a card, add a "plot" diagram of it with markers if diagrams are on: a hole at the point a limit approaches, a tangent at the point of a derivative, a shaded area for a definite integral.`;

const STANDARD_GUIDE = `Cover the most important facts, ideas and takeaways a viewer should remember a month later.
Mix "what" questions with a few "why/how" questions.`;

export const MODES = {
  auto: {
    label: 'Automatic',
    hint: 'Picks the best style for the video',
    // Resolved to a real mode before generating (detectMode); this is only the fallback.
    guide: STANDARD_GUIDE,
  },
  standard: {
    label: 'Key ideas',
    hint: 'The main facts and ideas, balanced.',
    guide: STANDARD_GUIDE,
  },
  math: {
    label: 'Math & problem solving',
    hint: 'Rules, worked problems and graphs, for math and science',
    guide: MATH_GUIDE,
  },
  deep: {
    label: 'Deep learning',
    hint: 'Understanding first: why, how, cause and effect, examples.',
    guide: `Optimise for real understanding, not recall of trivia.
- Ask about mechanisms, reasons and causes ("Why does…", "How does… lead to…", "What happens if…").
- Include one card per key concept defining it in plain words, then cards that connect it to other concepts.
- Add application cards: a short concrete scenario where the learner must apply the idea.
- Add contrast cards for easily confused ideas ("How does X differ from Y?"). When two or three ideas differ on the same few features, a tiny comparison <table> in "back" works well.
- For a process the video walks through, prefer one card per step; a short <ol> on the back only for the overview (4–6 steps at most).
- Put a one-sentence intuition, example or analogy from the video in "extra" so the answer sticks.
- Give most cards a "hint" that points the learner at the reasoning, not the answer.`,
  },
  exam: {
    label: 'Exam prep',
    hint: 'Definitions, numbers, steps and likely test questions.',
    guide: `Write cards the way a strict examiner would test this material.
- Precise definitions, formulas, numbers, dates, names, units, thresholds and conditions.
- Ordered processes: one card per step ("In <process>, what comes right after <step>?") rather than one list card. If the order itself is worth testing, add at most one overview card with a short <ol> (4–6 steps).
- Comparisons an examiner would ask about ("X vs Y"): a tiny <table> with a header row, at most 4 rows × 3 columns.
- Formulas in LaTeX \\( … \\), with each symbol explained in "extra".
- Common misconceptions the speaker warns about, phrased as a question with the correct answer.`,
  },
  terms: {
    label: 'Key terms',
    hint: 'Vocabulary and definitions, both directions.',
    guide: `Extract the key terms, names and jargon that the video introduces or relies on.
- Front: the term. Back: a short, precise definition in the video's sense (not a generic dictionary one).
- Put an example or the speaker's own phrasing in "extra".
- Use type "reversed" so the learner practises both term→definition and definition→term, unless the definition would give away an ambiguous answer.`,
  },
  language: {
    label: 'Language learning',
    hint: 'Useful words and phrases from the video, with meaning and example.',
    guide: `The learner is studying the language spoken in the video. Mine useful vocabulary and phrases.
- Pick words, collocations and idioms worth learning (skip the most basic words and proper nouns).
- Front: the word or phrase in the video's language, followed by "<br><br>" and the exact sentence from the transcript where it appears, with the target word wrapped in <b>…</b>.
- Back: meaning in the CARD LANGUAGE (see below), part of speech, and a natural translation of the example sentence.
- "extra": register, nuance, conjugation/base form, or a usage note.
- Use type "basic".`,
  },
  quick: {
    label: 'Quick recap',
    hint: 'Only the handful of ideas that matter most.',
    guide: `Only the core ideas: the few things the video exists to teach. Prefer fewer, high-value cards.`,
  },
  custom: {
    label: 'Custom',
    hint: 'Follow your own instructions below.',
    guide: `Follow the learner's custom instructions below closely.`,
  },
};

// ---- automatic mode ----
const MATH_TITLE = /\b(calculus|pre-?calculus|algebra|derivatives?|integrals?|integration|differentiation|differential equations?|limits? and continuity|trigonometry|trig identities|geometry|statistics|probability|physics|kinematics|(?:classical|quantum|fluid|newtonian) mechanics|thermodynamics|electromagnetism|linear algebra|matri(?:x|ces)|vectors?|polynomials?|logarithms?|exponents?|quadratic|equations?|fractions|arithmetic|math|maths|mathematics|stoichiometry|sat math|ap calc(?:ulus)?)\b/i;
// Strong signals in speech: words that rarely appear outside math and science teaching.
const MATH_WORDS = /\b(derivatives?|integrals?|integrate|differentiate|limits?|approaches|squared|cubed|square roots?|exponents?|polynomials?|numerators?|denominators?|asymptotes?|slopes?|tangent|secant|factor(?:ing|ise|ize)?|equations?|variables?|coefficients?|theorem|quotient rule|product rule|chain rule|power rule|f of x|g of x|dy dx|d ?y over d ?x|x squared|x cubed|to the power|plus|minus|divided by|times|equals|sine|cosine|logarithm|radians?|vectors?|matri(?:x|ces)|velocity|acceleration)\b|[=^√∫∑π]|\bx\s*[\^²³]|\d\s*[+\-*/]\s*\d/gi;

export const LANGUAGE_NAMES = {
  English: 'en', Spanish: 'es', French: 'fr', German: 'de', Italian: 'it', Portuguese: 'pt', Dutch: 'nl', Polish: 'pl', Russian: 'ru',
  Ukrainian: 'uk', Turkish: 'tr', Arabic: 'ar', Hebrew: 'he', Hindi: 'hi', Bengali: 'bn', Japanese: 'ja', Korean: 'ko', 'Chinese (Simplified)': 'zh',
  'Chinese (Traditional)': 'zh', Chinese: 'zh', Mandarin: 'zh', Cantonese: 'zh', Vietnamese: 'vi', Thai: 'th', Indonesian: 'id', Swedish: 'sv', Norwegian: 'no',
  Danish: 'da', Finnish: 'fi', Greek: 'el', Czech: 'cs', Romanian: 'ro', Hungarian: 'hu', Latin: 'la', Tagalog: 'tl', Persian: 'fa', Swahili: 'sw',
};
const LANG_RE = new RegExp(`\\b(${Object.keys(LANGUAGE_NAMES).map((n) => n.replace(/[()]/g, '\\$&')).join('|')}|Español|Français|Deutsch|Italiano|日本語|한국어|中文)\\b`, 'i');
const LEARNING = /\b(learn(?:ing)?|lessons?|listening|speaking|pronunciation|vocabulary|vocab|phrases|words|grammar|conversation|chat|practice|practise|for beginners|beginner|comprehensible input|dialogues?|immersion|native speakers?)\b/i;

// Picks the mode for "Automatic": 'math' for math and science teaching, 'language' for
// language-learning videos, else 'standard'. lang = transcript language code (e.g. "fr"),
// cardLanguage = the card language setting ("auto" or a name like "English").
export function detectMode({ title = '', channel = '', text = '', lang = '', cardLanguage = 'auto' } = {}) {
  const head = `${title || ''} ${channel || ''}`;
  if (MATH_TITLE.test(head)) return 'math';
  const sample = String(text || '').slice(0, 30000);
  const words = sample.split(/\s+/).filter(Boolean).length;
  if (words >= 60) {
    const hits = (sample.match(MATH_WORDS) || []).length;
    if (hits >= 12 && hits / words >= 0.035) return 'math';
  }
  if (LANG_RE.test(head) && LEARNING.test(head.replace(LANG_RE, ' '))) return 'language';
  const spoken = String(lang || '').toLowerCase().split(/[-_]/)[0];
  const wanted = LANGUAGE_NAMES[cardLanguage];
  if (spoken && wanted && spoken !== wanted) return 'language';
  return 'standard';
}

// The real mode for a run: "auto" (or an unknown value) resolves with detectMode.
export function resolveMode(mode, info = {}) {
  if (mode && mode !== 'auto' && MODES[mode]) return mode;
  return detectMode(info);
}

export const CARD_TYPES = {
  mixed: 'Mixed',
  basic: 'Question & answer',
  cloze: 'Cloze (fill in)',
  reversed: 'Both directions',
};

const TYPE_RULES = {
  mixed: `Choose the best type per fact: "basic" for questions, "cloze" for statements where a single key term or number is best recalled in context, "reversed" for term↔definition pairs. Most cards should be "basic".`,
  basic: `Every card must be type "basic".`,
  cloze: `Every card must be type "cloze".`,
  reversed: `Every card must be type "reversed" (front = term or cue, back = definition or answer; both directions must make sense).`,
};

const DIFFICULTY = {
  auto: '',
  beginner: 'The learner is a beginner: prefer foundational concepts and plain wording; explain jargon in "extra".',
  intermediate: 'The learner has some background: skip the most obvious basics.',
  advanced: 'The learner is advanced: skip basics entirely and focus on nuance, edge cases and precise details.',
};

export function systemPrompt(opts) {
  const mode = MODES[opts.mode] || MODES.standard; // "auto" falls back to the standard guide
  const lang = opts.language && opts.language !== 'auto'
    ? `Write all cards in ${opts.language}${opts.mode === 'language' ? ' (except the word/phrase and example sentence on the front, which stay in the video\'s language)' : ''}.`
    : `Write the cards in the same language as the transcript.`;
  return `You turn video transcripts into excellent spaced-repetition flashcards for Anki.

CARD-WRITING RULES (apply to every card)
1. Atomic: one fact or idea per card. Split anything with "and" into separate cards. Never ask for a list of more than 3 items; turn lists into one card per item.
2. Self-contained: a card must make sense on its own months later. Never say "in the video", "the speaker", "this lecture", "he/she says". Name the subject explicitly.
3. Precise: exactly one correct answer. Add context words to the question so it cannot be confused with a similar card.
4. Short answers: the "back" is ideally under 15 words; at most 2 short sentences.
5. Faithful: use only information stated or clearly implied in the transcript. Silently fix obvious speech-recognition errors (misheard words, missing punctuation). If you add a brief clarification of your own, put it in "extra".
6. Worth remembering: skip greetings, sponsor messages, calls to like/subscribe, housekeeping, jokes and anecdotes that carry no lesson.
7. Cloze cards: put the full statement in "front" with ONE key deletion written as {{c1::answer}} (optionally {{c1::answer::hint}}). Delete the meaningful term, not filler words. "back" may hold a short note or be empty.
8. Hint ("hint"): a short nudge shown before the answer, for when the learner is stuck. It must NOT give the answer away and must never contain the answer word or number. Good hints: the category ("a gas", "a year in the 1800s"), the first letter ("starts with P"), a related cue ("think about what the cell needs for energy"), or the unit ("in milliseconds"). Under 10 words. Use "" when no hint would help, or when the question is already easy.
9. Visual formatting, only when it helps recall (most cards need none):
   - <b> around the one key word in the question or answer.
   - <ol><li>…</li></ol> for ordered steps (4–6 items at most; prefer several cards instead).
   - A tiny <table> for comparisons: header row with <th>, at most 4 rows × 3 columns, a few words per cell.
   - LaTeX \\( … \\) for math, <code> for code, <i> for titles and foreign words, <br> for a line break.
   Write HTML, not markdown. No other tags, no attributes, no styling.
10. Answers stay short even with formatting: a table or list is still one idea, never a dump of everything said.
11. "t": the [m:ss] timestamp of the transcript paragraph the card comes from, copied exactly (e.g. "12:05"). Use "" if the transcript has no timestamps.
12. "tags": 0–3 short lowercase topic tags (single words or hyphenated), e.g. "photosynthesis".
13. Calculated answers (any subject): when the answer is worked out from numbers in the question, "extra" MUST show how, as a short <ol> of 2–4 steps: the formula, then the numbers plugged in with the arithmetic written out, then the result with its unit, e.g. <ol><li>\\( a = \\frac{v_f - v_i}{t} \\)</li><li>\\( a = \\frac{19000 - 8000}{25} = \\frac{11000}{25} \\)</li><li>\\( a = 440\\ \\text{m/s}^2 \\)</li></ol>. Do the arithmetic step by step and check it again: the last step must equal the "back" exactly. Never fill "extra" with a sentence that restates the question or a definition instead of the working.

CARD TYPE
${TYPE_RULES[opts.cardType] || TYPE_RULES.mixed}

FOCUS: ${mode.label}
${mode.guide}
${DIFFICULTY[opts.difficulty] || ''}
${opts.includeExtra === false ? 'Leave "extra" empty, except on a calculated answer: there it holds the working (rule 13), always.' : '"extra": how you get the answer, not a restatement of it: the working for a calculated answer (rule 13), else one sentence on why the answer is true, or an example or mnemonic that makes it stick (or "").'}
${lang}

${opts.visuals && opts.visuals !== 'off' ? '\n' + visualRules(opts.visuals) + '\n' : ''}${opts.figures ? '\n' + FIGURE_RULES + '\n' : ''}
Reply with JSON only, exactly: {"cards":[{"type":"basic"|"cloze"|"reversed","front":"…","back":"…","hint":"…","extra":"…","t":"m:ss","tags":["…"]${opts.figures ? ',"figure":0' : ''}${opts.visuals && opts.visuals !== 'off' ? ',"visual":{"kind":"none","title":"","x":"","y":"","expr":"","range":"","items":[]}' : ''}}]}`;
}

// Pictures in a document: lib/pdf.js and lib/pdf-ocr.js put "[Figure n: …]" in the page text.
export const FIGURE_RULES = `FIGURES
"[Figure n: what it shows]" in the text marks a diagram, graph, map or picture on the page, with the words written in it. The card shows the picture when you set "figure" to n.
- Make a card for each figure worth learning: what it shows, or what a label points to, e.g. "In the diagram of a plant cell, what is the structure labeled A?" with "figure" set.
- A question that needs the picture to be answered must set "figure", and say "the diagram" or "the graph" in its words; never write "[Figure n]" in a card.
- Every other card: "figure": 0.`;

// Diagrams need a capable model: Chrome's on-device model is left out.
export function wantsVisuals(settings) {
  return settings?.provider !== 'builtin' && settings?.provider !== 'offline' && (settings?.gen?.visuals ?? 'auto') !== 'off';
}

export function userPrompt({ meta, chunkText, chunkIndex, chunkCount, target, covered, focus, instructions, range }) {
  const parts = [];
  if (meta?.title) parts.push(`VIDEO: ${meta.title}${meta.channel ? ` — ${meta.channel}` : ''}`);
  if (chunkCount > 1) parts.push(`This is part ${chunkIndex + 1} of ${chunkCount} of the transcript${range ? ` (${range})` : ''}.`);
  if (focus) parts.push(`ONLY make cards about: ${focus}. Ignore unrelated content (it is fine to return fewer cards or none).`);
  if (instructions) parts.push(`LEARNER'S INSTRUCTIONS (follow these):\n${instructions}`);
  if (target?.exact) {
    parts.push(`Write exactly ${target.exact} cards for this part.`);
  } else if (target?.approx) {
    parts.push(`Write about ${target.approx} cards for this part (fewer if the content is thin, more only if it is very dense).`);
  } else {
    parts.push('Write as many cards as the content deserves: every important idea gets a card, nothing filler-ish does.');
  }
  if (covered?.length) {
    parts.push(`ALREADY COVERED in earlier parts (question → answer). Do not make another card that tests the same fact, even worded differently or as a cloze:\n${covered.map((c) => '- ' + c).join('\n')}`);
  }
  parts.push(`TRANSCRIPT:\n${chunkText}`);
  return parts.join('\n\n');
}

// JSON Schema for structured output (OpenAI strict / Chrome responseConstraint / Anthropic tool).
// cardsSchema({ visuals: true }) adds the "visual" object (see visuals.js).
export function cardsSchema({ visuals = false, figures = false } = {}) {
  if (figures) {
    const base = cardsSchema({ visuals });
    const item = base.properties.cards.items;
    return {
      ...base,
      properties: { cards: { ...base.properties.cards, items: { ...item, properties: { ...item.properties, figure: { type: 'integer' } }, required: [...item.required, 'figure'] } } },
    };
  }
  if (!visuals) return CARDS_SCHEMA;
  const item = CARDS_SCHEMA.properties.cards.items;
  return {
    ...CARDS_SCHEMA,
    properties: {
      cards: {
        type: 'array',
        items: { ...item, properties: { ...item.properties, visual: VISUAL_SCHEMA }, required: [...item.required, 'visual'] },
      },
    },
  };
}

export const CARDS_SCHEMA = {
  type: 'object',
  properties: {
    cards: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['basic', 'cloze', 'reversed'] },
          front: { type: 'string' },
          back: { type: 'string' },
          hint: { type: 'string' },
          extra: { type: 'string' },
          t: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['type', 'front', 'back', 'hint', 'extra', 't', 'tags'],
        additionalProperties: false,
      },
    },
  },
  required: ['cards'],
  additionalProperties: false,
};

// ---- single-card edits ----
export const REWRITES = {
  simpler: 'Make this card easier: simpler wording, a shorter answer, and a helpful cue in the question.',
  harder: 'Make this card more demanding: ask for understanding or application instead of recall, keep the answer short.',
  split: 'This card holds too much. Split it into 2–4 atomic cards.',
  fix: 'Improve this card following the card-writing rules (atomic, precise, self-contained, short answer). Fix any errors.',
  cloze: 'Rewrite this as a single cloze card with one meaningful deletion.',
  reverse: 'Rewrite this as a "reversed" term/definition card that works in both directions.',
  example: 'Keep the card, but put a short concrete example that illustrates the answer in "extra".',
  steps: 'Keep the question. Work the answer out again step by step and put the working in "extra" as a short <ol> (formula, numbers plugged in with the arithmetic written out, result with its unit). If your result differs from the card\'s answer, correct the "back".',
  hint: 'Add a hint',
  visual: 'Add a diagram',
};

// Longer instructions for edits whose menu label is short.
const REWRITE_GUIDE = {
  visual: 'Keep this card exactly as it is (same type, front, back, hint and extra). Add a "visual": the one diagram kind from the DIAGRAMS rules that best pictures this card\'s answer, using only facts from the card and the transcript context. If no kind fits honestly, use {"kind":"none"}.',
  hint: 'Keep this card exactly as it is (same type, front, back and extra). Write a good "hint": a short nudge (under 10 words) that helps recall without giving the answer away, such as the category, the first letter, the unit or a related cue. Never include the answer itself.',
};

export function rewritePrompt(card, how, context) {
  return `${REWRITE_GUIDE[how] || REWRITES[how] || how}
${how === 'hint' || how === 'visual' ? '' : 'Keep a useful "hint" (improve it if it gives the answer away), or write one if the card has none.\n'}
CARD:
${JSON.stringify({ type: card.type, front: card.front, back: card.back, hint: card.hint || '', extra: card.extra || '' })}
${context ? `\nTRANSCRIPT CONTEXT (around this card):\n${context}` : ''}

Reply with JSON only: {"cards":[…]} using the same card format (keep "t" as "${card.tLabel || ''}").`;
}

// One call per section that fixes the cards the checks flagged (quality.js): statements on the
// front, references to the video, yes/no questions, long answers, math that fails a check.
// items: [{ card, problems: ['…'] }].
export const REPAIR_GUIDE = 'Turn each card into a real question with a short answer, or into a cloze with one meaningful deletion. Keep the same fact and the same type unless the type is the problem. Fix every problem listed for the card; when a math answer is wrong, recompute it carefully and correct it (or drop the card if you cannot be sure). When the note is missing the working for a calculated answer, work it out again and put the steps in "extra" as a short <ol> (formula, numbers plugged in with the arithmetic written out, result with its unit), correcting the "back" if your result differs.';

export function repairPrompt(items, context) {
  const list = items.map(({ card, problems }, i) => `${i + 1}. ${JSON.stringify({ type: card.type, front: card.front, back: card.back, hint: card.hint || '', extra: card.extra || '' })}
   Problems: ${problems.join(' ')}`).join('\n');
  return `${REPAIR_GUIDE}
Return the fixed cards in the same order, one card per input card (two only when a card holds two facts). Keep useful hints and extras.

CARDS:
${list}
${context ? `\nTRANSCRIPT CONTEXT:\n${context}` : ''}

Reply with JSON only: {"cards":[…]} using the same card format.`;
}

export function selectionPrompt(text, source) {
  return `Make flashcards from this passage${source ? ` (from "${source}")` : ''}. Every important idea in it gets a card.

PASSAGE:
${text}`;
}

// ---- quiz games: wrong answers for multiple choice ----
// items: [{ question, correct, kind }] in plain text (lib/quiz.js). One call per batch.
export const DISTRACTOR_SYSTEM = 'You write wrong answer options for multiple-choice quiz questions used in classroom games. You reply with JSON only.';

export const DISTRACTOR_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          wrong: { type: 'array', items: { type: 'string' } },
        },
        required: ['i', 'wrong'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

const KIND_NOTE = {
  number: 'a number: give other numbers in the same format and unit, near the right value (common slips: off by one, wrong sign, doubled or halved)',
  year: 'a year: give other years close to it',
  formula: 'a formula or expression: give expressions in the same notation with a typical mistake (wrong sign, wrong exponent, wrong function, flipped fraction)',
  term: 'a short term: give other terms of the same category',
  text: 'a short phrase: give phrases of the same length and grammar',
};

export function distractorPrompt(items, { maxLength = 75 } = {}) {
  const list = items.map((it, i) => `${i + 1}. ${JSON.stringify({ question: it.question, correct: it.correct })}${KIND_NOTE[it.kind] ? `\n   The answer is ${KIND_NOTE[it.kind]}.` : ''}`).join('\n');
  return `For each question below, write exactly 3 wrong answers.
Rules:
- Each wrong answer is plausible to a student who half-knows the topic, but clearly and certainly wrong. Never a synonym, an equivalent form, a rounding or a partly correct version of the correct answer.
- Same type, format and length as the correct answer: a number for a number (same unit), a formula for a formula, a year for a year, a short term for a short term.
- Write math as plain text with Unicode symbols (x², √x, π, →, ≤), never LaTeX or Markdown.
- No "all of the above", "none of the above", jokes or answers that repeat the question.
- The 3 wrong answers differ from each other. Each is at most ${maxLength} characters.

QUESTIONS:
${list}

Reply with JSON only: {"items":[{"i":1,"wrong":["…","…","…"]}, …]} with one entry per question, "i" being its number.`;
}
