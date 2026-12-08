// Card checks from the same rules the AI is given (SuperMemo's 20 rules, Matuschak's prompt
// advice): cards that break them are harder to learn. Each issue names a fix: a rewrite key
// from prompts.REWRITES, or null when only a person can fix it.
import { stripHtml } from './util.js';
// Namespace import: checkMathClaim is optional (visuals.js may not provide it).
import * as visuals from './visuals.js';

const YES_NO = /^(is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might|must)\b/i;
const VIDEO_REF = /\b(?:in (?:the|this) (?:video|lecture|clip|talk|course)|the (?:speaker|presenter|narrator|lecturer|instructor|host|video says)|(?:he|she|they) (?:says|said|mentions|mentioned|explains|explained))\b/i;
const CLOZE_RE = /\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g;

// Openers that make a prompt a question or a task even without "?".
const ASKS = /^(?:what|why|how|which|when|where|who|whom|whose|name|define|give|state|find|compute|calculate|evaluate|explain|describe|list|identify|solve|simplify|differentiate|integrate|determine|show|prove|sketch|write|convert|translate|compare|contrast|is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might|must|in what|to what|true or false)\b/i;

// A basic/reversed front that states a fact instead of asking for one, e.g.
// "Calculus 1 is about approach, change, and accumulation." with loose elaboration on the back.
export function isStatement(c) {
  if (!c || (c.type !== 'basic' && c.type !== 'reversed')) return false;
  const f = stripHtml(c.front || '').replace(/\\\(|\\\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!f || /[?？¿]/.test(f)) return false;
  if (ASKS.test(f)) return false;
  // Fill-in prompts: blanks, a trailing colon / "is" / "=" / "means".
  if (/_{2,}|\.\.\.\s*$|…\s*$|[:=]\s*$|\b(?:is|are|was|were|means|equals|called)\s*$/i.test(f)) return false;
  if (f.split(/\s+/).filter(Boolean).length <= 5) return false;
  // A sentence (it has a verb) or a front whose back is loose elaboration rather than an answer.
  // A noun-phrase cue with a short back ("A discontinuity you can fill with one point" →
  // "Removable") is a fine reversed card.
  const backWords = words(c.back || '');
  if (c.type === 'reversed') return backWords > 3 && DECLARATIVE.test(f);
  return DECLARATIVE.test(f) || backWords > 6;
}
const DECLARATIVE = /\b(?:is|are|was|were|isn't|aren't|has|have|had|can|cannot|can't|will|won't|must|should|does|do|doesn't|don't|means|equals|gives|makes|becomes|approaches|tells|lets|shows|depends|happens|works|uses|needs|goes|comes|leads|causes|says)\b/i;

const words = (s) => stripHtml(s).split(/\s+/).filter(Boolean).length;

export function cardIssues(c) {
  if (!c || c.qualityOk) return [];
  const out = [];
  const front = c.front || '', back = c.back || '';
  const cloze = c.type === 'cloze';
  const structured = /<(table|ol|ul)\b/i.test(back);
  if (!cloze && !structured && words(back) > 28) {
    out.push({ code: 'long', text: 'Long answer: hard to recall in one go.', fix: 'split', fixLabel: 'Split it' });
  }
  const items = (back.match(/<li\b/gi) || []).length;
  if (!cloze && items > 6) {
    out.push({ code: 'list', text: `Asks for a list of ${items} things. Lists are easy to half-remember.`, fix: 'split', fixLabel: 'Split it' });
  }
  if (!cloze && YES_NO.test(stripHtml(front)) && /^\s*(yes|no)\b/i.test(stripHtml(back))) {
    out.push({ code: 'yesno', text: 'Yes/no question: a coin flip gets it right half the time.', fix: 'fix', fixLabel: 'Reword it' });
  }
  if (isStatement(c)) {
    out.push({ code: 'statement', text: 'The front states a fact instead of asking for one.', fix: 'fix', fixLabel: 'Make it a question' });
  }
  if (VIDEO_REF.test(stripHtml(front + ' ' + back))) {
    out.push({ code: 'video', text: 'Refers to the video, so it may not make sense in a month.', fix: 'fix', fixLabel: 'Reword it' });
  }
  if (cloze) {
    const hidden = [...front.matchAll(CLOZE_RE)].map((m) => m[1]).join(' ');
    const all = words(front.replace(CLOZE_RE, '$1'));
    if (all >= 4 && words(hidden) / all > 0.6) {
      out.push({ code: 'cloze', text: 'Most of the sentence is hidden, so there is little to recall it from.', fix: 'fix', fixLabel: 'Reword it' });
    }
    const n = new Set([...front.matchAll(/\{\{c(\d+)::/g)].map((m) => m[1])).size;
    if (n > 4) out.push({ code: 'clozes', text: `${n} gaps in one note make ${n} similar cards.`, fix: 'split', fixLabel: 'Split it' });
  } else if (stripHtml(front).length && words(front) <= 2 && c.type === 'basic' && !/\?$/.test(stripHtml(front))) {
    out.push({ code: 'vague', text: 'Very short prompt: the answer may not be clear from it.', fix: 'fix', fixLabel: 'Reword it' });
  }
  const math = mathProblem(c);
  if (math) out.push({ code: 'math', text: `This answer may be wrong: ${math}`, fix: 'fix', fixLabel: 'Fix it' });
  return out;
}

// The detail when a limit or derivative the card states fails a numeric check, else ''.
export function mathProblem(c) {
  if (typeof visuals.checkMathClaim !== 'function') return '';
  try {
    const r = visuals.checkMathClaim(c);
    return r && r.ok === false ? String(r.detail || 'the stated result does not check out numerically.') : '';
  } catch { return ''; }
}
