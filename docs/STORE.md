# Publishing CueDeck: Chrome Web Store and TestFlight

Everything to paste is below. The pictures are in `store/`.

## Chrome Web Store

**Once:** sign in at [the developer dashboard](https://chrome.google.com/webstore/devconsole), accept the agreement and pay the one-time registration fee. The Google account needs 2-Step Verification. A new account can have two published extensions, so CueDeck and Subling fit.

**Make the package:** `npm run package:store` writes `dist/cuedeck-store-<version>.zip`. It differs from the GitHub zip in two ways: no natural lesson voice (its phonemizer contains eSpeak NG, GPL-3.0; lessons use the computer's voice), and no CDN address in transformers.js, which the review could take for remote code. Copies from the store don't show the "new version" line; Chrome updates them.

**Then:** **Add new item** → choose the zip → fill in the tabs → **Submit for review**. CueDeck asks for access to all sites, so expect a longer review.

### Store listing

- **Category:** Education. **Language:** English.
- **Screenshots:** `store/1-…png` to `store/5-…png`. **Small promo tile:** `store/promo-440x280.png`.
- **Homepage:** https://github.com/dynnx/cuedeck. **Support:** https://github.com/dynnx/cuedeck/issues.
- **Description:**

> CueDeck makes flashcards from the video you're watching or a PDF you have open, then helps you learn them.
>
> MAKE CARDS
> • Open a video with captions, click CueDeck and press Make cards. Each card links back to its moment in the video.
> • PDFs work too, scanned pages included.
> • Choose who writes the cards: Google Gemini with a free key, Chrome's built-in AI, your own key for another service, or no AI at all.
> • Videos without captions can be transcribed on your computer.
>
> STUDY THEM
> • Spaced repetition shows each card when you're about to forget it.
> • Learn, Write, Test, Match and Sprint modes to quiz yourself.
> • Teach me: a short animated lesson for a card you don't understand.
> • Set a test date and CueDeck plans each day until then.
>
> TAKE THEM ANYWHERE
> • Send cards to Anki, or export them for Quizlet, Kahoot, Blooket and Gimkit.
> • Optional sync through your own GitHub account.
>
> Free and open source. No account, no ads, no tracking. CueDeck is an independent project, not affiliated with the services named here.

### Privacy tab

- **Single purpose:** Make flashcards from videos, PDFs and web pages, and study them.
- **Remote code:** No, I am not using remote code. (AI and speech models it downloads are data; all code is in the package.)
- **Privacy policy:** https://github.com/dynnx/cuedeck/blob/main/PRIVACY.md
- **Data use:** tick **Website content** (transcripts and page text go to the AI service the user picks) and **Authentication information** (the user's own AI key and GitHub sign-in, kept in the browser and sent only to those services). Then tick the three statements at the bottom; all are true.

| Permission | Justification to paste |
|---|---|
| sidePanel | CueDeck's whole interface is the side panel beside the video. |
| storage | Keeps the user's cards, study progress and settings on their computer. |
| unlimitedStorage | Cards hold pictures and audio clips, which pass the normal storage limit. |
| scripting | Reads the transcript, captions or text of the current page when the user asks for cards from it. |
| activeTab | Works on the tab where the user clicked CueDeck, including capturing a video frame for a card. |
| tabs | Finds the video's tab, its title and address, so cards link back to the right video and moment. |
| contextMenus | Adds "Make flashcards from selection" and "Make flashcards from this video" to the right-click menu. |
| offscreen | Runs speech-to-text in a hidden document for videos without captions. |
| tabCapture | Listens to the tab's sound only when the user starts a transcription of a video without captions. |
| declarativeNetRequestWithHostAccess | Removes the Origin header from CueDeck's own requests to a local Ollama server (port 11434), which refuses them otherwise. No other request is changed. |
| Host permission (all sites) | Lecture videos are on many sites (YouTube, university platforms, course sites). CueDeck has to notice the caption file when the player loads it, before the user opens CueDeck, and connect to the AI service the user chose, which can be their own server. Captions stay in the page until the user asks for cards. |

## iPhone app on TestFlight

TestFlight gives people a link that installs the app; no Xcode and no 7-day limit.

1. **Register the app's id, once:** run `ios/scripts/testflight.sh --check`, then look for `io.github.dynnx.cuedeck` under [Identifiers](https://developer.apple.com/account/resources/identifiers/list). If it isn't there, add it (App IDs → App, explicit) with one capability, **App Groups**, and the group `group.<your team id>.study`, which the app shares with Margin ([MARGIN.md](MARGIN.md)). The same group must be on Margin's id.
2. **Create the app, once:** [App Store Connect](https://appstoreconnect.apple.com/apps) → **+** → **New App**: iOS, name *CueDeck: Flashcards* (a name must be free on the App Store), English, that bundle id, SKU `cuedeck`.
3. **Upload:** `ios/scripts/testflight.sh`. It builds, checks and uploads in one command.
4. **Make the link:** TestFlight → make an internal group first, then **External Testing +** → add the build. Fill in the beta description and review contact, submit, and after Apple approves that first build press **Create Public Link**.

- **Beta description:** CueDeck makes flashcards from PDFs, photos of notes and assignments, and studies the decks you made in Chrome. Spaced repetition, quizzes and short lessons.
- **Review notes:** No account or sign-in is needed. Tap + → choose a PDF or Scan to make cards. "Sign in with GitHub" is optional and only syncs decks through the user's own GitHub account.
