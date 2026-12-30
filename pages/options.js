// North — options dashboard logic

const $ = id => document.getElementById(id);
let S = null;        // settings (live copy)
let dash = null;

const SUGGEST_URL = "https://northfocus.app/suggest.html";

const GATE_PHRASES = [
  "I am deliberately weakening the protection I asked for",
  "I am choosing convenience now over the goals I set",
  "I am overriding a commitment I made to myself"
];

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------------------------------------------------------------------
// Wait-time slider
// ---------------------------------------------------------------------------

const WAIT_MIN = 10;
const WAIT_MAX = 120;

/** "45 seconds" / "1 minute" / "1 min 30 sec" / "2 minutes" */
function formatWait(sec) {
  if (sec < 60) return `${sec} seconds`;
  const m = Math.floor(sec / 60), r = sec % 60;
  if (!r) return m === 1 ? "1 minute" : `${m} minutes`;
  return `${m} min ${r} sec`;
}

/**
 * Paint the slider: the thumb sits at `sec` (clamped to the track) and the
 * readout shows the setting as stored. Settings saved before the slider
 * existed can sit above the track's maximum; those show their true value and
 * park the thumb at the far end, so nothing is silently weakened on load.
 */
function paintWait(sec) {
  const el = $("opt-wait");
  const pos = Math.min(WAIT_MAX, Math.max(WAIT_MIN, sec));
  el.value = String(pos);
  el.style.setProperty("--fill", `${((pos - WAIT_MIN) / (WAIT_MAX - WAIT_MIN)) * 100}%`);
  $("opt-wait-value").textContent = formatWait(sec);
}

async function save() {
  await chrome.runtime.sendMessage({ type: "saveSettings", settings: S });
}

/**
 * Show a toast. Pass `action: { label, fn }` for a clickable follow-up;
 * action toasts stay up longer so they can actually be read and clicked.
 */
function toast(msg, action) {
  const t = $("toast");
  t.textContent = "";
  t.append(Object.assign(document.createElement("span"), { textContent: msg }));
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.addEventListener("click", () => { t.classList.add("hidden"); action.fn(); });
    t.appendChild(b);
  }
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), action ? 10000 : 2600);
}

// ---------------------------------------------------------------------------
// Challenge gate: friction for protective changes
// ---------------------------------------------------------------------------

let gateFrame = null;
let gateApply = null;
const CIRC = 2 * Math.PI * 52;

/**
 * Run `apply` only after the wait + challenge (when strict mode is on).
 */
function gate(desc, apply) {
  if (!S.strict?.enabled) { apply(); return; }

  $("gate-desc").textContent = desc;
  $("gate-backdrop").classList.remove("hidden");
  $("gate-wait").classList.remove("hidden");
  $("gate-challenge").classList.add("hidden");
  $("gate-input").value = "";
  $("gate-error").classList.add("hidden");
  $("gate-note").classList.add("hidden");

  // Drawn from a deadline every animation frame: the ring drains smoothly and
  // the digit is only a readout of it, not the thing being animated.
  const total = Math.max(5, S.strict.waitSeconds || 30);
  let deadline = Date.now() + total * 1000;
  let shownSec = null;
  const fg = $("gate-ring-fg");
  fg.style.strokeDasharray = CIRC;
  fg.style.strokeDashoffset = 0;

  startGateBreath();

  // The wait demands presence: leaving the tab, window or app restarts it.
  const restart = () => {
    deadline = Date.now() + total * 1000;
    $("gate-note").classList.remove("hidden");
  };
  gateOnLeave = () => { if (document.hidden) restart(); };
  gateOnBlur = () => restart();
  document.addEventListener("visibilitychange", gateOnLeave);
  window.addEventListener("blur", gateOnBlur);

  if (gateFrame) cancelAnimationFrame(gateFrame);
  const frame = () => {
    // Belt and braces: blur can fail to fire (embedded views, devtools), but
    // hasFocus() can't lie. No focus, no countdown.
    if (document.hidden || !document.hasFocus()) restart();
    const left = Math.max(0, (deadline - Date.now()) / 1000);
    fg.style.strokeDashoffset = CIRC * (1 - left / total);
    const sec = Math.ceil(left);
    if (sec !== shownSec) {
      shownSec = sec;
      $("gate-ring-num").textContent = sec;
      $("gate-stay-hint").textContent = gateMilestone(sec, total);
    }
    if (left <= 0) {
      stopGateWatch();
      showGateChallenge(apply);
      return;
    }
    gateFrame = requestAnimationFrame(frame);
  };
  frame();
}

let gateOnLeave = null, gateOnBlur = null, gateBreathStop = null;

// Varied cues so the pacing reads like a person, not a metronome.
const BREATH_CUES = {
  in:   ["Breathe in", "In, slowly", "Fill your lungs", "In through your nose", "Another breath in"],
  hold: ["Hold", "Hold it there", "Stay with it", "Keep it", "Hold, you're fine"],
  out:  ["Breathe out", "Let it go", "Out, slowly", "Long exhale", "And release"]
};

// Milestone notes under the ring, so the wait talks back a little.
function gateMilestone(left, total) {
  const p = left / total;
  if (left <= 5) return "Almost there. A few seconds left.";
  if (p <= 0.25) return "Nearly done. Finish it out.";
  if (p <= 0.5) return "Halfway. Still here, still breathing.";
  if (p <= 0.75) return "Good. Keep your eyes on the circle.";
  return "The timer only counts while this page is in front of you.";
}

function startGateBreath() {
  const orb = $("gate-breath-orb");
  const label = $("gate-breath-label");
  let stopped = false;
  let cycle = 0;
  const phase = (text, anim, ms) => new Promise(res => {
    if (stopped) return res();
    label.textContent = text;
    if (anim && !matchMedia('(prefers-reduced-motion: reduce)').matches) orb.animate(anim, { duration: ms, fill: "forwards", easing: "ease-in-out" });
    setTimeout(res, ms);
  });
  (async () => {
    while (!stopped) {
      await phase(BREATH_CUES.in[cycle % BREATH_CUES.in.length],
        [{ transform: "scale(0.55)", opacity: 0.8 }, { transform: "scale(1.05)", opacity: 1 }], 4000);
      await phase(BREATH_CUES.hold[cycle % BREATH_CUES.hold.length], null, 4000);
      await phase(BREATH_CUES.out[cycle % BREATH_CUES.out.length],
        [{ transform: "scale(1.05)", opacity: 1 }, { transform: "scale(0.55)", opacity: 0.8 }], 6000);
      cycle++;
    }
  })();
  gateBreathStop = () => { stopped = true; };
}

function stopGateWatch() {
  if (gateFrame) cancelAnimationFrame(gateFrame);
  gateFrame = null;
  if (gateBreathStop) gateBreathStop();
  if (gateOnLeave) document.removeEventListener("visibilitychange", gateOnLeave);
  if (gateOnBlur) window.removeEventListener("blur", gateOnBlur);
  gateOnLeave = gateOnBlur = null;
}

let gateExpected = "";

function showGateChallenge(apply) {
  $("gate-wait").classList.add("hidden");
  $("gate-challenge").classList.remove("hidden");
  gateApply = apply;

  if (S.strict.challenge === "math") {
    const a = 12 + Math.floor(Math.random() * 78);
    const b = 12 + Math.floor(Math.random() * 78);
    gateExpected = String(a * b);
    $("gate-prompt").textContent = "Solve this to confirm you're acting deliberately.";
    $("gate-phrase").textContent = `${a} × ${b} = ?`;
  } else {
    gateExpected = GATE_PHRASES[Math.floor(Math.random() * GATE_PHRASES.length)];
    $("gate-prompt").textContent = "Type this sentence exactly. If it doesn't feel true, cancel.";
    $("gate-phrase").textContent = gateExpected;
  }
  $("gate-input").classList.remove("match");
  $("gate-confirm").classList.remove("ready");
  $("gate-input").focus();
}

const GATE_WRONG_LINES = [
  "That doesn't match yet. It has to be word for word.",
  "Still not it. The sentence can tell when you're skimming.",
  "Close, but the deal is the exact words.",
  "If it's hard to type, it may not be true."
];
let gateWrongIdx = 0;

function submitGate() {
  if ($("gate-input").value.trim() !== gateExpected) {
    $("gate-error").textContent = GATE_WRONG_LINES[gateWrongIdx++ % GATE_WRONG_LINES.length];
    $("gate-error").classList.remove("hidden");
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) $("gate-phrase").animate(
      [{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" },
       { transform: "translateX(-4px)" }, { transform: "translateX(3px)" }, { transform: "translateX(0)" }],
      { duration: 380, easing: "ease-out" }
    );
    return;
  }
  closeGate();
  if (gateApply) gateApply();
}

function closeGate() {
  stopGateWatch();
  $("gate-backdrop").classList.add("hidden");
}

// Errors only show on submit, not while typing. A correct answer goes green
// immediately, so you know the moment you've got it.
$("gate-input").addEventListener("input", e => {
  $("gate-error").classList.add("hidden");
  const ok = e.target.value.trim() === gateExpected;
  e.target.classList.toggle("match", ok);
  $("gate-confirm").classList.toggle("ready", ok);
});
$("gate-input").addEventListener("keydown", e => { if (e.key === "Enter") submitGate(); });
$("gate-input").addEventListener("paste", e => e.preventDefault());
$("gate-confirm").addEventListener("click", submitGate);
$("gate-cancel-wait").addEventListener("click", () => { closeGate(); render(); });
$("gate-cancel").addEventListener("click", () => { closeGate(); render(); });

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

document.querySelectorAll(".nav-item").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".section").forEach(s => s.classList.remove("active"));
    btn.classList.add("active");
    $("sec-" + btn.dataset.section).classList.add("active");
    if (btn.dataset.section === "stats") renderStats();
  });
});

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

async function load() {
  dash = await chrome.runtime.sendMessage({ type: "getDashboard" });
  S = dash.settings;
  render();
  handleHash();
}

// The popup, the block page and other settings tabs change things too. Saving
// writes the whole settings object, so an outdated copy here would undo them.
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !S) return;
    if (changes.lockdown) {
      dash.lockdown = changes.lockdown.newValue;
      renderLockdown();
    }
    if (changes.settings?.newValue) {
      const same = JSON.stringify(changes.settings.newValue) === JSON.stringify(S);
      S = changes.settings.newValue;
      // The welcome screen previews a theme that isn't saved yet.
      if (!same && $("welcome-backdrop").classList.contains("hidden")) render();
    }
  });
} catch { /* preview environment */ }

const inLockdown = () => !!dash?.lockdown?.active && dash.lockdown.until > Date.now();

function render() {
  // Theme
  northApplyTheme(S.theme || "light");
  $("btn-theme").textContent = (S.theme || "light") === "light" ? "Switch to dark" : "Switch to light";

  // Master
  $("master-enabled").checked = S.enabled;
  $("master-label").textContent = S.enabled ? "Protection on" : "Protection off";

  // Shorts
  $("opt-shorts").checked = S.shorts.enabled;
  $("opt-tiktok").checked = S.shorts.blockTikTokEntirely;
  $("opt-shorts-shared").checked = S.shorts.allowSharedLinks;
  $("opt-shared-window").value = String(S.shorts.sharedWindowHours || 0);
  $("row-shared-window").classList.toggle("dim", !S.shorts.allowSharedLinks);
  $("opt-profiles").checked = !!S.profiles?.allow;
  $("opt-mo-instagram").checked = !!S.messagesOnly?.instagram;
  $("opt-mo-linkedin").checked = !!S.messagesOnly?.linkedin;
  $("opt-mo-facebook").checked = !!S.messagesOnly?.facebook;
  $("opt-mo-x").checked = !!S.messagesOnly?.x;
  $("opt-yt-sidebar").checked = S.youtube.hideSidebar !== false;
  $("opt-yt-home").checked = S.youtube.hideHomeFeed;
  $("opt-yt-calm").checked = S.youtube.calmHomeFeed;
  $("opt-yt-related").checked = S.youtube.hideRelated;
  $("opt-yt-theatre").checked = S.youtube.theatreMode !== false;
  $("opt-yt-comments").checked = S.youtube.hideComments;
  // Nothing to scroll to while comments are hidden.
  $("opt-yt-fs-comments").checked = S.youtube.fullscreenComments !== false && !S.youtube.hideComments;
  $("opt-yt-fs-comments").disabled = !!S.youtube.hideComments;
  $("row-yt-fs-comments").classList.toggle("dim", !!S.youtube.hideComments);
  $("opt-yt-subs").checked = S.youtube.hideSubscriptions;
  $("opt-yt-topic").checked = S.youtube.topicMode;
  $("opt-li-tidy").checked = S.linkedin?.tidyNav !== false;
  $("opt-tw-clean").checked = S.twitch?.cleanHome !== false;
  $("opt-news").checked = !!S.news?.declutter;
  $("opt-badge").checked = S.buddy?.badge !== false;
  $("opt-weekly").checked = !!S.buddy?.weekly;

  // Protections carrying an unspent one-time reversal say so, so the pass is
  // discoverable from the row rather than only from a toast.
  for (const elId of Object.keys(FREE_FIRST_UNDO)) {
    const tag = $("tag-" + elId.replace(/^opt-/, ""));
    if (!tag) continue;
    const free = freeUndoAvailable(elId);
    tag.textContent = free ? "One free undo" : tag.dataset.gated || "Pause to undo";
    tag.classList.toggle("free-tag", free);
  }

  // Strict
  $("opt-strict").checked = S.strict.enabled;
  paintWait(S.strict.waitSeconds);
  $("opt-challenge").value = ["math", "phrase"].includes(S.strict.challenge) ? S.strict.challenge : "journal";
  $("opt-max-unlock").value = String(S.strict.maxUnlockMinutes);

  renderSites();
  renderKeywords();
  renderBetterPlaces();
  renderLockdown();
}

const DAYS_SHORT = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

// "Weekdays" / "Weekends" / "Every day" when the set matches, else "Mo Tu We".
function friendlyDays(days) {
  const key = [...new Set(days)].sort((a, b) => a - b).join(",");
  if (key === "1,2,3,4,5") return "Weekdays";
  if (key === "0,6") return "Weekends";
  if (key === "0,1,2,3,4,5,6") return "Every day";
  if (!key) return "No days";
  return key.split(",").map(d => DAYS_SHORT[d]).join(" ");
}

// "09:00" -> "9am", "17:30" -> "5:30pm".
function to12h(t) {
  const [h, m] = (t || "0:00").split(":").map(Number);
  const ampm = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")}${ampm}` : `${h12}${ampm}`;
}

function friendlyWindow(w) {
  return `${friendlyDays(w.days || [])} ${to12h(w.start)}–${to12h(w.end)}`;
}

function describeSite(site) {
  const dmNote = site.pattern === "instagram.com" ? ", DMs included" : "";
  if (site.mode === "always") return "Blocked at all times" + dmNote;
  if (site.mode === "limit") return `${site.limitMins} min per day`;
  if (site.mode === "schedule") {
    if (!site.schedule?.length) return "Scheduled, but no windows set — currently never blocked";
    return site.schedule.map(friendlyWindow).join(" · ");
  }
  return "";
}

function renderSites() {
  const list = $("site-list");
  $("site-count").textContent = `${S.sites.length} ${S.sites.length === 1 ? "site" : "sites"}`;
  if (!S.sites.length) {
    list.innerHTML = `<div class="empty-state"><h3>A little space starts here.</h3><p>Add your first site above. Choose a daily limit, a schedule, or keep it closed.</p></div>`;
    return;
  }
  list.innerHTML = S.sites.map(site => `
    <div class="site-row" data-id="${site.id}">
      <div class="site-fav">${esc(site.pattern[0])}</div>
      <div class="site-main">
        <div class="site-name">${esc(site.pattern)}</div>
        <div class="site-desc">${esc(describeSite(site))}</div>
      </div>
      <span class="site-badge ${site.mode}">${SITE_BADGE[site.mode] || site.mode}</span>
      <button class="btn ghost small act-edit" aria-label="Edit ${esc(site.pattern)}">Edit</button>
      <button class="btn ghost small act-del" title="Remove this site" aria-label="Remove ${esc(site.pattern)}">✕</button>
    </div>`).join("");

  list.querySelectorAll(".act-edit").forEach(b =>
    b.addEventListener("click", e => openEditor(e.target.closest(".site-row").dataset.id)));
  list.querySelectorAll(".act-del").forEach(b =>
    b.addEventListener("click", e => {
      const id = e.target.closest(".site-row").dataset.id;
      const site = S.sites.find(s => s.id === id);
      const remove = async () => {
        S.sites = S.sites.filter(s => s.id !== id);
        await save();
        renderSites();
        toast(`${site.pattern} removed.`);
      };
      // Just-added sites come off free — accidental clicks shouldn't cost a challenge.
      if (siteIsFree(site)) { remove(); return; }
      loosen("sites", `Removing ${site.pattern} from your blocklist makes it fully accessible again.`, remove);
    }));
}

function normalizeSite(input) {
  let v = input.trim().toLowerCase();
  if (!v) return null;
  try { if (v.includes("://")) v = new URL(v).hostname; } catch {}
  v = v.replace(/^www\./, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return null;
  return v;
}

async function addSite(pattern) {
  const p = normalizeSite(pattern);
  if (!p) { toast("That doesn't look like a domain."); return; }
  if (S.sites.some(s => s.pattern === p)) { toast(`${p} is already on the list.`); return; }
  const id = "s_" + Date.now().toString(36);
  S.sites.unshift({ id, pattern: p, mode: "always", schedule: [], limitMins: 30, freeUntil: Date.now() + SITE_GRACE_MS });
  await save();
  renderSites();

  // Blocking instagram.com takes the DMs down with it — people are often
  // surprised by that, so offer the messages-only mode right here.
  if (p === "instagram.com") {
    toast("Instagram is fully blocked, DMs included.", {
      label: "Keep my DMs, block the rest",
      fn: async () => {
        S.sites = S.sites.filter(s => s.pattern !== "instagram.com");
        S.messagesOnly.instagram = true;
        await save();
        render();
        document.querySelector('.nav-item[data-section="social"]').click();
        toast("Messages-only mode is on. DMs work; the feed doesn't.");
      }
    });
    return;
  }
  // Drop straight into the editor so choosing always / schedule / limit happens
  // now, while it's free. Switching to a softer mode within the grace window
  // skips the challenge — deciding how to block shouldn't cost a wait.
  openEditor(id);
  toast(`${p} added. Choose how to block it — changing your mind is free for ${SITE_GRACE_MS / 1000} seconds.`);
}

$("btn-add-site").addEventListener("click", () => { addSite($("add-site-input").value); $("add-site-input").value = ""; });
$("add-site-input").addEventListener("keydown", e => {
  if (e.key === "Enter") { addSite(e.target.value); e.target.value = ""; }
});
document.querySelectorAll(".presets .chip[data-site]").forEach(c =>
  c.addEventListener("click", () => addSite(c.dataset.site)));

// ---------------------------------------------------------------------------
// Site editor modal
// ---------------------------------------------------------------------------

let editing = null; // working copy
let editingFree = false; // opened inside the grace window, so saving is free

// Stored with the site, so closing or reloading this page doesn't end it early.
const siteIsFree = site => Date.now() < (site?.freeUntil || 0);

/**
 * Every minute of the week a site is blocked by its hours, as a flat array.
 * Mirrors inSchedule() in src/background.js.
 */
function blockedMinutes(site) {
  const week = new Uint8Array(7 * 1440);
  if (site.mode === "always") return week.fill(1);
  if (site.mode !== "schedule") return week;
  const mins = t => { const [h, m] = (t || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  for (const w of site.schedule || []) {
    const start = mins(w.start), end = mins(w.end);
    const length = end > start ? end - start : 1440 - start + end;
    for (const d of w.days || []) {
      for (let i = 0; i < length; i++) week[(d * 1440 + start + i) % week.length] = 1;
    }
  }
  return week;
}

function openEditor(id) {
  const site = S.sites.find(s => s.id === id);
  editing = structuredClone(site);
  // Judged when the dialog opens. Working out a schedule can easily outlast
  // the grace window, and that shouldn't turn a new site into a challenge.
  editingFree = siteIsFree(site);
  $("edit-title").textContent = `Edit ${site.pattern}`;
  renderEditor();
  $("edit-backdrop").classList.remove("hidden");
}

function renderEditor() {
  document.querySelectorAll("#edit-modes .chip").forEach(c =>
    c.classList.toggle("selected", c.dataset.mode === editing.mode));
  $("edit-schedule").classList.toggle("hidden", editing.mode !== "schedule");
  $("edit-limit").classList.toggle("hidden", editing.mode !== "limit");
  $("edit-limit-mins").value = editing.limitMins || 30;
  renderWindows();
}

const DAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const DAY_PRESETS = [
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  { label: "Weekends", days: [0, 6] },
  { label: "Every day", days: [0, 1, 2, 3, 4, 5, 6] }
];

// Badge text for a site's blocking mode.
const SITE_BADGE = { always: "Always", schedule: "Schedule", limit: "Limit" };

function renderWindows() {
  const box = $("windows");
  box.innerHTML = "";
  (editing.schedule || []).forEach((w, i) => {
    const row = document.createElement("div");
    row.className = "window-row";
    const dayKey = () => [...new Set(w.days || [])].sort((a, b) => a - b).join(",");

    // Top line: one-click presets, and the remove button pushed to the end.
    const quick = document.createElement("div");
    quick.className = "quick";
    DAY_PRESETS.forEach(p => {
      const b = document.createElement("button");
      b.className = "chip" + (dayKey() === p.days.join(",") ? " selected" : "");
      b.textContent = p.label;
      b.onclick = () => { w.days = [...p.days]; renderWindows(); };
      quick.appendChild(b);
    });
    const rm = document.createElement("button");
    rm.className = "rm"; rm.textContent = "✕"; rm.title = "Remove this window";
    rm.setAttribute("aria-label", "Remove this blocking window");
    rm.onclick = () => { editing.schedule.splice(i, 1); renderWindows(); };
    quick.appendChild(rm);

    // Middle line: individual day toggles for fine-tuning.
    const days = document.createElement("div");
    days.className = "days";
    DAY_LABELS.forEach((lbl, d) => {
      const b = document.createElement("button");
      b.className = "day-btn" + ((w.days || []).includes(d) ? " on" : "");
      b.textContent = lbl;
      b.onclick = () => {
        w.days = (w.days || []).includes(d) ? w.days.filter(x => x !== d) : [...(w.days || []), d];
        renderWindows();
      };
      days.appendChild(b);
    });

    // Bottom line: the time range, read like a sentence.
    const time = document.createElement("div");
    time.className = "time-range";
    const fromL = document.createElement("span"); fromL.textContent = "From";
    const start = document.createElement("input");
    start.type = "time"; start.value = w.start || "09:00";
    start.onchange = () => { w.start = start.value; };
    const sep = document.createElement("span"); sep.textContent = "to";
    const end = document.createElement("input");
    end.type = "time"; end.value = w.end || "17:00";
    end.onchange = () => { w.end = end.value; };
    time.append(fromL, start, sep, end);

    row.append(quick, days, time);
    box.appendChild(row);
  });
}

document.querySelectorAll("#edit-modes .chip").forEach(c =>
  c.addEventListener("click", () => {
    editing.mode = c.dataset.mode;
    // Start from something: a schedule with no hours never blocks anything.
    if (editing.mode === "schedule" && !editing.schedule?.length) addWindow();
    renderEditor();
  }));

function addWindow() {
  editing.schedule = editing.schedule || [];
  editing.schedule.push({ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" });
}
$("btn-add-window").addEventListener("click", () => { addWindow(); renderWindows(); });

$("edit-cancel").addEventListener("click", () => $("edit-backdrop").classList.add("hidden"));

$("edit-save").addEventListener("click", async () => {
  editing.limitMins = Math.max(1, Math.min(600, Number($("edit-limit-mins").value) || 30));
  const old = S.sites.find(s => s.id === editing.id);
  if (!old) { // removed from another tab while this was open
    $("edit-backdrop").classList.add("hidden");
    return;
  }
  if (editing.mode === "schedule") {
    if ((editing.schedule || []).some(w => !w.start || !w.end)) { toast("Each window needs a start and an end time."); return; }
    if (!(editing.schedule || []).some(w => w.days?.length)) {
      toast("Add at least one window with a day selected, or this site would never be blocked.");
      return;
    }
  }

  // Only opening up time that was closed is a weakening. Adding a day or
  // starting earlier is stricter, and free.
  let weakening;
  if (old.mode === "limit") weakening = editing.mode === "limit" && editing.limitMins > old.limitMins;
  else {
    const after = blockedMinutes(editing);
    weakening = blockedMinutes(old).some((on, i) => on && !after[i]);
  }

  const updated = editing;
  const commit = async () => {
    S.sites = S.sites.map(s => s.id === updated.id ? updated : s);
    await save();
    $("edit-backdrop").classList.add("hidden");
    renderSites();
    toast("Saved.");
  };

  // Just-added sites are still in their grace window: picking a softer mode
  // right after adding is free, same as removing a fresh add is.
  if (weakening && !editingFree) {
    $("edit-backdrop").classList.add("hidden");
    loosen("sites", `Loosening the rules for ${old.pattern} gives the old habit a way back in.`, commit);
  } else {
    await commit();
  }
});

// ---------------------------------------------------------------------------
// Keywords & topics
// ---------------------------------------------------------------------------

function renderKeywords() {
  renderChipList("kw-chips", S.keywords, async i => {
    const kw = S.keywords[i];
    loosen("keywords", `Removing the keyword "${kw}" lets that content through everywhere.`, async () => {
      S.keywords.splice(i, 1);
      await save();
      renderKeywords();
    });
  });
  renderChipList("yt-kw-chips", S.youtube.titleKeywords, async i => {
    S.youtube.titleKeywords.splice(i, 1);
    await save();
    renderKeywords();
  });
  renderChipList("yt-topic-chips", S.youtube.allowedKeywords, async i => {
    S.youtube.allowedKeywords.splice(i, 1);
    await save();
    renderKeywords();
  });
}

function renderChipList(elId, arr, onRemove) {
  const box = $(elId);
  box.innerHTML = "";
  if (!arr.length) {
    box.innerHTML = `<span class="hint" style="margin:0">Nothing here yet.</span>`;
    return;
  }
  arr.forEach((kw, i) => {
    const chip = document.createElement("span");
    chip.className = "kw-chip";
    chip.textContent = kw;
    const x = document.createElement("button");
    x.textContent = "✕";
    x.setAttribute("aria-label", `Remove ${kw}`);
    x.onclick = () => onRemove(i);
    chip.appendChild(x);
    box.appendChild(chip);
  });
}

async function addKeyword(inputId, arr) {
  const v = $(inputId).value.trim().toLowerCase();
  if (!v) return;
  if (v.length < 3) { toast("Keywords under three characters would block half the internet."); return; }
  if (arr.includes(v)) { toast("Already on the list."); return; }
  arr.push(v);
  $(inputId).value = "";
  await save();
  renderKeywords();
}

$("btn-add-kw").addEventListener("click", () => addKeyword("kw-input", S.keywords));
$("kw-input").addEventListener("keydown", e => { if (e.key === "Enter") addKeyword("kw-input", S.keywords); });
$("btn-yt-kw").addEventListener("click", () => addKeyword("yt-kw-input", S.youtube.titleKeywords));
$("yt-kw-input").addEventListener("keydown", e => { if (e.key === "Enter") addKeyword("yt-kw-input", S.youtube.titleKeywords); });
$("btn-yt-topic").addEventListener("click", () => addKeyword("yt-topic-input", S.youtube.allowedKeywords));
$("yt-topic-input").addEventListener("keydown", e => { if (e.key === "Enter") addKeyword("yt-topic-input", S.youtube.allowedKeywords); });

// ---------------------------------------------------------------------------
// Toggles. Protective ones go through the gate.
// ---------------------------------------------------------------------------

// Accidental clicks shouldn't cost a challenge: turning a protection ON
// starts a short grace window during which turning it back OFF is free.
// After that, off means the wait + challenge — and we say so up front.
const TOGGLE_GRACE_MS = 10000;
const SITE_GRACE_MS = 30000;
const WELCOME_GRACE_MS = 5 * 60e3;
const graceUntil = {}; // toggle elId -> timestamp

// A second, longer-lived allowance: most settings can be loosened once for
// free, ever, no timer. You can switch these on, or accept them from the
// welcome screen, before you know what they do, and undoing a mistake
// shouldn't cost a wait you only agreed to in principle.
//
// Sites and keywords share one per list. One per item would be no friction at
// all, since each item only needs removing once.
//
// Deliberately NOT here: master protection, strict mode and the wait length.
// They are the friction, so a free change to one is a free change to all.
const FREE_FIRST_UNDO = {
  "opt-shorts": "short videos",
  "opt-tiktok": "TikTok",
  "opt-shared-window": "what opens from your messages",
  "opt-mo-instagram": "Instagram messages-only",
  "opt-mo-linkedin": "LinkedIn messages-only",
  "opt-mo-facebook": "Facebook messages-only",
  "opt-mo-x": "X messages-only",
  "opt-profiles": "profiles",
  "opt-max-unlock": "the longest unlock",
  "sites": "your blocked sites",
  "keywords": "your blocked keywords"
};

function freeUndoAvailable(key) {
  return key in FREE_FIRST_UNDO && !(S.freeUndoUsed || {})[key];
}

/**
 * Loosen a protection: free the first time, through the gate after that. With
 * strict mode off everything is free anyway, so nothing is spent.
 */
async function loosen(key, desc, apply) {
  if (!S.strict?.enabled || !freeUndoAvailable(key)) { gate(desc, apply); return; }
  // Recorded before the change is saved, so it can't be had twice.
  S.freeUndoUsed = { ...(S.freeUndoUsed || {}), [key]: true };
  await apply();
  render();
  toast(`Done. That was your one free undo for ${FREE_FIRST_UNDO[key]}. From now on it takes a wait of ${formatWait(S.strict.waitSeconds || 30)} and the challenge.`);
}

function undoCostNote() {
  return S.strict?.enabled
    ? `undoing it later takes a wait of ${formatWait(S.strict.waitSeconds || 30)} and the challenge`
    : "strict mode is off, so you can undo it at any time";
}

function bindToggle(elId, get, set, weakenDesc) {
  $(elId).addEventListener("change", async e => {
    if (elId === "master-enabled" && !e.target.checked && inLockdown()) {
      e.target.checked = true;
      toast("Lockdown is running. It holds until its timer ends, even with North off.");
      return;
    }
    const turningOff = !e.target.checked && get();
    const inGrace = Date.now() < (graceUntil[elId] || 0);
    // The misclick window is free and silent. Outside it, loosen() decides.
    if (turningOff && weakenDesc && !inGrace) {
      e.target.checked = true; // revert until it's allowed
      loosen(elId, weakenDesc, async () => { set(false); await save(); render(); });
    } else {
      if (e.target.checked) {
        graceUntil[elId] = Date.now() + TOGGLE_GRACE_MS;
        if (weakenDesc) {
          toast(freeUndoAvailable(elId)
            ? `On. You can switch this one back off once for free, whenever you like — after that, ${undoCostNote()}.`
            : `On. If that was a misclick, you have ${TOGGLE_GRACE_MS / 1000} seconds to switch it back for free — after that, ${undoCostNote()}.`);
        }
      } else {
        graceUntil[elId] = 0;
      }
      set(e.target.checked);
      await save();
      render();
    }
  });
}

bindToggle("master-enabled", () => S.enabled, v => { S.enabled = v; },
  "Turning North off removes every block, limit and schedule at once.");
bindToggle("opt-shorts", () => S.shorts.enabled, v => { S.shorts.enabled = v; },
  "Re-opening short videos invites the most engineered feeds back in.");
bindToggle("opt-tiktok", () => S.shorts.blockTikTokEntirely, v => { S.shorts.blockTikTokEntirely = v; },
  "Unblocking TikTok opens an infinite short-video feed.");
bindToggle("opt-mo-instagram", () => S.messagesOnly.instagram, v => { S.messagesOnly.instagram = v; },
  "Turning this off opens the full Instagram feed, Reels and Explore.");
bindToggle("opt-mo-linkedin", () => S.messagesOnly.linkedin, v => { S.messagesOnly.linkedin = v; },
  "Turning this off brings the LinkedIn feed back.");
bindToggle("opt-mo-facebook", () => S.messagesOnly.facebook, v => { S.messagesOnly.facebook = v; },
  "Turning this off opens the full Facebook feed, Watch and Marketplace.");
bindToggle("opt-mo-x", () => S.messagesOnly.x, v => { S.messagesOnly.x = v; },
  "Turning this off brings the X timeline and trends back.");
bindToggle("opt-strict", () => S.strict.enabled, v => { S.strict.enabled = v; },
  "Without strict mode, every protection can be switched off instantly.");

// Narrow allowance, no gate either way.
$("opt-shorts-shared").addEventListener("change", async e => {
  S.shorts.allowSharedLinks = e.target.checked;
  await save();
  render();
});

// The window is an allowance, so it runs the other way round from the
// protections: widening it is the weakening and takes the challenge.
const WINDOW_LABEL = { 0: "one at a time", 1: "the last hour", 6: "the last 6 hours",
  24: "the last 24 hours", 72: "the last 3 days", 168: "the last 7 days" };
$("opt-shared-window").addEventListener("change", async e => {
  const v = Number(e.target.value);
  const cur = Number(S.shorts.sharedWindowHours) || 0;
  if (v === cur) return;
  const commit = async () => {
    S.shorts.sharedWindowHours = v;
    await save();
    render();
    toast(v ? `Everything sent to you in ${WINDOW_LABEL[v]} opens. The popup lists what's waiting.`
            : "Back to one item at a time.");
  };
  if (v > cur) {
    e.target.value = String(cur); // snap back until the gate passes
    loosen("opt-shared-window", `Opening everything sent to you in ${WINDOW_LABEL[v]} lets more short videos through.`, commit);
  } else {
    await commit();
  }
});

// Same shape: allowing profiles is the loosening; taking it away is free.
$("opt-profiles").addEventListener("change", async e => {
  const commit = async on => {
    S.profiles = { ...(S.profiles || {}), allow: on };
    await save();
    render();
  };
  if (e.target.checked) {
    e.target.checked = false;
    loosen("opt-profiles", "Profile pages show what people post, even with the posts themselves closed.", async () => {
      await commit(true);
      toast("Profiles open. Their reels, posts and stories still don't.");
    });
  } else {
    await commit(false);
  }
});

// YouTube / LinkedIn / Twitch cleanups are quality-of-life, no gate.
$("opt-yt-sidebar").addEventListener("change", async e => { S.youtube.hideSidebar = e.target.checked; await save(); });
$("opt-yt-home").addEventListener("change", async e => { S.youtube.hideHomeFeed = e.target.checked; await save(); });
$("opt-yt-calm").addEventListener("change", async e => { S.youtube.calmHomeFeed = e.target.checked; await save(); });
$("opt-yt-related").addEventListener("change", async e => { S.youtube.hideRelated = e.target.checked; await save(); });
$("opt-yt-theatre").addEventListener("change", async e => { S.youtube.theatreMode = e.target.checked; await save(); });
$("opt-yt-comments").addEventListener("change", async e => { S.youtube.hideComments = e.target.checked; await save(); render(); });
$("opt-yt-fs-comments").addEventListener("change", async e => { S.youtube.fullscreenComments = e.target.checked; await save(); });
$("opt-yt-subs").addEventListener("change", async e => { S.youtube.hideSubscriptions = e.target.checked; await save(); });
$("opt-yt-topic").addEventListener("change", async e => {
  S.youtube.topicMode = e.target.checked;
  await save();
  if (e.target.checked && !(S.youtube.allowedKeywords || []).length) {
    toast("Topic mode is on. Add a topic below to start; until then, nothing is filtered.");
  }
});
$("opt-li-tidy").addEventListener("change", async e => {
  S.linkedin = S.linkedin || {};
  S.linkedin.tidyNav = e.target.checked;
  await save();
});
$("opt-tw-clean").addEventListener("change", async e => {
  S.twitch = S.twitch || {};
  S.twitch.cleanHome = e.target.checked;
  await save();
});
$("opt-news").addEventListener("change", async e => {
  S.news = S.news || {};
  S.news.declutter = e.target.checked;
  await save();
});

$("opt-badge").addEventListener("change", async e => { S.buddy.badge = e.target.checked; await save(); });
$("opt-weekly").addEventListener("change", async e => {
  S.buddy.weekly = e.target.checked;
  await save();
  if (e.target.checked) toast("On. The first summary comes on Sunday evening.");
});

// One click sets the YouTube switches most people end up wanting: a quiet
// home, no related-video rabbit hole, no comment threads, no subs feed.
$("btn-yt-suggested").addEventListener("click", async () => {
  S.youtube.hideSidebar = true;
  S.youtube.calmHomeFeed = true;
  S.youtube.hideRelated = true;
  S.youtube.hideSubscriptions = true;
  S.youtube.hideComments = true;
  await save();
  render();
  toast("Applied North's suggested YouTube setup. Adjust any switch you like.");
});

// Theme toggle — cosmetic, no gate.
$("btn-theme").addEventListener("click", async () => {
  S.theme = (S.theme || "light") === "light" ? "dark" : "light";
  await save();
  render();
});

// Strict tuning. Lowering the wait or extending unlocks is a weakening.
// Dragging only previews; the value commits on release.
$("opt-wait").addEventListener("input", e => {
  const v = Number(e.target.value);
  e.target.style.setProperty("--fill", `${((v - WAIT_MIN) / (WAIT_MAX - WAIT_MIN)) * 100}%`);
  $("opt-wait-value").textContent = formatWait(v);
});
$("opt-wait").addEventListener("change", async e => {
  const v = Number(e.target.value);
  if (v === S.strict.waitSeconds) return;
  if (v < S.strict.waitSeconds) {
    paintWait(S.strict.waitSeconds); // snap back until the gate passes
    gate("A shorter wait makes an impulsive unlock easier to reach.", async () => {
      S.strict.waitSeconds = v; await save(); render();
    });
  } else {
    S.strict.waitSeconds = v; await save(); paintWait(v);
  }
});
$("opt-challenge").addEventListener("change", async e => { S.strict.challenge = e.target.value; await save(); });
$("opt-max-unlock").addEventListener("change", async e => {
  const v = Number(e.target.value);
  if (v > S.strict.maxUnlockMinutes) {
    e.target.value = String(S.strict.maxUnlockMinutes);
    loosen("opt-max-unlock", "Longer unlocks mean longer detours.", async () => {
      S.strict.maxUnlockMinutes = v; await save(); render();
    });
  } else {
    S.strict.maxUnlockMinutes = v; await save();
  }
});

// ---------------------------------------------------------------------------
// Lockdown: allowlist-only mode with no off switch
// ---------------------------------------------------------------------------

let ldTicker = null;
let ldArmed = false;

function renderLockdown() {
  const live = dash.lockdown?.active && dash.lockdown.until > Date.now();
  $("lockdown-setup").classList.toggle("hidden", live);
  $("lockdown-live").classList.toggle("hidden", !live);

  renderChipList("ld-chips", S.lockdownAllow || [], async i => {
    S.lockdownAllow.splice(i, 1);
    await save();
    renderLockdown();
  });

  clearInterval(ldTicker);
  if (live) {
    const tick = () => {
      const left = Math.max(0, dash.lockdown.until - Date.now());
      const h = Math.floor(left / 3600e3);
      const m = Math.floor((left % 3600e3) / 60e3);
      const sec = Math.floor((left % 60e3) / 1000);
      $("ld-countdown").textContent = `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
      if (left <= 0) { clearInterval(ldTicker); load(); }
    };
    tick();
    ldTicker = setInterval(tick, 1000);
  }
}

$("btn-ld-add").addEventListener("click", async () => {
  const p = normalizeSite($("ld-input").value);
  if (!p) { toast("That doesn't look like a domain."); return; }
  S.lockdownAllow = S.lockdownAllow || [];
  if (S.lockdownAllow.includes(p)) { toast(`${p} is already on the allowlist.`); return; }
  S.lockdownAllow.push(p);
  $("ld-input").value = "";
  await save();
  renderLockdown();
});
$("ld-input").addEventListener("keydown", e => { if (e.key === "Enter") $("btn-ld-add").click(); });

// Two-step start: arm, then commit. The arm state melts away after 6 seconds.
$("btn-ld-start").addEventListener("click", async () => {
  const mins = Number($("ld-duration").value);
  if (!(S.lockdownAllow || []).length) {
    toast("Add at least one site to the allowlist first, or you'll lock out the entire internet.");
    return;
  }
  if (!ldArmed) {
    ldArmed = true;
    $("btn-ld-start").textContent = "Click again to commit";
    $("btn-ld-start").classList.add("arm");
    setTimeout(() => {
      ldArmed = false;
      $("btn-ld-start").textContent = "Start";
      $("btn-ld-start").classList.remove("arm");
    }, 6000);
    return;
  }
  await chrome.runtime.sendMessage({ type: "startLockdown", minutes: mins });
  ldArmed = false;
  $("btn-ld-start").textContent = "Start";
  $("btn-ld-start").classList.remove("arm");
  await load();
  toast("Lockdown started.");
});

// ---------------------------------------------------------------------------
// "Take me somewhere better" destinations
// ---------------------------------------------------------------------------

function renderBetterPlaces() {
  const box = $("bp-list");
  const places = S.betterPlaces || [];
  box.innerHTML = "";
  if (!places.length) {
    box.innerHTML = `<p class="hint" style="margin:0">No destinations yet. Until you add one, the block page just sends you back.</p>`;
    return;
  }
  places.forEach((p, i) => {
    const row = document.createElement("div");
    row.className = "bp-row";
    const label = document.createElement("span");
    label.className = "bp-label";
    label.textContent = p.label;
    const url = document.createElement("span");
    url.className = "bp-url";
    url.textContent = p.url;
    const rm = document.createElement("button");
    rm.className = "rm";
    rm.textContent = "✕";
    rm.onclick = async () => {
      S.betterPlaces.splice(i, 1);
      await save();
      renderBetterPlaces();
    };
    row.append(label, url, rm);
    box.appendChild(row);
  });
}

$("btn-add-bp").addEventListener("click", async () => {
  const label = $("bp-label").value.trim();
  let url = $("bp-url").value.trim();
  if (!label || !url) { toast("Needs both a label and a URL."); return; }
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  try { new URL(url); } catch { toast("That URL isn't valid."); return; }
  S.betterPlaces = S.betterPlaces || [];
  S.betterPlaces.push({ label, url });
  $("bp-label").value = "";
  $("bp-url").value = "";
  await save();
  renderBetterPlaces();
});

// ---------------------------------------------------------------------------
// Backup & restore. Importing weaker settings goes through the gate.
// ---------------------------------------------------------------------------

function protectionScore(s) {
  let score = 0;
  if (s.enabled) score += 4;
  score += (s.sites?.length || 0);
  score += (s.keywords?.length || 0);
  if (s.shorts?.enabled) score += 3;
  if (s.adultBlock) score += 3;
  score += Object.values(s.messagesOnly || {}).filter(Boolean).length * 2;
  if (s.strict?.enabled) score += 3;
  score += Math.min(5, (s.strict?.waitSeconds || 0) / 60);
  // The allowances count against it, so an import can't open them ungated.
  if (s.profiles?.allow) score -= 1;
  if (Number(s.shorts?.sharedWindowHours) > 0) score -= 1;
  return score;
}

$("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ north: 1, exportedAt: new Date().toISOString(), settings: S }, null, 2)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "north-settings.json";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Settings exported.");
});

$("btn-import").addEventListener("click", () => $("import-file").click());

$("import-file").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast("That file isn't valid JSON."); return; }
  const incoming = data?.settings;
  if (data?.north !== 1 || !incoming || typeof incoming !== "object" || !Array.isArray(incoming.sites)) {
    toast("That doesn't look like a North settings file.");
    return;
  }
  if (inLockdown()) { toast("Lockdown is running. Import again when it ends."); return; }
  const applyImport = async () => {
    // A spent free reversal stays spent: take the union, so importing an older
    // export can't hand the passes back.
    const spent = { ...(S.freeUndoUsed || {}), ...(incoming.freeUndoUsed || {}) };
    S = incoming;
    S.freeUndoUsed = spent;
    S.sites.forEach(s => { delete s.freeUntil; });
    await save();
    // An older export can lack whole sections. Saving fills them with
    // defaults, so read it back before drawing anything.
    await load();
    toast("Settings imported.");
  };
  if (protectionScore(incoming) < protectionScore(S)) {
    gate("The file you're importing is weaker than your current protection.", applyImport);
  } else {
    await applyImport();
  }
});

// ---------------------------------------------------------------------------
// Feature requests: the suggestion box lives on its own little site now.
// ---------------------------------------------------------------------------

$("btn-feature").addEventListener("click", () => {
  window.open(SUGGEST_URL, "_blank", "noopener");
});

// ---------------------------------------------------------------------------
// Incognito coverage prompt
// ---------------------------------------------------------------------------

function checkIncognito() {
  try {
    chrome.extension.isAllowedIncognitoAccess(allowed => {
      $("incognito-banner").classList.toggle("hidden", !!allowed);
    });
  } catch { /* not available outside the extension */ }
}

/** Tabs from before North was installed or updated, still without its cleanups. */
async function checkStaleTabs(reload = false) {
  const { count = 0 } = await chrome.runtime.sendMessage({ type: "staleTabs", reload }).catch(() => ({})) || {};
  const waiting = reload ? 0 : count;
  $("stale-banner").classList.toggle("hidden", !waiting);
  $("stale-title").textContent = waiting === 1
    ? "One tab was open before North was ready, so it isn't cleaned up yet."
    : `${waiting} tabs were open before North was ready, so they aren't cleaned up yet.`;
  $("btn-stale").textContent = waiting === 1 ? "Reload it" : "Reload them";
}
$("btn-stale").addEventListener("click", () => checkStaleTabs(true));

const ALL_SITES = { origins: ["<all_urls>"] };

function checkSiteAccess() {
  try {
    chrome.permissions.contains(ALL_SITES, ok => $("access-banner").classList.toggle("hidden", !!ok));
  } catch { /* preview environment */ }
}

$("btn-access").addEventListener("click", () => {
  // Has to run straight from the click: the browser only shows the prompt
  // for a user gesture.
  chrome.permissions.request(ALL_SITES, granted => {
    checkSiteAccess();
    toast(granted ? "Site access on. Your rules apply from the next page you open."
                  : "Still no site access. Until it's allowed, North can't block anything.");
  });
});
try { chrome.permissions.onAdded.addListener(checkSiteAccess); chrome.permissions.onRemoved.addListener(checkSiteAccess); } catch {}

$("btn-incognito").addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://extensions/?id=" + chrome.runtime.id });
});

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

async function renderStats() {
  // This page can sit open for days; the numbers shouldn't.
  dash = await chrome.runtime.sendMessage({ type: "getDashboard" });
  const stats = dash.allStats || {};
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400e3);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, data: stats[key] });
  }

  let totalBlocks = 0, totalFocus = 0, totalUnlocks = 0;
  const siteCounts = {};
  for (const d of days) {
    if (!d.data) continue;
    totalFocus += d.data.focusMinutes || 0;
    totalUnlocks += d.data.unlocks || 0;
    for (const [site, n] of Object.entries(d.data.blocks || {})) {
      totalBlocks += n;
      siteCounts[site] = (siteCounts[site] || 0) + n;
    }
  }

  $("stats-summary").innerHTML = `
    <div class="stat"><div class="stat-num">${totalBlocks}</div><div class="stat-label">Distractions blocked</div></div>
    <div class="stat"><div class="stat-num">${totalFocus >= 60 ? Math.round(totalFocus / 60) + "h" : totalFocus + "m"}</div><div class="stat-label">Focused time</div></div>
    <div class="stat"><div class="stat-num">${totalUnlocks}</div><div class="stat-label">Unlocks used</div></div>
    <div class="stat"><div class="stat-num">~${Math.round(totalBlocks * 7 / 60)}h</div><div class="stat-label">Est. time reclaimed</div></div>`;

  const maxBlocks = Math.max(1, ...days.map(d =>
    Object.values(d.data?.blocks || {}).reduce((a, b) => a + b, 0)));
  $("chart-blocks").innerHTML = days.map(d => {
    const n = Object.values(d.data?.blocks || {}).reduce((a, b) => a + b, 0);
    return `<div class="bar-col" title="${d.label}: ${n} blocked">
      <div class="bar" style="height:${(n / maxBlocks) * 100}%"></div>
      <div class="bar-label">${d.label}</div></div>`;
  }).join("");

  const top = Object.entries(siteCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  $("top-blocked").innerHTML = top.length
    ? top.map(([site, n]) => `<div class="top-blocked-row"><span>${esc(site)}</span><span class="n">${n}×</span></div>`).join("")
    : `<p class="hint">No blocks recorded yet.</p>`;

  // Unlock journal: your own reasons, read back to you.
  const journal = dash.journal || [];
  $("journal").innerHTML = journal.length
    ? journal.slice(0, 30).map(j => {
        const d = new Date(j.t);
        const when = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
        return `<div class="journal-row">
          <span class="journal-when">${when}</span>
          <span class="journal-site">${esc(j.site || "")}</span>
          <span class="journal-note">"${esc(j.note)}"</span>
        </div>`;
      }).join("")
    : `<p class="hint" style="margin:0">Empty — which is the best version of this page. Every unlock you talk yourself into ends up here, in your own words.</p>`;
}

// ---------------------------------------------------------------------------
// Hash routing: #welcome onboarding, #gate=… from the popup
// ---------------------------------------------------------------------------

function handleHash() {
  if (location.hash === "#welcome") {
    history.replaceState(null, "", location.pathname);
    setWelcomeTheme(S.theme || "light");
    $("wel-wait").value = String(S.strict.waitSeconds || 30);
    paintWelcomeWait(Number($("wel-wait").value));
    welStep(1);
    $("welcome-backdrop").classList.remove("hidden");
    return;
  }
  const openSection = name => document.querySelector(`.nav-item[data-section="${name}"]`).click();
  if (location.hash === "#stats") {
    history.replaceState(null, "", location.pathname);
    openSection("stats");
    return;
  }
  // "This shouldn't be blocked" on the block page lands on the rule behind it.
  // Loosening it still goes through the gate like any other change.
  if (location.hash.startsWith("#fix=")) {
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, "", location.pathname);
    const reason = p.get("fix");
    const site = S.sites.find(s => s.pattern === p.get("site"));
    openSection({ shorts: "shorts", dmonly: "social", keyword: "keywords", adult: "more" }[reason] || "blocklist");
    if (reason === "adult") toast("The 18+ list is built in. If a site is on it by mistake, tell me through the suggestion box below.");
    else if (reason === "keyword") toast("One of these keywords matched the page. Remove it, or use a longer, more specific phrase.");
    else if (reason === "dmonly") toast("Messages only is on for this site. You can allow profiles below, or switch it off.");
    else if (reason === "shorts") toast("Short videos are blocked here. You can change what opens when people share one with you.");
    else if (site) toast(`${site.pattern} is on your list. Change its hours or remove it below.`);
    return;
  }
  const m = location.hash.match(/gate=(\w+)/);
  if (!m) return;
  history.replaceState(null, "", location.pathname);
  if (m[1] === "disable" && inLockdown()) {
    toast("Lockdown is running. It holds until its timer ends, even with North off.");
    return;
  }
  if (m[1] === "disable") {
    gate("Turning North off removes every block, limit and schedule at once.", async () => {
      S.enabled = false;
      await save();
      render();
      toast("Protection off. Come back when you're ready.");
    });
  }
  if (m[1] === "pause") {
    gate("A pause takes every block, limit and schedule off for one minute.", async () => {
      const res = await chrome.runtime.sendMessage({ type: "startPause" });
      if (res?.ok) {
        toast("Paused for one minute. Everything comes back on its own.");
      } else if (res?.error === "lockdown") {
        toast("Lockdown is running. It has no off switch, not even for a minute.");
      } else if (res?.error === "focus") {
        toast("A focus session is running. The pause waits until it ends.");
      }
    });
  }
  if (m[1] === "endFocus") {
    gate("Ending the focus session early breaks the commitment you just made.", async () => {
      await chrome.runtime.sendMessage({ type: "endFocus" });
      toast("Focus session ended.");
    });
  }
}

// Welcome theme picker: light/dark chips apply live and seed S.theme.
function setWelcomeTheme(theme) {
  const t = theme === "dark" ? "dark" : "light";
  $("wel-light").classList.toggle("selected", t === "light");
  $("wel-dark").classList.toggle("selected", t === "dark");
  northApplyTheme(t);
}
$("wel-light").addEventListener("click", () => setWelcomeTheme("light"));
$("wel-dark").addEventListener("click", () => setWelcomeTheme("dark"));

// Welcome-screen wait slider. Nothing is committed yet, so this one is free in
// both directions — it's the only place the wait can be shortened without the
// challenge, because there is no protection to weaken until "Start with these".
function paintWelcomeWait(sec) {
  const el = $("wel-wait");
  el.style.setProperty("--fill", `${((sec - WAIT_MIN) / (WAIT_MAX - WAIT_MIN)) * 100}%`);
  $("wel-wait-value").textContent = formatWait(sec);
  // The strict-mode blurb above quotes this number, so keep the two in step.
  $("wel-strict-wait").textContent = formatWait(sec);
}
$("wel-wait").addEventListener("input", e => paintWelcomeWait(Number(e.target.value)));

// The wait only applies while strict mode is on; dim it when it isn't.
$("wel-strict").addEventListener("change", e =>
  $("wel-wait-row").classList.toggle("dim", !e.target.checked));

// --- Onboarding step 1: pick sites -----------------------------------------
// Nothing is saved until "Start with these", so picking and un-picking here is
// free and silent. A custom site the user types becomes a chip like the rest.

function welPicked() {
  return [...document.querySelectorAll("#wel-picks .chip.selected")].map(c => c.dataset.site);
}

function welToggle(chip, on = !chip.classList.contains("selected")) {
  chip.classList.toggle("selected", on);
  chip.setAttribute("aria-pressed", String(on));
  $("wel-site-error").classList.add("hidden");
}

function bindWelChip(chip) { chip.addEventListener("click", () => welToggle(chip)); }
document.querySelectorAll("#wel-picks .chip").forEach(bindWelChip);

function welAddCustom() {
  const raw = $("wel-site-input").value;
  if (!raw.trim()) return;
  const p = normalizeSite(raw);
  const err = $("wel-site-error");
  if (!p) { err.textContent = "That doesn't look like a site. Try something like reddit.com."; err.classList.remove("hidden"); return; }
  if (/(^|\.)(instagram|tiktok)\.com$/.test(p)) {
    err.textContent = "Instagram and TikTok are on the next step.";
    err.classList.remove("hidden");
    $("wel-site-input").value = "";
    return;
  }
  const existing = document.querySelector(`#wel-picks .chip[data-site="${CSS.escape(p)}"]`);
  if (existing) welToggle(existing, true);
  else {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.dataset.site = p;
    chip.textContent = p;
    $("wel-picks").appendChild(chip);
    bindWelChip(chip);
    welToggle(chip, true);
  }
  $("wel-site-input").value = "";
}
$("wel-site-add").addEventListener("click", welAddCustom);
$("wel-site-input").addEventListener("keydown", e => { if (e.key === "Enter") welAddCustom(); });

let welMode = "always";
document.querySelectorAll("#wel-mode .chip").forEach(c => c.addEventListener("click", () => {
  welMode = c.dataset.mode;
  document.querySelectorAll("#wel-mode .chip").forEach(x => x.classList.toggle("selected", x === c));
}));

function welStep(n) {
  $("wel-step-sites").classList.toggle("hidden", n !== 1);
  $("wel-step-protect").classList.toggle("hidden", n !== 2);
  const picked = welPicked();
  $("wel-protect-sub").textContent = picked.length
    ? `${picked.length === 1 ? picked[0] : picked.length + " sites"} will be blocked ${
        { always: "at all times", limit: "after 30 minutes a day", schedule: "on weekdays, 9 to 5" }[welMode]}. Now the protections that hold everywhere. You can change any of them later; loosening one just asks for a short pause first.`
    : "No sites yet. You can add them any time from the Sites tab. Now the protections that hold everywhere. You can change any of them later; loosening one just asks for a short pause first.";
}

$("wel-next").addEventListener("click", () => {
  welAddCustom(); // a typed-but-not-added site still counts
  if (!welPicked().length) {
    $("wel-site-error").textContent = "Pick at least one, or skip for now. Until something is on the list, focus sessions have nothing to hold.";
    $("wel-site-error").classList.remove("hidden");
    return;
  }
  welStep(2);
});
$("wel-skip").addEventListener("click", () => {
  document.querySelectorAll("#wel-picks .chip.selected").forEach(c => welToggle(c, false));
  welStep(2);
});
$("wel-back").addEventListener("click", () => welStep(1));

$("wel-apply").addEventListener("click", async () => {
  // Step 1's picks become real rules, with the mode chosen there.
  const picked = welPicked().filter(p => !S.sites.some(s => s.pattern === p));
  picked.forEach((pattern, i) => {
    const id = "s_" + (Date.now() + i).toString(36);
    // Fresh off the welcome screen, nobody knows yet whether "always" was
    // right. Editing or removing these is free for the first few minutes.
    S.sites.push({
      id,
      pattern,
      mode: welMode,
      schedule: welMode === "schedule" ? [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }] : [],
      limitMins: 30,
      freeUntil: Date.now() + WELCOME_GRACE_MS
    });
  });
  S.shorts.enabled = $("wel-shorts").checked;
  S.messagesOnly.instagram = $("wel-ig").checked;
  S.strict.enabled = $("wel-strict").checked;
  S.strict.waitSeconds = Number($("wel-wait").value);
  S.theme = $("wel-dark").classList.contains("selected") ? "dark" : "light";
  await save();
  render();
  $("welcome-backdrop").classList.add("hidden");
  if (picked.length) {
    toast(`You're set. ${picked.length} ${picked.length === 1 ? "site is" : "sites are"} on your list. Changing or removing ${picked.length === 1 ? "it" : "them"} is free for the next five minutes.`);
  } else {
    toast("Good start. Add the sites that pull you in whenever you're ready.");
    $("add-site-input").focus();
  }
});

// The sidebar showed a hand-written version that had fallen behind.
try { $("version").textContent = "North v" + chrome.runtime.getManifest().version; } catch { /* preview environment */ }

load();
checkIncognito();
checkSiteAccess();
checkStaleTabs();
