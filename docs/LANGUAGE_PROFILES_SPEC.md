# CueDeck build spec: language profiles

Status: ready to build. Scope: the `extension/` Chrome MV3 side panel plus the settings page. Paths are relative to the repository root and line numbers are as of 2026-12-07. Treat line numbers as approximate and re-read each file before editing it.

## 0. Summary

The owner wants three things:
- the chosen language sticks;
- a language menu switches between per-language profiles;
- each profile shows Migaku-like stats.

Migaku has no stat called "mastery %". It shows a **known-words count** for each language (next to the flag in its toolbar and in its language list) and a **comprehension %** for each page or video (https://migaku.com/blog/youtube/the-toolbar-on-text-sites-migaku-browser-extension, https://migaku.com/faq/goals; Migaku changelog lines 2463-2466 and 2807).

CueDeck will ship three numbers:
1. **Known words.** A plain count per profile.
2. **Mastery %.** The share of the language's 2,000 most frequent words that are Known (frequency-band coverage), with a 1k/2k/5k breakdown on the dashboard.
3. **Comprehension %.** Per video, shown on the Create screen before any cards are made, with "N new words" and a "Make cards from the new words" button.

Profiles are optional. **General** is the default profile, behaves exactly like today's CueDeck, and shows no word stats.

---

## 1. Concepts

### 1.1 Profile
```js
// chrome.storage.local key "profiles" (its own key, NOT inside "settings")
{
  v: 1,
  active: 'es',                 // profile id; 'general' = General
  list: {
    general: { id:'general', kind:'general', createdAt },
    es: {
      id:'es', kind:'language',
      lang:'es',                // learning language, normLang() code from lib/languages.js
      native:'en',              // "Explain in" / card language, a code
      level:'',                 // optional free label: '', 'A1'…'C2', 'N5'…'N1', 'HSK1'…; display only
      captionPref:'es',         // preferred caption languageCode; default = lang
      deckRoot:'CueDeck::Spanish', // used by the deck template {lang} and the Anki sync query
      anki:{ extraQuery:'', wordField:'', syncedAt:0, autoSync:true },
      knownIvl:21,              // days; interval threshold for Known
      createdAt, lastUsed
    }
  }
}
```
- The profile id is the language code, so there is one profile per language. Adding a language that already has a profile just switches to it.
- The `general` profile always exists and cannot be deleted.
- **Persistence.** `active` is always written explicitly (no diff-against-defaults). This avoids Subling's bug where values equal to the default were never stored (Subling `shared/settings.js:143-147`). Every write also stamps `lastUsed`.
- **Resolve settings at call time; never write profile values into `settings.gen`.**
  ```js
  effectiveGen(settings, profile) = profile.kind==='language'
    ? { ...settings.gen, mode:'language', language: nameOf(profile.native) }
    : settings.gen
  ```
  - The mode buttons still work inside a language profile: choosing Standard is allowed for that session.
  - The mode the user last chose inside a language profile is stored as `profile.mode` (default `'language'`).

### 1.2 General
- Today's behaviour, unchanged: global `gen.mode` and `gen.language` ('auto' = same as video).
- No word colouring, no comprehension row, no stats.
- The Profile view shows "Pick a language to track words" with an "Add language" button.

### 1.3 Switcher UX (side panel and settings page)

**Trigger, in the side panel header** (`sidepanel/app.js` `header()`, about :708-714):
- Sits right of the "CueDeck" title.
- Shows a code chip (`ES`, `JA`, `ZH-HANT`; `—` for General) plus the known-word count in tabular figures, e.g. `[ES] 1,284`.
- No flags. Flags stand for countries, not languages, and they read as decoration.

**The menu** is a popover with the shared translucent "floating layer" material:
```
Spanish            ES   1,284 known · 38%
Japanese           JA     212 known ·  6%
General            —    Any subject
───────────────────────────────
Add language…
Manage languages
```
- Each row: the language's English name, then its native name in `text3` (e.g. "Japanese 日本語"), then the code chip on the right. The second line or right column shows "N known · M%", where M is mastery.
- The active row has a check mark.
- Rows are sorted by `lastUsed`, newest first. General always sits last above the divider.
- Keyboard: arrow keys move, Enter picks, Escape closes. Use `role="menu"` with `menuitemradio` items.
- **Add language** opens a sheet with three fields:
  - Learning, a searchable select over `LANGS`;
  - Explain in, default `navigator.language` mapped through `normLang`, or 'en' if that equals the learning language;
  - Level, optional.

  Buttons: "Add" and "Cancel".
- **Manage languages** opens the settings page at `#languages`.

**Choosing a profile:**
1. set `profiles.active`;
2. `app.profile = …`;
3. re-render;
4. if a video is open, run `app.loadTranscript()`, which now applies `captionPref` (see 6.1).

The settings page has the same trigger, top right of the page header, plus a full **Languages** page (see 4.6).

**Copy rules:** sentence case, no exclamation marks, numbers in `tabular-nums`. Use plain words: "Known", "Learning", "New", "Ignored", "Mastery", "Comprehension".

---

## 2. Data model

### 2.1 Word statuses (Subling's codes, `content/core.js:90-93`)
| Code | Name | Stored? | Transcript look |
|---|---|---|---|
| 0 | New | no: a missing key means New | 2px underline, `--st-new` #0a84ff (light) / #409cff (dark), offset 3px |
| 1 | Learning | yes | 2px underline, `--st-learning` #ff9f0a |
| 2 | Known | yes | none (plain text) |
| 3 | Ignored | yes | `text3` colour, no underline |

- These follow Subling's underline style (`content/styles.js:159`) with Apple system blue and orange.
- **No Tracking status.** It is out of scope (see 9).
- Click cycle: New → Learning → Known → Ignored → New. Shift-click or right-click cycles backward.
- Keys 1-4 set the status directly on a focused word, as in Subling (`content/card.js:500`).
- **Precedence, applied to automatic sources** (card made, Anki sync, import "only upgrade"): `rank = {0:0, 1:1, 2:2, 3:3}`.
  - An automatic source may only raise a status: `new = max(old, incoming)`.
  - It never changes Ignored.
  - It never demotes Known. This matches Migaku: "Once a word is set to known migaku will never move it 'down'".
  - Manual clicks and an explicit "Replace" import may set any status.

### 2.2 Storage: IndexedDB, not chrome.storage

Subling keeps a whole-language object under `w:<lang>`, so every write is O(n) (`bg/background.js:18-31`). CueDeck already uses IndexedDB (`lib/db.js`) and has `unlimitedStorage` (`manifest.json:31`).

Bump the `cuedeck` database to **version 2**. Add an `onupgradeneeded` branch for `oldVersion < 2` that creates these stores and leaves `sets` alone:

```js
// store "words": keyPath ['lang','k']
{ lang:'es', k:'casa', s:2, src:'anki'|'card'|'manual'|'import'|'freq', at:1765000000000, first:1764000000000, n:3 /* times seen in sets */ }
// indexes: 'lang' (lang), 'lang_s' ([lang, s])

// store "activity": keyPath ['lang','day']   day = local 'YYYY-MM-DD'
{ lang:'es', day:'2026-12-07', cards:12, learned:4 /* →Known */, added:15 /* →Learning */, marked:6 /* manual changes */ }

// store "sets": add index 'lang' (on set.lang) in the same upgrade
```

**Size estimate:**
- One word record is about 80-120 bytes, plus about 60 bytes of index entries, so roughly 180 B per word.
- 30k words in one language is about 5.4 MB. Five languages of 30k each is about 27 MB. That is fine with `unlimitedStorage`.
- Activity is about 60 B per day per language, so about 22 KB per year.

**Live sync across panel, settings page and tabs:**
- After each write transaction, `lib/words.js` posts on a `BroadcastChannel('cuedeck-words')` the message `{lang, keys}`.
- Each surface keeps an in-memory `Map<k,s>` for the active language, loaded once with `getAll` on the `lang` index (30k rows in under 100 ms) and updated from the channel.
- This replaces Subling's `storage.onChanged` approach (`core.js:140-147`).
- IndexedDB transactions already serialise writes, so the service-worker write queue is not needed.

**Backup:**
- "Export" writes `cuedeck-words-<lang>.csv` with the header `word,status` and status names Learning, Known or Ignored. This is the same format as Subling, so the two apps can exchange files.
- The existing Library backup JSON (settings page, Library & backup) gains `profiles`, `words` and `activity` arrays.

### 2.3 Normalisation and tokenisation (port from Subling)

`lib/tokenize.js` is a port of Subling `content/tokenize.js` plus `normWord` (`shared/settings.js:166-175`).

**Segmenter:**
- `new Intl.Segmenter(locale, {granularity:'word'})`, cached per language.
- Locale map (`tokenize.js:9-16`): zh-CN → zh-Hans; zh-TW and yue → zh-Hant; fil → tl.
- Chrome's ICU segmenter is dictionary-based for ja, zh, th, lo, km and my, so CJK needs no extra code.

**A word token** is `seg.isWordLike` AND matches `/[\p{L}\p{M}]/u`.

**Regex fallback** when `Intl.Segmenter` is missing (tests on old Node only):
```
/([\p{L}\p{M}][\p{L}\p{M}\p{N}'’\-]*)|([^\p{L}\p{M}]+)/gu
```

**Post-processing, spaced scripts only:**
- split fr/it/ca elisions (`l'homme` → `l'` + `homme`);
- rejoin hyphenated words (`e-mail`).

**Normalised key:**
```js
k = w.normalize('NFC').replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu,'').toLocaleLowerCase(lang)
```
Extra rules:
- Drop keys longer than 40 characters.
- de: no special casing; nouns are lower-cased like everything else.
- ja: keep kana and kanji forms as separate keys. Migaku does the same.

**No lemmatisation in v1.** `casa` and `casas` are separate words. Label counts "words (approx.)" in the formula footnote.

**Proper-noun filter** (`isProperNoun`), for cased scripts only (Latin, Cyrillic, Greek, Armenian, Georgian):
- a token is a proper noun when it starts upper-case, is not the first word of a sentence, and its lower-case form never appears lower-case in the same transcript;
- caseless scripts never get this flag;
- proper nouns are excluded from comprehension and "new words", but can still be marked.

**Token shape:** `{t, w, k, i, pn}` (text, isWord, key, offset, properNoun).

### 2.4 Link from cards to words

1. **Schema.** In `lib/prompts.js` `CARDS_SCHEMA` (about :145-168), add optional `word` (as written in the transcript) and `lemma` (base form) fields. `MODES.language` (about :43-52) asks for both and tells the model to fill them.
2. **normalizeCard** (`lib/generate.js` about :172) keeps `word` and `lemma`. If they are missing on a language-mode card, fall back to the first `<b>…</b>` in `front` (strip tags), then to the plain-text front before the first `<br>`.
3. **On save** of a language-mode card in a language profile: `card.wordKey = normWord(card.word || fallback, lang)`, and `words.raise(lang, [wordKey], 1, 'card')` marks it Learning.
   - If `lemma` differs from `word`, raise the lemma key too.
   - Add +1 to `activity.cards`.
4. **Anki link.** `cards-view.js` `sendToAnki` (about :125-126) stores the `noteIds` returned by `addCards` (`anki-connect.js:144-166`) as `card.noteId`.
   - Every note sent from a language profile gets the tag `cuedeck::lang::<code>`, added in `app.baseTags()` (about :481).
5. **Set stamp.**
   - `newSet` (app.js about :166) and `generate` (about :527) write `set.lang = profile.lang | null` and `set.mode`.
   - `listSets` (db.js :41) returns `lang`.
   - On the first run after the upgrade, backfill old sets from `set.transcript.lang`; leave the rest null.

---

## 3. Known-word sources

### 3.1 Cards made
Covered in 2.4 (3): a word on a language-mode card becomes Learning through `raise`, so an existing Known word is never lowered.

### 3.2 Anki sync (AnkiConnect, extension pages only)
AnkiConnect is never called from a content script (comment at `lib/anki-connect.js:1-3`). The new module is `lib/anki-sync.js`:

```js
export async function syncProfile(anki /* client */, profile, words) -> { scanned, known, learning, unchanged, at }
```

**Query:**
```
(tag:cuedeck::lang::es OR deck:"CueDeck::Spanish*") -is:suspended
```
plus ` OR (<profile.anki.extraQuery>)` when the user has set one, for an existing deck of their own.

**Steps:**
1. `findCards(query)` returns card IDs.
2. Call `cardsInfo` in batches of 500. Each result gives `note`, `interval`, `queue`, `type` and `fields`.
   - `getIntervals` is not needed because `cardsInfo` already returns `interval`.
3. **Group by note.** A note's interval is the **minimum** interval over its non-suspended cards, so a reversed note is Known only when both directions have matured. This fixes Subling's "one mature card makes the note Known" (`bg/anki.js:279-299`).
4. **Word per note:**
   - CueDeck notes: look up the `noteId` in sets and use `card.wordKey`; otherwise parse `<b>` in the Front field.
   - Other notes: use `fields[profile.anki.wordField].value`. Strip HTML and `[sound:…]`, then `normWord`.
   - If `wordField` is missing on a note type, **skip the note and count it**. Do not fall back to the first field silently; that is Subling's bug at `anki.js:289`.
5. **Status by note:**
   - every card is new (`queue 0`): no change, because unstudied is not Learning (fixes Subling bug 4);
   - `interval >= profile.knownIvl` (default 21, Anki's "mature"): Known;
   - otherwise (learning or relearning queue 1/3, or young review): Learning.
6. Apply with `raise` (upgrade only). Words newly raised to Known add to today's `activity.learned`.
7. Save `profile.anki.syncedAt`. Show "Synced 4 min ago" with a "Sync now" button.

**When it runs:**
- when the panel opens on a language profile, at most once per 30 minutes;
- after "Send to Anki";
- on "Sync now".

If Anki is closed, show the cached numbers and "Anki not open · last synced …". Never show an error toast for background syncs.

**Young vs mature:** the dashboard shows "Known 1,284 (mature in Anki 1,050)". Words made Known by hand are not mature cards. Skip a separate Young row; it adds noise.

**The .apkg route** cannot read back, so .apkg users get local statuses only. Show "Connect Anki to count reviewed words" on the dashboard.

### 3.3 Manual marking
In the transcript viewer (see 5), a click cycles the status. The Profile view's word list has a status select per row and bulk actions for the filtered rows ("Mark as known", "Reset to new", with confirmation).

### 3.4 Import

**Paste or file** (.txt, .csv, .tsv; first column; header `word` skipped), as in Subling `options.js:311-316`:
- choose a status (Known, Learning or Ignored);
- choose a mode: "Only upgrade" (default) or "Replace".

**Subling import:**
- **CSV:** the `subling-words-<lang>.csv` export uses the same `word,status` columns, with status names Learning, Known or Ignored (`options.js:274, 330-336`). When the status column holds those names, use them per row and ignore the chosen status.
- **Backup JSON:** `{app:'subling', local:{'w:es':{word:1|2|3}, …}}` (`options.js:389-395`). Read every `w:<lang>` key and offer a checklist "Spanish 3,210 words · Japanese 840 words". Checked languages are imported with "Only upgrade", creating profiles as needed.
- Codes 1/2/3 map one-to-one to CueDeck codes. Words are re-normalised with CueDeck's `normWord`.

**"I know the most common N words":** marks frequency ranks 1..N Known with `src:'freq'`. N is one of 500, 1,000, 2,000 or 5,000 (Jiten-style, https://www.jiten.moe/guides/tracking-known-words). Show copy "A rough start. You can change any word later." Only offered where a list is bundled.

---

## 4. Stats (exact formulas)

All formulas are in `lib/lang-stats.js` as pure functions. Let `W` be the profile's `Map<k,s>`.

### 4.1 Counts
- `known = |{k : W[k]=2}|`
- `learning = |{k : W[k]=1}|`
- `ignored = |{k : W[k]=3}|`
- `tracked = known + learning + ignored`, shown as "Words tracked"
- `seen` = distinct word keys over all sets with `set.lang = profile.lang` (computed in the background, cached per set as `set.stats = {tokens, unique, at}`)
- `newSeen = seen − tracked∩seen`

Headline: **Known**, big number. Secondary: Learning and Ignored.

### 4.2 Mastery %
`F_N` = the top N keys of the bundled frequency list, with entries that are proper nouns or numbers removed at build time.

```
mastery_N = |{k ∈ F_N : W[k] ∈ {2,3}}| / |F_N|   × 100, floor to integer
```
- Ignored counts as covered, because the user decided they don't need to study it.
- Learning does not count.
- The headline value is `mastery_2000`, labelled "Mastery". The dashboard also shows 1k/2k/5k bars.
- The footnote is always visible on the dashboard: "Mastery = share of the 2,000 most common Spanish words you know. Word list: …". This publishes the formula, as the research advises (the LingQ trust lesson).
- **Without a bundled list:** show "—", with the note "No word list for this language yet. Mastery uses your own videos once you've watched 10." After 10 sets, use a personal list built from the user's own transcripts: rank by summed token frequency across the profile's sets, dropping keys that appear in only 1 set. Label it "Mastery (your videos)".

### 4.3 Frequency lists: source and licence
- **Source:** hermitdave/FrequencyWords, the 2018 OpenSubtitles lists. The data is licensed **CC BY-SA 4.0** and the code MIT (https://github.com/hermitdave/FrequencyWords). Subtitle-based frequency suits a video app.
- **The implementer must confirm the licence file at build time and record the commit hash.**
- **Bundling:**
  - Add `extension/freq/<lang>.json`, a JSON array of the top 5,000 keys only (no counts), re-normalised with CueDeck's `normWord`.
  - Write a small `extension/freq/LICENSE.md`: "Derived from FrequencyWords by Hermit Dave, CC BY-SA 4.0", with the URL and a note that the derived lists are shared under the same licence.
  - The About page credits it.
  - Generated by `scripts/build-freq.mjs`, run by hand. Its output is committed, so no network access is needed at build.
  - Each file is about 40-60 KB raw; 12 languages come to about 600 KB.
- **v1 languages:** es, fr, de, it, pt, nl, ru, pl, tr, ko, sv, en. These are spaced scripts whose lists are clean.
- **Not bundled in v1:** ja, zh and th. OpenSubtitles tokenisation for those scripts does not match ICU segmentation, and character-level entries would distort mastery. These languages use the personal-list fallback until a list is checked by hand.
- **Rejected:** wordfreq, which is also CC BY-SA and frozen in 2024 (heavier, no gain), and any list without a stated licence.

### 4.4 Comprehension % per video (Create screen)
Run on `app.transcript.segs` when the profile is a language and `transcript.lang` matches `profile.lang` (`sameLang`) or is empty (pasted text, Gemini or speech-to-text).

```
tokens = all word tokens of the transcript (repeats count; frequency-weighted, like jpdb's "AAABB" example)
T  = tokens where !pn and W[k] != 3          // exclude proper nouns and Ignored
K  = tokens in T where W[k] == 2
L  = tokens in T where W[k] == 1
comprehension = round(K / |T| × 100)        // |T| = 0 → hide row
newWords      = distinct k over tokens in T where W[k] is New (missing)
learningShare = round(L / |T| × 100)        // shown only in the bar
```
- The Ignored and proper-noun exclusion follows the owner's request. (Subling counts Ignored as known instead, `content/player.js:283-310`; excluding it gives the same ratio direction and a cleaner denominator.)
- If the transcript language and the profile language differ, show "Captions are in French; this profile is Spanish." with a "Switch captions" button. Comprehension is hidden in that case.

**Row placement:** under "Transcript ready" (`create-view.js` about :200-212):
```
Comprehension 84%  Good        ▕████████▒▒░░▏
212 new words                 [Make cards from the new words]
```
- The bar is one thin status-distribution bar: Known, Learning, New. Colours are text2, orange and blue, at 40% opacity.
- **Tier labels**, plain words, no emoji. They adapt Migaku's tiers (changelog 1691-1708):

  | Range | Label |
  |---|---|
  | < 60 | Hard |
  | 60-69 | Challenging |
  | 70-79 | Approachable |
  | 80-89 | Good |
  | 90-94 | Great |
  | ≥ 95 | Easy |
- **"Make cards from the new words":**
  - Takes the new words ranked by count in this transcript, then by global frequency rank, capped at **30** (the user can raise this to 60 in More options).
  - Calls `app.generate({ targetWords: [...] })`.
  - `systemPrompt` adds: "Make one card for each of these words, using the sentence where it first appears: …".
  - Cards are generated from the segments that contain those words (use `contextAround`).
  - The button is disabled while generation runs.
- **Recompute** on transcript load and on each word change, debounced 300 ms.
- **Library rows** show "84%" in `text2` for language sets. It is computed lazily per visible row from the stored segs and cached.

### 4.5 Streak and daily activity
- **Day** = the local calendar day (`toLocaleDateString('sv')` gives YYYY-MM-DD in local time), not UTC. This avoids LingQ's GMT complaint.
- **An active day** for a profile has `cards + learned + added + marked > 0`.
- **The streak is per profile**, because the owner thinks in profiles: the number of consecutive active days ending today, or ending yesterday if today is still empty (so the streak does not break before the day ends).
- **Also tracked:** longest streak; a 14-day average of cards per day (Migaku's "recent 14-day average"); words learned this week (the sum of `learned`).
- **Heat-map:** the last 26 weeks, 7 rows of small squares in a single accent tint at 5 opacity steps, with a date and counts in a tooltip.
- Anki review counts are **not** used: `getNumCardsReviewedByDay` covers the whole collection, not one language.
- Honest note: a word made Known by an Anki sync counts on the day of the sync, not the day of the review.

### 4.6 Where stats appear

**Side panel, new "Profile" tab** in `TABS` (app.js about :682). Order: Create, Cards, Library, Profile, Settings. In General the tab shows the empty state. The language profile view:
```
Spanish · Explain in English · B1                        [Sync now]
┌ Known ──────┐ ┌ Mastery ────┐ ┌ Streak ────┐
│ 1,284       │ │ 38%         │ │ 6 days     │
│ +41 this wk │ │ top 2,000   │ │ best 19    │
└─────────────┘ └─────────────┘ └────────────┘
Top 1,000 ▕██████████▒▒▏ 61%
Top 2,000 ▕██████▒▒▒▒▒▒▏ 38%
Top 5,000 ▕███▒▒▒▒▒▒▒▒▒▏ 17%
Learning 320 · Ignored 58 · Videos 23 · Cards made 610
Activity  (26-week heat-map)
Words  [search] [All ▾ Known Learning Ignored New-in-my-videos]  (virtualised list, 100 rows/page)
Synced with Anki 4 min ago · Mastery = share of the 2,000 most common Spanish words you know.
```
- Cards use the house recipe: solid `bg-bg2`, 1px `border-border`, 14-18px radius, no shadow, no glow, no gradient.
- Numbers use `font-variant-numeric: tabular-nums` in the system font.
- Clicking the header known-word count opens this tab. Migaku does the same: "Clicking the known word count opens the word browser page", changelog 2463-2466.

**Settings page, new route `languages`**, added to `ROUTES` and `TITLES` (`options/options.js:14-15`) and to the nav (`options/options.html:16-24`), after "Cards". The page has:
1. **Your languages**: one card per profile with the same three metrics, plus Edit (Explain in, Level, Caption preference, Known after N days, Anki deck or search, Word field), Export, and Delete. Delete asks for confirmation and offers export first.
2. **Words**: a full word browser (the same component as the panel, with a wider table).
3. **Import**: paste or file, Subling backup, "I know the most common N words".
4. **Anki**: query preview, "Sync now", and the last result ("Scanned 1,920 cards · 1,050 known · 410 learning · 12 skipped (no Word field)").

---

## 5. Transcript viewer

**Current state:** each paragraph is one `span.ttext` (`create-view.js` about :252-262). **New behaviour,** only in a language profile with a matching transcript language:
- **Render:** each paragraph's text becomes word spans `<span class="w st-new" data-k="casa">casas</span>`, with plain text nodes between them.
  - Tokenise when `<details>` opens.
  - For transcripts over 3,000 segments, render paragraphs lazily with an `IntersectionObserver` that tokenises when a paragraph comes into view.
- **Index:** a `Map<k, Set<span>>`. A status change only flips classes on that key's spans, with no re-render.
- **Classes:** `st-new` and `st-learning` get the underline, `st-known` none, `st-ignored` the text3 colour. The proper-noun flag adds `pn`, which has no underline but can still be clicked.
- **Click** (event delegation on `.tlist`):
  - Act only when `getSelection().isCollapsed`, so the existing "Cards from selection" drag still works (about :284-292).
  - A plain click cycles forward; Shift-click or right-click (`contextmenu`, preventDefault) cycles backward.
  - Each change writes through `words.set(lang, [k], s, 'manual')`, adds +1 to `activity.marked`, and shows a short toast: "casas → Known · Undo". Undo restores the previous status.
- **Keyboard:** spans have `tabindex="-1"`. Arrow keys move within the list (roving tabindex); keys 1-4 set New, Learning, Known or Ignored.
- **Toolbar line** above the list:
  - a "Show word colours" switch, stored as a profile setting, default on;
  - "Mark all new as known", with confirmation: "Mark 212 words as known?" and Undo.
- **Search** keeps working on `textContent`.
- **General profile:** the viewer is unchanged.

---

## 6. Language persistence fixes in today's code

1. **Captions follow the profile** (bug: the choice was never saved, create-view.js :212 and app.js :163, 223-228).
   - `loadYouTube(choiceKey)` picks, in order:
     1. the key passed in;
     2. `set.transcript.key` when reopening a saved set;
     3. a manual track whose `languageCode` matches `profile.captionPref` (via `sameLang`);
     4. the auto (asr) track in that language;
     5. a YouTube translation `tlang = captionPref`;
     6. today's fallback.
   - `loadGeneric` matches `it.language` the same way.
   - Picking a caption language by hand in a language profile asks once (an inline line, not a modal): "Use French captions for Spanish from now on?" with "Always" and "Just this video". "Always" writes `profile.captionPref`.
   - In General the manual pick is stored per set only.
2. **Settings listener at boot.** Move `watchStorage` (`sidepanel/settings-view.js:10, 39-50`) into `app.js` boot, so the panel always adopts changes from the settings page.
   - It listens to both `settings` and `profiles`.
   - `app.updateSettings` keeps writing the whole settings object, but no longer holds any profile data.
3. **The card language follows the profile.**
   - In a language profile, the Create screen's "Explain in" select edits `profile.native`, not `gen.language`.
   - `systemPrompt(opts)` (`prompts.js` about :86-90) gains `opts.targetLanguage`. It adds "The learner is studying Spanish. Keep the front word and the example sentence in Spanish; write meanings in English."
   - 'auto' is never sent in a language profile, which fixes the "English" label vs "same as transcript" bug.
4. **Auto-translated captions:** pass `targetLanguage` from the profile, never from `transcript.lang`.
5. **Built-in model warning.** `providers.js` `NANO_LANGS` (:113) covers only en, es, ja, de and fr. If the provider is built-in and `profile.native` is not among them, show a line under Explain in: "Chrome's built-in model writes English only for this language. Choose another service in Settings to get German." Do not silently swap.
6. **One language list.** Add `lib/languages.js`, a port of Subling `shared/langs.js` (117 entries, `normLang`, `sameLang`, `langInfo`, `langName`).
   - Replace `LANGUAGES` in `create-view.js:10-12` and `settings/sections.js:18`, and the speech-to-text code list (`sections.js:364`), with views over it.
   - Existing `gen.language` values are English names; `nameToCode()` maps them for migration.
7. **Speech-to-text language** defaults to `profile.lang` when `stt.language==='auto'`. Pasted, Gemini and speech-to-text transcripts get `lang = profile.lang` (app.js about :270-281, 316-318, 431-433).
8. **Deck template:**
   - add `{lang}`, which becomes the language's English name, to `app.deckName()` (about :471-479);
   - a new profile's default deck is `CueDeck::{lang}::{title}`;
   - the global `settings.anki.deck` stays as the General default.
9. **First-run migration:** if `gen.mode==='language'` and `gen.language` is not 'auto', create no profile. Instead, show one line on the Create screen: "Track words for Spanish? Add language". Never auto-create profiles.

---

## 7. Files, order of work, ownership

### 7.1 New files
| File | Contents |
|---|---|
| `extension/lib/languages.js` | LANGS, normLang, sameLang, langInfo, langName, nameToCode, UNSPACED, CASED |
| `extension/lib/tokenize.js` | normWord, tokenize(text, lang), words(), markProperNouns(tokens), segmenterFor() |
| `extension/lib/words.js` | IDB word store: load(lang)→Map, set(lang, keys, s, src), raise(lang, keys, s, src), list(lang,{status,q,offset,limit}), counts(lang), exportCsv(lang), importList(lang, rows, {status, mode}), clear(lang), BroadcastChannel |
| `extension/lib/activity.js` | bump(lang, field, n), range(lang, days), streak(rows, today) |
| `extension/lib/profiles.js` | load(), save(), active(), setActive(id), add({lang,native,level}), update(id, patch), remove(id), effectiveGen(settings, profile), onChange(cb) |
| `extension/lib/lang-stats.js` | pure: comprehension(tokens, W), mastery(freq, W, N), counts(W), tier(pct), newWordsRanked(tokens, W, freqRank, cap) |
| `extension/lib/freq.js` | loadFreq(lang) via `fetch(chrome.runtime.getURL('freq/'+lang+'.json'))`, cached; personalFreq(sets) |
| `extension/lib/anki-sync.js` | syncProfile(client, profile, wordsApi, setsIndex) |
| `extension/lib/subling-import.js` | parseSublingCsv(text), parseSublingBackup(json) → {lang:[[k,s]]} |
| `extension/freq/*.json`, `extension/freq/LICENSE.md` | frequency data |
| `scripts/build-freq.mjs` | builds the frequency lists (run by hand) |
| `extension/sidepanel/profile-menu.js` | header trigger and popover menu, Add language sheet |
| `extension/sidepanel/profile-view.js` | Profile tab |
| `extension/sidepanel/transcript-words.js` | coloured viewer, click-to-mark, comprehension row |
| `extension/ui/word-browser.js` | shared virtualised word table used by panel and settings |
| `extension/settings/languages.js` | settings Languages page builders |
| `tests/lang.test.js`, `tests/anki-sync.test.js`, `tests/profiles.test.js` | unit tests |

### 7.2 Changed files
- **`lib/db.js`:** v2 upgrade with the words and activity stores and the sets `lang` index; `listSets` returns `lang` and `stats`.
- **`lib/prompts.js`:**
  - `word` and `lemma` in the schema and in the language guide;
  - `targetLanguage` and `targetWords` in `systemPrompt`.
- **`lib/generate.js`:** `normalizeCard` keeps `word` and `lemma`; the `targetWords` path.
- **`lib/providers.js`:** export `NANO_LANGS` for the warning.
- **`lib/anki-connect.js`:** helpers `findCards(q)` and `cardsInfo(ids)` (batched).
- **`sidepanel/app.js`:**
  - `app.profile`; boot listener; header trigger; the Profile tab in TABS;
  - `loadYouTube` and `loadGeneric` caption preference;
  - `newSet` and `generate` stamp `lang`;
  - `deckName {lang}`; `baseTags` lang tag; `effectiveGen` used everywhere `settings.gen` was read for generation.
- **`sidepanel/create-view.js`:**
  - the language selects use `languages.js`;
  - Explain in bound to the profile;
  - mount the comprehension row and swap in the coloured viewer;
  - the "Track words for X" prompt.
- **`sidepanel/cards-view.js`:** keep `noteIds` as `card.noteId`; raise words on save and send.
- **`sidepanel/library-view.js`:** language filter (default: the active profile; "All languages"); % column.
- **`sidepanel/settings-view.js`:** drop the lazy `watchStorage`, which moves to app.js.
- **`sidepanel/styles.css`:** `.w` status classes, chip, menu, metric cards.
- **`settings/sections.js`:** shared language lists come from `languages.js`; the Explain-in label logic.
- **`options/options.js`, `options/options.html`, `options/options.css`:** the `languages` route and nav; the header trigger; backup includes words.

### 7.3 Order of work
1. **Contracts first (implementer A, day 1):** `languages.js`, `tokenize.js`, the `words.js` and `profiles.js` APIs, the `lang-stats.js` signatures, and the db v2 upgrade. Commit before the others build on them. The others can code against the signatures in 7.1 with stubs straight away.
2. In parallel: B (Anki and generation), C (side panel), D (settings and import).
3. Then the frequency lists (A) and the coloured viewer performance pass (C).
4. Last: e2e, then a migration check on a v1 database copy.

### 7.4 Ownership (exclusive; nobody edits another lane's files)

**A. Data core**
- Owns: `lib/languages.js`, `lib/tokenize.js`, `lib/words.js`, `lib/activity.js`, `lib/profiles.js`, `lib/lang-stats.js`, `lib/freq.js`, `lib/db.js`, `freq/*`, `scripts/build-freq.mjs`, `tests/lang.test.js`, `tests/profiles.test.js`.

**B. Anki and generation**
- Owns: `lib/anki-sync.js`, `lib/anki-connect.js`, `lib/prompts.js`, `lib/generate.js`, `lib/providers.js`, `sidepanel/cards-view.js`, `tests/anki-sync.test.js`, and the additions to `tests/core.test.js` (prompt and schema).

**C. Side panel**
- Owns: `sidepanel/app.js`, `sidepanel/create-view.js`, `sidepanel/library-view.js`, `sidepanel/settings-view.js`, `sidepanel/profile-menu.js`, `sidepanel/profile-view.js`, `sidepanel/transcript-words.js`, `sidepanel/styles.css`, `ui/word-browser.js`.

**D. Settings page, import and e2e**
- Owns: `options/*`, `settings/sections.js`, `settings/sections.css`, `settings/languages.js`, `lib/subling-import.js`, `tests/e2e/run.mjs` additions.
- D needs the word browser: it imports `ui/word-browser.js`, owned by C, and must not edit it.

Before editing, every lane re-reads its files with `git diff`, because other agents have edits in progress in `anki-connect.js`, `prompts.js`, `generate.js` and `providers.js`. Stage named files only.

---

## 8. Tests

**Unit tests** (`node --test tests/*.test.js`; Node 20+ has `Intl.Segmenter`):

*tokenize*
- es: "¿Dónde está la casa?" gives words dónde, está, la, casa.
- fr: "l'homme" splits.
- "e-mail" stays one word.
- ja: "私は学生です" gives more than one word token, and every token is in the source string.
- zh-Hant locale mapping.
- NFC: a composed and a decomposed "é" give the same key.
- The 40-character cap.
- Proper nouns: "Ayer vi a María. María es…" flags María, and the first word of a sentence is not flagged.

*lang-stats*
- The AAABB case: A Known, B New gives comprehension 60.
- An Ignored token is excluded from the denominator.
- `|T| = 0` returns null.
- Mastery with a 10-word list where 3 are Known and 1 Ignored gives 40.
- The tier boundaries 59/60/79/80/94/95.
- `newWordsRanked` cap and ordering.

*words / precedence*
- `raise` never lowers Known and never changes Ignored.
- A manual `set` does both.
- Import "Only upgrade" vs "Replace".
- Use `fake-indexeddb` as a devDependency, or keep the precedence logic in a pure function `mergeStatus(old, incoming, src)` and test that.

*activity*
- A streak across a missing day.
- A streak still counts when today is empty but yesterday is active.
- Local-day boundaries (a fixed timezone through `TZ=America/Chicago`).

*profiles*
- `active` persists through a save/load round trip, including when it equals the default.
- `effectiveGen` overrides mode and language only in a language profile and does not mutate `settings.gen`.

*anki-sync*, with a mocked fetch (the `withFetch` pattern in `tests/anki-connect.test.js:5-9`):
- A note with cards at 25 and 10 days becomes Learning.
- A note with cards at 30 and 22 days becomes Known.
- A note with only `queue 0` cards is unchanged.
- A suspended card is excluded.
- A wrong field name is skipped and counted.
- Batches of 500 make N calls.
- An existing Known word stays Known when Anki says young.
- `syncedAt` is set.

*subling-import*
- The CSV header and quoted words.
- A backup with `w:es` and `w:ja` gives two languages.

*schema*
- `normalizeCard` keeps `word` and `lemma`.
- The `<b>` fallback.

**e2e** (`tests/e2e/run.mjs`; it already has a mock AnkiConnect on a random port, run.mjs:80-128). **Never point tests at the real 127.0.0.1:8765.**
1. Add the Spanish profile from the header menu. Reload the panel: ES is still active. Open the settings page: ES is shown as active there too.
2. Load a fixture Spanish VTT (new fixture `tests/e2e/fixtures/es.vtt`): the comprehension row shows 0% and "N new words".
3. Click a word in the viewer twice: it shows the Known class, comprehension rises, and the header count shows 1.
4. "Make cards from the new words" sends a prompt containing "studying Spanish" and the target words (assert on the mock LLM request). Saved cards make those words Learning.
5. Send to Anki: the mock receives the tag `cuedeck::lang::es` and deck `CueDeck::Spanish::…`. Add `findCards` and `cardsInfo` handlers to the mock that return an interval of 30 for one note. "Sync now" then makes that word Known.
6. Switch to General: no underlines, no comprehension row, and card generation uses `gen.mode` and `gen.language` unchanged (assert on the prompt).
7. Open a second video: the caption track picked is the Spanish one (fixture with en and es tracks).
8. Import a Subling CSV on the settings page: the counts update in the panel without a reload (BroadcastChannel).
9. Screenshots of the Profile tab and the menu in light and dark for a design review (`tests/e2e/qa-shots.mjs`).

---

## 9. What not to build (scope guard)
- No Tracking status; no i+1 sentence list; no lemmatiser or morphology.
- No per-word dictionary popup or translations; no word overlays on YouTube pages. Everything stays in the side panel transcript.
- No levels ladder or "CEFR estimate" from word counts. The optional level is a label the user types.
- No XP, coins, badges, confetti, daily goal nags or notifications. No flags.
- No cloud sync of word lists (`storage.sync` has an 8 KB per-item limit); local plus export only.
- No "paging marks known"-style automatic marking from watching.
- No Anki writes beyond today's `addNotes`. The sync reads only and never edits or suspends Anki cards.
- No frequency lists for ja, zh or th in v1. The rest of the 117 languages are supported, with mastery from the user's own videos.

## 10. Open questions, with decisions taken

| Question | Decision |
|---|---|
| Does Ignored count toward Known? | It is not in the Known count. It counts as covered for mastery, and it is excluded from comprehension. |
| Is the streak global or per profile? | Per profile. |
| Known threshold | Interval ≥ 21 days, editable per profile (7-60). |
| Does a card made count as Learning before it is studied? | Yes, CueDeck cards count (the user chose the word). Unstudied cards from the user's own Anki decks do not count. |
| Headline mastery band | Top 2,000. |
| Where the Profile view lives | A new side panel tab, plus a settings page route. |
| Unique-word comprehension | Not shown; token-weighted only (the row stays simple). |
| Cap for "Make cards from the new words" | 30, adjustable to 60. |
| Profile deletion | Confirm, offer export first, and delete words and activity. Sets stay, with `lang` kept. |
| Is General selectable when a language profile exists? | Yes, always in the menu. |
| Native-language default | `navigator.language`, or English if that equals the learning language. Always stored explicitly. |
| Do old sets join a profile automatically? | Yes, by `transcript.lang` backfill, read only. |
| Proper-noun filter in caseless scripts | Off. |

## Sources
- **Migaku**
  - Statuses and the 21-day rule: https://migaku.com/blog/youtube/supercharge-your-language-learning-tracking-learned-words
  - Toolbar flag and known count: https://migaku.com/blog/youtube/the-toolbar-on-text-sites-migaku-browser-extension
  - Comprehension: https://migaku.com/faq/goals
  - Changelog scrape: a local copy of https://migaku.com/changelog, lines 2463-2466, 2807, 1691-1708, 3258-3320
- **Jiten** (frequency-range import, Young/Mature): https://www.jiten.moe/guides/tracking-known-words
- **jpdb** (frequency-weighted coverage): https://kampffrosch94.github.io/posts/jpdb_faq
- **LingQ** (stats and threshold trust issues): https://lingq-support.groovehq.com/help/what-do-all-the-statistics-mean
- **asbplayer** (Anki word field, backups): https://docs.asbplayer.dev/docs/guides/annotation
- **FrequencyWords** (CC BY-SA 4.0 data): https://github.com/hermitdave/FrequencyWords
- **Subling**, https://github.com/dynnx/subling (Subling-Chrome):
  - `content/core.js:90-153`
  - `content/tokenize.js:9-133`
  - `content/styles.js:34-38,159`
  - `shared/settings.js:36-37,143-147,166-175`
  - `shared/langs.js:9-175`
  - `bg/background.js:11-40,244-249`
  - `bg/anki.js:279-299`
  - `options/options.js:274,311-342,389-401`
  - `content/player.js:239,283-320`
- **CueDeck**, this repository:
  - `extension/lib/settings.js:11,17,27,37,71-78`
  - `extension/lib/db.js:2-52`
  - `extension/lib/prompts.js:43-52,86-90,145-168`
  - `extension/lib/generate.js:172,249`
  - `extension/lib/providers.js:113-118,196-200`
  - `extension/lib/anki-connect.js:1-3,16-49,144-166`
  - `extension/sidepanel/app.js:15-31,35,163-171,187,193-281,471-486,682-735`
  - `extension/sidepanel/create-view.js:10-12,184-212,252-300,380`
  - `extension/sidepanel/settings-view.js:10,39-50`
  - `extension/sidepanel/cards-view.js:125-126`
  - `extension/settings/sections.js:18,296,364`
  - `extension/options/options.js:14-15`
  - `extension/options/options.html:16-24`
  - `tests/anki-connect.test.js:5-9`
  - `tests/e2e/run.mjs:80-128`
