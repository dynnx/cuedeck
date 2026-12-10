// Runs in the page's MAIN world at document_start on every site. It watches the page's own
// network requests and keeps a copy of anything that is a caption/subtitle file (WebVTT,
// SRT, TTML/DFXP, YouTube timedtext, HLS subtitle playlists). Nothing is sent anywhere;
// the side panel reads window.__cdCaps when you ask for a transcript.
(() => {
  if (window.__cdHooked) return;
  window.__cdHooked = true;
  const caps = (window.__cdCaps = []);
  // Busy players (YouTube) overflow the default 250-entry resource-timing buffer.
  try { performance.setResourceTimingBufferSize(3000); } catch { /* ignore */ }
  const MAX_ENTRIES = 60;
  const MAX_BYTES = 12e6;

  const URL_HINT = /timedtext|\.vtt\b|\.srt\b|\.ttml|\.dfxp|\.webvtt|subtitle|caption|texttrack|transcript|\.m3u8/i;
  const CT_HINT = /text\/vtt|ttml|dfxp|x-subrip|application\/x-mpegurl|vnd\.apple\.mpegurl/i;

  function looksLikeCaptions(text) {
    const head = text.slice(0, 4000);
    if (/^\uFEFF?WEBVTT/.test(head)) return 'vtt';
    if (/^\s*\{\s*"wireMagic"|"events"\s*:\s*\[/.test(head)) return 'json3';
    if (/"transcriptSegmentRenderer"|"transcriptSegmentViewModel"/.test(text)) return 'innertube';
    if (/<tt[\s>]|ttml|<transcript>|<timedtext/i.test(head)) return 'xml';
    if (/#EXTM3U/.test(head) && /TYPE=SUBTITLES|\.vtt|\.webvtt/i.test(text)) return 'm3u8';
    if (/^\d+\s*\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/m.test(head)) return 'srt';
    return null;
  }

  function store(url, text) {
    try {
      if (!text || text.length > MAX_BYTES) return;
      const kind = looksLikeCaptions(text);
      if (!kind) return;
      const abs = new URL(url, location.href).href;
      const i = caps.findIndex((c) => c.url === abs);
      if (i >= 0) caps.splice(i, 1);
      caps.push({ url: abs, text, kind, at: Date.now() });
      while (caps.length > MAX_ENTRIES) caps.shift();
    } catch { /* never break the page */ }
  }

  const shouldInspect = (url, ct) => URL_HINT.test(url || '') || CT_HINT.test(ct || '');

  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : input?.url || String(input);
        p.then((res) => {
          try {
            if (shouldInspect(url, res.headers.get('content-type'))) res.clone().text().then((t) => store(res.url || url, t), () => {});
          } catch { /* opaque etc. */ }
        }, () => {});
      } catch { /* ignore */ }
      return p;
    };
  }

  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  XHR.open = function (method, url) {
    try { this.__cdUrl = String(url); } catch { /* ignore */ }
    return origOpen.apply(this, arguments);
  };
  XHR.send = function () {
    try {
      // One listener per request object, however often the page reuses it (open/send again).
      if (!this.__cdListening) {
        this.__cdListening = true;
        this.addEventListener('load', () => {
          try {
            const url = this.responseURL || this.__cdUrl;
            if (!shouldInspect(url, this.getResponseHeader('content-type'))) return;
            let text = null;
            if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
            else if (this.responseType === 'json') text = JSON.stringify(this.response);
            else if (this.responseType === 'arraybuffer' && this.response) text = new TextDecoder().decode(this.response);
            else if (this.responseType === 'blob' && this.response) { this.response.text().then((t) => store(url, t), () => {}); return; }
            if (text) store(url, text);
          } catch { /* ignore */ }
        });
      }
    } catch { /* ignore */ }
    return origSend.apply(this, arguments);
  };
})();
