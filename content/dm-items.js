// North — DM item reader
// Only runs while "open everything sent in the last N hours" is on. Inside an
// open DM conversation it finds links to reels, shorts and posts, works out
// when each was sent, and reports them to the background worker, which keeps
// the "sent to me" log the share pass checks against.
//
// A send time comes from the conversation's own timestamps: a <time> element,
// or a short line of text that reads as a date or time ("Today 3:42 PM",
// "Yesterday", "Mon 9:10", "Nov 28, 2026", "3h"), taken from the nearest one
// above the link. When there is none, the only safe guess is position: links
// already on the page when the thread first opened are history (undated, so
// never "recent"), and links that appear below everything seen so far while
// the thread is open are arriving now. Scrolling up loads older messages
// above, so they stay undated.

(() => {
  const MONTH = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
    oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
  const WEEKDAY = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
    wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5,
    sat: 6, saturday: 6 };
  const MONTH_RE = `(${Object.keys(MONTH).join("|")})`;
  const WEEKDAY_RE = new RegExp(`\\b(${Object.keys(WEEKDAY).join("|")})\\b\\.?`);
  const UNIT_MS = { s: 1e3, sec: 1e3, secs: 1e3, second: 1e3, seconds: 1e3,
    m: 60e3, min: 60e3, mins: 60e3, minute: 60e3, minutes: 60e3,
    h: 3600e3, hr: 3600e3, hrs: 3600e3, hour: 3600e3, hours: 3600e3,
    d: 86400e3, day: 86400e3, days: 86400e3,
    w: 604800e3, wk: 604800e3, wks: 604800e3, week: 604800e3, weeks: 604800e3 };

  /**
   * A conversation timestamp as epoch ms, or null if the text isn't one. The
   * whole string has to be made of date and time words: "Lunch at 12:30?" is
   * a message, not a timestamp, and comes back null.
   */
  function parseStamp(raw, now = Date.now()) {
    if (!raw) return null;
    let t = String(raw).trim().toLowerCase().replace(/\s+/g, " ");
    if (t.length < 2 || t.length > 48) return null;
    t = t.replace(/^(sent|seen|delivered|edited|received)\s+/, "").replace(/[•·]/g, " ").trim();

    if (t === "now" || t === "just now") return now;
    let m = t.match(/^(\d{1,3})\s*([a-z]+)( ago)?$/);
    if (m && UNIT_MS[m[2]]) return now - Number(m[1]) * UNIT_MS[m[2]];

    let rest = t;
    const take = re => { const r = rest.match(re); if (r) rest = rest.replace(r[0], " "); return r; };

    let hh = null, mm = 0;
    const tm = take(/\b(\d{1,2})[:.](\d{2})(?:\s*([ap])\.?\s?m\b\.?)?/) ||
               take(/\b(\d{1,2})\s*([ap])\.?\s?m\b\.?/);
    if (tm) {
      const hasMin = tm.length === 4;
      hh = Number(tm[1]);
      mm = hasMin ? Number(tm[2]) : 0;
      const ap = hasMin ? tm[3] : tm[2];
      if (ap) { if (hh === 12) hh = 0; if (ap === "p") hh += 12; }
      if (hh > 23 || mm > 59) return null;
    }

    const d = new Date(now);
    d.setSeconds(0, 0);
    let dated = false;
    if (take(/\btoday\b/)) dated = true;
    else if (take(/\byesterday\b/)) { d.setDate(d.getDate() - 1); dated = true; }
    else {
      const md = take(new RegExp(`\\b${MONTH_RE}\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b`)) ;
      const dm = md ? null : take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? ${MONTH_RE}\\.?(?:,? (\\d{4}))?\\b`));
      if (md || dm) {
        const month = MONTH[md ? md[1] : dm[2]];
        const day = Number(md ? md[2] : dm[1]);
        const year = md ? md[3] : dm[3];
        if (day < 1 || day > 31) return null;
        d.setFullYear(year ? Number(year) : d.getFullYear(), month, day);
        // "Dec 30" read in January is last year's.
        if (!year && d.getTime() > now + 86400e3) d.setFullYear(d.getFullYear() - 1);
        dated = true;
      } else {
        const wd = take(WEEKDAY_RE);
        if (wd) {
          // Weekday names stand for the last seven days, today excluded.
          let back = (d.getDay() - WEEKDAY[wd[1]] + 7) % 7;
          if (back === 0) back = 7;
          d.setDate(d.getDate() - back);
          dated = true;
        }
      }
    }
    // Anything left over that isn't punctuation or "at" means this was prose.
    if (rest.replace(/\bat\b|[\s,.\-–—|]/g, "")) return null;
    if (!dated && hh === null) return null;

    // A date with no time counts from the start of that day: older, not newer.
    d.setHours(hh ?? 0, hh === null ? 0 : mm);
    let ts = d.getTime();
    // A bare "9:40 PM" later than now is from yesterday.
    if (!dated && ts > now) ts -= 86400e3;
    if (ts > now + 60e3) return null;
    return Math.min(ts, now);
  }

  if (typeof module !== "undefined") module.exports = { parseStamp };
  if (typeof chrome === "undefined" || !chrome.runtime?.id) return;

  // --- Where are we? -----------------------------------------------------------

  /** A key for the open conversation, or null on any page that isn't one. */
  function threadKey() {
    const host = location.hostname.replace(/^www\.|^m\./, "");
    const p = location.pathname;
    let m;
    if (host.endsWith("instagram.com") && (m = p.match(/^\/direct\/t\/([\w.-]+)/))) return "ig:" + m[1];
    if (host.endsWith("facebook.com") && (m = p.match(/^\/messages\/(?:e2ee\/)?t\/([\w.-]+)/))) return "fb:" + m[1];
    if (host.endsWith("messenger.com") && (m = p.match(/^\/(?:e2ee\/)?t\/([\w.-]+)/))) return "fb:" + m[1];
    if (host.endsWith("x.com") && (m = p.match(/^\/messages\/([\w.-]+)/))) return "x:" + m[1];
    if (host.endsWith("linkedin.com") && (m = p.match(/^\/messaging\/thread\/([\w.-]+)/))) return "li:" + m[1];
    return null;
  }

  // Broad on purpose; the background worker decides what's really an item.
  const ITEM_HOSTS = /(^|\.)(instagram|youtube|facebook|tiktok)\.com$/;
  const ITEM_PATH = /\/(reels?|p|shorts|video)\/[\w-]+/;

  function itemHref(a) {
    try {
      const u = new URL(a.href, location.href);
      return ITEM_HOSTS.test(u.hostname) && ITEM_PATH.test(u.pathname) ? u.origin + u.pathname : null;
    } catch { return null; }
  }

  const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  // --- Reading a thread -----------------------------------------------------------

  let active = false;
  let thread = null;
  let known = new Set();       // hrefs seen in this thread since it opened
  let lastLink = null;         // the lowest link seen so far; null until the first
  let reported = new Map();    // href -> ts last sent to the background

  function stampsIn(root) {
    const out = [];
    for (const el of root.querySelectorAll("time[datetime]")) {
      const ts = Date.parse(el.getAttribute("datetime"));
      if (ts) out.push({ node: el, ts: Math.min(ts, Date.now()) });
    }
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const s = n.nodeValue;
      if (!s || s.length > 48 || !/\d|day/i.test(s)) continue;
      if (n.parentElement?.closest("time[datetime]")) continue;
      const ts = parseStamp(s);
      if (ts) out.push({ node: n, ts });
    }
    return out;
  }

  function scan() {
    const key = threadKey();
    if (key !== thread) {
      thread = key;
      known = new Set();
      lastLink = null;
      reported = new Map();
    }
    if (!active || !thread) return;

    const root = document.querySelector('[role="main"]') || document.body;
    if (!root) return;
    const links = [];
    for (const a of root.querySelectorAll("a[href]")) {
      const href = itemHref(a);
      if (href) links.push({ node: a, href });
    }
    if (!links.length) return;
    // The first scan that finds links sets the baseline. A thread can still be
    // rendering then, so this errs towards "history", never towards "new".
    const firstLook = lastLink === null;

    // Walk links and timestamps together in page order; each link takes the
    // last timestamp above it.
    const marks = [...stampsIn(root).map(s => ({ ...s, stamp: true })), ...links];
    marks.sort((a, b) => a.node === b.node ? 0 : before(a.node, b.node) ? -1 : 1);

    const prevLast = lastLink && lastLink.isConnected ? lastLink : null;
    const batch = [];
    let stampTs = 0;
    for (const m of marks) {
      if (m.stamp) { stampTs = m.ts; continue; }
      let ts = stampTs;
      if (!ts && !known.has(m.href)) {
        // No timestamp to read. New below everything seen: arriving now.
        // Anything else (first look, or older history loaded above): unknown.
        ts = !firstLook && prevLast && before(prevLast, m.node) ? Date.now() : 0;
      }
      known.add(m.href);
      const had = reported.get(m.href);
      if (had === undefined || (!had && ts)) {
        reported.set(m.href, ts);
        batch.push({ url: m.href, ts });
      }
    }
    lastLink = links[links.length - 1].node;
    if (batch.length) chrome.runtime.sendMessage({ type: "dmItems", items: batch }).catch(() => {});
  }

  let timer = null;
  const soon = () => { clearTimeout(timer); timer = setTimeout(scan, 600); };

  function applySettings(s) {
    active = !!(s?.enabled !== false && s?.shorts?.allowSharedLinks &&
      Number(s?.shorts?.sharedWindowHours) > 0);
    soon();
  }

  chrome.storage.local.get("settings", ({ settings }) => applySettings(settings));
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.settings) applySettings(c.settings.newValue);
  });
  const start = () => {
    if (!document.body) return requestAnimationFrame(start);
    new MutationObserver(soon).observe(document.body, { childList: true, subtree: true });
    soon();
  };
  start();
  // These are single-page apps: switching conversations doesn't reload.
  let href = location.href;
  setInterval(() => { if (location.href !== href) { href = location.href; soon(); } }, 1000);
})();
