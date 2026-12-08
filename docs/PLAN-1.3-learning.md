# CueDeck 1.3 — cards that teach (math first)

## What went wrong (owner's "Learn Calculus 1 From Scratch" deck, 75 cards, Chrome built-in AI)

- Statements on the front instead of questions ("Calculus 1 is about approach, change, and accumulation." → back: loose elaboration).
- Wrong math the checks did not catch: "derivative of 4√x is x^(-1/2)", "removable discontinuity = left and right limits unequal" (that is a jump), "(x²+x−6)/(x−5) at 2 gives 0/0".
- Duplicates across chunks: four "0/0 is indeterminate" cards, two identical two-sided-limit clozes, two conjugate cards.
- Junk: `extra: "0"` on reversed cards, stray `”，“` and trailing quotes, "Extra:" written into back.
- No pictures: diagrams are switched off for Chrome built-in AI, and nothing draws a graph of the functions the cards are about.
- Math is plain text (`x^4`, `x^(-1/2)`, `4√x`); LaTeX `\( … \)` shows raw in the side panel and on the iPhone (only Anki renders it).
- One mode for every video: the French listening video got "key ideas" cards about the host's life.

## Contracts (shared between the parts below)

- `extension/vendor/temml.mjs` — Temml 0.14 (MIT), `import temml from '../vendor/temml.mjs'`; `temml.renderToString(tex, { displayMode, throwOnError: false })` → MathML string.
- `ios/App/Resources/temml.min.js` — the same library as a classic script (`var temml = …`) for JavaScriptCore.
- `extension/lib/math.js` (new):
  - `tidyMath(html) → html` — plain-text math from weak models into LaTeX `\( … \)`: `x^4`, `x^(-1/2)`, `x²`, `√x`/`sqrt(x)`, `a/b` inside an obvious expression, `lim x→a`, `d/dx`, `∫`… Never touches text already inside `\( \)`/`\[ \]`, `<code>`, or plain prose. Idempotent.
  - `renderMath(html) → html` — `\( … \)` and `\[ … \]` (after `tidyMath`) become MathML via Temml for display (side panel, previews, HTML export). Bad TeX falls back to the source text, escaped.
  - Anki keeps LaTeX (Anki renders `\( \)` with MathJax), so `.apkg`/AnkiConnect fields store `tidyMath` output, not MathML.
- `extension/lib/visuals.js`:
  - `plot` items become markers: `{ label, value, group }` with `group` one of `point` (dot at x=value, label), `hole` (open circle at x=value: removable discontinuity / limit), `tangent` (tangent line at x=value, slope computed numerically), `secant` (value "a to b"), `area` (shaded area under the first curve, value "a to b"), `asymptote` (dashed vertical line x=value). `normalizeVisual` keeps up to 4 markers; unknown groups dropped.
  - `autoVisual(card) → visual | null` — local, no AI: finds a function in the card text (LaTeX or plain) and returns a `plot` visual with sensible markers (limit as x→a → hole/point at a; derivative/tangent/slope → tangent at a point; integral from a to b → area; 1/x-type → asymptote). Null when no clear single-variable function is present. Conservative: a wrong graph is worse than none.
  - `cardVisual(card) → visual | null` — `card.visual` if set; `null` if the person removed it (`card.visual?.kind === 'none'` or `card.noAutoVisual`); else `autoVisual(card)`. Every place that draws a card's diagram (side panel review/cards, Anki export, sync) uses `cardVisual`.
- Sync (`docs/SYNC.md`) is unchanged in shape: `diagram` is still the pre-rendered SVG; front/back/extra/hint keep LaTeX. The iPhone app renders LaTeX itself (JavaScriptCore + Temml) and draws MathML.
- Prompt modes: new `math` ("Math & problem solving") and `auto` (default; picks `math`, `language` or `standard` from the title + transcript). `detectMode({ title, text }) → 'math'|'language'|'standard'`.

## Parts

1. **Visuals** — plot markers, `autoVisual`, `cardVisual`, visualRules text for markers, sync/Anki use `cardVisual`, a sync on extension update so existing decks gain graphs on the phone. Tests.
2. **Math display + side panel** — `math.js`, side panel review/cards/preview/export render MathML, side panel uses `cardVisual`, "Add the board from the video" offer for math/lecture decks (existing frame capture). Tests.
3. **Generation quality** — `math` + `auto` modes and detection, worked-example cards (steps as `<ol>` in extra), tidyMath at generation, junk cleanup, cross-chunk duplicate check, "not a question" check + automatic repair pass, math sanity check (derivative/limit claims checked numerically where the card states one), built-in AI nudge toward a free Gemini key on math videos. Tests.
4. **iPhone** — LaTeX → MathML through JavaScriptCore, plain-text math tidy, math CSS, worked-steps styling, scratchpad (PencilKit) to work a problem before showing the answer, version bump, tests, signed build.
