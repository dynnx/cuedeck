# CueDeck 1.4: easier to use

1.3 made the cards teach. 1.4 removes the steps that still need a manual workaround. Each item
below comes from something that went wrong or took effort in December 2026, while fixing the owner's
calculus deck and setting up the phone.

Items are in build order: most help for least work first.

## 1. Rebuild a deck in place (Chrome)

**Problem.** Old decks keep their old, weak cards. Fixing the calculus deck meant writing the
cards by hand and importing a file. That import replaced the set, so the deck lost its transcript
and the cards lost their review progress.

**Build:**
- Library row menu → **Rebuild cards**. It runs generation again on the set's saved transcript,
  using today's prompts, modes, visuals and checks.
- The rebuild shows old and new side by side; nothing changes until the user presses **Keep new**.
- The set's id, key and transcript are kept. A new card takes over an old card's review progress
  when it covers the same idea: same timestamp within 20 s and similar wording.
- The Fix N cards banner links here when more than half the cards break the rules.

**Done when** a 1.2 deck can be rebuilt in one click, still has its transcript, and keeps
progress on cards that carry over.

## 2. Import that merges, not replaces (Chrome)

**Problem.** Library → Import overwrites a set with the same id, which drops fields the file
doesn't contain, such as the transcript and frames.

**Build:**
- Same id: keep the stored fields the file lacks and take the cards from the file.
- Before importing, a toast offers "Replace 75 cards with 49?" with Undo.

**Done when** importing a cards-only file keeps the transcript.

## 3. Sign in to GitHub with a code instead of a token (Chrome + iPhone)

**Problem.** Sync needs a fine-grained personal access token made on github.com, with the right
scope, pasted into two apps. It is the hardest step in setup.

**Build:**
- GitHub's device flow: the app shows an 8-letter code and opens github.com/login/device; the
  user types the code and approves. This needs a GitHub OAuth app (client id only, no secret)
  with the `gist` scope.
- The pasted token stays as an "Advanced" option.
- iPhone: the same flow with ASWebAuthenticationSession, token stored in the Keychain as now.

**Owner step:** create the OAuth app under github.com/settings/developers (2 minutes) and put
its client id in `extension/lib/config.js` and `ios/App/Config.swift`.

**Done when** a new install syncs after typing one code on each device.

## 4. Phone decks show up in Chrome

**Problem.** Decks made on the iPhone (`ios-…`) stay on the phone: Chrome carries them through
the sync file but doesn't list them, so they can't be edited, exported to Anki or turned into
quiz games.

**Build:**
- The Library gets an **On your iPhone** section that lists them, read-only.
- Each phone deck has two actions:
  - **Export**: Anki, quiz games.
  - **Move to library**: the deck becomes a normal Chrome set. Its cards keep their ids and
    review progress, and the `ios-` entry is replaced by a tombstone, so the deck is not listed
    twice.
- The same move removes duplicates like the rewritten calculus deck, which exists on both sides.

**Done when** a PDF deck made on the phone can go to Anki from Chrome without retyping anything.

## 5. Edit cards on the iPhone

**Problem.** The phone can study and make decks but can't fix a typo or delete a bad card.

**Build:**
- Long-press a card in study or in the deck list → Edit or Delete.
- Phone decks: the edit is saved into the deck.
- Chrome decks: the edit is sent as a suggested change in the sync file, under `edits`.
  Chrome applies it on its next sync and shows "1 card edited on your iPhone".

**Done when** an edit made on the phone appears in Chrome within one sync.

## 6. Update notice (Chrome)

**Problem.** The extension is loaded unpacked, so it never updates itself. The folder in
Downloads has to be replaced by hand.

**Build:**
- Once a day the extension checks `api.github.com/repos/dynnx/cuedeck/releases/latest`.
- When a newer version exists, a quiet line appears in the side panel: "CueDeck 1.4.1 is out:
  download". The link opens the release zip, and the line explains how to swap the folder in
  three steps.
- Releases: a GitHub Action zips `extension/` on each version tag.

**Done when** tagging v1.4.1 makes the line appear in an older install.

## 7. Smaller things

- **Study in Chrome:** a "Today" summary at the end: cards done, time spent, next due.
- **Making cards:** on a math video with built-in AI, offer a free Gemini key before generating
  instead of after. Weak models are the root of most bad math cards.
- **Quiz games:** one button copies the Quizlet text and opens quizlet.com/create-set. Kahoot and
  Blooket open their import pages after the file downloads.
- **iPhone:** pull to refresh on the deck list runs a sync. The deck list shows when the last
  sync happened.
- **PDF on iPhone:** show progress per page ("Page 4 of 12") while cards are being made.

## Not now

- **Chrome Web Store:** the owner said no. Item 6 covers updates without it.
- **App Store/TestFlight:** this is an owner decision. TestFlight would make installing on other
  phones easy, but it needs App Store Connect review and a privacy policy.
- **A server of our own:** the gist keeps sync free, with no accounts to run.

## Contracts (shared by the parts that build this)

**`edits`: card changes made on the iPhone to decks that Chrome owns.** This is a new top-level
key in the sync file:

```jsonc
"edits": {
  "<deckId>/<cardId>": { "deck": "<deckId>", "card": "<cardId>", "updated": 1796…,
                          "front": "…", "back": "…", "hint": "…", "extra": "…",  // only fields changed
                          "deleted": true }                                    // or a delete
}
```

- The phone writes an entry for every edit or delete of a card in a deck that is not `ios-`.
  Per key, the newer `updated` wins. It keeps unsent edits locally until a write to the file
  succeeds, and shows its own pending and file edits over the browser deck straight away.
- A browser applies each entry whose deck is in its library and whose `updated` is newer than the
  set's `updatedAt`. When the entry is older than the set, the browser's version wins. Either
  way, the browser then drops the key from `edits` when it writes. Entries for decks it doesn't
  have are left alone; entries older than 30 days are dropped.
- Phone-made `ios-` decks are edited in place, as a new deck entry with a newer `updated`.
- When an older app doesn't know `edits`, it keeps unknown top-level keys or ignores them.
  Check that both mergers keep unknown keys.

**Tombstones for `ios-` decks.** Moving a phone deck to the library is the one case where a
browser writes a tombstone (`{ id, updated, deleted: true }`) for an `ios-` id. It is written at
the same moment as the new library set. The phone already lets a newer tombstone win, and it
must then remove the deck from its own `phone-decks.json` too.

**Moved cards keep their progress.** A moved phone deck becomes a set with a new id `mv-<old
id>`. Its cards keep their ids (`ios-…-n`), so the reviews keyed by `cardId|ord` still match.

**Side panel hooks.**
- `app.rebuild(setId)` lives in `sidepanel/app.js` and opens the rebuild flow. The Fix banner
  calls it with `app.rebuild?.(set.id)`.
- `sidepanel/update-notice.js` exports `updateNotice(app) → Element | null`, and `app.js`
  mounts it at the top of the side panel.

**GitHub sign-in.**
- The client id is `GITHUB_CLIENT_ID` in `extension/lib/config.js` and in
  `ios/App/Config.swift`. While it is empty (`''`), the sign-in button is hidden and only the
  token field shows.
- Device flow:
  1. POST `https://github.com/login/device/code` with `client_id` and `scope=gist`, sending
     `Accept: application/json`.
  2. Poll `https://github.com/login/oauth/access_token` with
     `grant_type=urn:ietf:params:oauth:grant-type:device_code`.
- The resulting token is saved where the pasted token goes today, so sync doesn't change.

## Build order and size

| # | Item | Size | Needs owner |
|---|------|------|-------------|
| 1 | Rebuild in place | M | no |
| 2 | Merging import | S | no |
| 4 | Phone decks in Chrome | M | no |
| 6 | Update notice + release Action | S | no |
| 3 | GitHub code sign-in | M | OAuth app client id |
| 5 | Edit on iPhone | M | no |
| 7 | Smaller things | S each | no |
