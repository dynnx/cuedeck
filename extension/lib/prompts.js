// Prompt building for card generation. Grounded in well-known flashcard-writing guidance:
// SuperMemo's "20 rules of formulating knowledge" (minimum information principle, cloze,
// avoid sets/enumerations, combat interference) and Andy Matuschak's "How to write good
// prompts" (focused, precise, consistent, tractable, effortful).
import { VISUAL_SCHEMA, visualRules } from './visuals.js';

export const MODES = {
  standard: {
    label: 'Key ideas',
    hint: 'The main facts and ideas, balanced.',
    guide: `Cover the most important facts, ideas and takeaways a viewer should remember a month later.
Mix "what" questions with a few "why/how" questions.`,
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
  const mode = MODES[opts.mode] || MODES.standard;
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

CARD TYPE
${TYPE_RULES[opts.cardType] || TYPE_RULES.mixed}

FOCUS: ${mode.label}
${mode.guide}
${DIFFICULTY[opts.difficulty] || ''}
${opts.includeExtra === false ? 'Leave "extra" empty.' : '"extra": optional one-sentence explanation, example or mnemonic that deepens understanding (or "").'}
${lang}

${opts.visuals && opts.visuals !== 'off' ? '\n' + visualRules(opts.visuals) + '\n' : ''}
Reply with JSON only, exactly: {"cards":[{"type":"basic"|"cloze"|"reversed","front":"…","back":"…","hint":"…","extra":"…","t":"m:ss","tags":["…"]${opts.visuals && opts.visuals !== 'off' ? ',"visual":{"kind":"none","title":"","x":"","y":"","expr":"","range":"","items":[]}' : ''}}]}`;
}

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
    parts.push(`ALREADY COVERED in earlier parts — do not repeat these:\n${covered.map((c) => '- ' + c).join('\n')}`);
  }
  parts.push(`TRANSCRIPT:\n${chunkText}`);
  return parts.join('\n\n');
}

// JSON Schema for structured output (OpenAI strict / Chrome responseConstraint / Anthropic tool).
// cardsSchema({ visuals: true }) adds the "visual" object (see visuals.js).
export function cardsSchema({ visuals = false } = {}) {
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

export function selectionPrompt(text, source) {
  return `Make flashcards from this passage${source ? ` (from "${source}")` : ''}. Every important idea in it gets a card.

PASSAGE:
${text}`;
}
