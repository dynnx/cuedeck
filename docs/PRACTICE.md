# Practice modes

Practice quizzes you on a deck in six ways. It is separate from **Study** (spaced repetition): a
practice answer never changes when a card is due. The rules live in `extension/lib/practice.js`
(Chrome) and `ios/Core/Sources/CueDeckCore/Practice.swift` (iPhone); both follow this page and
the tests in `tests/practice.test.js`.

## Items

One item per study card: a basic card, each side of a two-way card, each gap of a cloze card
(the gap reads `___`). Prompt and answer are plain text (HTML stripped, LaTeX as Unicode math);
screens show the card's own HTML. An item with an empty side is left out.

**Direction** ("Answer with"): the answer (default), the prompt (sides swapped; cloze items stay
as they are), or both (each question picks one at random).

**Starred**: any item can be starred. Every mode can run on starred items only.

## Wrong answers

For multiple choice, true/false, Test and Sprint, in this order, up to 3, never the right answer
and never two the same (loose comparison, `sameAnswer`):

1. the card's own wrong answers (`card.wrong`, else the cached AI ones `card.quiz.wrong`), only
   for the card's first direction;
2. look-alike answers from the deck and near-miss numbers, years and formulas
   (`localDistractors` in `lib/quiz.js`, `QuizItems.localWrong` on iPhone);
3. any other answer in the deck.

Options are shuffled. With no wrong answer at all, an item is asked written (or recall) instead.

## Grading a typed answer

`grade(input, answer)` → `correct`, `almost`, `wrong` or `check`.

- **Acceptable answers**: the whole answer; the answer with `( … )` asides removed; and, when the
  answer has 8 words or fewer, each part of `x; y`, `x / y` and `x or y`.
- **correct**: same as an acceptable answer ignoring case, accents, the words *the, a, an, to*,
  punctuation, and number formatting (`1,000` = `1000`).
- **check**: answers longer than 60 characters are not graded by the app: both are shown and you
  say whether you were right.
- **almost** (counts as right; the right spelling is shown): only for word answers (not numbers,
  years or formulas), acceptable answers of 4+ letters, edit distance ≤ 1 (up to 7 letters),
  ≤ 2 (up to 14), else ≤ 3.
- **wrong**: anything else, and empty.

Every wrong or almost answer offers **I was right** (override), as Quizlet does.

## The modes

**Flashcards.** Flip through cards (Space flips, ←/→ move). Shuffle, star, read aloud. Turn on
**Sort** to put each card in *Know* or *Still learning*; at the end, go again with the
still-learning pile.

**Learn.** Rounds of 7. Each item has a mastery level: 0 not seen or missed, 1 familiar, 2
mastered. Level 0 is asked as multiple choice (or true/false if chosen); level 1 as written when
the answer is 60 characters or fewer, otherwise recall (think, show the answer, say if you knew
it). Right: up one level. Wrong: back to 0, and asked again later in the same round (once). A
round takes items missed last round first, then familiar ones, then new ones in deck order. Between
rounds a summary shows each item. Mastery is kept between visits; **Restart** clears it.

**Write.** Every item typed, in rounds, until each one has been answered right once; missed items
make up the next round.

**Test.** A practice test: number of questions, kinds (true/false, multiple choice, written,
matching) and direction. Questions are shared out evenly between kinds, in that order; matching
comes in groups of up to 5. Submit grades it all and shows each question with your answer and the
right one; **New test** makes another.

**Match.** 6 pairs as 12 tiles. Tap a prompt and its answer to clear them; a wrong pair adds 1
second. The time counts from the first tap. Best time kept per deck.

**Sprint.** 60 seconds of multiple choice (keys 1–4). A right answer scores 100 plus up to 50 for
answering within 3 seconds, times the streak multiplier: ×2 from 3 in a row, ×3 from 6, ×4 from
10. A wrong answer ends the streak and costs 3 seconds. Best score kept per deck.

## What is kept

Per deck (or `all`), in this device only, not synced: Learn mastery, starred items, best Match
time and best Sprint score. Chrome: `chrome.storage.local` key `practice`. iPhone: the app's own
storage.
