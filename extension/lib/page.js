// Functions injected into the video's page with chrome.scripting.executeScript.
// IMPORTANT: each function is serialised on its own, so it must not use anything from
// this module's scope (no imports, no shared helpers).

// ---- probe every frame: videos + YouTube id ----
export function probeFrame() {
  const vids = [...document.querySelectorAll('video')];
  const videos = vids.map((v, i) => {
    const r = v.getBoundingClientRect();
    return {
      i,
      duration: isFinite(v.duration) ? v.duration : null,
      currentTime: v.currentTime,
      paused: v.paused,
      area: Math.round(r.width * r.height),
      visible: r.width > 40 && r.height > 30,
      src: v.currentSrc || v.src || '',
      tracks: [...v.textTracks].map((t) => ({ kind: t.kind, label: t.label, language: t.language, mode: t.mode })),
    };
  });
  let ytId = null;
  const h = location.hostname;
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(h)) {
    const u = new URL(location.href);
    ytId = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/) || [])[1] || null;
  }
  const og = (p) => document.querySelector(`meta[property="${p}"],meta[name="${p}"]`)?.content || '';
  return {
    url: location.href,
    title: og('og:title') || document.title,
    site: h.replace(/^www\./, ''),
    isTop: window === window.top,
    ytId,
    videos,
    caps: (window.__cdCaps || []).length,
    selection: window === window.top ? String(getSelection?.() || '').slice(0, 20000) : '',
  };
}

// ---- YouTube: metadata + caption track list (MAIN world) ----
export async function ytInfo(expectId) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  let pr = null;
  for (let i = 0; i < 20; i++) {
    try { pr = player?.getPlayerResponse?.(); } catch { pr = null; }
    if (pr?.videoDetails?.videoId && (!expectId || pr.videoDetails.videoId === expectId)) break;
    if (window.ytInitialPlayerResponse?.videoDetails?.videoId === expectId) { pr = window.ytInitialPlayerResponse; break; }
    pr = null;
    await wait(250);
  }
  if (!pr && expectId) {
    // Fall back to the watch page (SPA navigation can leave the globals stale).
    try {
      const html = await (await fetch(`/watch?v=${expectId}`, { credentials: 'include' })).text();
      const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var\s|<\/script>)/s);
      if (m) pr = JSON.parse(m[1]);
    } catch { /* ignore */ }
  }
  if (!pr) return { error: 'player-not-ready' };
  const d = pr.videoDetails || {};
  const tl = pr.captions?.playerCaptionsTracklistRenderer || {};
  const txt = (o) => o?.simpleText || (o?.runs || []).map((r) => r.text).join('') || '';
  const video = document.querySelector('video.html5-main-video') || document.querySelector('video');
  return {
    videoId: d.videoId,
    title: d.title || document.title.replace(/ - YouTube$/, ''),
    channel: d.author || '',
    duration: +d.lengthSeconds || (video && isFinite(video.duration) ? video.duration : null),
    isLive: !!d.isLiveContent && !!d.isLive,
    tracks: (tl.captionTracks || []).map((t) => ({
      languageCode: t.languageCode, name: txt(t.name), kind: t.kind || '', baseUrl: t.baseUrl, vssId: t.vssId, isTranslatable: !!t.isTranslatable,
    })),
    translationLanguages: (tl.translationLanguages || []).map((l) => ({ languageCode: l.languageCode, name: txt(l.languageName) })),
    defaultTrack: tl.audioTracks?.[0]?.defaultCaptionTrackIndex ?? tl.defaultAudioTrackIndex ?? 0,
  };
}

// ---- YouTube: fetch a transcript (MAIN world). Tries, in order:
// 1. a caption file the player already downloaded (captured by hook.js)
// 2. the player's own signed timedtext URL (has the "pot" token) — triggered by turning captions on briefly
// 3. the track's baseUrl directly (works for videos that don't require a token)
// 4. the get_transcript endpoint used by YouTube's "Show transcript" panel
// 5. scraping the transcript panel in the page
export async function ytTranscript({ videoId, lang, kind, tlang, baseUrl }) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = [];
  const okJson3 = (t) => { try { const j = JSON.parse(t); return Array.isArray(j.events) && j.events.some((e) => e.segs) ? j : null; } catch { return null; } };
  const matches = (u) => {
    try {
      const p = new URL(u, location.href).searchParams;
      return p.get('v') === videoId && (p.get('lang') || '').split('-')[0] === (lang || '').split('-')[0] &&
        (kind === 'asr') === (p.get('kind') === 'asr') && (p.get('tlang') || '') === (tlang || '');
    } catch { return false; }
  };
  const tidy = (u) => {
    const url = new URL(u, location.href);
    url.searchParams.set('fmt', 'json3');
    url.searchParams.set('lang', lang);
    if (kind === 'asr') url.searchParams.set('kind', 'asr'); else url.searchParams.delete('kind');
    if (tlang) url.searchParams.set('tlang', tlang); else url.searchParams.delete('tlang');
    return url.href;
  };
  const fetchJson3 = async (u) => {
    try {
      const r = await fetch(u, { credentials: 'include' });
      const t = await r.text();
      return okJson3(t) ? t : null;
    } catch { return null; }
  };

  // 1. Already captured with the right language?
  for (const c of [...(window.__cdCaps || [])].reverse()) {
    if (/timedtext/.test(c.url) && matches(c.url) && c.kind === 'json3' && okJson3(c.text)) return { format: 'json3', body: c.text, via: 'captured' };
  }

  // 2. Find a signed timedtext URL for this video (any language), else make the player fetch one.
  const signedUrl = () => {
    const urls = [
      ...(window.__cdCaps || []).map((c) => c.url),
      ...performance.getEntriesByType('resource').map((e) => e.name),
    ].filter((u) => /\/api\/timedtext/.test(u) && /[?&]pot=/.test(u) && new URL(u, location.href).searchParams.get('v') === videoId);
    return urls[urls.length - 1] || null;
  };
  let signed = signedUrl();
  if (!signed) {
    const player = document.getElementById('movie_player');
    const btn = document.querySelector('.ytp-subtitles-button');
    const wasOn = btn?.getAttribute('aria-pressed') === 'true';
    try {
      if (player?.loadModule) {
        player.loadModule('captions');
        await wait(150);
        try { player.setOption('captions', 'track', { languageCode: lang, ...(kind === 'asr' ? { kind: 'asr' } : {}) }); } catch { /* older player */ }
      }
      if (!wasOn && btn && !signedUrl()) btn.click();
      for (let i = 0; i < 27 && !(signed = signedUrl()); i++) await wait(150);
    } finally {
      // Put captions back the way the user had them.
      const nowOn = btn?.getAttribute('aria-pressed') === 'true';
      if (btn && nowOn !== wasOn) btn.click();
      else if (!wasOn && player?.unloadModule) { try { player.unloadModule('captions'); } catch { /* ignore */ } }
    }
    log.push(signed ? 'signed-url:triggered' : 'signed-url:none');
  }
  if (signed) {
    const body = await fetchJson3(tidy(signed));
    if (body) return { format: 'json3', body, via: 'signed' };
    log.push('signed-url:empty');
  }

  // 3. Plain baseUrl.
  if (baseUrl) {
    const body = await fetchJson3(tidy(baseUrl));
    if (body) return { format: 'json3', body, via: 'baseUrl' };
    log.push('baseUrl:empty');
  }

  // 4. get_transcript (only gives the default track / its language variants).
  try {
    const cfg = window.ytcfg?.get ? (k) => window.ytcfg.get(k) : (k) => window.ytcfg?.data_?.[k];
    let params = null;
    const findParams = (o) => {
      if (!o || typeof o !== 'object' || params) return;
      if (o.getTranscriptEndpoint?.params) { params = o.getTranscriptEndpoint.params; return; }
      for (const k in o) findParams(o[k]);
    };
    const html = await (await fetch(`/watch?v=${videoId}`, { credentials: 'include' })).text();
    const m = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*(?:var\s|<\/script>)/s);
    if (m) findParams(JSON.parse(m[1]));
    if (params && cfg('INNERTUBE_CONTEXT')) {
      const res = await fetch(`/youtubei/v1/get_transcript?prettyPrint=false${cfg('INNERTUBE_API_KEY') ? '&key=' + cfg('INNERTUBE_API_KEY') : ''}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          'x-youtube-client-name': String(cfg('INNERTUBE_CONTEXT_CLIENT_NAME') || 1),
          'x-youtube-client-version': String(cfg('INNERTUBE_CLIENT_VERSION') || ''),
        },
        body: JSON.stringify({ context: cfg('INNERTUBE_CONTEXT'), params }),
      });
      if (res.ok) {
        const json = await res.json();
        if (JSON.stringify(json).includes('transcriptSegmentRenderer')) return { format: 'innertube', body: JSON.stringify(json), via: 'get_transcript', defaultOnly: true };
      }
      log.push('get_transcript:' + res.status);
    } else log.push('get_transcript:no-params');
  } catch (e) { log.push('get_transcript:' + e.message); }

  // 5. Open YouTube's own "Show transcript" panel. Its request carries the page's
  //    attestation; hook.js keeps a copy of the response. Else read the panel's text.
  try {
    const segSel = 'ytd-transcript-segment-renderer, transcript-segment-view-model';
    const apiCount = () => (window.__cdCaps || []).filter((c) => c.kind === 'innertube').length;
    const before = apiCount();
    let opened = false;
    if (!document.querySelector(segSel)) {
      document.querySelector('#description-inline-expander #expand, tp-yt-paper-button#expand')?.click();
      await wait(300);
      const b = document.querySelector('ytd-video-description-transcript-section-renderer button, button[aria-label*="transcript" i]');
      if (b) { b.click(); opened = true; }
      for (let i = 0; i < 50 && !document.querySelector(segSel); i++) await wait(150);
      for (let i = 0; i < 10 && apiCount() <= before; i++) await wait(150);
    }
    const close = () => {
      if (opened) document.querySelector('ytd-engagement-panel-section-list-renderer[target-id*="transcript"] #visibility-button button, ytd-engagement-panel-section-list-renderer[target-id*="transcript"] button[aria-label*="Close" i]')?.click();
    };
    if (apiCount() > before) {
      close();
      const cap = (window.__cdCaps || []).filter((c) => c.kind === 'innertube').at(-1);
      return { format: 'innertube', body: cap.text, via: 'panel-api', defaultOnly: true, log };
    }
    // YouTube renames these classes often (2026: ytwTranscriptSegmentViewModelTimestamp plus a
    // screen-reader label "4 seconds" beside it), so find the time by its shape, not its class.
    const TIME = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
    const segs = [...document.querySelectorAll(segSel)].map((el) => {
      const timeEl = el.querySelector('.segment-timestamp') ||
        [...el.querySelectorAll('div, span')].find((n) => !n.children.length && TIME.test(n.textContent.trim()));
      const time = timeEl?.textContent.trim() || '';
      const textEl = el.querySelector('.segment-text, [role="text"]');
      let text;
      if (textEl) text = textEl.textContent;
      else {
        const copy = el.cloneNode(true);
        copy.querySelectorAll('[class*="imestamp" i], [class*="a11y" i], [aria-hidden="true"]').forEach((n) => n.remove());
        text = copy.textContent;
      }
      text = text.replace(/\s+/g, ' ').trim();
      return time ? `[${time}] ${text}` : text;
    }).filter((l) => l.replace(/^\[[^\]]*\]\s*/, ''));
    close();
    if (segs.length) return { format: 'plain', body: segs.join('\n'), via: 'panel', defaultOnly: true, log };
    log.push('panel:none');
  } catch (e) { log.push('panel:' + e.message); }

  return { error: 'no-transcript', log };
}

// ---- Any site: caption candidates (MAIN world, every frame) ----
export async function collectCaptions() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = [];
  const seen = new Set();
  const add = (c) => {
    const k = (c.url || '') + '|' + (c.body || '').length + '|' + (c.label || '');
    if (seen.has(k) || !(c.body || '').trim()) return;
    seen.add(k);
    out.push(c);
  };
  const vtt = (cues) => 'WEBVTT\n\n' + cues.map((q) => {
    const f = (s) => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = (s % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${x}`; };
    return `${f(q.startTime)} --> ${f(q.endTime)}\n${String(q.text || '').replace(/\n+/g, ' ')}`;
  }).join('\n\n');

  // a) <video> text tracks (incl. ones loaded from <track src>).
  for (const v of document.querySelectorAll('video')) {
    for (const t of v.textTracks) {
      if (!/subtitles|captions/.test(t.kind)) continue;
      const before = t.mode;
      if (before === 'disabled') t.mode = 'hidden';
      for (let i = 0; i < 20 && (!t.cues || !t.cues.length); i++) await wait(100);
      const cues = t.cues ? [...t.cues] : [];
      if (before === 'disabled') t.mode = 'disabled';
      if (cues.length > 2) add({ source: 'track', label: t.label || t.language || 'Captions', language: t.language, kind: 'vtt', body: vtt(cues) });
    }
    for (const tr of v.querySelectorAll('track[src]')) {
      try {
        const r = await fetch(tr.src, { credentials: 'include' });
        if (r.ok) add({ source: 'track', label: tr.label || tr.srclang || 'Captions', language: tr.srclang, kind: 'vtt', url: tr.src, body: await r.text() });
      } catch { /* cross-origin without CORS */ }
    }
  }

  // b) caption files the page downloaded (hook.js). Expand HLS subtitle playlists.
  for (const c of window.__cdCaps || []) {
    if (c.kind !== 'm3u8') {
      add({ source: 'network', label: labelFromUrl(c.url), kind: c.kind, url: c.url, body: c.text });
      continue;
    }
    try {
      const subs = [];
      const master = c.text;
      const re = /#EXT-X-MEDIA:([^\n]*TYPE=SUBTITLES[^\n]*)/g;
      let m;
      while ((m = re.exec(master))) {
        const uri = /URI="([^"]+)"/.exec(m[1])?.[1];
        if (uri) subs.push({ uri: new URL(uri, c.url).href, lang: /LANGUAGE="([^"]+)"/.exec(m[1])?.[1], name: /NAME="([^"]+)"/.exec(m[1])?.[1] });
      }
      if (!subs.length && /\.(web)?vtt/i.test(master)) subs.push({ uri: c.url, lang: '', name: 'Subtitles', isMedia: true });
      for (const s of subs.slice(0, 6)) {
        const pl = s.isMedia ? master : await (await fetch(s.uri, { credentials: 'include' })).text();
        const segs = pl.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => new URL(l.trim(), s.uri).href);
        const parts = [];
        for (let i = 0; i < segs.length; i += 8) {
          parts.push(...await Promise.all(segs.slice(i, i + 8).map((u) => fetch(u, { credentials: 'include' }).then((r) => r.text()).catch(() => ''))));
        }
        const body = 'WEBVTT\n\n' + parts.map((p) => p.replace(/^\uFEFF?WEBVTT[^\n]*\n(?:[^\n]+\n)*\n?/, '')).join('\n\n');
        add({ source: 'network', label: s.name || s.lang || 'Subtitles', language: s.lang, kind: 'vtt', url: s.uri, body });
      }
    } catch { /* ignore */ }
  }

  // c) Vimeo player config.
  try {
    const tt = window.playerConfig?.request?.text_tracks || window.vimeo?.clip_page_config?.player?.config?.request?.text_tracks;
    for (const t of tt || []) {
      const r = await fetch(new URL(t.url, location.href).href, { credentials: 'include' });
      if (r.ok) add({ source: 'player', label: t.label || t.lang, language: t.lang, kind: 'vtt', body: await r.text() });
    }
  } catch { /* ignore */ }

  // d) Transcript panels rendered in the page (Coursera, Udemy, TED, LinkedIn Learning, edX, generic).
  try {
    const sels = [
      '[data-purpose="transcript-panel"]', '.rc-Transcript', '[class*="TranscriptPanel"]', '[class*="transcript" i][role="region"]',
      '.transcript', '#transcript', '[data-testid*="transcript" i]', '.classroom-transcript', '[class*="transcript-container" i]',
    ];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const text = el.innerText?.trim();
        if (text && text.length > 400) add({ source: 'page', label: 'Transcript on page', kind: 'plain', body: text });
      }
    }
  } catch { /* ignore */ }

  const seenCount = (window.__cdCaps || []).length + [...document.querySelectorAll('video')].reduce((n, v) => n + v.textTracks.length, 0);
  return { url: location.href, items: out, seenCount };

  function labelFromUrl(u) {
    try {
      const p = new URL(u);
      const lang = p.searchParams.get('lang') || p.searchParams.get('language') || (p.pathname.match(/[._/-]([a-z]{2}(?:-[A-Z]{2})?)\.(?:vtt|srt|ttml|dfxp)/) || [])[1];
      return (lang ? lang + ' · ' : '') + p.hostname.replace(/^www\./, '');
    } catch { return 'Captions'; }
  }
}

// ---- Control/capture the chosen <video> (ISOLATED world, the video's frame) ----
export async function videoOp(index, op, arg) {
  const vids = [...document.querySelectorAll('video')];
  let v = vids[index];
  if (!v || !v.isConnected) v = vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!v) return { error: 'no-video' };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const seek = (t) => new Promise((resolve) => {
    if (Math.abs(v.currentTime - t) < 0.05) return resolve();
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = t;
    setTimeout(done, 4000);
  });
  switch (op) {
    case 'state':
      return { currentTime: v.currentTime, duration: isFinite(v.duration) ? v.duration : null, paused: v.paused, rate: v.playbackRate, ended: v.ended };
    case 'seek':
      v.currentTime = Math.max(0, +arg || 0);
      return { ok: true };
    case 'play': await v.play().catch(() => {}); return { ok: true };
    case 'pause': v.pause(); return { ok: true };
    case 'rate': v.playbackRate = +arg || 1; return { ok: true };
    case 'frame': {
      const { t, maxW = 960 } = arg || {};
      const keepT = v.currentTime;
      const wasPaused = v.paused;
      try {
        if (t != null) {
          if (!wasPaused) v.pause();
          await seek(t);
          // Wait for the new frame to be painted (never fires in a hidden tab, hence the timeout).
          await Promise.race([new Promise((r) => v.requestVideoFrameCallback?.(() => r())), wait(400)]);
          await wait(60);
        }
        const scale = Math.min(1, maxW / (v.videoWidth || maxW));
        const c = document.createElement('canvas');
        c.width = Math.round((v.videoWidth || 640) * scale);
        c.height = Math.round((v.videoHeight || 360) * scale);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        return { dataUrl: c.toDataURL('image/jpeg', 0.82) };
      } catch (e) {
        const r = v.getBoundingClientRect();
        return { tainted: true, rect: { x: r.x, y: r.y, w: r.width, h: r.height, dpr: devicePixelRatio }, error: e.message };
      } finally {
        if (t != null) {
          await seek(keepT);
          if (!wasPaused) v.play().catch(() => {});
        }
      }
    }
    case 'clip': {
      // Record the audio of [start, end] by playing it once.
      const { start, end } = arg;
      const dur = Math.min(30, Math.max(0.5, end - start));
      const keepT = v.currentTime;
      const wasPaused = v.paused;
      const keepRate = v.playbackRate;
      let stream;
      try { stream = (v.captureStream || v.mozCaptureStream).call(v); } catch (e) { return { error: 'This video blocks audio capture (' + e.message + ').' }; }
      const tracks = stream.getAudioTracks();
      if (!tracks.length) return { error: 'No audio track to record.' };
      const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm'];
      const mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
      if (!mime) return { error: 'Audio recording is not supported here.' };
      const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, audioBitsPerSecond: 96000 });
      const chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      try {
        v.pause();
        await seek(start);
        v.playbackRate = 1;
        rec.start();
        await v.play();
        await wait(dur * 1000);
        v.pause();
        rec.stop();
        await new Promise((r) => (rec.onstop = r));
      } finally {
        v.playbackRate = keepRate;
        await seek(keepT);
        if (!wasPaused) v.play().catch(() => {});
      }
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
      return { dataUrl };
    }
    default:
      return { error: 'unknown-op' };
  }
}
