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
      "title": "Photosynthesis, explained",
      "deck": "CueDeck::Photosynthesis, explained",   // the Anki deck name
      "source": { "title": "…", "url": "https://…", "videoId": "…", "channel": "…" },
      "updated": 1765100000000,      // ms, when a browser last changed this deck
      "cards": [                      // only cards that are selected (selected !== false)
        {
          "id": "…", "type": "basic" | "cloze" | "reversed",
          "front": "html", "back": "html", "hint": "html", "extra": "html",
          "context": "plain text", "t": 222.5 | null, "tags": ["…"],
          "visual": { … },           // optional, lib/visuals.js shape
          "diagram": "<figure class=\"cd-fig\">…<svg>…</svg></figure>",   // renderVisual(visual), pre-drawn so apps need no JS
          "image": "data:image/jpeg;base64,…"   // optional, see limits
        }
      ]
    },
    "<deletedSetId>": { "id": "…", "updated": 1765100000000, "deleted": true }   // tombstone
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

- **Browsers** own `decks` and `design`. The iPhone app never changes them.
- **The iPhone app** owns `reviews`. Browsers never change them, but must carry them through
  untouched (read, merge, write back).
- Both sides: read the remote file, merge with local, write only if the merged result differs.

## Merge rules

- `decks`: per id, the entry with the larger `updated` wins; on a tie a tombstone wins. Tombstones
  older than 30 days are dropped. A browser writes a tombstone when a set is deleted from its library.
- A browser's own library is the source for the decks it has; decks only on the remote (made in
  another browser) are kept as they are.
- `reviews`: per key, the larger `updated` wins. Entries whose deck is gone may be dropped.
- `design`: the one with the larger `designUpdated`.
- `updated`: the max of both.

## Limits

- Never sync audio. Images: only data URLs up to 150 000 characters each, and at most 3 000 000
  characters of images in the whole file (newest decks keep theirs first); others travel without.
- Keep the whole file under 8 MB.
