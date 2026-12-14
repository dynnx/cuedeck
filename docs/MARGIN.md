# CueDeck and Margin

Margin records lectures and makes flashcards and quiz questions from them. With both apps on one
iPhone, a recording's cards can be studied in CueDeck, a card can be heard again in the lecture, and
Margin shows which cards are due and which keep slipping.

This file is the contract between the apps (version 1), and this copy is the canonical one; Margin has
a copy in `docs/CUEDECK.md`. CueDeck's side is `ios/Core/Sources/CueDeckCore/MarginLink.swift` (the
rules, with tests), `ios/App/MarginShare.swift` (the shared keychain group) and `takeFromMargin` in `AppModel.swift`.
The two JSON examples below are fixtures of CueDeck's tests (`margin-package.json`, `margin-status.json`).

- A **shared keychain group** carries data both ways, as named items. Each item has one writer. Below, an
  item is called a file and its account name is the path. A keychain group works with any provisioning
  profile; an App Group would first have to be registered with Apple.
- **URLs** only navigate. They never carry cards: any web page can open a URL.
- From CueDeck on, a deck travels to Chrome and other iPhones through the normal sync
  ([SYNC.md](SYNC.md)). An import only ever writes ids that start with `ios-margin-`.
- Margin owns the recording and the original card text. CueDeck owns reviews, its own edits and
  deletions, and the test date.

## 1. Location and rules

```
to-cuedeck/<recording-uuid>.json   written by Margin, deleted by CueDeck once saved
from-cuedeck/status.json           written by CueDeck, read by Margin
```

- Generic passwords with service `StudyLink`, in the access group named by the Info.plist key `SharedGroup` =
  `$(DEVELOPMENT_TEAM).dynnx.study`. The same string is in `keychain-access-groups`, after the app's own group.
- Accessible after the first unlock, this device only. Update an item if it exists, else add it. No locks.
- UUIDs are lowercase. Times are milliseconds since 1970, as JSON numbers. `t` is seconds in the audio.
- Readers ignore unknown fields. `version` rises only for a breaking change.
- If `version` is higher than the reader knows, CueDeck leaves the file in place and Margin ignores the status.

## 2. Package (Margin to CueDeck)

All text is **plain**, never HTML. Each file is a full snapshot, and sending again overwrites it.

```json
{ "format": "margin-deck", "version": 1,
  "recording": "6f1c2a52-8e0b-4b7e-9d1a-3c5f0e7a9b21",
  "title": "Cell Biology, Lecture 4",
  "sent": 1797206400000,
  "cards": [
    { "key": "f-0b9d7c1e-52f4-4a0e-8a53-1f2e3d4c5b6a",
      "front": "What does ATP do?", "back": "Stores energy when a<b & c", "extra": "",
      "context": "ATP is the molecule that stores energy.", "t": 222.5, "wrong": [] },
    { "key": "q-7e1f0a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b",
      "front": "Where is the Krebs cycle?", "back": "In the matrix",
      "extra": "The lecturer places it in the matrix.", "context": "", "t": null,
      "wrong": ["In the nucleus", "In the cytoplasm", "Outside the cell"] }
  ],
  "exam": { "day": "2026-12-18", "said": "The exam is on Friday.", "t": 2530 } }
```

- `key` is `f-` plus `Flashcard.id`, or `q-` plus `QuizQuestion.id`. Both ids are already stored, so **Margin needs no database change**.
- Quiz questions map as prompt to `front`, answer to `back`, explanation to `extra`, and `options` minus the answer to `wrong`.
- Skip a quiz question whose normalized prompt equals a flashcard front.
- `context` is the transcript sentence at `t`, at most 300 characters. CueDeck shows it on the back and uses it for lessons.
- `exam` is optional and only a suggestion.

## 3. Validation in CueDeck

Delete the file if any of these fail:
- It is at most 1 MB, valid JSON with the right `format`.
- `recording` is a UUID equal to the file name.
- At least one card is valid.

Per field:

| Field | Rule |
|---|---|
| cards | first 300; first wins on a duplicate key |
| `key` | matches `^[fq]-` plus a lowercase UUID, else drop the card |
| `front`, `back` | not empty after trimming, else drop the card |
| `front`, `back`, `extra` | cut to 4,000 characters |
| `context` | cut to 600 characters |
| `wrong` | at most 6 entries of 500 characters |
| `t` | finite and 0 to 360,000, else null |
| `title` | `CardEdits.cleanTitle`; "Recording" if empty |
| `exam.day` | a real date: parsing and reformatting returns the same string |

**Plain text to HTML**, for `front`, `back`, `extra` and each `wrong`, in this order:
1. `&` to `&amp;`, `<` to `&lt;`, `>` to `&gt;`.
2. `{{c` to `{ {c`. `Practice.items` treats it as a gap even on basic cards.
3. Newline to `<br>`.

Don't escape quotes, because the card editor shows raw field text. `context` and `title` stay plain.

## 4. The deck in CueDeck

```jsonc
"ios-margin-<recording>": {
  "id": "ios-margin-<recording>", "title": "…", "deck": "CueDeck::…", "origin": "iphone",
  "source": { "title": "…", "url": "", "videoId": "", "channel": "Margin", "kind": "recording" },
  "updated": 1797206400000,
  "cards": [ { "id": "ios-margin-<recording>-<key>", "type": "basic", "front": "html", "back": "html",
               "hint": "", "extra": "html", "context": "plain", "t": 222.5, "tags": [], "wrong": ["html"] } ],
  "margin": { "v": 1, "sent": 1797206400000, "base": { "<key>": 2959181572 }, "exam": { … } } }
```

`base` is `Practice.hash32` over front, back, hint and extra, joined with U+001F, as last written from Margin. It tells CueDeck what the user changed.

It is stored inside the deck entry because:
- The entry survives a reinstall, reaches other devices and passes through old versions.
- In-place edits copy the whole entry.
- Chrome keeps remote-only decks whole.

The recording is always recovered from the deck id, with an optional `mv-` prefix. Chrome drops `source.kind` after "Move to library" unless it is `pdf`, but it keeps ids.

## 5. Merge rules

| Situation | Result |
|---|---|
| No entry | Create the deck |
| Deck unchanged since `sent` (`sent` <= `margin.sent`) | Delete the package, change nothing |
| Card in both, not edited in CueDeck | Take Margin's text |
| Card in both, edited in CueDeck (hash differs from `base`) | Keep CueDeck's text and the old `base` value |
| Card in both, either way | Always refresh `t`, `context`, `wrong` |
| Card has a `base` but is gone from the deck | The user deleted it: don't bring it back |
| Card is new | Add it |
| Card missing from the package, never studied, not edited | Remove it |
| Card missing from the package, but studied or edited | Keep it, after the others |
| Title equals the old `source.title` | Follow Margin's new title; otherwise keep the user's name |
| Tombstone, `sent` <= its `updated` | Delete the package; the deck stays deleted |
| Tombstone, `sent` later | The user sent it again: recreate it |
| A live `mv-ios-margin-…` deck exists | Delete the package. Never recreate, because two decks would share card ids. |

- `updated` = max(now, the entry's `updated` + 1). Reviews are never written or removed by an import.
- If an edited card has no `base`, treat it as edited unless its hash equals the new one.
- Prune `base` to keys in the package or still in the deck.

**When CueDeck may import** (this protects existing data)
- With a token but no successful sync yet, such as after a reinstall: wait. Otherwise a fresh copy would beat the synced one.
- A new deck with no entry: import at once, even offline.
- An existing entry or tombstone, with a token: only right after a successful sync. Otherwise a deck moved in Chrome could come back.
- Delete the package only after `phone-decks.json` was saved.

Deleting a recording in Margin leaves the deck alone.

## 6. Status (CueDeck to Margin)

```json
{ "format": "cuedeck-status", "version": 1, "app": "1.9.0", "written": 1797206500000,
  "decks": { "6f1c2a52-8e0b-4b7e-9d1a-3c5f0e7a9b21": {
      "state": "live", "title": "Cell Biology, Lecture 4", "exam": "2026-12-18",
      "cards": { "f-0b9d7c1e-52f4-4a0e-8a53-1f2e3d4c5b6a": { "state": 2, "due": 1797300000000, "lapses": 3, "weak": true } } } } }
```

- `cards` lists every card in the deck; unseen ones have state 0 and due 0.
- `state` is `live`, or `moved` for an `mv-` deck. If both exist, report `live`. Deleted decks are absent.
- `exam` is the active date, or `""`. With an active date, `due` has `Exam.dueForTest` applied.
- `weak` means `lapses > 0` and either relearning or stability under 21 days, the app's own "Young" limit.
- Margin counts a card as due when state 2 is due before the next 4 am, or states 1 and 3 are due now. This matches `StudyQueue.swift:79-83`.
- Margin rejects files over 2 MB.

## 7. URLs

| URL | Effect |
|---|---|
| `dynnx-margin://recording/<uuid>?t=222` | Opens the recording and plays from that second. Without `t`, it only opens. |
| `dynnx-cuedeck://deck/<recording-uuid>` | Imports what is waiting, then opens that deck. Stays on the list if there is none. |

- Margin's own text links already use `margin://` (`Pieces.swift:169,188`, `TranscriptView.swift:249`), and "margin" is a name other apps could claim. Distinct schemes avoid both problems.
- There is no callback. iOS shows its own "◀ CueDeck" back button. Anything malformed is ignored.
- `canOpenURL` is the version check: only a version with this link registers the scheme, so an older app counts as not installed.

## Details the rules leave open

How CueDeck reads the cases the tables don't settle. None of them asks anything of Margin, except that
a package must stay under the size limit.

- 1 MB is 1,048,576 bytes. The file is `<recording>.json`, with `recording` in lowercase. Only
  `.json` files are looked at; anything else in the group is neither read nor deleted.
- Text is trimmed. A field that isn't text counts as empty. `exam.said` is cut to 600 characters, and
  an `exam` without a real day is left out without failing the file.
- `sent` more than a day ahead counts as now, as every stamp in [SYNC.md](SYNC.md) does; otherwise no
  later package could ever be newer. Without a usable `sent` it is 0: the package can make a new deck
  but not change one.
- An edited card without a `base` gets the new text's hash as its base, so a later deletion is noticed.
- A package that leaves out `exam` takes the offer of a test date away.
- A live `mv-` deck is only trusted to be current after a sync, like any other entry: until then the
  package waits.
- If one of CueDeck's own files is there but can't be read, nothing is imported.
- Before deleting a package CueDeck checks that the file is still the one it read.
- A status over 2,000,000 bytes leaves out the decks that changed longest ago. A card added in Chrome
  has no key, so it isn't listed.

## Building

The group is `$(DEVELOPMENT_TEAM).dynnx.study`, so a build signed by another team gets its own, and both
apps have to be signed by the same team. Without the group the keychain answers `errSecMissingEntitlement`
and the link is off.

The Simulator build in [LESSONS.md](LESSONS.md) (`CODE_SIGNING_ALLOWED=NO`) has no entitlements, so no
group either. Sign only the app to test the link there:

```
xcodebuild -project ios/CueDeck.xcodeproj -scheme CueDeck -destination 'platform=iOS Simulator,name=…' \
  'CODE_SIGNING_ALLOWED=$(SIGN_$(TARGET_NAME):default=NO)' SIGN_CueDeck=YES build
```

Launch with `-CueDeckNoSync YES` to stay off the gist.
