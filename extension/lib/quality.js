// Card checks from the same rules the AI is given (SuperMemo's 20 rules, Matuschak's prompt
// advice): cards that break them are harder to learn. Each issue names a fix: a rewrite key
// from prompts.REWRITES, or null when only a person can fix it.
import { stripHtml } from './util.js';

const YES_NO = /^(is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might|must)\b/i;
const VIDEO_REF = /\b(?:in (?:the|this) (?:video|lecture|clip|talk|course)|the (?:speaker|presenter|narrator|lecturer|instructor|host|video says)|(?:he|she|they) (?:says|said|mentions|mentioned|explains|explained))\b/i;
const CLOZE_RE = /\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g;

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
  return out;
}
