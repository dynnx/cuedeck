# CueDeck: videos and PDFs to flashcards

A Chrome extension that reads the transcript of the video you are watching, or a PDF, and makes flashcards from it. Study them in Chrome or on the iPhone app with spaced repetition, quiz yourself with Learn, Test, Match and Sprint modes, send them to Anki, or export them to Quizlet, Kahoot, Blooket and Gimkit. It works on YouTube and most other video sites. There is no limit on video length, on the number of cards, or on how many videos you use it on.

It is free and open source (MIT). It isn't on the Chrome Web Store; [installing it](#install) takes about two minutes.

## Install

Free, about two minutes. CueDeck isn't on the Chrome Web Store, so you load it yourself:

1. **Download** `cuedeck-extension-….zip` from the [latest release](https://github.com/dynnx/cuedeck/releases/latest) (under *Assets*).
2. **Unzip it** (double-click) and move the folder it makes somewhere it can stay, such as Documents, and call it *CueDeck*. Chrome runs CueDeck from that folder, so don't delete it.
3. **Open** `chrome://extensions` (type it in the address bar) and turn on **Developer mode** (top right).
4. **Click Load unpacked** and choose the *CueDeck* folder.
5. **Pin it:** click the puzzle piece in the toolbar, then the pin beside CueDeck.
6. **Pick an AI service once:** click CueDeck's icon, then the gear. **Google Gemini** with a free key is the best choice; there are free options without a key too ([details](#pick-an-ai-service-once)).
7. **Try it:** open a YouTube video and click the CueDeck button (two cards) in the player, then **Make cards**.

It works in Edge, Brave, Arc, Opera and Vivaldi the same way (`edge://extensions`, `brave://extensions`). On the iPhone, see [iPhone app](#iphone-app).

*Other ways:* **Code → Download ZIP** on this page (or `git clone https://github.com/dynnx/cuedeck`) and load its `extension` folder. To give someone a copy, run `npm run package`, which writes `dist/cuedeck-<version>.zip`.

### Updating

When a new version is out, CueDeck's side panel shows one line, "CueDeck 1.5.1 is out · Download" (it checks this repository's latest release once a day), with a **How to update** list:

1. Download the zip and unzip it.
2. Replace the CueDeck extension folder with the unzipped one (same place, same name: *CueDeck* if you followed the steps above).
3. Open `chrome://extensions` and press **Reload** on CueDeck. Cards and settings stay.

Close the line to hide it until the next version. Releases are built by `.github/workflows/release.yml` when a `v*` tag is pushed; the tag must match the version in `extension/manifest.json`.

### Learning a language?

CueDeck's sister project [**Subling**](https://github.com/dynnx/subling) puts two subtitles on any video (YouTube, Netflix and more), shows what each word means, tracks the words you know and makes cards from lines. On a Mac, its app **Subling for Harbor** shows the lyrics of the song playing in **Apple Music** or Cider with translations, in time with the song, and lays Subling over films in Harbor. It installs with one line: see [Subling's install guide](https://github.com/dynnx/subling#mac-apple-music-cider-and-harbor).

## iPhone app

**Install.** CueDeck isn't on the App Store, so you build it on a Mac with Xcode (free), about ten minutes the first time:

1. Install **Xcode** from the Mac App Store and **Node.js** from [nodejs.org](https://nodejs.org).
2. In Terminal: `git clone https://github.com/dynnx/cuedeck.git && cd cuedeck && node scripts/safari.mjs && open ios/CueDeck.xcodeproj`
3. In Xcode, click the **CueDeck** project, and for each target open **Signing & Capabilities**: pick your Apple ID as the **Team** and change the bundle id to one of your own (for example `com.yourname.cuedeck`, and `com.yourname.cuedeck.Extension` for the extension).
4. Plug in your iPhone, pick it at the top of Xcode and press **Run** (⌘R). The iPhone asks you to turn on Developer Mode (Settings → Privacy & Security) and to trust your developer account (Settings → General → VPN & Device Management) once.

With a free Apple ID the app runs for 7 days at a time; press Run again to renew it (your decks stay). If you change the project's targets, regenerate it with `cd ios && xcodegen`.

The app studies your decks with the same FSRS scheduler as the Chrome study page, draws math and diagrams, has a scratchpad for working problems by finger, and makes cards from PDFs on the device with Apple Intelligence. Decks and progress travel through a secret GitHub gist: connect the same GitHub account under **Phone & sync** in CueDeck's settings and in the app. The format is in `docs/SYNC.md`.

**Sign in with a code.** **Phone & sync** shows **Sign in with GitHub**: CueDeck shows an 8-character code and opens github.com/login/device, where you type it and approve. CueDeck gets access to your gists only. The OAuth app's client id is in `extension/lib/config.js` (and `ios/App/Config.swift`); to use your own, create an OAuth app under github.com/settings/developers with Device Flow enabled (no client secret is needed). With an empty client id, or under **Advanced**, you paste a fine-grained token (Gists: read and write) instead.

**Phone decks in Chrome.** Decks made on the iPhone appear in the Library under **On your iPhone**, read-only. From there you can export them to Anki or the quiz games, or **Move to library** to make them normal Chrome sets that keep their cards' review progress.

**Assignments to cards.** Tap **+** → **Scan Assignment or Notes** (or **Choose Photos**), then pick **Assignment**: each question on the page becomes a card. With Apple Intelligence the app answers the questions and writes wrong answers for quiz games, marking the answers it isn't sure of. Without it, numbered questions, their A–D choices and any "Answer:" written on the page are read, and you fill in the rest.

**Export from iPhone.** In a deck, tap the share button to export to **Quizlet** (copy and paste into Import), **Kahoot!** (.xlsx), **Blooket** and **Gimkit** (.csv), **Anki** (text import) or a plain CSV. The files use the same templates as the Chrome exports.

**Editing on iPhone.** Long-press a card in the app to edit or delete it. Changes to decks made in Chrome are sent through the sync file and applied by Chrome on its next sync.

**Margin.** [Margin](docs/MARGIN.md) is an iPhone app that records lectures and makes cards from them. With both apps on the same iPhone, **Send to CueDeck** in Margin makes the recording's cards a deck here, and sending again updates it: your edits, deleted cards and progress stay. The back of a card has **Hear it in Margin**, which plays the recording from that moment. A test date heard in the lecture is offered on the deck's screen and set only if you tap it. Margin shows how many cards are due and which ones you keep missing. The decks sync to Chrome like any deck made on the phone. Both apps must be signed by the same team.

**Renaming on iPhone.** Long-press a deck in the list (or tap the deck's title) and choose **Rename**. A deck made in Chrome gets the new name in Chrome on its next sync.

**Pictures on iPhone.** When the app reads scanned or photographed pages, it also finds the diagrams, graphs and pictures on them. A card that asks about one ("What is labeled A?") shows it with the question; other cards show their picture with the answer. Before you save the cards you can put a picture from the pages on a card, or switch **Show with the question** off. Picture questions made in Chrome look the same in the app.

**Calculated answers on iPhone.** With Apple Intelligence, a card whose answer is worked out from numbers gets the working added (formula, numbers, result). The app checks that arithmetic; a card whose working is missing or doesn't add up is marked **Check answer** before you save it.

**Empty decks.** When every card of a Chrome set is deleted, the set stays in Chrome's library, empty, and the app keeps it in the deck list too, after the decks with cards, with nothing to study. Delete the set in Chrome to remove it.

**Text size, VoiceOver and appearance.** Cards follow the iPhone's text size, and studying works with VoiceOver. **Settings → Appearance** chooses Light, Dark or the same as the rest of the iPhone.

**Sync details.** Chrome's automatic sync tries again by itself when GitHub can't be reached or asks it to slow down. Pictures travel with the decks up to a limit: very large pictures, and pictures past about 3 MB from one browser (newest decks keep theirs first), stay in Chrome. If the whole sync file would pass 8 MB, the oldest decks' pictures are left out of it until those decks change.

## iPhone and iPad (Safari)

`node scripts/safari.mjs` builds a Safari version of the extension into `build/safari/extension`. The iPhone app in `ios/` carries it, so run the script before building the app. The script also wraps it in a stand-alone Xcode project (`build/safari/CueDeck`, made once; `--fresh` makes it again). It has the same bundle id as the iPhone app, so install one or the other.

Build to your device with your own team, then on the device: **Settings → Apps → Safari → Extensions → CueDeck**, turn it on and allow it on all websites. In Safari, tap the extensions button (the puzzle piece in the address bar) and choose CueDeck: the panel opens as a sheet. Safari has no AnkiConnect, so cards leave as `.apkg` files through the share sheet: choose **AnkiMobile** to import them.

What Safari leaves out: Whisper and the speech APIs for videos without captions, the right-click menu and keyboard shortcuts, and the caption files a page downloads (CueDeck still reads a video's caption tracks and the page's transcript panel).

## Pick an AI service (once)

Click the gear icon in the side panel and choose one of these under **How cards are written** (**All settings** opens the full settings page, which has the same choices):

| Option | Cost | Notes |
|---|---|---|
| **Google Gemini** (recommended) | Free key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Best free quality. Fast on long videos. Can also transcribe a YouTube video that has no captions. |
| **Chrome built-in AI** | Free, no key | Runs on your computer (Gemini Nano). Needs Chrome 138+, about 22 GB free disk and a GPU with 4 GB+ of memory or 16 GB RAM. Slower, simpler cards. |
| **OpenAI-compatible** | Depends | OpenAI, Groq (free tier), OpenRouter (free models), DeepSeek, Mistral, or a local **Ollama** / **LM Studio**. Ollama works without setting `OLLAMA_ORIGINS`. |
| **Anthropic Claude** | Your API key | |
| **No AI (basic)** | Free | Rule-based cloze and definition cards. Always works, lower quality. |

Click **Test** to check the connection. Keys are stored only on this computer.

**Chrome built-in AI** downloads its model (about 2 GB) once, on first use, or when you press **Download model now** in Settings; the progress shows as it goes. After that, as soon as a video or PDF is open, the panel loads the model in the background with your card settings, and the line under **Make cards** says **Getting ready…**, then **Ready**, so the click starts at once.

## Use it

1. Open a video. On YouTube, click the CueDeck button (two cards) in the player's controls. On other sites, click the toolbar icon or press **Alt+Shift+F**.
2. The transcript loads by itself. You can read and search it in the panel, and you can select text in it to make cards from just that part.
3. Click **Make cards**. The line under it shows the current choices; **Options** changes the **focus**, the **card type** and **how many**.
4. Edit the cards in place, then **Send to Anki** or **Download .apkg** (settings choose which).

### Focus

- **Automatic** (default): picks Math, Language learning or Key ideas from the title and transcript.
- **Math & problem solving**: rules and formulas, worked problems with the steps on the back, "which technique?" cards, why-questions and common mistakes, with graphs. All math is LaTeX and shows as real math everywhere.
- **Key ideas**: the main points, as normal Q&A cards.
- **Deep learning**: why and how questions, links between ideas, examples, and a little elaboration. Follows SuperMemo's 20 rules and Andy Matuschak's advice: one fact per card, no yes/no questions, no lists to recite.
- **Exam prep**: definitions, formulas, steps and likely test questions.
- **Key terms**: one term per card, both ways.
- **Language learning**: sentence cards with the subtitle line, a translation, and optional audio and frame.
- **Quick recap**: a few cards for the most important points.
- **Custom**: your own instructions.

Card types: **Mixed** (lets the AI choose), **Q & A**, **Cloze** and **Both ways**.

**Diagrams.** When a picture makes an answer easier to understand, the card gets one on its back: a bar or line chart, a graph of a function, a flow, a cycle, a timeline, a tree, a Venn diagram, or parts of a whole. The AI describes the diagram as data and CueDeck draws it, so the numbers come only from the video and it works in Anki on every device, in light and night mode. Choose **Off**, **When useful** or **Often**. Any card's ⋯ menu can add or redo a diagram. Diagrams need a cloud AI service or a larger local model; Chrome's built-in AI is too small for them. You can also choose the card language, a time range, and how many cards: Light, Normal, Dense, Auto, or an exact number.

**Math.** Formulas show as real math in the panel, the study page and the iPhone app (and through MathJax in Anki). Plain-text math such as `x^2` or `4√x` is turned into LaTeX. Cards about a function get a graph drawn on the device, even with Chrome's built-in AI: an open circle at a limit's hole, the tangent line for a derivative, the shaded area for an integral. Stated limits and derivatives are checked numerically and wrong ones are flagged. Cards that are statements instead of questions are rewritten.

**Calculated answers.** In any subject, a card whose answer is worked out from numbers in the question shows the working on its back: the formula, the numbers put in, and the result with its unit. CueDeck checks each step of that arithmetic and that it ends at the answer on the card. Working that is missing is added after each section by itself, also with **Add a short explanation or example** turned off (Chrome's built-in AI spends at most 45 seconds a section on it). A card still without working, or whose working doesn't add up, gets a note with **Show the working** or **Fix it**, which asks the AI to work it out again.

### Other features

- **Study in Chrome.** The **Study** button opens a full study page with spaced repetition (FSRS, the same scheduler as the iPhone app): due counts per deck, Again / Hard / Good / Easy with the next interval, keyboard shortcuts (Space, 1–4, H, E, Delete, Z, Esc; press ? for the list), a card browser and 30-day activity. **Edit** (E) fixes a card's question, answer or hint while you study, and **Delete** removes it after asking; **Undo** (Z) takes back the last answer, or puts a deleted card back with its progress. Changes reach the side panel at once and the iPhone on the next sync. At the end of a session a **Today** summary shows cards done, time spent, the count for each rating and when the next card is due. Progress syncs with the iPhone through Phone & sync.
- **PDFs.** **From a PDF** (or drop one on the panel) reads lecture notes, slides or a textbook chapter. Cards carry the page number, and you can pick a page range.
- **Scanned PDFs.** Pages that are only pictures of text (a phone scan, a photocopy) are read by your AI service from a picture of each page: Gemini, Claude, an OpenAI model, or Chrome's built-in AI in a Chrome that lets it read pictures. The panel shows "Reading scanned pages with …" and how far it is. **No AI** can't read them: the panel says so and which pages are left out. The iPhone app reads scanned pages on the device with text recognition.
- **Test dates.** Set the date of a test on a deck (study page or iPhone) and CueDeck plans each day: more new cards a day so every card is seen two days early, nothing scheduled after the day before the test, a readiness figure (how much you'd likely recall on the day), the cards most likely to slip with **Teach me**, and a practice test of the weakest 20. Dates, stars, Learn progress and best scores sync between Chrome and the iPhone.
- **Teach me**: a short animated lesson on any card, read aloud with captions: the idea, worked steps that appear one at a time (math-checked), a graph or diagram that draws itself, the common mistake, and a quick check question. Then try one like it or ask the tutor. Your AI writes the script (free with Gemini), CueDeck animates it, and there's an optional natural voice that runs on your computer. Save any lesson as a video. See [docs/LESSONS.md](docs/LESSONS.md).
- **Import from Quizlet and Kahoot**: open a Quizlet set and CueDeck reads its terms from the tab (or paste Quizlet's Export text); paste a Kahoot link and its questions come in with the right answer on the back and the wrong ones kept for practice. Kahoot, Blooket and Gimkit spreadsheets and any two-column CSV work too. Cards go into the open deck or a new one, without duplicates.
- **Practice modes.** Each deck on the study page (and **Practice all decks**) has six ways to quiz yourself, apart from spaced repetition, so practicing never changes when a card is due. **Flashcards**: flip through, shuffle, star, read aloud, and sort into *Know* and *Still learning*, then go again with the ones you're still learning. **Learn**: rounds of 7; new cards come as multiple choice (or true/false), cards you got right once must be typed, and a miss comes back later in the round, until every card is mastered. **Write**: type every answer; missed ones make the next round. **Test**: a graded practice test with true/false, multiple choice, written and matching questions, then a review of every answer. **Match**: clear 12 tiles by pairing prompts with answers against the clock (a wrong pair adds a second). **Sprint**: 60 seconds of quick choices where streaks multiply your points and a miss costs 3 seconds. Typed answers forgive case, accents, articles and small typos (never in numbers), accept `x; y` and `x or y` alternatives, and offer **I was right** when the page got it wrong. Best times, scores, Learn progress and starred cards are kept in this browser. The rules are in `docs/PRACTICE.md`.
- **Picture questions.** Pictures in a PDF (images placed on its pages, and the diagrams, graphs and pictures the AI finds on scanned pages) are cut out of the page. A card that asks about one ("What does the diagram show?", "What is labeled A?") shows the picture with the question; other cards that use one show it with the answer. Under a card, **Show with the question** moves its picture, and a card without one offers the pictures from its page to add with a click. The picture goes with the question in Anki (`.apkg` and AnkiConnect), on the study page and in the iPhone app. Cloze cards always show it with the answer.
- **Quiz games.** Export ⌄ → Quiz games: **Kahoot** (.xlsx), **Blooket** (.csv), **Gimkit** (.csv) and **Quizlet** (copy and paste). Each question gets three wrong answers, written by your AI service or picked from the deck's other answers, with a preview before you download. The Quizlet button copies the text and opens quizlet.com/create-set; after a Kahoot, Blooket or Gimkit download, a link opens that site's import page.

- **Any length.** Long transcripts are split into sections at natural pauses, processed in parallel, and checked for duplicates across sections. A 31-hour YouTube transcript (10,853 lines) loaded in testing.
- **Live mode.** **Make cards as I watch** makes cards every few minutes while you watch, from what you just saw. **Alt+Shift+K** makes cards from the last minute.
- **Card tools.** Each card has a time link that jumps the video to that moment. Its ⋯ menu can capture the video frame as an image, record an audio clip, rewrite the card (simpler, harder, split, fix, cloze, reverse, add an example), duplicate it or delete it. **Cmd/Ctrl+Shift+C** turns selected text into a cloze.
- **Review.** A quick quiz mode inside the panel, before you send cards to Anki.
- **Card checks.** Cards that break the flashcard rules get a short note with a one-click fix: long answers, yes/no questions, lists to recite, cards that say "in the video", clozes that hide most of the sentence.
- **Rebuild cards.** Library row menu → **Rebuild cards** makes a set's cards again from its saved transcript with the current prompts and checks. Old and new are shown side by side and nothing changes until you press **Keep new**; cards that cover the same idea keep their review progress. When more than half of a set's cards break the rules, the Fix banner links here.
- **Math with built-in AI.** On a math video with Chrome's built-in AI, **Make cards** first offers a free Gemini key, which writes much better math cards, or continuing with built-in AI. It asks once per set.
- **Quiz while you watch.** With live mode on, **Pause and quiz me** stops the video after each batch for up to 3 questions on what you just watched, then plays on.
- **Study notes.** Export a printable page of the video's cards, by section, with key terms, diagrams and links back to each moment. **Test yourself** hides the answers until you click them.
- **Library.** Every video's cards are saved in Chrome. Coming back to the same video reopens its set. **Rename** in a deck's ⋯ menu (or the pencil by its name above the cards, or on the study page) gives it a name of its own; leave it empty to go back to the video title. The new name reaches the iPhone on the next sync, and cards already in Anki stay in the Anki deck they're in. Library backup and import use JSON; API keys and the GitHub sign-in are never in a backup or settings file.
- **Exports.** Cards go to Anki directly through AnkiConnect, or as an `.apkg` file (images and audio included; also works for AnkiDroid and AnkiMobile). Also: an Anki text file, two-column text for Knowt or RemNote, Markdown, JSON, or copy as text. Cards already sent are skipped by default, and re-importing an `.apkg` updates notes instead of duplicating them.
- **Right-click menu.** Make flashcards from selected text on any web page, or from the video under the cursor.
- **Switching tabs is safe.** A run keeps putting its cards on the video it started from.

## Where transcripts come from

CueDeck tries these sources in order and uses the first one that works:

1. **YouTube:** the player's own caption file, then the caption track list, then YouTube's "Show transcript" panel. Manual and auto-generated tracks, any language the video offers, plus YouTube's auto-translate.
2. **Other sites:** caption files the page downloads (VTT, SRT, TTML, JSON), the video's `<track>` elements, Vimeo's caption list, HLS subtitle playlists, and transcript panels on the page.
3. **No captions at all:**
   - **Whisper on your computer:** free and private. Downloads a model once (about 80 MB for "Whisper Base", the default).
   - **Groq or OpenAI speech API:** fast, needs a key; Groq has a free tier.
   - **Gemini watches the YouTube video:** needs the Gemini key.
   - Whisper and the speech APIs can either listen to the tab while you play the video (you still hear it) or decode the whole file when the site allows it.
4. **Paste:** paste any transcript or text.

If the captions stop well before the video ends, CueDeck says so and offers to transcribe the rest. YouTube's captions end at 24 hours on longer videos; some auto-captions just stop early. The new text is added after the captions.

## Anki setup

**Option A: direct (recommended).** In Anki, go to Tools → Add-ons → Get Add-ons and enter code `2055492159` (AnkiConnect). Restart Anki and keep it open while you send cards. The first send asks Anki for permission; click Yes. CueDeck creates three note types: *CueDeck Basic*, *CueDeck Both Ways* and *CueDeck Cloze*. Each card keeps its source link and media fields. In settings you can switch to Anki's built-in Basic and Cloze types instead.

**Option B: file.** Click **Download .apkg** and open the file with Anki (File → Import). No add-on needed.

### The cards in Anki

CueDeck's note types are made for studying, on desktop, AnkiMobile and AnkiDroid, in light and dark mode:

- **Show hint** (key H): a nudge that doesn't give the answer away.
- **Type your answer** before you flip. The back shows what you wrote and whether it was close. It never grades you.
- **From the video** (key C): the transcript lines around that moment, with the answer's key words highlighted.
- **Watch this moment** (key W): plays that part of the video inside the card, with an "Open video" link as a fallback.
- Steps shown as a numbered timeline, comparisons as tables, tap-to-zoom images, maths and code.
- Hints and the "From the video" section still open when card scripts can't run, for example on AnkiWeb.

On the settings page, **Card design** has a live preview. There you can change the accent colour, text size and alignment, and switch each part on or off. **Apply to my Anki note types** updates the note types already in Anki. If you have edited CueDeck's templates in Anki yourself, CueDeck asks before replacing them and keeps a copy. Each card in the side panel also has **Preview as Anki card**.

## Privacy

Transcripts go only to the AI service you choose. With Chrome built-in AI or No AI, nothing leaves your computer. Keys, cards and settings are stored in Chrome on this computer. If you turn on **Phone & sync**, your decks and study progress also go to a private gist in your own GitHub account. Once a day CueDeck asks GitHub's API for the latest release (see [Updating](#updating)). There is no CueDeck account, no server and no tracking.

## Development

```sh
npm install
npm test                                       # unit tests (Node)
node tests/e2e/run.mjs                         # headless Chrome with the extension loaded
node tests/e2e/run.mjs --youtube --whisper     # also real YouTube videos and in-browser Whisper
npm run package                                # dist/cuedeck-<version>.zip (stops if a file the extension loads is missing)
npm run icons                                  # redraw the icons (the drawing is in scripts/make-icons.mjs)
node scripts/safari.mjs                        # the Safari build (see above)
```

The end-to-end suite starts a local fake OpenAI-style API and a fake AnkiConnect server, so it needs no keys.

The extension is plain JavaScript modules with no build step. Bundled libraries: JSZip and sql.js (for `.apkg`), pdf.js (for PDFs), Temml (for math), plus transformers.js with the ONNX runtime (for Whisper).

## Known limits

- In automated headless Chrome, YouTube hides its caption files, so tests read YouTube's transcript panel instead. That path gives the video's default track only. In a normal Chrome window the caption-file path is used and every track is available.
- These were checked against fakes and the real file format, but not end to end:
  - Chrome built-in AI: the test machine is headless.
  - Sending to a real AnkiConnect inside Anki: the `.apkg` output was validated with Anki's own Python library.
  - Live tab-audio capture: Chrome only allows it after a real click.
- Videos protected by DRM, such as Netflix, can't be captured for audio. Their subtitles still work when the site loads them as files.

## License

MIT. See [LICENSE](LICENSE). Bundled libraries keep their own licences: JSZip (MIT or GPLv3), sql.js (MIT), pdf.js (Apache 2.0), Temml (MIT), transformers.js (Apache 2.0) and ONNX Runtime Web (MIT).
