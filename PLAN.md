# CueDeck plan

Goal: a free Chrome extension that turns the transcript of any video, of any length, into good Anki flashcards, with no caps of any kind. It is for personal use and is not published.

## 1. What the other tools do (December 2026)

| Tool | Good | Limit or complaint |
|---|---|---|
| AnkiDecks AI | YouTube to `.apkg`, works with Anki mobile | About 4 decks a month free; a tier shows "5 minutes per video" |
| Wisdolia | Q&A cards from a video or article, editable | Small monthly free cap; reviewers call the cards shallow |
| Recall | Summaries plus spaced-repetition quizzes | 10 AI cards a month free; review is paid |
| NoteGPT, Knowt | Video to notes and cards | Monthly credit and transcription-minute caps |
| Eightify | YouTube summaries | 1 a day, videos under 30 minutes, English only |
| ClipMark | YouTube notes to Anki | 1 Anki export a month free |
| Gizmo | Quiz mode | 10 AI quizzes a day free, then about $14 a week |
| Language Reactor | Language learning on Netflix and YouTube | Anki export is paid, and media must be copied by hand |
| asbplayer (open source) | Sentence mining on any site: edit every field before export, screenshot and audio clip, side panel, history | Needs AnkiConnect; built for language learning only |
| Youtube2Anki | Subtitle lines to cards | Broke when YouTube changed its transcript UI |

### Copied

- The side-panel workflow and the mined-card history (asbplayer).
- Every field editable before export, plus a deck and tag picker (asbplayer, Wisdolia).
- A timestamp link back to the video moment on each card, and an optional frame and audio clip (asbplayer, Language Reactor).
- `.apkg` with the media inside, so no add-on is needed and it works on phones (AnkiDecks, done better than Language Reactor).
- A review or quiz mode, free here (Recall and Gizmo charge for it).
- Two-column text export for people who use Quizlet or Knowt.

### Avoided

- No length caps, no monthly caps and no daily caps. Everything runs on your own computer or your own free key, so there is nothing to meter.
- No paywall on export or review.
- Not English only: any caption language, YouTube auto-translate, and card language set separately from the transcript language.
- No shallow cards: the deep-learning and exam modes follow SuperMemo's 20 rules and Matuschak's prompt-writing advice.
- No silent breakage when YouTube changes: five transcript methods are tried in order, falling back to reading the transcript panel.

## 2. How each part works

**Getting the transcript**
- YouTube: the player's own signed caption request (YouTube now needs a `pot` token), then the track list, then the internal transcript API, then the open transcript panel.
- Any site: a content script records caption-like responses (VTT, SRT, TTML, JSON, HLS playlists) from the moment the page starts loading. It also reads `<track>` elements and Vimeo's config.
- No captions: Whisper running in Chrome (transformers.js, WebGPU or WASM), the Groq or OpenAI speech API, or Gemini watching the YouTube URL. Audio comes from capturing the playing tab or from decoding the whole file.

**Making cards for any length**
- The transcript is split into roughly 25-second paragraphs, then grouped into sections that fit the model's input budget.
- Sections run in parallel: 3 at a time for cloud services, 1 for local models.
- A section that is too long is halved and retried. Rate limits wait and retry using the server's `retry-after`.
- Cards from truncated output are recovered.
- Duplicates are removed across sections by comparing both question and answer.
- Card count is set by density per minute, or as an exact number spread across sections.

**AI services**
- Chrome built-in AI, Gemini, any OpenAI-compatible API (including Ollama and LM Studio), Anthropic, or rule-based No AI.
- Output is forced to JSON with a schema wherever the service supports it.

**Getting cards into Anki**
- AnkiConnect: creates note types, stores media, checks for duplicates, and adds notes in batches.
- `.apkg`: built with sql.js using Anki's schema 11, with stable note IDs so a re-import updates instead of duplicating.
- Plain text exports.

**Storage**
- Settings are kept in `chrome.storage`.
- Card sets are kept in IndexedDB with unlimited storage, keyed by video, so returning to a video reopens its cards.

## 3. Loose ends checked

| Risk | Handling |
|---|---|
| YouTube's empty caption files (missing `pot` token) | Uses the player's own signed request, then falls back to the transcript panel. Tested on a 31-hour video. |
| Ollama blocks extension origins | A header rule removes Origin only for this extension's requests to port 11434. |
| AnkiConnect blocks web pages | Requests are made from the extension page, whose origin AnkiConnect allows. |
| Captions that stop early (YouTube's end at 24:00:00; a 31-hour course loses 7 hours) | Detected against YouTube's own video length. A notice offers Gemini or listening to transcribe the rest, and the result is added after the captions. Tested on the 31-hour video. |
| Pre-roll ad reported as the video length | YouTube's own length wins over the `<video>` element. |
| YouTube renamed its transcript panel classes | Times are found by their `m:ss` shape, not by class name. The test now requires every line to be timed. |
| Switching videos during a run | The run stays bound to its own card set. Tested. |
| Hidden tab stops frame capture | Times out, then falls back to a cropped tab screenshot. |
| English-only Whisper models reject language options | Options are skipped for `.en` models. |
| Very long output cut off | Complete cards are recovered and the rest of the section is retried smaller. |

## 4. Tests

- `npm test`: 30 unit tests covering parsers, chunking, dedupe, prompts, providers, `.apkg` and exports.
- `node tests/e2e/run.mjs --youtube --whisper`: 37 checks in headless Chrome with the real extension loaded, against fake AI and AnkiConnect servers. Two real YouTube videos and in-browser Whisper are included.
- The `.apkg` output was opened with Anki's official Python library: notes, cards, decks, note types and media all correct, and a re-import made no duplicates.

## 5. Not done on purpose

- Not published to the Chrome Web Store.
- No server, accounts or payments.
