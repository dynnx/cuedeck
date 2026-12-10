// Minimal .apkg writer (Anki "legacy 1" package: collection.anki2, schema 11), which
// every current Anki desktop/mobile version still imports. Needs sql.js and JSZip,
// passed in so this runs in the browser and in Node tests.
import { buildModels, cardToNote, clozeNumbers } from './anki-notes.js';
import { stripHtml, base64ToBytes, dataUrlToBase64, cleanDeckName } from './util.js';

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);`;

const DCONF = {
  1: {
    id: 1, mod: 0, name: 'Default', usn: 0, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
    new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20, separate: true },
    rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2, fuzz: 0.05, minSpace: 1 },
    lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
  },
};

function deckJson(id, name, now) {
  return {
    id, name, mod: now, usn: -1, desc: '', dyn: 0, conf: 1, collapsed: false, browserCollapsed: false,
    extendNew: 0, extendRev: 0, newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0],
  };
}

function modelJson(m, did, now) {
  return {
    id: m.id, name: m.name, type: m.type, mod: now, usn: -1, sortf: 0, did,
    tmpls: m.templates.map((t, ord) => ({ name: t.name, ord, qfmt: t.qfmt, afmt: t.afmt, did: null, bqfmt: '', bafmt: '' })),
    flds: m.fields.map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] })),
    css: m.css,
    latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: m.type === 1 ? [[0, 'any', [0]]] : m.templates.map((t, i) => [i, 'any', [i]]),
    tags: [], vers: [],
  };
}

async function sha1Int(str) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  const hex = [...new Uint8Array(buf)].slice(0, 4).map((b) => b.toString(16).padStart(2, '0')).join('');
  return parseInt(hex, 16);
}

/**
 * @param {object} p
 * @param {*} p.SQL       initialised sql.js module
 * @param {*} p.JSZip     JSZip constructor
 * @param {string} p.deckName  e.g. "CueDeck::Lecture 3"
 * @param {object[]} p.cards   CueDeck cards
 * @param {object} p.source    {title,url,videoId}
 * @param {string[]} p.baseTags
 * @param {object} [p.design]  settings.design (how the CueDeck note types look and behave)
 * @returns {Promise<Uint8Array>} the .apkg bytes
 */
export async function buildApkg({ SQL, JSZip, deckName, cards, source, baseTags = [], includeSource = true, includeMedia = true, design }) {
  const db = new SQL.Database();
  db.run(SCHEMA);
  const nowMs = Date.now();
  const now = Math.floor(nowMs / 1000);
  deckName = cleanDeckName(deckName);

  // Deck tree: create every parent level so "A::B::C" imports cleanly.
  const decks = { 1: deckJson(1, 'Default', now) };
  const parts = deckName.split('::');
  let did = 0;
  for (let i = 0; i < parts.length; i++) {
    did = 1700000000000 + (Math.abs(hashNum(parts.slice(0, i + 1).join('::'))) % 99999999999);
    decks[did] = deckJson(did, parts.slice(0, i + 1).join('::'), now);
  }

  const models = {};
  for (const m of Object.values(buildModels(design))) models[m.id] = modelJson(m, did, now);

  const conf = {
    activeDecks: [1], curDeck: 1, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true,
    curModel: null, nextPos: cards.length + 1, sortType: 'noteFld', sortBackwards: false, addToCur: true,
  };
  const crt = Math.floor(new Date(new Date().toDateString()).getTime() / 1000);
  db.run('INSERT INTO col VALUES (1,?,?,?,11,0,0,0,?,?,?,?,?)', [
    crt, nowMs, nowMs, JSON.stringify(conf), JSON.stringify(models), JSON.stringify(decks), JSON.stringify(DCONF), '{}',
  ]);

  const mediaMap = {};
  const zip = new JSZip();
  let mediaIndex = 0;
  const seenMedia = new Set();
  let id = nowMs;
  let pos = 1;
  const insNote = db.prepare('INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const insCard = db.prepare('INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

  for (const card of cards) {
    const note = cardToNote(card, { source, includeSource, includeMedia, baseTags, design });
    const m = note.model;
    // \x1f separates the fields in Anki's database: one inside a field would shift every field after it.
    const flds = m.fields.map((f) => String(note.fields[f] ?? '').replace(/\x1f/g, ' '));
    const sortText = stripHtml(flds[0]);
    const csum = await sha1Int(sortText);
    const nid = id++;
    const tags = note.tags.length ? ` ${note.tags.join(' ')} ` : '';
    insNote.run([nid, note.guid, m.id, now, -1, tags, flds.join('\x1f'), sortText, csum, 0, '']);
    const ords = m.type === 1 ? clozeNumbers(flds[0]).map((n) => n - 1) : m.templates.map((_, i) => i);
    for (const ord of ords.length ? ords : [0]) {
      insCard.run([id++, nid, did, ord, now, -1, 0, 0, pos, 0, 0, 0, 0, 0, 0, 0, 0, '']);
    }
    pos++;
    for (const md of note.media) {
      if (seenMedia.has(md.name)) continue;
      seenMedia.add(md.name);
      const key = String(mediaIndex++);
      mediaMap[key] = md.name;
      zip.file(key, base64ToBytes(dataUrlToBase64(md.dataUrl)));
    }
  }
  insNote.free();
  insCard.free();

  const bytes = db.export();
  db.close();
  zip.file('collection.anki2', bytes);
  zip.file('media', JSON.stringify(mediaMap));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

function hashNum(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}
