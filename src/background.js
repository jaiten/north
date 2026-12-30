// North — Focus Companion
// Background service worker: rules engine, time tracking, schedules, unlocks.

// ---------------------------------------------------------------------------
// Defaults & storage
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS = {
  enabled: true,
  theme: "light",             // "light" | "dark" — cosmetic, applies to all North pages
  strict: {
    enabled: true,
    waitSeconds: 30,          // how long you must wait before the challenge
    challenge: "journal",     // "journal" | "phrase" | "math" — journal is always part of it
    maxUnlockMinutes: 15
  },
  buddy: {
    enabled: true,            // nudges: block-page lines, low-budget warnings, session notes
    tone: "kind",             // "kind" | "tough"
    badge: true,              // today's blocked count on the toolbar icon
    weekly: false             // opt-in Sunday evening summary
  },
  shorts: {
    enabled: true,            // block ALL short-form content everywhere
    blockTikTokEntirely: true,
    allowSharedLinks: true,   // a single reel/short opened from outside the platform plays
    // 0 = one item at a time (the per-conversation lane below). Otherwise every
    // reel, short or post that arrived in a DM within the last N hours opens,
    // for as long as it stays inside that window. Swiping still can't leave it.
    sharedWindowHours: 0
  },
  // Profile pages on sites that would otherwise block them (messages-only
  // modes, TikTok when it's blocked as short video). The bio, the counts and the
  // grid are visible; the reels and posts in it still don't open.
  profiles: { allow: false },
  // Messages-only modes: DMs stay open, the feed disappears (user opts in)
  messagesOnly: { instagram: false, linkedin: false, facebook: false, x: false },
  // One-time free reversals, keyed by control id. A protection you switched on
  // before you knew what it did can be switched off once without the wait; the
  // key is set the moment that pass is spent, and never cleared. Only the
  // controls in FREE_FIRST_UNDO (options.js) are eligible.
  freeUndoUsed: {},
  // Lighter cleanups: trim the bait without blocking the site
  linkedin: { tidyNav: true },     // hide Home + My Network in the navbar
  twitch: { cleanHome: true },     // calm front page, no recommended channels
  news: { declutter: false },      // strip recommended/trending rails on news outlets
  lockdownAllow: [],          // the only sites reachable during a lockdown
  adultBlock: true,           // category block, always on — enforced in saveSettings and evaluate
  keywords: [],               // blocked keywords (URL + page title)
  youtube: {
    hideSidebar: true,        // the whole left rail; search stays, direct URLs still work
    hideExplore: true,        // legacy: sidebar Movies & TV, Music, Live links (when sidebar shown)
    hideHomeFeed: false,
    calmHomeFeed: false,      // keep only the first 3 recs, drop the chip bar
    hideRelated: false,
    theatreMode: true,        // with related hidden, open the player wide to fill the gap
    hideComments: false,
    fullscreenComments: true, // scrolling down in fullscreen opens the comments, not more videos
    hideSubscriptions: false,
    titleKeywords: [],        // hide videos whose title/channel matches
    topicMode: false,         // only show videos matching allowedKeywords
    allowedKeywords: []
  },
  betterPlaces: [
    { label: "Khan Academy", url: "https://www.khanacademy.org" },
    { label: "A random Wikipedia article", url: "https://en.wikipedia.org/wiki/Special:Random" },
    { label: "freeCodeCamp", url: "https://www.freecodecamp.org/learn" },
    { label: "A free classic book", url: "https://www.gutenberg.org/ebooks/search/?sort_order=downloads" },
    { label: "Duolingo", url: "https://www.duolingo.com" },
    { label: "MIT OpenCourseWare", url: "https://ocw.mit.edu" },
    { label: "A TED talk", url: "https://www.ted.com/talks" },
    { label: "Typing practice", url: "https://www.keybr.com" },
    { label: "A maths problem to chew on", url: "https://projecteuler.net/archives" }
  ],
  // Empty on purpose: nothing is blocked until the user chooses it.
  sites: []
};

let cache = { settings: null, unlocks: {}, focus: null, lockdown: null, pause: null };

async function getSettings() {
  if (cache.settings) return cache.settings;
  const { settings } = await chrome.storage.local.get("settings");
  const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), settings || {});
  // Migration: instagramDmOnly predates the per-site messagesOnly object.
  if (merged.instagramDmOnly) {
    merged.messagesOnly.instagram = true;
    delete merged.instagramDmOnly;
  }
  cache.settings = merged;
  return cache.settings;
}

async function saveSettings(settings) {
  cache.settings = settings;
  await chrome.storage.local.set({ settings });
}

function deepMerge(base, extra) {
  for (const k of Object.keys(extra || {})) {
    if (extra[k] && typeof extra[k] === "object" && !Array.isArray(extra[k]) &&
        base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
      deepMerge(base[k], extra[k]);
    } else {
      base[k] = extra[k];
    }
  }
  return base;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.settings) cache.settings = null;
  if (changes.unlocks) cache.unlocks = changes.unlocks.newValue || {};
  if (changes.focus) cache.focus = changes.focus.newValue || null;
  if (changes.lockdown) cache.lockdown = changes.lockdown.newValue || null;
  if (changes.pause) cache.pause = changes.pause.newValue || null;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const dateKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function domainMatches(host, pattern) {
  pattern = pattern.replace(/^www\./, "").toLowerCase();
  host = host.toLowerCase();
  return host === pattern || host.endsWith("." + pattern);
}

function minutesNow(d = new Date()) { return d.getHours() * 60 + d.getMinutes(); }

function parseHM(s) {
  const [h, m] = (s || "0:0").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function inSchedule(scheduleList, d = new Date()) {
  if (!scheduleList || !scheduleList.length) return false;
  const day = d.getDay();
  const now = minutesNow(d);
  return scheduleList.some(w => {
    if (!w.days) return false;
    const start = parseHM(w.start), end = parseHM(w.end);
    if (start < end) return w.days.includes(day) && now >= start && now < end;
    // Overnight, e.g. 22:00–06:00. The hours after midnight belong to the day
    // the window opened: Friday's window still holds at 2am on Saturday.
    // Equal times mean the full 24 hours.
    return (w.days.includes(day) && now >= start) ||
      (w.days.includes((day + 6) % 7) && now < end);
  });
}

// Usage and stats are read, changed and written back. Two of those at once lose
// one of the writes, so they take turns.
let writeQueue = Promise.resolve();
function inTurn(fn) {
  const run = writeQueue.then(fn);
  writeQueue = run.catch(() => {});
  return run;
}

// The browser stops this worker after about 30 seconds without events, and
// every variable in this file goes with it. Whatever has to outlive that, but
// not the browser session, is kept here.
const session = {
  async get(key) {
    try { return (await chrome.storage.session.get(key))[key]; } catch { return undefined; }
  },
  async set(key, value) {
    try { await chrome.storage.session.set({ [key]: value }); } catch { /* unavailable */ }
  }
};

// ---------------------------------------------------------------------------
// Short-form content detection
// ---------------------------------------------------------------------------

/**
 * "Copy link" addresses such as instagram.com/share/reel/<token>. They only
 * redirect to the real item, and the token isn't the item's id, so they pass
 * through and the address they lead to is the one that gets judged.
 */
function isShareRedirect(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return (domainMatches(u.hostname, "instagram.com") || domainMatches(u.hostname, "facebook.com")) &&
    /^\/share\/[^/]/.test(u.pathname);
}

function isShortForm(url, settings) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  const path = u.pathname.toLowerCase();
  if (isShareRedirect(url)) return false;

  if (host.endsWith("youtube.com") && /^\/shorts(\/|$)/.test(path)) return true;
  // A channel's Shorts tab is the same feed under a different address.
  if (host.endsWith("youtube.com") && /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/shorts/.test(path)) return true;
  // Whole segments: /reels and /reel/<id>, not an account called "reelsmith".
  if (host.endsWith("instagram.com") && /^\/reels?(\/|$)/.test(path)) return true;
  // Instagram also serves reels under the author's name: /natgeo/reel/<id>/.
  if (host.endsWith("instagram.com") && /^\/[\w.]+\/reels?\//.test(path)) return true;
  if (host.endsWith("facebook.com") && /^\/(reels?|watch\/reels)(\/|$)/.test(path)) return true;
  if (host.endsWith("snapchat.com") && /^\/spotlight(\/|$)/.test(path)) return true;
  if (host.endsWith("tiktok.com") && settings.shorts.blockTikTokEntirely) {
    // With profiles allowed, an account's front page opens; its videos don't.
    if (settings.profiles?.allow && /^\/@[\w.-]+\/?$/.test(u.pathname)) return false;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Adult content (category block — never unlockable)
// ---------------------------------------------------------------------------

const ADULT_DOMAINS = [
  "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com",
  "youporn.com", "spankbang.com", "eporner.com", "rule34.xxx", "onlyfans.com",
  "fansly.com", "chaturbate.com", "stripchat.com", "bongacams.com",
  "livejasmin.com", "myfreecams.com", "cam4.com", "motherless.com",
  "tnaflix.com", "hclips.com", "beeg.com", "porntrex.com", "hqporner.com",
  "youjizz.com", "brazzers.com", "adulttime.com", "nhentai.net",
  "e-hentai.org", "hanime.tv", "f95zone.to", "literotica.com", "fapello.com"
];

// Domains only. This used to also scan every URL and page title for explicit
// keywords, which flagged ordinary pages (Google Docs links carry long random
// ids, and doc titles like "Milford" contain "milf"). A host match can't
// misfire on someone else's site.
function isAdult(url) {
  return ADULT_DOMAINS.some(d => domainMatches(hostnameOf(url), d));
}

// ---------------------------------------------------------------------------
// Shared-link pass: a friend sends you one reel/short/post. That one item
// plays for a few minutes. Granted when the item is opened from OUTSIDE the
// platform (another app, a pasted link) or from a DM conversation. Swiping to
// the next item is blocked because the pass is locked to the exact item id.
//
// Anti-abuse. A pass lasts PASS_MINUTES and dies the moment you navigate away
// from the item, so Back doesn't replay it. An item only ever gets one pass in
// its life: re-opening something you've already watched is an old message, not
// a new one, and old messages are how a feed gets rebuilt one link at a time.
// Beyond that the limits depend on where the link came from:
//
//   • From a DM: the cooldown is per conversation, not global. Three people
//     sending you something while you were away should open as three items,
//     not one — but each of them gets one item per GRANT_COOLDOWN_MINUTES, so
//     a thread full of reels still can't be scrolled through.
//   • From anywhere else (a pasted link, another app): one new pass every
//     GRANT_COOLDOWN_MINUTES, globally, as before.
//
// Whether a message is unread is not something the URL can tell us, and the
// DM page's own DOM is not a thing to trust for a permission check. "One per
// conversation, and never the same item twice" is the honest approximation.
// ---------------------------------------------------------------------------

const PASS_MINUTES = 5;
const GRANT_COOLDOWN_MINUTES = 10;
const SPENT_TTL_DAYS = 7;     // how long an item stays "already watched"
const SPENT_MAX = 300;        // and how many we keep at most

const tabNav = new Map(); // tabId -> { lastUrl, ytTime }

// Where each tab last was decides whether a link came from a conversation, the
// feed or outside. Losing that when the worker sleeps would lock out a friend's
// post and let feed shorts through, so it's restored before anything is judged.
const navReady = session.get("tabUrls").then(urls => {
  for (const [id, lastUrl] of Object.entries(urls || {})) {
    if (!tabNav.has(Number(id))) tabNav.set(Number(id), { lastUrl });
  }
});
function saveTabUrls() {
  return session.set("tabUrls", Object.fromEntries(
    [...tabNav].filter(([, nav]) => nav.lastUrl).map(([id, nav]) => [id, nav.lastUrl])));
}

let passCache = null;
async function getPassState() {
  if (!passCache) {
    const { sharePass = {} } = await chrome.storage.local.get("sharePass");
    // Several listeners check the same page at once. They have to share one
    // copy, or a pass the first one grants is invisible to the next.
    passCache ||= {
      lastGrant: sharePass.lastGrant || 0,
      items: sharePass.items || {},      // itemId -> pass expiry
      spent: sharePass.spent || {},      // itemId -> when its pass was granted
      threads: sharePass.threads || {}   // conversation key -> last grant
    };
  }
  return passCache;
}

/**
 * The conversation a navigation came from, as a stable key — "ig:t/17842…",
 * or "ig:inbox" when the thread id isn't in the URL yet. null when the page
 * isn't a DM page at all.
 */
function dmThreadOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  const path = u.pathname;
  let m;
  if (domainMatches(host, "instagram.com") && /^\/direct(?:\/|$)/.test(path)) {
    return (m = path.match(/^\/direct\/t\/([\w.-]+)/)) ? `ig:${m[1]}` : "ig:inbox";
  }
  if (domainMatches(host, "facebook.com") && /^\/messages(?:\/|$)/.test(path)) {
    return (m = path.match(/^\/messages\/(?:t|e2ee\/t)\/([\w.-]+)/)) ? `fb:${m[1]}` : "fb:inbox";
  }
  if (domainMatches(host, "messenger.com")) {
    return (m = path.match(/^\/(?:e2ee\/)?t\/([\w.-]+)/)) ? `fb:${m[1]}` : "fb:inbox";
  }
  if (domainMatches(host, "x.com") && /^\/messages(?:\/|$)/.test(path)) {
    return (m = path.match(/^\/messages\/([\w.-]+)/)) ? `x:${m[1]}` : "x:inbox";
  }
  if (domainMatches(host, "linkedin.com") && /^\/messaging(?:\/|$)/.test(path)) {
    return (m = path.match(/^\/messaging\/thread\/([\w.-]+)/)) ? `li:${m[1]}` : "li:inbox";
  }
  return null;
}

/** Keep the "already watched" list from growing without bound. */
function pruneSpent(spent) {
  const cutoff = Date.now() - SPENT_TTL_DAYS * 86400e3;
  for (const [id, ts] of Object.entries(spent)) {
    if (ts < cutoff) delete spent[id];
  }
  const ids = Object.keys(spent);
  if (ids.length > SPENT_MAX) {
    ids.sort((a, b) => spent[a] - spent[b])
      .slice(0, ids.length - SPENT_MAX)
      .forEach(id => delete spent[id]);
  }
}

function shortFormItem(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (isShareRedirect(url)) return null;
  const host = u.hostname;
  const path = u.pathname;
  let m;
  if (domainMatches(host, "youtube.com") && (m = path.match(/^\/shorts\/([\w-]+)\/?$/))) {
    return { platform: "yt", id: m[1], kind: "short" };
  }
  if (domainMatches(host, "instagram.com")) {
    // Instagram can open the same media code under /p/, /reel/ or /tv/.
    if ((m = path.match(/^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)\/?$/))) {
      // /p/related and /reels/audio are discovery pages, not media codes.
      if (/^(audio|related|trending)$/i.test(m[2])) return null;
      const kind = m[1] === "p" ? "post" : m[1] === "tv" ? "video" : "reel";
      return { platform: "ig", id: m[2], kind, dmOnlySource: kind !== "reel" };
    }
    if ((m = path.match(/^\/stories\/([\w.]+)\/(\d+)\/?$/)) && m[1] !== "highlights") {
      return { platform: "ig", id: `story:${m[1].toLowerCase()}:${m[2]}`, kind: "story", dmOnlySource: true };
    }
  }
  if (domainMatches(host, "facebook.com") && (m = path.match(/^\/reel\/(\d+)\/?$/))) {
    return { platform: "fb", id: m[1], kind: "reel" };
  }
  return null;
}

function rootDomain(host) { return host.split(".").slice(-2).join("."); }

// ---------------------------------------------------------------------------
// Recent shares are granted by exact platform and item, using send times from
// an open conversation. Earlier logs included guessed dates and bare item IDs.
const SENT_KEEP_DAYS = 7;
const SENT_MAX = 500;
const SENT_WINDOWS = [0, 1, 6, 24, 72, 168]; // hours; 0 = one at a time
const sentKey = item => `${item.platform}:${item.id}`;

let sentCache;
let sentWrite = Promise.resolve();
function getSentItems() {
  sentCache ??= chrome.storage.local.get("verifiedSentItems")
    .then(({ verifiedSentItems = {} }) => verifiedSentItems);
  return sentCache;
}

function sharedWindowMs(settings) {
  const h = Number(settings.shorts?.sharedWindowHours) || 0;
  return SENT_WINDOWS.includes(h) ? h * 3600e3 : 0;
}

function recordSentItems(pageUrl, items) {
  const thread = dmThreadOf(pageUrl);
  if (!thread || thread.endsWith(":inbox") || !Array.isArray(items)) return Promise.resolve(0);
  const write = sentWrite.then(async () => {
    const sent = await getSentItems();
    const now = Date.now();
    const cutoff = now - SENT_KEEP_DAYS * 86400e3;
    const next = { ...sent };
    let changed = 0;
    for (const raw of items.slice(-SENT_MAX)) {
      const item = shortFormItem(raw?.url);
      const ts = raw?.ts;
      if (!item || !Number.isFinite(ts) || ts < cutoff || ts > now) continue;
      const key = sentKey(item);
      // A friend can send the same item again with a newer message timestamp.
      if (next[key]?.ts >= ts) continue;
      next[key] = { ts, url: raw.url, platform: item.platform, kind: item.kind };
      changed++;
    }
    if (!changed) return 0;
    const verifiedSentItems = Object.fromEntries(Object.entries(next)
      .filter(([, entry]) => entry.ts >= cutoff)
      .sort((a, b) => b[1].ts - a[1].ts)
      .slice(0, SENT_MAX));
    await chrome.storage.local.set({ verifiedSentItems });
    sentCache = Promise.resolve(verifiedSentItems);
    return changed;
  });
  sentWrite = write.catch(() => {});
  return write;
}

/** Items sent inside the user's window, newest first — the popup's list. */
async function recentSentItems(settings) {
  const win = sharedWindowMs(settings);
  if (!win || !settings.shorts.allowSharedLinks) return [];
  const sent = await getSentItems();
  const since = Date.now() - win;
  return Object.entries(sent)
    .filter(([, v]) => v.ts && v.ts >= since)
    .sort((a, b) => b[1].ts - a[1].ts)
    .map(([id, v]) => ({ id, ...v }));
}

// A shared card with no link on it: the DM page reports when the clicked
// message was sent, and the item address the same tab opens next, from that
// conversation and within a few seconds, is recorded with that send time.
// One click, one item: Instagram's next-item controls get nothing from it.
const OPEN_GRACE_MS = 5000;
const pendingOpens = new Map(); // tabId -> { thread, pageUrl, ts, at, item? }

function noteDmOpen(tab, ts, settings) {
  const thread = dmThreadOf(tab?.url);
  const now = Date.now();
  if (tab?.id == null || !thread || thread.endsWith(":inbox") || !Number.isFinite(ts) ||
      ts > now || ts < now - sharedWindowMs(settings)) return false;
  pendingOpens.set(tab.id, { thread, pageUrl: tab.url, ts, at: now });
  return true;
}

async function claimDmOpen(tabId, url, item) {
  const prev = tabNav.get(tabId)?.lastUrl;
  const from = prev ? dmThreadOf(prev) : null;
  let open = pendingOpens.get(tabId);
  // Instagram can change the address before the click's report arrives.
  for (let i = 0; !open && from && !from.endsWith(":inbox") && i < 8; i++) {
    await new Promise(r => setTimeout(r, 100));
    open = pendingOpens.get(tabId);
  }
  if (!open || Date.now() - open.at > OPEN_GRACE_MS) return false;
  const key = sentKey(item);
  // The same navigation is checked by several listeners; the first claims it.
  if (open.item) return open.item === key;
  if (open.thread !== from || !open.thread.startsWith(item.platform + ":")) return false;
  open.item = key;
  await recordSentItems(open.pageUrl, [{ url, ts: open.ts }]);
  return true;
}

/**
 * `why.code` is filled in when a genuinely shared item is turned away, so the
 * block page can give the reason: "seen", "window" or "wait:<epoch ms>".
 */
async function sharePassAllows(tabId, url, settings, why = {}) {
  await navReady;
  if (!settings.shorts.allowSharedLinks || tabId == null) return false;
  const item = shortFormItem(url);
  if (!item) return false;

  // "Everything sent to me lately": a dated DM item inside the window opens.
  const win = sharedWindowMs(settings);
  if (win) {
    await sentWrite;
    const hit = (await getSentItems())[sentKey(item)];
    if (hit && hit.ts >= Date.now() - win) return true;
    if (await claimDmOpen(tabId, url, item)) return true;
    // From a conversation the window is the whole rule. A link pasted in or
    // opened from another app has no send time to go by, so it falls through
    // to the one-at-a-time lane below.
    if (dmThreadOf(tabNav.get(tabId)?.lastUrl)) { why.code = "window"; return false; }
  }

  if (item.kind === "story" || item.kind === "video") return false;
  const pass = await getPassState();

  // An active pass for this exact item keeps working (any tab, survives restarts).
  if (pass.items[item.id] && pass.items[item.id] > Date.now()) return true;

  // One pass per item, ever. A second look at the same reel is a re-watch, and
  // re-watching is how the five-minute pass would become an evening.
  if (pass.spent[item.id]) { why.code = "seen"; return false; }

  // Where did this navigation come from?
  const prev = tabNav.get(tabId)?.lastUrl;
  let external = false;
  let thread = null;
  if (!prev) {
    external = true; // fresh tab: opened from another app or a link click
  } else {
    try {
      const prevHost = new URL(prev).hostname.replace(/^www\./, "");
      const curHost = new URL(url).hostname.replace(/^www\./, "");
      external = rootDomain(prevHost) !== rootDomain(curHost);
      thread = dmThreadOf(prev);
    } catch { /* ignore */ }
  }
  const legit = item.dmOnlySource ? !!thread : (external || !!thread);
  if (!legit) return false;

  // Rate limit. A DM carries its own lane, so several people sending you
  // something at once open as several items; everything else shares one lane.
  const cooldown = GRANT_COOLDOWN_MINUTES * 60e3;
  const lastForSource = thread ? (pass.threads[thread] || 0) : (pass.lastGrant || 0);
  if (Date.now() - lastForSource < cooldown) {
    why.code = `wait:${lastForSource + cooldown}`;
    return false;
  }

  for (const k of Object.keys(pass.items)) {
    if (pass.items[k] < Date.now()) delete pass.items[k];
  }
  pass.items[item.id] = Date.now() + PASS_MINUTES * 60e3;
  pass.spent[item.id] = Date.now();
  // The two lanes are independent: a message from a friend shouldn't close the
  // door on a link someone emails you a minute later, or the other way round.
  if (thread) pass.threads[thread] = Date.now();
  else pass.lastGrant = Date.now();
  pruneSpent(pass.spent);
  // Conversations you haven't opened a link from in a while can go too.
  for (const [k, ts] of Object.entries(pass.threads)) {
    if (ts < Date.now() - cooldown) delete pass.threads[k];
  }
  await chrome.storage.local.set({ sharePass: pass });
  return true;
}

// ---------------------------------------------------------------------------
// Messages-only mode: keep the conversations, lose the feed. Per-site.
// The root URL redirects straight to the inbox; auth/legal paths stay open so
// logging in still works.
// ---------------------------------------------------------------------------

const MESSAGES_ONLY = {
  instagram: {
    host: "instagram.com",
    home: "https://www.instagram.com/direct/inbox/",
    allow: ["/direct", "/accounts", "/api", "/login", "/logout",
      "/challenge", "/two_factor", "/static", "/graphql", "/ajax", "/legal"]
  },
  linkedin: {
    host: "linkedin.com",
    home: "https://www.linkedin.com/messaging/",
    allow: ["/messaging", "/jobs", "/job", "/my-items/saved-jobs",
      "/login", "/checkpoint", "/uas",
      "/authwall", "/psettings", "/mypreferences", "/legal", "/help"]
  },
  facebook: {
    host: "facebook.com", // messenger.com is untouched either way
    home: "https://www.facebook.com/messages",
    allow: ["/messages", "/login", "/checkpoint", "/recover", "/settings",
      "/security", "/privacy", "/legal", "/help", "/ajax", "/api"]
  },
  x: {
    host: "x.com",
    home: "https://x.com/messages",
    allow: ["/messages", "/i", "/login", "/logout", "/flow", "/account",
      "/settings", "/tos", "/privacy"]
  }
};

// Profile pages, per site: the account's front page and its follower lists —
// never its posts, reels, stories, or activity feed. First path segments that
// belong to the site itself, not to a person, are listed so "/explore" can't
// pass for a username.
const PROFILE_RESERVED = {
  instagram: new Set(["explore", "reels", "reel", "p", "tv", "stories", "direct", "accounts",
    "about", "legal", "developer", "challenge", "emails", "web", "api", "graphql", "ajax",
    "static", "login", "logout", "create", "your_activity", "notifications", "session",
    "privacy", "terms", "help", "lite", "nametag", "oauth", "directory", "topics", "ar", "sitemap"]),
  x: new Set(["home", "explore", "notifications", "messages", "i", "search", "settings",
    "compose", "login", "logout", "signup", "tos", "privacy", "jobs", "communities", "lists",
    "bookmarks", "premium", "verified-orgs", "account", "hashtag", "intent", "share", "topics"]),
  facebook: new Set(["watch", "reel", "reels", "groups", "marketplace", "gaming", "events",
    "pages", "friends", "stories", "notifications", "bookmarks", "saved", "memories", "search",
    "photo", "photo.php", "video", "videos", "live", "news", "feeds", "messages", "settings",
    "help", "login", "policies", "privacy", "ads", "business", "fundraisers", "jobs", "home.php",
    "story.php", "permalink.php", "share", "sharer", "sharer.php", "dialog", "l.php", "hashtag",
    "places", "games", "menu", "people", "media", "dating", "weather"])
};

function isProfilePath(key, u) {
  const path = u.pathname;
  const seg = path.split("/").filter(Boolean);
  switch (key) {
    case "instagram":
      return /^[a-z0-9._]{1,30}$/i.test(seg[0] || "") && !PROFILE_RESERVED.instagram.has(seg[0].toLowerCase()) &&
        (seg.length === 1 || (seg.length === 2 && ["followers", "following"].includes(seg[1])));
    case "x":
      return /^\w{1,15}$/.test(seg[0] || "") && !PROFILE_RESERVED.x.has(seg[0].toLowerCase()) &&
        (seg.length === 1 || (seg.length === 2 && ["followers", "following", "verified_followers"].includes(seg[1])));
    case "facebook":
      if (path === "/profile.php") return u.searchParams.has("id") && !u.searchParams.has("sk");
      return seg.length === 1 && /^[a-z0-9.]{2,50}$/i.test(seg[0]) && !PROFILE_RESERVED.facebook.has(seg[0].toLowerCase());
    case "linkedin":
      // A person or a company page, plus the profile's own detail overlays.
      // Not /recent-activity: that's a feed with a name on it.
      return /^\/(in|company)\/[^/]+\/?$/.test(path) ||
        /^\/in\/[^/]+\/(details|overlay)\//.test(path) ||
        /^\/company\/[^/]+\/(about|people|jobs)\/?$/.test(path);
  }
  return false;
}

function messagesOnlyVerdict(url, settings) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  for (const [key, site] of Object.entries(MESSAGES_ONLY)) {
    if (!settings.messagesOnly?.[key]) continue;
    if (host !== site.host && !host.endsWith("." + site.host)) continue;
    const path = u.pathname;
    if (path === "/" || path === "") return { redirect: site.home };
    // Whole path segments only: "/i" is X's settings area, not every handle
    // that happens to start with an i.
    if (site.allow.some(p => path === p || path.startsWith(p + "/"))) return null; // allowed
    if (settings.shorts.allowSharedLinks && isShareRedirect(url)) return null; // judged where it lands
    if (settings.profiles?.allow && isProfilePath(key, u)) return null;
    return { block: true, site: site.host, home: site.home };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The one-minute pause: a door, not a light switch.
//
// A brand new user hasn't earned trust in the friction yet, so the first three
// days carry one free pause a day: everything off for exactly one minute, then
// it all comes back on its own. After the third day — or after today's pass is
// spent — the same button still works, but it costs the usual wait and
// challenge. Lockdowns and focus sessions are never pausable; they're the two
// things people ask North to hold for them.
// ---------------------------------------------------------------------------

const PAUSE_MINUTES = 1;
const FREE_PAUSE_DAYS = 3;        // calendar days from install, inclusive
const FREE_PAUSES_PER_DAY = 1;

async function getMeta() {
  const { meta = {} } = await chrome.storage.local.get("meta");
  if (!meta.installedAt) {
    meta.installedAt = Date.now();
    await chrome.storage.local.set({ meta });
  }
  return meta;
}

/** 0 on the day North was installed, 1 the next calendar day, and so on. */
function calendarDaysSince(ts) {
  const a = new Date(ts); a.setHours(0, 0, 0, 0);
  const b = new Date(); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86400e3);
}

async function getPause() {
  if (cache.pause === null) {
    const { pause = { until: 0 } } = await chrome.storage.local.get("pause");
    cache.pause = pause;
  }
  return cache.pause || { until: 0 };
}

async function pauseState() {
  const meta = await getMeta();
  const { pauseUse = {} } = await chrome.storage.local.get("pauseUse");
  const pause = await getPause();
  const dayIndex = calendarDaysSince(meta.installedAt);
  const inTrial = dayIndex >= 0 && dayIndex < FREE_PAUSE_DAYS;
  const usedToday = pauseUse[dateKey()] || 0;
  return {
    minutes: PAUSE_MINUTES,
    active: (pause.until || 0) > Date.now(),
    until: pause.until || 0,
    freeLeft: inTrial ? Math.max(0, FREE_PAUSES_PER_DAY - usedToday) : 0,
    // Days of the free allowance still to come, today included.
    trialDaysLeft: inTrial ? FREE_PAUSE_DAYS - dayIndex : 0
  };
}

/**
 * Start a pause. `free` spends one of the trial passes and is refused when
 * none is left — the caller never gets to decide that for itself.
 */
async function startPause({ free = false } = {}) {
  if ((await getLockdown()).active) return { ok: false, error: "lockdown" };
  if ((await getFocus()).active) return { ok: false, error: "focus" };

  const state = await pauseState();
  if (free) {
    if (!state.freeLeft) return { ok: false, error: "nofree" };
    const { pauseUse = {} } = await chrome.storage.local.get("pauseUse");
    pauseUse[dateKey()] = (pauseUse[dateKey()] || 0) + 1;
    await chrome.storage.local.set({ pauseUse });
  }

  const pause = { until: Date.now() + PAUSE_MINUTES * 60e3, startedAt: Date.now() };
  cache.pause = pause;
  await chrome.storage.local.set({ pause });
  chrome.alarms.create("pause-end", { when: pause.until });
  return { ok: true, until: pause.until, freeLeft: (await pauseState()).freeLeft };
}

/** The minute is up: protection is back, and the open tabs hear about it. */
async function endPause() {
  cache.pause = { until: 0 };
  await chrome.storage.local.set({ pause: { until: 0 } });
  chrome.alarms.clear("pause-end");
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const t of tabs) enforceOnTab(t.id, t.url);
}

// ---------------------------------------------------------------------------
// Core evaluation
// ---------------------------------------------------------------------------

async function getUsageSecondsToday(domainPattern) {
  const key = dateKey();
  const { usage = {} } = await chrome.storage.local.get("usage");
  const today = usage[key] || {};
  let total = 0;
  for (const [host, secs] of Object.entries(today)) {
    if (domainMatches(host, domainPattern)) total += secs;
  }
  return total;
}

async function getUnlocks() {
  if (!cache.unlocks || !Object.keys(cache.unlocks).length) {
    const { unlocks = {} } = await chrome.storage.local.get("unlocks");
    cache.unlocks = unlocks;
  }
  return cache.unlocks;
}

async function getFocus() {
  if (cache.focus === null) {
    const { focus = { active: false } } = await chrome.storage.local.get("focus");
    cache.focus = focus;
  }
  if (cache.focus?.active && cache.focus.until < Date.now()) {
    await completeFocus();
  }
  return cache.focus || { active: false };
}

/**
 * Decide what to do with a URL.
 * @returns {null | {reason, site?, redirect?, detail?}}
 */
async function evaluate(url, { title = "", tabId = null } = {}) {
  if (!/^https?:/i.test(url)) return null;
  const settings = await getSettings();
  // A lockdown outranks the master switch: it has no off switch, and turning
  // North off would be one.
  const lockdown = await getLockdown();
  if (!settings.enabled && !lockdown.active) return null;

  const host = hostnameOf(url);
  if (!host) return null;

  // 0. Adult content — blocked whenever North is on, regardless of any stored flag.
  if (isAdult(url)) {
    return { reason: "adult", site: host };
  }

  // 0.5 Lockdown: allowlist or nothing, no unlocks, no shared passes, until
  // the clock runs out. Allowlisted sites still face the normal rules below.
  if (lockdown.active) {
    const allowed = (settings.lockdownAllow || []).some(p => domainMatches(host, p));
    if (!allowed) return { reason: "lockdown", site: host, detail: String(lockdown.until) };
  }

  const focus = await getFocus();

  // A running pause lifts everything below (adult content and lockdown, above,
  // are never part of the deal). A focus session outranks it.
  if (!focus.active && (await getPause()).until > Date.now()) return null;

  const unlocks = await getUnlocks();
  const unlockedUntil = Object.entries(unlocks)
    .find(([d, until]) => domainMatches(host, d) && until > Date.now());
  const isUnlocked = !!unlockedUntil && !focus.active; // unlocks don't apply during focus

  // An eligible shared item may pass the short-form and DM-only checks.
  // Site rules, keywords and focus still apply.
  const why = {};
  const shared = !focus.active && await sharePassAllows(tabId, url, settings, why);

  // 1. Short-form content — never unlockable, by design.
  if (settings.shorts.enabled && !shared && isShortForm(url, settings)) {
    return { reason: "shorts", site: host, detail: why.code };
  }

  // 2. Messages-only sites.
  if (!isUnlocked && !shared) {
    const v = messagesOnlyVerdict(url, settings);
    if (v?.redirect) return { reason: "msg-redirect", redirect: v.redirect };
    if (v?.block) return { reason: "dmonly", site: v.site, detail: v.home };
  }

  // 3. Keyword blocking (URL + title).
  // A stray "%" makes an address undecodable. That must not throw: an error
  // here would skip every rule below and let the page load.
  let address = url;
  try { address = decodeURIComponent(url.replace(/\+/g, " ")); } catch { /* match it as written */ }
  const haystack = `${url} ${address}`.toLowerCase() + " " + (title || "").toLowerCase();
  const kw = (settings.keywords || []).find(k => k && haystack.includes(k.toLowerCase()));
  if (kw && !isUnlocked) return { reason: "keyword", site: host, detail: kw };

  // 4. Site rules.
  for (const site of settings.sites || []) {
    if (!domainMatches(host, site.pattern)) continue;

    if (focus.active) return { reason: "focus", site: site.pattern };
    if (isUnlocked) return null;

    if (site.mode === "always") return { reason: "blocklist", site: site.pattern };

    if (site.mode === "schedule" && inSchedule(site.schedule)) {
      return { reason: "schedule", site: site.pattern };
    }

    if (site.mode === "limit" && site.limitMins > 0) {
      const used = await getUsageSecondsToday(site.pattern);
      if (used >= site.limitMins * 60) {
        return { reason: "limit", site: site.pattern, detail: String(site.limitMins) };
      }
    }
  }

  return null;
}

// If a YouTube video gets blocked mid-watch (limit ran out), remember where
// playback was so coming back resumes instead of restarting.
function withResumeTime(tabId, url) {
  try {
    const u = new URL(url);
    if (!u.hostname.includes("youtube.com") || u.pathname !== "/watch") return url;
    const vid = u.searchParams.get("v");
    const yt = tabNav.get(tabId)?.ytTime;
    if (vid && yt && yt.videoId === vid && Date.now() - yt.ts < 5 * 60e3 && yt.t > 10) {
      u.searchParams.set("t", Math.max(0, Math.floor(yt.t) - 2) + "s");
      return u.toString();
    }
  } catch { /* ignore */ }
  return url;
}

function blockedPageUrl(verdict, fromUrl) {
  const p = new URLSearchParams({
    reason: verdict.reason,
    site: verdict.site || "",
    detail: verdict.detail || "",
    from: fromUrl
  });
  return chrome.runtime.getURL("pages/blocked.html") + "?" + p.toString();
}

// One navigation fires several webNavigation/tabs events in a burst; dedupe
// so a single blocked visit is redirected and counted once. The two windows
// matter: within BURST_MS it's the same navigation (skip everything), within
// COUNT_MS it's the user re-trying (Back button) — redirect again, but don't
// double-count the stat. Never skip the redirect outside the burst window:
// that's how "press Back twice fast" used to sneak through.
const BURST_MS = 800;
const COUNT_MS = 3000;
const recentBlocks = new Map(); // tabId -> { url, ts }

// A shared-link pass is single-visit: navigating away from the item (to the
// feed, another item, anywhere) expires it immediately. Without this, Back
// would replay the reel for the rest of its 5-minute window.
async function expirePassOnLeave(tabId, url) {
  const prev = tabNav.get(tabId)?.lastUrl;
  if (!prev || prev === url) return;
  const prevItem = shortFormItem(prev);
  if (!prevItem) return;
  const cur = shortFormItem(url);
  if (cur && sentKey(cur) === sentKey(prevItem)) return; // same item, e.g. a query param changed
  const pass = await getPassState();
  if (pass.items[prevItem.id]) {
    delete pass.items[prevItem.id];
    await chrome.storage.local.set({ sharePass: pass });
  }
}

async function enforceOnTab(tabId, url, title = "") {
  await navReady;
  await expirePassOnLeave(tabId, url);
  const verdict = await evaluate(url, { title, tabId });
  if (!verdict) {
    // Allowed — remember where this tab is, so the shared-link pass can tell
    // "came from a DM / another app" apart from "browsing within the platform".
    // North's own block page and share redirects aren't places the user came
    // from; counting them would make a blocked feed item look like an outside
    // link on the second try.
    const nav = tabNav.get(tabId) || {};
    if (nav.lastUrl !== url && !isShareRedirect(url) &&
        !url.startsWith(chrome.runtime.getURL("pages/blocked.html"))) {
      nav.lastUrl = url;
      tabNav.set(tabId, nav);
      await saveTabUrls();
    }
    return false;
  }
  const last = recentBlocks.get(tabId);
  const sameUrl = last && last.url === url;
  if (sameUrl && Date.now() - last.ts < BURST_MS) return true;
  const isRetry = sameUrl && Date.now() - last.ts < COUNT_MS;
  recentBlocks.set(tabId, { url, ts: Date.now() });
  const target = verdict.redirect || blockedPageUrl(verdict, withResumeTime(tabId, url));
  if (!verdict.redirect && !isRetry) await recordBlock(verdict.site || hostnameOf(url));
  try { await chrome.tabs.update(tabId, { url: target }); } catch { /* tab gone */ }
  return true;
}

chrome.tabs.onRemoved.addListener(tabId => {
  recentBlocks.delete(tabId);
  pendingOpens.delete(tabId);
  navReady.then(() => { if (tabNav.delete(tabId)) return saveTabUrls(); });
});

// Links in a DM often open in a new tab, which would otherwise arrive with no
// history at all and be treated as "pasted from another app". Carrying the
// conversation over keeps the per-conversation lane honest — and only DM pages
// are inherited, so nothing else gains a pass it wouldn't have had.
chrome.tabs.onCreated.addListener(async tab => {
  if (tab.openerTabId == null || tab.id == null) return;
  await navReady;
  const prev = tabNav.get(tab.openerTabId)?.lastUrl;
  if (prev && dmThreadOf(prev) && !tabNav.has(tab.id)) {
    tabNav.set(tab.id, { lastUrl: prev });
    await saveTabUrls();
  }
});

// ---------------------------------------------------------------------------
// Navigation hooks (covers SPAs like YouTube/Instagram via history updates)
// ---------------------------------------------------------------------------

chrome.webNavigation.onBeforeNavigate.addListener(d => {
  if (d.frameId !== 0) return;
  enforceOnTab(d.tabId, d.url);
});

chrome.webNavigation.onHistoryStateUpdated.addListener(d => {
  if (d.frameId !== 0) return;
  enforceOnTab(d.tabId, d.url);
});

chrome.webNavigation.onCommitted.addListener(d => {
  if (d.frameId !== 0) return;
  enforceOnTab(d.tabId, d.url);
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url) enforceOnTab(tabId, info.url);
  if (info.url || info.status === "complete" || info.audible !== undefined) {
    if (tab?.active) trackNow();
  }
});

// ---------------------------------------------------------------------------
// Time tracking (active focused tab only)
// ---------------------------------------------------------------------------

// The minute alarm settles the clock at least once a minute, so a longer gap
// means the computer was asleep. Time asleep isn't time on a site.
const MAX_TRACK_GAP_S = 90;

/** The host being looked at right now, or null when nobody is looking. */
async function attendedHost() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (!win?.focused) return null;
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    if (!tab?.url || !/^https?:/.test(tab.url)) return null;
    // Watching a video looks idle: no mouse, no keys. If the tab is playing
    // sound, someone is still there.
    const state = await chrome.idle.queryState(IDLE_SECONDS);
    if (state === "locked" || (state === "idle" && !tab.audible)) return null;
    return hostnameOf(tab.url) || null;
  } catch { return null; } // no window
}

/**
 * Credit the time since the last call to the site that was open, then note
 * what is open now. Runs on every tab, window and idle change, and on the
 * minute alarm. The running entry lives in session storage because the worker
 * is usually stopped between two of those.
 */
function trackNow() {
  return inTurn(async () => {
    const open = await session.get("tracking");
    const now = Date.now();
    const host = await attendedHost();
    await session.set("tracking", host ? { host, since: now } : null);
    if (!open?.host) return;
    const secs = Math.min(MAX_TRACK_GAP_S, Math.round((now - open.since) / 1000));
    if (secs <= 0) {
      // Keep fractions of a second, or a burst of events would drop them all.
      if (host === open.host) await session.set("tracking", open);
      return;
    }
    const key = dateKey();
    const { usage = {} } = await chrome.storage.local.get("usage");
    usage[key] = usage[key] || {};
    usage[key][open.host] = (usage[key][open.host] || 0) + secs;
    await chrome.storage.local.set({ usage });
  });
}

/**
 * Coming back to a tab puts it through the rules again. A site can be added,
 * or its hours can start, while the tab sits in the background.
 */
async function onLook(tab) {
  await trackNow();
  if (tab?.id != null && /^https?:/.test(tab.url || "")) await enforceOnTab(tab.id, tab.url, tab.title);
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  onLook(await chrome.tabs.get(tabId).catch(() => null));
});
chrome.windows.onFocusChanged.addListener(async windowId => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) { trackNow(); return; }
  const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  onLook(tab);
});
const IDLE_SECONDS = 120;
chrome.idle.setDetectionInterval(IDLE_SECONDS);
chrome.idle.onStateChanged.addListener(() => trackNow());

// ---------------------------------------------------------------------------
// Alarms: minute tick (limit enforcement + nudges), midnight cleanup
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async details => {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  await getSettings().then(saveSettings); // persist merged defaults
  await getMeta();                        // stamps installedAt, once, for the free pauses
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("pages/options.html") + "#welcome" });
  }
  await updateUninstallUrl();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  updateUninstallUrl();
});

// The goodbye page asks why people leave. It's told two numbers, so answers
// can be grouped: North's version, and how many days it was installed. No
// settings, no sites, nothing else. The day count goes stale, so it's
// refreshed on startup and whenever the date changes.
let uninstallUrlDay = null;
async function updateUninstallUrl() {
  const today = dateKey();
  if (uninstallUrlDay === today) return;
  uninstallUrlDay = today;
  const days = Math.max(0, calendarDaysSince((await getMeta()).installedAt));
  const v = chrome.runtime.getManifest().version;
  try {
    chrome.runtime.setUninstallURL(`https://northfocus.app/goodbye.html?v=${encodeURIComponent(v)}&d=${days}`);
  } catch { /* ignore */ }
}

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === "tick") {
    await trackNow();
    await updateUninstallUrl();
    // A pause that expired while the worker was asleep still has to be closed
    // out, so the tabs get swept even if the alarm never fired.
    const pause = await getPause();
    if (pause.until && pause.until <= Date.now()) await endPause();
    await enforceLimitsOnActiveTab();
    await pruneOldData();
    await updateBadge(); // starts over at midnight
    await maybeSendWeekly();
  }
  if (alarm.name === "focus-end") await completeFocus();
  if (alarm.name === "lockdown-end") await completeLockdown();
  if (alarm.name === "pause-end") await endPause();
});

async function enforceLimitsOnActiveTab() {
  let tab;
  try { [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); } catch { return; }
  if (!tab?.url || !/^https?:/.test(tab.url)) return;

  const blocked = await enforceOnTab(tab.id, tab.url, tab.title);
  if (blocked) return;

  // Nudge when a limited site is nearly out of time: at five minutes and at
  // one. Every minute in between would be nagging.
  const settings = await getSettings();
  const host = hostnameOf(tab.url);
  for (const site of settings.sites || []) {
    if (site.mode !== "limit" || !site.limitMins || !domainMatches(host, site.pattern)) continue;
    const used = await getUsageSecondsToday(site.pattern);
    const leftMin = Math.ceil((site.limitMins * 60 - used) / 60);
    if ((leftMin === 5 || leftMin === 1) && settings.buddy.enabled) {
      const nudge = `${dateKey()} ${site.pattern} ${leftMin}`;
      if (await session.get("lastNudge") === nudge) continue;
      await session.set("lastNudge", nudge);
      sendNudge(tab.id, `${leftMin} minute${leftMin === 1 ? "" : "s"} left on ${site.pattern} today. Make it count, then head back.`);
    }
  }
}

function sendNudge(tabId, text) {
  chrome.tabs.sendMessage(tabId, { type: "north-nudge", text }).catch(() => {});
}

const pruneOldData = () => inTurn(async () => {
  const cutoff = new Date(Date.now() - 30 * 86400e3);
  const { usage = {}, stats = {} } = await chrome.storage.local.get(["usage", "stats"]);
  let dirty = false;
  for (const store of [usage, stats]) {
    for (const k of Object.keys(store)) {
      if (new Date(k) < cutoff) { delete store[k]; dirty = true; }
    }
  }
  // expire dead unlocks
  const unlocks = await getUnlocks();
  for (const [d, until] of Object.entries(unlocks)) {
    if (until < Date.now()) { delete unlocks[d]; dirty = true; }
  }
  if (dirty) await chrome.storage.local.set({ usage, stats, unlocks });
});

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

/** Change today's stats entry in place. */
const updateTodayStats = change => inTurn(async () => {
  const key = dateKey();
  const { stats = {} } = await chrome.storage.local.get("stats");
  stats[key] = stats[key] || { blocks: {}, focusMinutes: 0, unlocks: 0 };
  change(stats[key]);
  await chrome.storage.local.set({ stats });
});

const recordBlock = async domain => {
  await updateTodayStats(today => {
    today.blocks[domain] = (today.blocks[domain] || 0) + 1;
  });
  await updateBadge();
};

const sumBlocks = day => Object.values(day?.blocks || {}).reduce((a, b) => a + b, 0);

/** Today's blocked count on the toolbar icon. Nothing blocked shows nothing. */
async function updateBadge() {
  if (!chrome.action) return;
  const settings = await getSettings();
  const { stats = {} } = await chrome.storage.local.get("stats");
  const n = settings.enabled && settings.buddy.badge ? sumBlocks(stats[dateKey()]) : 0;
  await chrome.action.setBadgeBackgroundColor({ color: "#356b52" });
  await chrome.action.setBadgeText({ text: n > 999 ? "999+" : n ? String(n) : "" });
}

// The opt-in weekly summary: Sunday at 6pm, or when the browser next opens
// within a day of that. Older than that, it's skipped rather than sent stale.
const WEEKLY_HOUR = 18;

function lastWeeklyMoment(d = new Date()) {
  const t = new Date(d);
  t.setHours(WEEKLY_HOUR, 0, 0, 0);
  t.setDate(t.getDate() - t.getDay());
  if (t > d) t.setDate(t.getDate() - 7);
  return t.getTime();
}

async function maybeSendWeekly() {
  const { buddy } = await getSettings();
  const { weeklySentAt } = await chrome.storage.local.get("weeklySentAt");
  if (!buddy.weekly) {
    if (weeklySentAt) await chrome.storage.local.set({ weeklySentAt: 0 });
    return;
  }
  const now = Date.now(), due = lastWeeklyMoment();
  if (weeklySentAt >= due) return;
  await chrome.storage.local.set({ weeklySentAt: now });
  // Just switched on: the first one comes next Sunday.
  if (!weeklySentAt || now - due > 86400e3) return;

  const { stats = {} } = await chrome.storage.local.get("stats");
  let blocks = 0, focus = 0;
  for (let i = 0; i < 7; i++) {
    const day = new Date(due);
    day.setDate(day.getDate() - i);
    blocks += sumBlocks(stats[dateKey(day)]);
    focus += stats[dateKey(day)]?.focusMinutes || 0;
  }
  if (!blocks && !focus) return;
  const time = focus >= 60 ? `${Math.floor(focus / 60)}h ${focus % 60}m` : `${focus} minutes`;
  chrome.notifications.create("weekly", {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: "Your week with North",
    message: `North stopped ${blocks} ${blocks === 1 ? "distraction" : "distractions"} this week` +
      (focus ? `, and you focused for ${time}.` : ".")
  });
}
chrome.notifications?.onClicked?.addListener(id => {
  if (id !== "weekly") return;
  chrome.notifications.clear(id);
  chrome.tabs.create({ url: chrome.runtime.getURL("pages/options.html") + "#stats" });
});

// ---------------------------------------------------------------------------
// Tabs that were open before North was. Chrome only adds the site scripts to
// pages loaded after an install or update, so YouTube and the rest stay
// cluttered until they're reloaded.
// ---------------------------------------------------------------------------

async function staleTabs() {
  const patterns = chrome.runtime.getManifest().content_scripts
    .flatMap(c => c.matches).filter(m => !/^https?:\/\/\*\//.test(m));
  const tabs = await chrome.tabs.query({ url: [...new Set(patterns)], status: "complete", discarded: false });
  const stale = await Promise.all(tabs.map(t =>
    // Rejects when no North script is there to receive it.
    chrome.tabs.sendMessage(t.id, { type: "north-ping" }).then(() => null, () => t)));
  return stale.filter(Boolean);
}

async function recordUnlock(domain, minutes, note) {
  await updateTodayStats(today => { today.unlocks += 1; });
  // The unlock journal: their own words, kept so they can re-read them later.
  if (note) {
    const { journal = [] } = await chrome.storage.local.get("journal");
    journal.unshift({ t: Date.now(), site: domain || "", mins: minutes, note: String(note).slice(0, 600) });
    journal.length = Math.min(journal.length, 100);
    await chrome.storage.local.set({ journal });
  }
}

// The journal entry is the unlock challenge, so it has to be real writing:
// enough words, mostly distinct, and not keyboard mash.
const JOURNAL_MIN_WORDS = 20;

// Words in any alphabet. Scripts written without spaces count by character.
// Keep in step with pages/blocked.js.
function journalWords(note) {
  return String(note || "").toLowerCase()
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu, " $& ")
    .split(/\s+/).filter(w => /\p{L}/u.test(w));
}

function journalNoteOk(note) {
  const words = journalWords(note);
  if (words.length < JOURNAL_MIN_WORDS) return false;
  if (new Set(words).size < JOURNAL_MIN_WORDS / 2) return false;  // "i need it i need it…"
  const latin = words.filter(w => /^[\x00-\x7f]+$/.test(w));      // the vowel test only suits these
  const withVowels = latin.filter(w => /[aeiouy]/.test(w)).length;
  return withVowels >= latin.length * 0.7;                        // "sdfk jhgf dkfj…"
}

// ---------------------------------------------------------------------------
// Focus sessions
// ---------------------------------------------------------------------------

async function startFocus(minutes) {
  // A session with the master switch off would count down and block nothing.
  const settings = await getSettings();
  if (!settings.enabled) await saveSettings({ ...settings, enabled: true });
  const focus = { active: true, startedAt: Date.now(), until: Date.now() + minutes * 60e3, minutes };
  cache.focus = focus;
  await chrome.storage.local.set({ focus });
  chrome.alarms.create("focus-end", { when: focus.until });
  // Immediately sweep open tabs.
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const t of tabs) enforceOnTab(t.id, t.url);
}

/** `early` is a session the user cut short: its minutes count, the praise doesn't. */
async function completeFocus({ early = false } = {}) {
  const focus = cache.focus ?? (await chrome.storage.local.get("focus")).focus;
  // The alarm and an open popup both notice the end; only the first one counts.
  if (!focus?.active || cache.focus?.active === false) return;
  cache.focus = { active: false };
  await chrome.storage.local.set({ focus: { active: false } });
  chrome.alarms.clear("focus-end");
  await updateTodayStats(today => {
    today.focusMinutes += Math.round((Math.min(Date.now(), focus.until) - focus.startedAt) / 60e3);
  });
  if (early || !(await getSettings()).buddy.enabled) return;
  chrome.notifications.create({
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: "North: session complete",
    message: "You stayed with it the whole way through. That's how momentum gets built — one session at a time."
  });
}

// ---------------------------------------------------------------------------
// Lockdown: allowlist-only mode for a fixed duration. There is deliberately
// no way to end it early — not even the challenge. That's the product.
// ---------------------------------------------------------------------------

async function getLockdown() {
  if (cache.lockdown === null) {
    const { lockdown = { active: false } } = await chrome.storage.local.get("lockdown");
    cache.lockdown = lockdown;
  }
  if (cache.lockdown?.active && cache.lockdown.until < Date.now()) {
    await completeLockdown();
  }
  return cache.lockdown || { active: false };
}

async function startLockdown(minutes) {
  const lockdown = { active: true, startedAt: Date.now(), until: Date.now() + minutes * 60e3, minutes };
  cache.lockdown = lockdown;
  await chrome.storage.local.set({ lockdown });
  chrome.alarms.create("lockdown-end", { when: lockdown.until });
  // Immediately sweep open tabs.
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const t of tabs) enforceOnTab(t.id, t.url);
}

async function completeLockdown() {
  const lockdown = cache.lockdown?.active ? cache.lockdown : (await chrome.storage.local.get("lockdown")).lockdown;
  cache.lockdown = { active: false };
  await chrome.storage.local.set({ lockdown: { active: false } });
  chrome.alarms.clear("lockdown-end");
  if (lockdown?.active) {
    const settings = await getSettings();
    if (settings.buddy.enabled) {
      chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: "North: lockdown complete",
        message: "You held the line for the full stretch. The internet is yours again — spend it deliberately."
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Message hub (popup / options / blocked page / content scripts)
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case "getDashboard": {
        const settings = await getSettings();
        const key = dateKey();
        const { usage = {}, stats = {}, journal = [] } = await chrome.storage.local.get(["usage", "stats", "journal"]);
        sendResponse({
          settings,
          focus: await getFocus(),
          lockdown: await getLockdown(),
          pause: await pauseState(),
          unlocks: await getUnlocks(),
          journal,
          todayUsage: usage[key] || {},
          todayStats: stats[key] || { blocks: {}, focusMinutes: 0, unlocks: 0 },
          sentItems: await recentSentItems(settings),
          allStats: stats
        });
        break;
      }
      case "saveSettings": {
        const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), msg.settings);
        merged.adultBlock = true; // not negotiable, even via imported settings
        // The allowlist is fixed for as long as a lockdown runs.
        if ((await getLockdown()).active) merged.lockdownAllow = (await getSettings()).lockdownAllow;
        await saveSettings(merged);
        await updateBadge();
        sendResponse({ ok: true });
        break;
      }
      case "startFocus": {
        await startFocus(Math.max(1, Math.min(480, msg.minutes)));
        sendResponse({ ok: true });
        break;
      }
      case "startLockdown": {
        // 15 min to 7 days. No endLockdown handler exists, on purpose.
        await startLockdown(Math.max(15, Math.min(24 * 60, msg.minutes)));
        sendResponse({ ok: true });
        break;
      }
      case "endFocus": {
        await completeFocus({ early: true });
        sendResponse({ ok: true });
        break;
      }
      case "getPause": {
        sendResponse(await pauseState());
        break;
      }
      case "startPause": {
        sendResponse(await startPause({ free: !!msg.free }));
        break;
      }
      case "endPause": {
        await endPause();
        sendResponse({ ok: true });
        break;
      }
      case "requestUnlock": {
        const settings = await getSettings();
        const focus = await getFocus();
        if (focus.active) { sendResponse({ ok: false, error: "focus" }); break; }
        if (!journalNoteOk(msg.note)) { sendResponse({ ok: false, error: "note" }); break; }
        const mins = Math.max(1, Math.min(settings.strict.maxUnlockMinutes, msg.minutes || 5));
        const unlocks = await getUnlocks();
        unlocks[msg.domain] = Date.now() + mins * 60e3;
        cache.unlocks = unlocks;
        await chrome.storage.local.set({ unlocks });
        await recordUnlock(msg.domain, mins, msg.note);
        sendResponse({ ok: true, until: unlocks[msg.domain] });
        break;
      }
      case "checkTitle": {
        // Content script reports the page <title>; block if a keyword matches.
        if (sender.tab?.id && sender.tab.url) {
          await enforceOnTab(sender.tab.id, sender.tab.url, msg.title || "");
        }
        sendResponse({ ok: true });
        break;
      }
      case "checkUrl": {
        // Content script saw the URL change without a full navigation (SPA
        // history, or a back/forward-cache restore). Re-enforce.
        if (sender.tab?.id) {
          await enforceOnTab(sender.tab.id, msg.url || sender.tab.url || "");
        }
        sendResponse({ ok: true });
        break;
      }
      case "ytTime": {
        // YouTube content script reports playback position for limit-block resume.
        if (sender.tab?.id) {
          const nav = tabNav.get(sender.tab.id) || {};
          nav.ytTime = { videoId: msg.videoId, t: msg.t, ts: Date.now() };
          tabNav.set(sender.tab.id, nav);
        }
        sendResponse({ ok: true });
        break;
      }
      case "dmItems": {
        // From content/dm-items.js. The conversation is taken from the tab's
        // own address, never from the message, and only DM pages may report.
        const settings = await getSettings();
        if (!settings.enabled || !settings.shorts.allowSharedLinks ||
            !sharedWindowMs(settings) || sender.frameId !== 0 || !sender.tab?.url) {
          sendResponse({ ok: false });
          break;
        }
        try {
          const n = await recordSentItems(sender.tab.url, msg.items);
          sendResponse({ ok: true, recorded: n });
        } catch {
          sendResponse({ ok: false });
        }
        break;
      }
      case "checkBlocked": {
        // From the block page: is this address still blocked, and why? A
        // keyword can come from a title the page no longer has, so it says
        // which one it was.
        const verdict = await evaluate(msg.url || "", { title: msg.keyword || "" });
        sendResponse({
          blocked: !!verdict,
          reason: verdict?.reason || null,
          page: verdict && !verdict.redirect ? blockedPageUrl(verdict, msg.url) : null
        });
        break;
      }
      case "staleTabs": {
        const tabs = await staleTabs();
        if (msg.reload) await Promise.all(tabs.map(t => chrome.tabs.reload(t.id).catch(() => {})));
        sendResponse({ count: tabs.length });
        break;
      }
      case "dmOpen": {
        // From content/dm-items.js: a click on a shared card with no link.
        const settings = await getSettings();
        const ok = !!(settings.enabled && settings.shorts.allowSharedLinks && sender.frameId === 0 &&
          sharedWindowMs(settings) && noteDmOpen(sender.tab, msg.ts, settings));
        sendResponse({ ok });
        break;
      }
      case "getUsageFor": {
        sendResponse({ seconds: await getUsageSecondsToday(msg.pattern) });
        break;
      }
      default:
        sendResponse({ ok: false, error: "unknown" });
    }
  })();
  return true; // async
});
