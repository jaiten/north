// North — DM item reader
// Reads dated links and media cards from an open conversation while the
// recent-shares window is on. Links without a readable send time stay locked.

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
  function parseStamp(raw, now = Date.now(), locale = "en", dayFirst = false) {
    if (!raw) return null;
    let t = String(raw).trim().toLowerCase().replace(/\s+/g, " ");
    if (t.length < 2 || t.length > 48) return null;
    if (!/^en\b/i.test(locale)) t = toEnglish(t, locale);
    if (t === null) return null;
    t = t.replace(/^(sent|received)(?: at)?\s+/, "").replace(/[•·]/g, " ").trim();

    if (t === "now" || t === "just now") return now;
    let m = t.match(/^(\d{1,3})\s*([a-z]+)( ago)?$/);
    if (m && UNIT_MS[m[2]]) return now - Number(m[1]) * UNIT_MS[m[2]];
    m = t.match(/^an? (\w+) ago$/);
    if (m && UNIT_MS[m[1]]) return now - UNIT_MS[m[1]];

    let rest = t;
    const take = re => { const r = rest.match(re); if (r) rest = rest.replace(r[0], " "); return r; };

    // Numeric dates go first, before "07.12" in "07.12.2026" can pass for a
    // time: 2026-12-07, 12/7/26 (month first unless the locale or the
    // numbers say the day comes first).
    let ymd = null;
    const iso = take(/\b(\d{4})-(\d{1,2})-(\d{1,2})(?=t|\b)t?/);
    if (iso) ymd = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
    else {
      const nd = take(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/);
      if (nd) {
        let a = Number(nd[1]), b = Number(nd[2]);
        if (a > 12 || (dayFirst && b <= 12)) [a, b] = [b, a];
        const y = Number(nd[3]);
        ymd = [y < 100 ? 2000 + y : y, a - 1, b];
      }
    }
    if (ymd && (ymd[1] < 0 || ymd[1] > 11 || ymd[2] < 1 || ymd[2] > 31)) return null;

    let hh = null, mm = 0;
    const tm = take(/\b(\d{1,2})[:.](\d{2})(?:\s*([ap])\.?\s?m\b\.?)?/) ||
               take(/\b(\d{1,2})\s*([ap])\.?\s?m\b\.?/);
    if (tm) {
      const hasMin = tm.length === 4;
      hh = Number(tm[1]);
      mm = hasMin ? Number(tm[2]) : 0;
      const ap = hasMin ? tm[3] : tm[2];
      if (ap && (hh < 1 || hh > 12)) return null;
      if (ap) { if (hh === 12) hh = 0; if (ap === "p") hh += 12; }
      if (hh > 23 || mm > 59) return null;
    }

    const d = new Date(now);
    d.setSeconds(0, 0);
    let dated = false;
    if (ymd) {
      d.setFullYear(...ymd);
      dated = true;
      take(WEEKDAY_RE); // "Thu, 12/3/26": the weekday only repeats the date
    } else if (take(/\btoday\b/)) dated = true;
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
        take(WEEKDAY_RE); // "Thu, Dec 3 at 4:12 PM"
      } else {
        const wd = take(WEEKDAY_RE);
        if (wd) {
          // A weekday with a time can be today if that time has passed.
          let back = (d.getDay() - WEEKDAY[wd[1]] + 7) % 7;
          if (back === 0 && (hh === null || hh * 60 + mm > d.getHours() * 60 + d.getMinutes())) back = 7;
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
    if (!dated && ts > now) {
      d.setDate(d.getDate() - 1);
      ts = d.getTime();
    }
    if (ts > now + 60e3) return null;
    return Math.min(ts, now);
  }

  // --- Other languages -------------------------------------------------------
  // The browser already knows how every language writes months, weekdays,
  // "yesterday" and "5 min ago". Those words are swapped for English ones and
  // the parser above does the rest, including refusing anything left over.

  const quote = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const clean = s => s.toLowerCase().replace(/\s+/g, " ").trim();
  // \b only knows a-z, so word edges are spelled out for every alphabet.
  const word = (src, flags = "gu") => new RegExp(`(?<![\\p{L}\\p{M}])(?:${src})(?![\\p{L}\\p{M}])`, flags);
  const oneOf = map => [...map.keys()].sort((a, b) => b.length - a.length).map(quote).join("|");
  const dictionaries = new Map();

  function dictionary(locale) {
    if (dictionaries.has(locale)) return dictionaries.get(locale);
    let d = null;
    try {
      const months = new Map(), weekdays = new Map(), days = new Map(), ago = new Map(), joins = new Set();
      const monthNames = Object.keys(MONTH).filter(m => m.length === 3);
      const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
      const add = (map, name, value) => {
        name = clean(name).replace(/\.$/, "");
        if (name && !/^\d+$/.test(name) && !map.has(name)) map.set(name, value);
      };
      for (const style of ["long", "short"]) {
        // Asked for with a day beside it: many languages change the ending.
        const md = new Intl.DateTimeFormat(locale, { month: style, day: "numeric", hour: "numeric", minute: "numeric" });
        for (let m = 0; m < 12; m++) {
          for (const p of md.formatToParts(new Date(2026, m, 15, 15, 42))) {
            if (p.type === "month") add(months, p.value, monthNames[m]);
            if (p.type === "literal") for (const w of p.value.match(/\p{L}+/gu) || []) joins.add(w.toLowerCase());
          }
          add(months, new Intl.DateTimeFormat(locale, { month: style }).format(new Date(2026, m, 15)), monthNames[m]);
        }
        const wd = new Intl.DateTimeFormat(locale, { weekday: style });
        for (let i = 0; i < 7; i++) add(weekdays, wd.format(new Date(2026, 1, 1 + i)), dayNames[i]); // 1 Feb 2026 is a Sunday
      }
      for (const style of ["long", "short", "narrow"]) {
        const rel = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style });
        add(days, rel.format(0, "day"), "today");
        add(days, rel.format(-1, "day"), "yesterday");
        add(days, rel.format(0, "second"), "now");
        for (const unit of ["second", "minute", "hour", "day", "week"]) {
          const plain = new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: style });
          const past = new Intl.RelativeTimeFormat(locale, { style });
          // Several counts, because plurals differ: 1, 2, 5 and 21 in Russian.
          for (const n of [1, 2, 5, 11, 21]) {
            for (const text of [plain.format(n), past.format(-n, unit)]) {
              const form = clean(text).replace(/\d+/, "#");
              if (form.includes("#") && !ago.has(form)) ago.set(form, unit);
            }
          }
        }
      }
      d = { months, weekdays, days, joins,
        ago: [...ago].map(([form, unit]) => [new RegExp("^" + quote(form).replace("#", "(\\d{1,3})") + "$", "u"), unit]) };
    } catch { /* a language this browser doesn't know */ }
    dictionaries.set(locale, d);
    return d;
  }

  /** The same timestamp with English words in it, or null if it's ambiguous. */
  function toEnglish(t, locale) {
    const d = dictionary(locale);
    if (!d) return t;
    for (const [re, unit] of d.ago) {
      const m = t.match(re);
      if (m) return `${m[1]} ${unit}s ago`;
    }
    // "5.11." is a day and a month here, not five past… eleven.
    if (/\d\.\d{1,2}\.(?!\d)/.test(t)) return null;
    if (/^(ja|zh|ko)\b/i.test(locale)) {
      t = t.replace(/(?:(\d{4})[年년]\s*)?(\d{1,2})[月월]\s*(\d{1,2})[日일]/u, (_, y, m, day) =>
        ` ${Object.keys(MONTH).filter(k => k.length === 3)[m - 1] || "?"} ${day}${y ? " " + y : ""} `)
        .replace(/(午前|上午|오전|午後|下午|오후)\s*(\d{1,2}:\d{2})/u, (_, half, time) =>
          `${time} ${/午前|上午|오전/.test(half) ? "am" : "pm"}`);
      for (const map of [d.days, d.weekdays]) {
        t = t.replace(new RegExp(oneOf(map), "gu"), w => ` ${map.get(w)} `);
      }
      return clean(t.replace(/[()（）]/g, " "));
    }
    t = t.replace(/\b(\d{1,2})\s?h\s?(\d{2})\b/, "$1:$2"); // 15h42
    // Months only count beside a day number: "mar 15:42" in Spanish is Tuesday.
    const month = `(${oneOf(d.months)})\\.?`;
    const join = "(?:de|di|of)?\\s*";
    t = t.replace(word(`(\\d{1,2})\\.?º?\\s*${join}${month}(?:\\s+${join}(\\d{4}))?`, "u"),
      (_, day, m, y) => `${d.months.get(m)} ${day}${y ? " " + y : ""}`);
    for (const map of [d.days, d.weekdays]) {
      t = t.replace(word(`(${oneOf(map)})\\.?`), (_, w) => map.get(w));
    }
    if (d.joins.size) t = t.replace(word([...d.joins].filter(w => !/^[ap]m$/.test(w)).map(quote).join("|") || "(?!)"), " ");
    return clean(t);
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

  // The worker checks exact item routes. Look for URLs on links, linked
  // previews and media cards with a URL exposed on their button.
  const LINKS = "a[href], [data-href], [data-url]";
  const ITEM_HOSTS = /(^|\.)(instagram|youtube|facebook)\.com$/;
  const IG_ITEM = /^\/(?:[\w.]+\/)?(?:reels?|p|tv)\/(?!audio\/?$|related\/?$|trending\/?$)[\w-]+\/?$/;
  const IG_STORY = /^\/stories\/(?!highlights\/)[\w.]+\/\d+\/?$/;
  const ITEM_PATH = /^\/(?:reel|shorts)\/[\w-]+\/?$/;
  const MESSAGE_ROW = '[data-message-id], [data-testid="message-row"], [role="row"]';
  const OUTGOING = '[data-message-direction="outgoing"], [data-is-outgoing="true"], [aria-label="You sent" i], [aria-label^="You sent " i]';
  const NON_TIMESTAMP = `${LINKS}, button, [role="button"], [contenteditable], [data-testid="message-text"], ${OUTGOING}`;
  const DATED = "time, [data-timestamp], [data-message-timestamp]";
  const CHROME = 'nav, header, [role="navigation"], [role="complementary"]';

  function itemHref(el) {
    const raw = el.getAttribute("href") || el.getAttribute("data-href") || el.getAttribute("data-url");
    if (!raw) return null;
    try {
      let u = new URL(raw, location.href);
      if ((u.hostname === "l.instagram.com" && u.pathname === "/") ||
          (/^(l|lm)\.facebook\.com$/.test(u.hostname) && u.pathname === "/l.php")) {
        u = new URL(u.searchParams.get("u"));
      }
      if (!/^https?:$/.test(u.protocol) || !ITEM_HOSTS.test(u.hostname)) return null;
      const path = u.pathname;
      const isItem = /(^|\.)instagram\.com$/.test(u.hostname)
        ? IG_ITEM.test(path) || IG_STORY.test(path)
        : ITEM_PATH.test(path);
      return isItem ? u.origin + path : null;
    } catch { return null; }
  }

  function readTime(node, now) {
    const raw = node.getAttribute("datetime") || node.getAttribute("data-message-timestamp") ||
      node.getAttribute("data-timestamp");
    if (raw) {
      const ts = /^\d{10}(?:\d{3})?$/.test(raw)
        ? Number(raw) * (raw.length === 10 ? 1000 : 1)
        : /^\d{4}-\d{2}-\d{2}/.test(raw) ? Date.parse(raw) : NaN;
      if (Number.isFinite(ts)) return ts <= now ? ts : null;
    }
    return readableStamp(node, node.getAttribute("title") || node.textContent, now);
  }

  // Whether numeric dates read 31/12 rather than 12/31. A page in English
  // doesn't say which English, so there the browser's own setting decides.
  const dayFirst = new Map();
  function dayFirstIn(locale) {
    const key = /^en\b/i.test(locale) ? undefined : locale;
    if (!dayFirst.has(key)) {
      let first = false;
      try {
        const parts = new Intl.DateTimeFormat(key, { day: "numeric", month: "numeric" })
          .formatToParts(new Date(2000, 11, 31)).map(p => p.type);
        first = parts.indexOf("day") < parts.indexOf("month");
      } catch { /* a language this browser doesn't know */ }
      dayFirst.set(key, first);
    }
    return dayFirst.get(key);
  }
  const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const readStamps = new WeakMap();
  let active = false;
  let thread = null;
  let reported = new Map();

  function readableStamp(node, raw, now) {
    const locale = document.documentElement.lang || navigator.language;
    const ts = parseStamp(raw, now, locale, dayFirstIn(locale));
    if (ts === null) return null;
    // Re-reading "5m ago" during a re-render must never refresh the same
    // timestamp. A newly rendered message has its own timestamp element.
    const previous = readStamps.get(node);
    if (previous?.raw === raw) return previous.ts;
    readStamps.set(node, { raw, ts });
    return ts;
  }

  function stampsIn(root, now) {
    const out = [];
    for (const el of root.querySelectorAll(DATED)) {
      if (el.closest(`${NON_TIMESTAMP}, ${CHROME}`)) continue;
      const ts = readTime(el, now);
      if (ts) out.push({ node: el, ts });
    }
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const raw = n.nodeValue?.trim();
      const parent = n.parentElement;
      if (!raw || raw.length > 48 || parent?.closest(`${DATED}, ${NON_TIMESTAMP}, ${CHROME}`)) continue;
      // A group timestamp is a standalone label. Ignore isolated date words
      // surrounded by other text, such as a date mentioned inside a message.
      if (parent?.textContent.trim() !== raw) continue;
      const ts = readableStamp(n, raw, now);
      if (ts) out.push({ node: n, ts });
    }
    return out;
  }

  /**
   * When each node's message was sent: its own row's timestamp, or else the
   * nearest timestamp above it in the conversation. Undated nodes are left out.
   */
  function sentTimes(root, nodes, now) {
    const stamps = stampsIn(root, now);
    const rowStamps = new Map();
    for (const { node, ts } of stamps) {
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const row = el?.closest(MESSAGE_ROW);
      if (row) rowStamps.set(row, ts);
    }
    const marks = [...stamps, ...nodes.map(node => ({ node }))];
    marks.sort((a, b) => a.node === b.node ? 0 : before(a.node, b.node) ? -1 : 1);
    const out = new Map();
    let stampTs = 0;
    for (const { node, ts } of marks) {
      if (ts) { stampTs = ts; continue; }
      const sentAt = rowStamps.get(node.closest(MESSAGE_ROW)) || stampTs;
      if (sentAt) out.set(node, sentAt);
    }
    return out;
  }

  const conversationRoot = () => document.querySelector('main, [role="main"]') || document.body;

  async function scan(clickedUrl = null) {
    const key = threadKey();
    if (key !== thread) {
      thread = key;
      reported = new Map();
    }
    if (!active || !thread) return;

    const root = conversationRoot();
    if (!root) return;
    const links = [];
    for (const node of root.querySelectorAll(LINKS)) {
      if (node.closest(`${CHROME}, ${OUTGOING}`) || node.closest(MESSAGE_ROW)?.querySelector(OUTGOING)) continue;
      const href = itemHref(node);
      if (href) links.push({ node, href });
    }
    if (!links.length) return;

    const times = sentTimes(root, links.map(l => l.node), Date.now());
    const batch = new Map();
    for (const { node, href } of links) {
      const sentAt = times.get(node);
      if (sentAt && sentAt > (reported.get(href) || 0) && sentAt > (batch.get(href) || 0)) {
        batch.set(href, sentAt);
      }
    }
    if (!batch.size) return;
    // Put the clicked item last so that it is included even in a long thread.
    if (batch.has(clickedUrl)) {
      const ts = batch.get(clickedUrl);
      batch.delete(clickedUrl);
      batch.set(clickedUrl, ts);
    }
    const items = Array.from(batch, ([url, ts]) => ({ url, ts })).slice(-500);
    const threadReports = reported;
    try {
      const result = await chrome.runtime.sendMessage({ type: "dmItems", items });
      if (!result?.ok) return;
      for (const { url, ts } of items) {
        threadReports.set(url, Math.max(ts, threadReports.get(url) || 0));
      }
    } catch { /* the next scan can retry */ }
  }

  // Open a DM share at its permalink so Instagram's in-thread viewer and
  // its next-item controls can't remain open under an allowed inbox address.
  // Wait for the worker to record the item before navigating to that address.
  //
  // Instagram usually draws a shared reel or post as a card with no link on
  // it at all: the address of the item only appears once Instagram navigates
  // there itself. For those, report when the clicked message was sent; the
  // worker pairs it with the item address that this tab opens next.
  document.addEventListener("click", async event => {
    if (!active || !threadKey()?.startsWith("ig:") || event.defaultPrevented ||
        event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.(LINKS);
    const href = link && itemHref(link);
    if (!href) return reportOpen(event.target);
    if (!/(^|\.)instagram\.com$/.test(new URL(href).hostname)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const target = link.target === "_blank" ? window.open("about:blank", "_blank") : null;
    if (target) target.opener = null;
    const original = location.href;
    await scan(href);
    // Keep query parameters (such as the selected carousel slide) on the
    // original permalink. Wrapped links use the verified destination.
    const raw = link.getAttribute("href");
    const originalLink = raw ? new URL(raw, original) : null;
    const destination = originalLink && originalLink.origin + originalLink.pathname === href
      ? originalLink.href : href;
    if (target) {
      if (!target.closed) target.location.replace(destination);
    } else if (location.href === original) {
      location.assign(destination);
    }
  }, true);

  function reportOpen(target) {
    const el = target?.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
    const root = conversationRoot();
    if (!el || !root?.contains(el) || el.closest(`${CHROME}, ${OUTGOING}, [contenteditable]`) ||
        el.closest(MESSAGE_ROW)?.querySelector(OUTGOING)) return;
    // Only something that can show media: a card, an image or a video.
    const card = el.closest('[role="button"], [role="link"], [tabindex]') || el;
    if (!card.matches("img, video") && !card.querySelector("img, video")) return;
    const ts = sentTimes(root, [card], Date.now()).get(card);
    if (!ts) return;
    chrome.runtime.sendMessage({ type: "dmOpen", ts }).catch(() => {});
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
    new MutationObserver(soon).observe(document.body, {
      childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ["datetime", "href", "data-href", "data-url", "data-timestamp", "data-message-timestamp"]
    });
    soon();
  };
  start();
  // These are single-page apps: switching conversations doesn't reload.
  let href = location.href;
  setInterval(() => { if (location.href !== href) { href = location.href; soon(); } }, 1000);
})();
