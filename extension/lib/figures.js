// Pictures on cards made from a document (lib/pdf.js, lib/pdf-ocr.js): the page text marks each
// one as "[Figure n: what it shows]", the model sets a card's "figure" to n, and the card gets
// the picture: with the question when the question needs it ("the diagram", "labeled A"),
// otherwise with the answer. Pure functions; the same rules as the iPhone's Figures.swift.

export const MARKER = /\[\s*Figure\s+(\d+)(?::[^\]\n]*)?\]/gi;

/** Whether a question asks about a picture. */
export function mentionsFigure(s) {
  return /\b(diagram|figure|fig\.|graph|chart|picture|image|illustration|drawing|map|photo|sketch|shown|label(?:l)?ed|pictured|below|above)\b/i.test(String(s || '').replace(/<[^>]*>/g, ' '));
}

/** A marker the model copied into a card becomes plain words: "in [Figure 2: …]" → "in the figure". */
export function unmark(s) {
  if (!s || !/\[\s*Figure\s+\d/i.test(s)) return s;
  return String(s).replace(/\s*\(?\[\s*Figure\s+\d+(?::[^\]\n]*)?\]\)?/gi, ' the figure')
    .replace(/\b(the|a|this) the figure/gi, 'the figure')
    .replace(/^\s*the figure/, 'The figure')
    .replace(/\s{2,}/g, ' ').trim();
}

/** Page text without markers (for the No-AI cards, which would read them as sentences). */
export function stripMarkers(s) {
  return String(s || '').replace(MARKER, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * Puts figure `n` (from `figures`: [{ n, page, label, image }]) on the card, or for a question
 * about "the diagram" on a page with exactly one figure, that one. Returns the card (changed).
 */
export function attachFigure(card, n, figures) {
  if (!card) return card;
  for (const k of ['front', 'back', 'hint', 'extra']) if (typeof card[k] === 'string') card[k] = unmark(card[k]);
  if (!figures?.length || card.image) return card;
  let f = Number.isInteger(+n) && +n > 0 ? figures.find((x) => x.n === +n) : null;
  if (!f && card.page != null && mentionsFigure(card.front)) {
    const onPage = figures.filter((x) => x.page === card.page);
    if (onPage.length === 1) f = onPage[0];
  }
  if (!f?.image) return card;
  card.image = f.image;
  if (card.type !== 'cloze' && mentionsFigure(card.front)) card.imageSide = 'front';
  if (card.page == null && f.page != null) card.page = f.page;
  return card;
}
