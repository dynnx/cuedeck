# Teach me: lessons

A lesson is a 1–2 minute animated explainer about one card. It is not a generated video. The AI
you already use in CueDeck (Gemini's free key, Chrome's built-in AI, Groq, OpenRouter, Ollama, LM
Studio, Claude, …) writes a short **script** as JSON. CueDeck then animates it on its own and reads
it aloud, so a lesson costs one AI call and nothing else. With no AI set up, CueDeck still makes a
simple lesson from the card itself.

Code: `extension/lib/lesson.js` (format, prompts, checks; pure, tested in `tests/lesson.test.js`),
`extension/study/lesson.js` (the player), `extension/study/kokoro-voice.js` (natural voice), and on
the iPhone `ios/App/Lesson/` with `ios/Core/Sources/CueDeckCore/Lesson.swift`.

## Where

- Study: after **Show answer**, **Teach me** (key **L**).
- Practice: **Teach me this** after a miss in Learn and Write, **Teach me** on wrong answers in Test
  results and on misses after a Sprint, and the **Lessons** mode, which lists every card and plays
  them all one after another.

## The script

`{ title, scenes: [scene] }`, 4–8 scenes in this order, skipping ones that don't fit:

| kind | on screen | |
|---|---|---|
| `hook` | why it matters | |
| `explain` | the idea in plain words | |
| `steps` / `example` | worked lines, one at a time, the current one lit | `steps: [{ show, say }]` |
| `visual` | a graph, flow, cycle, timeline, tree, Venn, bar or parts chart that draws itself in | `visual` (same format as card diagrams, `lib/visuals.js`) |
| `mistake` | the common mistake | |
| `check` | a multiple-choice question; the lesson waits for an answer | `question, choices, answer, why` |
| `recap` | the one thing to remember | |

Every scene has `title` (on screen), `say` (narration: math in words) and `show` (a few words or a
formula, LaTeX in `\( … \)`). The schema lists every field as required so it works with strict JSON
modes. `normalizeLesson` repairs or drops anything wrong: unknown kinds become `explain`, a check
whose answer isn't one of its choices is dropped, LaTeX is taken out of narration, and a lesson
needs at least two scenes.

## Checking the math

`mathProblems` reads worked lines as math when it can (LaTeX `\frac`, `\times`, `\sqrt`, …):

- arithmetic must hold: `7 \times 8 = 54` is caught;
- when the steps end in `x = 4` (any single letter), every earlier equation in that letter must
  hold at 4, which catches a wrong step in solving an equation.

When a lesson has a problem, the AI is asked once to fix it (`repairUser`). If a mistake is still
there, the lesson plays with a warning on its last screen. Inequalities, approximations and prose
are not judged.

## Playing

`beats(lesson)` turns scenes into narration beats: one for each worked line, and two for a check
(the question waits; then the answer and why). The player draws each beat, reads it, and moves on.
Space plays and pauses, ← and → step, 1–5 answer, **V** turns the voice on or off, **C** the
captions, and Esc closes.

Voices:
- **Natural voices** (Kokoro, 82M parameters, Apache-2.0) run on this computer through
  transformers.js. The first use downloads the model from Hugging Face: about 330 MB with WebGPU
  (about twice as fast as it plays) or 90 MB on the CPU (slightly slower than playback, so the
  whole lesson is made ahead). After that it works offline. English only.
- **System voices**: `speechSynthesis`, ranked so Google, Natural, Premium and Enhanced voices in
  the lesson's language come first.

On the iPhone the same Kokoro model reads English lessons natively on the GPU
(`ios/App/Lesson/NativeKokoro.swift`: KokoroSwift 1.0.10 on MLX Swift 0.29.1, both MIT, with
MisakiSwift, Apache-2.0, for pronunciation, so there is no eSpeak). The weights
(`prince-canuma/Kokoro-82M`, 327 MB) and each voice (0.5 MB) download once into Application
Support/CueDeck/voice/mlx. On an iPhone 17 Pro Max the model loads in about 0.1 s. The first
line is ready in about 1 s, and later lines are made about 7 times faster than they play. Lines
already made are kept in Caches/CueDeck/speech, and the voice starts loading when a deck opens.

Things tried that didn't work: WebGPU in a hidden web view. iOS ended the page within a few
lines with the full model, the half-precision models were silent, and the 8-bit model was slower
than speech. The web view is still the fallback in the Simulator, where MLX can't run. It uses
the 8-bit model on the CPU, about half real time, because an app's web view has no
SharedArrayBuffer for threads. Build for the Simulator with `CODE_SIGNING_ALLOWED=NO`: signing
rejects KokoroSwift's resource bundle there. The iPhone's own voice reads while the model
downloads, and it also reads other languages. The ⋯ speed menu in the player picks the Kokoro
voice, or **iPhone voice**. Developer check: launch with `-CueDeckVoiceTest YES`, and the
timings go to Documents/voice-test.json.

At the end: **Replay**, **Try one like it** (the AI writes a new problem with a worked solution;
type your answer, then the steps play, and they're math-checked too), **Ask a question** (a tutor
that knows the lesson and replies aloud), and **Next card** in a queue.

**Save as video** (⋯ menu) records the lesson from this tab with `getDisplayMedia` (Chrome asks
which tab to share), cropped to the stage, with captions, to a `.webm` in Downloads. A natural voice
plays inside the tab, so it is recorded. A system voice can't be recorded, so the video is silent
with captions.

## Kept

Lessons are kept in `chrome.storage.local` under `lessons`, keyed by card id and a hash of its
text, for the 300 most recent cards. Editing a card makes a new lesson. **Write a new lesson** in
the ⋯ menu replaces one. Offline lessons aren't kept, so after you choose an AI, the next lesson is
a full one. Lessons never sync and never change when cards are due.

### Made ahead

While a deck is open, its next lessons are written in the background, one at a time: cards you
keep missing and cards due soonest first, then new cards in order (`lessonsAhead` in
`study/lesson.js`, `LessonAhead` in `ios/App/Lesson/LessonMaker.swift`). This only happens with
free AIs: Chrome's built-in AI (10 a visit), Gemini (4), a local model (6), and Apple Intelligence
on the iPhone (8). Paid APIs make none. A lesson someone asks for goes first; a lesson already
being made is shared, not made twice. A card the model fails on is skipped, and three failures in
a row stop the run. It can be turned off: **Make lessons ahead of time** in Settings on both.

## Formulas on the stage

The model sometimes writes math as plain text ("a = (v_f - v_i) / t"). `asciiMath` (lib/lesson.js,
`Lessons.asciiMath` in Swift, same cases in both test suites) turns a line that is clearly a formula
into LaTeX: subscripts, powers, fractions, Greek letters, and words set upright. A line that is
only a formula, perhaps after a label ("Rule: …"), is shown large in its own panel.

## Asking questions

On the iPhone, **Ask a question** is in the player's top bar at any time; the lesson pauses and
picks up when the sheet closes. The tutor sees the lesson and the deck's 12 cards closest to the
question. **Ask about this deck** (the deck screen's top bar) answers over the whole deck: the 30
cards sharing the most words with the question go to the model, whose context is small. It also
says when a card looks wrong. Questions go before lessons being made ahead.

## The voice in Chrome

The natural voice (Kokoro, Heart) is the default. Before, it was the computer's own voice; prefs
saved before carry `voiceV` 1 and move to the natural voice once. **Computer voice** in the
voice menu goes back.

## Third-party code

`extension/vendor/kokoro/`: kokoro-js 1.2.1 and phonemizer 1.2.1 (both Apache-2.0). The phonemizer
is built from eSpeak NG, which is **GPL-3.0-or-later**. See `NOTICE.txt` there.
