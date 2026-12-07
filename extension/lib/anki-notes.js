// Shared Anki pieces: the CueDeck note types and card → note conversion, used by both the
// .apkg writer and AnkiConnect.
import { escapeHtml, fmtTime, hash, cleanTag, dataUrlMime, extForMime } from './util.js';

export const CSS = `.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 21px; line-height: 1.45; text-align: center; color: #1d1d1f; background: #fff;
  padding: 18px 14px; max-width: 680px; margin: 0 auto;
}
.nightMode.card, .night_mode .card, .card.night_mode { color: #f2f2f7; background: #1c1c1e; }
.cd-q { font-weight: 500; }
.cd-a { margin-top: 2px; }
.cd-extra { margin-top: 16px; font-size: 16px; color: #6e6e73; text-align: left; }
.nightMode .cd-extra, .night_mode .cd-extra { color: #a1a1a6; }
.cd-media { margin-top: 16px; }
.cd-media img { max-width: 100%; max-height: 360px; border-radius: 10px; }
.cd-source { margin-top: 18px; font-size: 13px; color: #8e8e93; }
.cd-source a { color: inherit; }
hr#answer { border: 0; border-top: 1px solid rgba(127,127,127,.25); margin: 16px 0; }
.cloze { font-weight: 600; color: #0a6cff; }
.nightMode .cloze, .night_mode .cloze { color: #5eaaff; }
code { font-size: .9em; padding: 1px 5px; border-radius: 5px; background: rgba(127,127,127,.15); }`;

const tail = `{{#Extra}}<div class="cd-extra">{{Extra}}</div>{{/Extra}}
{{#Media}}<div class="cd-media">{{Media}}</div>{{/Media}}
{{#Source}}<div class="cd-source">{{Source}}</div>{{/Source}}`;

// Stable ids so re-importing reuses the same note types.
export const MODELS = {
  basic: {
    id: 1733580000101,
    name: 'CueDeck Basic',
    type: 0,
    fields: ['Front', 'Back', 'Extra', 'Media', 'Source'],
    templates: [{
      name: 'Card 1',
      qfmt: '<div class="cd-q">{{Front}}</div>',
      afmt: `{{FrontSide}}\n<hr id=answer>\n<div class="cd-a">{{Back}}</div>\n${tail}`,
    }],
  },
  reversed: {
    id: 1733580000102,
    name: 'CueDeck Both Ways',
    type: 0,
    fields: ['Front', 'Back', 'Extra', 'Media', 'Source'],
    templates: [
      { name: 'Forward', qfmt: '<div class="cd-q">{{Front}}</div>', afmt: `{{FrontSide}}\n<hr id=answer>\n<div class="cd-a">{{Back}}</div>\n${tail}` },
      { name: 'Reverse', qfmt: '<div class="cd-q">{{Back}}</div>', afmt: `{{FrontSide}}\n<hr id=answer>\n<div class="cd-a">{{Front}}</div>\n${tail}` },
    ],
  },
  cloze: {
    id: 1733580000103,
    name: 'CueDeck Cloze',
    type: 1,
    fields: ['Text', 'Extra', 'Media', 'Source'],
    templates: [{
      name: 'Cloze',
      qfmt: '<div class="cd-q">{{cloze:Text}}</div>',
      afmt: `<div class="cd-q">{{cloze:Text}}</div>\n${tail}`,
    }],
  },
};

export function sourceUrl(source, t) {
  if (!source?.url) return '';
  if (source.videoId) return `https://www.youtube.com/watch?v=${source.videoId}${t != null ? `&t=${Math.floor(t)}s` : ''}`;
  if (t == null) return source.url;
  // Media fragments work for direct video files and many players; harmless elsewhere.
  return source.url.replace(/#.*$/, '') + `#t=${Math.floor(t)}`;
}

export function sourceHtml(source, t) {
  if (!source) return '';
  const url = sourceUrl(source, t);
  const label = escapeHtml(source.title || source.url || 'Source');
  const time = t != null ? ` · ${fmtTime(t)}` : '';
  return url ? `<a href="${escapeHtml(url)}">${label}</a>${time}` : `${label}${time}`;
}

// Convert a CueDeck card into an Anki note description.
// opts: { source, includeSource, includeMedia, baseTags[] }
export function cardToNote(card, opts = {}) {
  const { source, includeSource = true, includeMedia = true } = opts;
  const media = [];
  let mediaHtml = '';
  if (includeMedia && card.image) {
    const name = `cuedeck-${hash(card.image)}.${extForMime(dataUrlMime(card.image))}`;
    media.push({ name, dataUrl: card.image });
    mediaHtml += `<img src="${name}">`;
  }
  if (includeMedia && card.audio) {
    const name = `cuedeck-${hash(card.audio)}.${extForMime(dataUrlMime(card.audio))}`;
    media.push({ name, dataUrl: card.audio });
    mediaHtml += `[sound:${name}]`;
  }
  const src = includeSource ? sourceHtml(source, card.t) : '';
  const tags = [...new Set([...(opts.baseTags || []), ...(card.tags || [])].map(cleanTag).filter(Boolean))];
  const kind = card.type === 'cloze' ? 'cloze' : card.type === 'reversed' ? 'reversed' : 'basic';
  const fields = kind === 'cloze'
    ? { Text: ensureCloze(card.front), Extra: [card.back, card.extra].filter(Boolean).join('<br><br>'), Media: mediaHtml, Source: src }
    : { Front: card.front, Back: card.back, Extra: card.extra || '', Media: mediaHtml, Source: src };
  // GUID from the source + original card id keeps re-imports of the same card as updates.
  const guid = 'cd' + hash((source?.videoId || source?.url || '') + '|' + (card.id || card.front));
  return { kind, model: MODELS[kind], fields, tags, guid, media };
}

export function ensureCloze(text) {
  if (/\{\{c\d+::/.test(text)) return text;
  return `{{c1::${text}}}`;
}

export function clozeNumbers(text) {
  const nums = new Set();
  const re = /\{\{c(\d+)::/g;
  let m;
  while ((m = re.exec(text))) nums.add(+m[1]);
  return [...nums].sort((a, b) => a - b);
}
