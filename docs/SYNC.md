# CueDeck sync (browser ⇄ iPhone app)

CueDeck has no server. Decks made in the browser extension and study progress from the iPhone app
travel through one file, `cuedeck-sync.json`, in a **secret GitHub Gist** in the user's own account.
The token is a GitHub fine-grained token with **Account permissions → Gists: Read and write**
(a classic token with the `gist` scope also works). The same token as Subling's sync works.

## Which gist

1. The newest gist that already has `cuedeck-sync.json`.
2. Otherwise the newest gist that has `subling-sync.json` (Subling's sync gist): CueDeck adds its
   own file there, so one gist holds both apps' data. Subling only ever writes its own file.
3. Otherwise a new **secret** gist, description `CueDeck sync`.

Every write is `PATCH /gists/{id}` with `{ "files": { "cuedeck-sync.json": { "content": … } } }`
and nothing else: never touch, rename or delete other files in the gist. A file over 1 MB comes
back `truncated`; read it from `raw_url` (no token needed for that request; send none).

## The file (version 1)

```jsonc
{
  "format": "cuedeck-sync",
  "version": 1,
  "updated": 1765100000000,          // ms, last write by anyone
  "design": { … },                   // settings.design of the browser that wrote decks last (card look)
  "designUpdated": 1765100000000,
  "decks": {
    "<setId>": {
      "id": "<setId>",               // the library set's id
      "title": "Photosynthesis, explained",   // the deck's shown name (see Deck names)
      "deck": "CueDeck::Photosynthesis, explained",   // the Anki deck name
      "source": { "title": "…", "url": "https://…", "videoId": "…", "channel": "…" },
      "updated": 1765100000000,      // ms, when a browser last changed this deck
      "imagesDropped": true,         // optional: the file was over 8 MB, so this deck's pictures were left out (see Limits)
      "cards": [                      // only cards that are selected (selected !== false)
        {
          "id": "…", "type": "basic" | "cloze" | "reversed",
          "front": "html", "back": "html", "hint": "html", "extra": "html",
          "context": "plain text", "t": 222.5 | null, "tags": ["…"],
          "visual": { … },           // optional, lib/visuals.js shape
          "diagram": "<figure class=\"cd-fig\">…<svg>…</svg></figure>",   // renderVisual(visual), pre-drawn so apps need no JS
          "image": "data:image/jpeg;base64,…",  // optional, see limits
          "imageSide": "front"                  // optional: the question needs the picture ("the diagram"); shown with it
          "wrong": ["…"]                        // optional: a multiple-choice question's other choices (iPhone assignments; kept by Move to library)
        }
      ]
    },
    "<deletedSetId>": { "id": "…", "updated": 1765100000000, "deleted": true }   // tombstone
  },
  "edits": {                         // card changes made on the iPhone to browser decks (see below)
    "<deckId>/<cardId>": { "deck": "<deckId>", "card": "<cardId>", "updated": 1765100000000,
                           "front": "html", "back": "html", "hint": "html", "extra": "html",   // only the fields changed
                           "deleted": true },                                                 // or a delete
    "<deckId>/#title":   { "title": "New name", "updated": 1765100000000 }                    // a rename (see Deck names)
  },
  "reviews": {
    "<cardId>|<ord>": {
      "state": 0,                    // 0 new, 1 learning, 2 review, 3 relearning
      "step": 0,                     // learning step index
      "due": 1765100000000,          // ms
      "s": 0, "d": 0,                // FSRS stability (days) and difficulty (1–10)
      "reps": 0, "lapses": 0,
      "last": 1765100000000,         // ms of the last review, 0 if never
      "updated": 1765100000000       // ms, when this entry last changed
    }
  }
}
```

A browser's settings live under `settings.sync = { token, auto }`; its sync status (gist id,
last sync, last error, deletion tombstones) in `chrome.storage.local.syncState`.

`ord`: basic `0`; both ways `0` (forward) and `1` (reverse); cloze `n − 1` for deletion `{{cn::…}}`.

## Who writes what

- **Browsers** own `decks` and `design`. The iPhone app never changes a browser's deck entry; it
  suggests card changes under `edits` instead, and the browser that has the deck applies them.
- **Study progress** (`reviews`) is written by the iPhone app and by a browser's study page
  (`extension/study/`, same FSRS scheduler and the same review shape, `extension/lib/fsrs.js` is a
  port of `Scheduler.swift`). Every side merges per key and keeps the newer `updated`; a browser
  without study progress carries the remote `reviews` through untouched.
- Both sides: read the remote file, merge with local, write only if the merged result differs.

## Merge rules

- `decks`: per id, the entry with the larger `updated` wins; on a tie a tombstone wins. Tombstones
  older than 30 days are dropped. A browser writes a tombstone when a set is deleted from its library. When a set's last card is
  deleted (the set stays in its library, empty) and the file has an older deck for it, the deck is
  written with `cards: []`; a set that never had cards is not sent. The iPhone app shows such a deck
  in its list, empty (after the decks with cards), with nothing to study or export.
- A browser's own library is the source for the decks it has; decks only on the remote (made in
  another browser) are kept as they are.
- `reviews`: per key, the larger `updated` wins. Entries whose deck is gone may be dropped. An
  answer, and an undo, is stamped `updated` = now, but at least 1 ms after the entry it replaces, so
  it still wins after the clock was set back (`Scheduler.answer`, `undoLast`; `Review.undone` on the
  iPhone).
- **A clock far ahead:** when comparing `updated` in `decks` (tombstones included), `reviews` and
  `edits`, and `designUpdated`, a value more than 1 day after the merging device's clock counts as
  that device's now (`seenAt` in `extension/lib/sync.js`, `Stamp` in `Sync.swift`), and the winning
  entry is written with `updated` (`designUpdated`) = now. Otherwise an entry stamped by a wrong
  clock would beat every real change until that date; this way the next real change wins. If the
  other side holds the same entry (apart from the stamp) with a stamp that isn't ahead, that side is
  kept, so a library or phone that still has the future copy doesn't rewrite the file on every
  sync. Up to a day ahead is taken as it is. The file's own `updated` is written as the max of now
  and both sides' values taken the same way. A browser comparing an edit with a set saved while its
  clock was far ahead uses the file's deck `updated` for the set instead (that deck was written as
  now), else now.
- `design`: the one with the larger `designUpdated`.
- `exams`: test dates, `{ "<deckId>": { "day": "YYYY-MM-DD", "updated": ms } }`, written by a
  browser's study page and the iPhone app. Per deck the larger `updated` wins; removing a date writes
  `day: ""` (kept, so the removal reaches the other side). What a date changes is in
  `extension/lib/exam.js` (`Exam.swift` on the iPhone): more new cards a day so all are seen two days
  before the test, no review scheduled after the day before it, and a readiness figure.
- `practice`: practice records, `{ "<deckId>": { "learn": { "<cardId>|<ord>": 1|2 }, "starred": [...],
  "best": { "match": ms|null, "sprint": points|null }, "updated": ms } }`, written by a browser's
  study page and the iPhone app. Per deck the larger `updated` wins, and `best` is the best of both
  (lowest Match time, highest Sprint score). Practice on all decks at once (`all`) is not synced.
- `edits`: per key, the newer `updated` wins (the phone's side). A browser drops the keys it has
  applied or overruled (below) and entries older than 30 days; it leaves every other key alone.
- `updated`: the max of both.
- **Unknown top-level keys** are kept as they are by both sides, so an older app never deletes what a
  newer one added (`edits` reached 1.3 browsers this way).

## Card edits from the iPhone (`edits`)

The phone can fix or delete a card in a deck that a browser owns. It doesn't touch the deck entry:
it writes one entry per card under `edits`, keyed `"<deckId>/<cardId>"`, with only the fields that
changed (`front`, `back`, `hint`, `extra`) or `"deleted": true`, and `updated` (ms). Per key the
newer `updated` wins. The phone keeps unsent edits until a write succeeds and shows its pending and
file edits over the browser deck straight away. Phone-made `ios-` decks are edited in place instead
(a new deck entry with a newer `updated`).

**Renaming a browser deck on the iPhone** uses the same entries and rules: key
`"<deckId>/#title"`, value `{ "title": "New name", "updated": <ms> }` with no deck or card fields.
An empty `title` means "back to the source's title". The phone writes the name trimmed, as plain
text (anything that looks like a tag and any control characters taken out, spaces collapsed), with
no `::` (Anki's deck separator becomes a space) and at most 200 characters (UTF-16 units, no
character split). `updated` is now, but at least 1 ms after the deck's `updated` and after the
rename it replaces (each taken as in "A clock far ahead"), so a rename still counts when another
device's clock is a little ahead. Until a browser applies it, the phone shows the new name (an
empty one as `source.title`) wherever the deck's name appears: the deck list, the deck screen,
study and the export file names. A rename from the file is cleaned the same way before it is
shown. Once the browser's deck entry is newer than the rename, its `title` is shown again.

A browser, on each sync (`applyEdits` in `extension/lib/sync.js`), before it builds its decks:

- An entry whose deck is in its library and whose `updated` is newer than the set's `updatedAt`
  (both taken as in "A clock far ahead" above) is applied: the fields are set on the card, or the card is removed. The set is saved with
  `updatedAt` = the time of the sync, so its deck entry goes out with the edit in the same write.
- An entry older than the set loses: the browser's version wins.
- Either way the key is dropped from `edits` in the file it writes. A card that is already gone is
  dropped silently.
- Entries for decks it doesn't have (another browser's) stay. Entries older than 30 days are dropped.
- When any card changed, the side panel shows "N cards edited on your iPhone"
  (`syncState.lastEdited = { n, at, sets }`).
- **A rename** is the key `"<deckId>/#title"` with `{ "title": "New name", "updated": <ms> }` and no
  card fields. Same rule: newer than the set, it is applied by setting the set's `name` (cleaned as
  in Deck names; an empty title clears it), counted as an applied edit (`lastEdited.renamed` says
  how many were renames; the panel shows "1 deck renamed on your iPhone"), and the key is dropped
  either way. Card ids never start with `#` (`uid()` is letters and digits; an imported backup's
  `#…` card ids get new ones), so a browser from before renames looks for a card `#title`, doesn't
  find it and drops the key, as for a card that is already gone. The phone stamps a rename's
  `updated` at least 1 ms after the deck's `updated`.

## Deck names

- A set may have its own `name`. Everywhere a deck is shown (Library, Cards view, study page, the
  iPhone) its name is `name || source.title || "Untitled"`. Clearing the name (empty) goes back to
  the source's title; a name equal to the source's title is not stored.
- A name is plain text, cleaned the same way on both sides (`cleanName` in
  `extension/lib/deck-name.js`): tags and control characters taken out, `::` turned into a space
  (Anki reads it as a sub-deck), whitespace collapsed, trimmed, at most 200 UTF-16 units without
  splitting a surrogate pair.
- A browser deck's `title` in the file is its shown name; `source.title` stays the video's (PDF's)
  title. A rename in Chrome saves the set with a new `updatedAt`, so it reaches the phone as a
  normal deck update. The phone renames a browser deck with an `edits` entry (`"<deckId>/#title"`,
  above) and its own `ios-` decks in place (a new deck entry with a newer `updated`).
- **Move to library** keeps a phone deck's `title` as the set's `name` when it differs from its
  `source.title` (`deckToSet` in `extension/lib/phone-decks.js`).
- **Anki deck name.** A set without a `deckName` of its own uses the template
  (`settings.anki.deck`, `CueDeck::{title}`), and `{title}` is the shown name, so the default Anki
  deck follows a rename, as does the `deck` written to the file. When some of the set's cards were
  already sent to Anki (`exported`) and the rename would change that deck name, the current one is
  first stored as the set's `deckName`, so the cards already in Anki and the ones sent later stay in
  one deck. A rename applied from the phone follows the same rule.

## Decks made on the iPhone

The iPhone app can make decks from a PDF (or scanned pages) and adds them to `decks` itself. This is
the one exception to "browsers own `decks`": the phone owns these entries, and only these.

- Ids start with `ios-` (`ios-<uuid>`); card ids are `<deckId>-<n>`.
- Same shape as a browser's deck entry, plus `origin: "iphone"`:
  ```jsonc
  "ios-2e2b…": {
    "id": "ios-2e2b…", "title": "Calculus I Lecture Notes", "deck": "CueDeck::Calculus I Lecture Notes",
    "origin": "iphone",
    "source": { "title": "Calculus I Lecture Notes", "url": "", "videoId": "", "channel": "", "kind": "pdf" },
    "updated": 1796699624897,
    "cards": [ { "id": "ios-2e2b…-1", "type": "basic" | "cloze", "front": "html", "back": "html",
                 "hint": "html", "extra": "html", "context": "", "t": null, "tags": [], "page": 12 } ]
  }
  ```
  `page` is the PDF page the card comes from (1-based). Apps show it as plain text
  ("From Calculus I Lecture Notes, p. 12") where a video deck has its link; this applies to any deck
  whose `source.kind` is `"pdf"`, browser-made ones included.
- **Decks from Margin** ([MARGIN.md](MARGIN.md)) are phone decks with the id `ios-margin-<recording>`, card
  ids `<deckId>-f-<uuid>` or `<deckId>-q-<uuid>`, `source.channel` "Margin", `source.kind` "recording",
  and one more key, `margin` (`{ v, sent, base, exam }`), which the iPhone needs to merge the next
  version of the recording's cards. Every app carries `margin` along as it is. After **Move to
  library** (`mv-ios-margin-…`) it is gone, and the phone doesn't import into that deck again.
- The phone keeps its decks in its own storage too, so they work with no token. On sync it merges
  them with the `ios-` entries in the file (other iPhones' decks come in), per id the newer
  `updated` wins and on a tie the tombstone wins, then writes the file. Browser entries are left
  exactly as they are. Without a CueDeck file, the phone starts one (in Subling's gist if there is
  one, else in a new secret gist) only when it has a deck to put there.
- Renaming a phone deck on the phone changes its entry in place: `title` and `deck`
  (`CueDeck::<title>`) change and `updated` is now, at least 1 ms after the entry's own. The name is
  cleaned as for a browser deck's rename (above); an empty one goes back to `source.title`, which
  itself stays as it was.
- Deleting a phone deck on the phone writes `{ "id", "updated", "deleted": true }`; tombstones
  older than 30 days are dropped, as for browser decks. Browser decks can't be deleted on the phone.
- Browsers carry `ios-` decks through untouched: `mergeDocs` keeps decks that exist only on the
  remote. After each sync a browser keeps the live `ios-` decks in
  `chrome.storage.local.syncPhoneDecks`, and its Library lists them read-only under
  **On your iPhone**, with Export (Anki, quiz games).
- **Move to library** is the one case where a browser writes a tombstone for an `ios-` id. The deck
  becomes a library set with id `mv-<old id>` (key `moved:<old id>`, no transcript); its cards keep
  their ids (`ios-…-n`), so reviews keyed `cardId|ord` still match. The tombstone
  `{ id: "ios-…", updated, deleted: true }` is stored before the new set, so the next sync writes
  both in the same file. A newer tombstone wins over the phone's entry, and the phone then removes
  the deck from its own `phone-decks.json` too. Otherwise a browser never writes a tombstone for an
  id that isn't in its library.

## Trust

Anyone with the token can write the file, so every app treats what it reads as untrusted.
Card HTML (`front`, `back`, `hint`, `extra`, in decks and in `edits`) is cut down to simple
formatting before it is shown, stored or exported: the tags `sanitizeHtml` in
`extension/lib/util.js` allows (the iPhone's `CardHTML.sanitize` is the same), no attributes but
an http(s) `href` and a `data:image/…;base64` or `cuedeck-…` `src`, and any other `<` or `>` as
text (`&lt;`, `&gt;`). Inside LaTeX (`\( \)`, `\[ \]`, `$$ $$`, `$ $`) a `<` is always text, so
`\(a<b\)` stays as written.
`image` must be a data URL. Chrome never shows a deck's `diagram` markup (it draws `visual`
itself); the iPhone keeps only the SVG elements and attributes `visuals.js` draws. The iPhone's
card page loads nothing from the network and navigates nowhere but the card itself; a tap opens only an
http(s) link, or the link the page makes to a card's moment in Margin ([MARGIN.md](MARGIN.md)).

## Limits

- Never sync audio. Images: only data URLs up to 150 000 characters each, and at most 3 000 000
  characters of images in the whole file (newest decks keep theirs first); others travel without.
- Keep the whole file under 8 MB (UTF-8 bytes). When the merged file is bigger, the browser writing
  it leaves out the pictures of whole decks, oldest `updated` first (on a tie the smaller id first,
  compared as plain strings), until it fits, and marks each such deck `"imagesDropped": true`. Any
  deck counts, another browser's or the iPhone's too, so every device that has the same file drops
  the same pictures (`fitDoc` in `extension/lib/sync.js`).
- A deck marked `imagesDropped` keeps its file copy, without pictures, while it hasn't changed: when
  a device's own copy has the same `updated` (or only the device's own is more than a day ahead)
  and the same content apart from pictures, the file's copy is kept and nothing is written. The
  device keeps its pictures (the iPhone shows its own decks with them). A change to the deck (newer
  `updated`) sends it whole again. Otherwise two devices would put pictures back and take them out
  in turn on every sync. A browser also doesn't write when the file it would write, after leaving
  pictures out, is the file that is already there.
