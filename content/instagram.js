// North — Instagram content script
// In DM-only mode, navigation is enforced by the background worker; this
// script removes the temptation surface: every nav item except Messages.

(() => {
  let settings = null;

  const DM_ONLY_CSS = `
    /* Hide all primary nav links except Direct messages and the profile/menu */
    a[href="/"]:not([aria-label*="Direct"]),
    a[href^="/explore"],
    a[href^="/reels"],
    svg[aria-label="Home"], svg[aria-label="Search"], svg[aria-label="Explore"],
    svg[aria-label="Reels"], svg[aria-label="Notifications"],
    a[href^="/p/"], a[href*="/create/"] {
      display: none !important;
    }
    /* Hide parent nav wrappers of hidden icons */
    div:has(> a > div > div > svg[aria-label="Home"]),
    div:has(> a > div > div > svg[aria-label="Search"]),
    div:has(> a > div > div > svg[aria-label="Explore"]),
    div:has(> a > div > div > svg[aria-label="Reels"]),
    div:has(> a > div > div > svg[aria-label="Notifications"]),
    span:has(> div > a > div > svg[aria-label="Notifications"]) {
      display: none !important;
    }`;

  const REELS_ONLY_CSS = `
    a[href^="/reels"], svg[aria-label="Reels"],
    div:has(> a > div > div > svg[aria-label="Reels"]) {
      display: none !important;
    }`;

  // Profiles allowed: the header, bio and grid show, but nothing in the grid
  // opens — post and reel tiles stay as pictures you can see and can't click,
  // and the Reels and Tagged tabs go. The background worker blocks those
  // addresses too, so this is the visible half of the rule, not all of it.
  const PROFILE_CSS = `
    main a[href*="/p/"], main a[href*="/reel/"] {
      pointer-events: none !important;
      cursor: default !important;
    }
    main a[href$="/reels/"], main a[href$="/tagged/"] {
      display: none !important;
    }`;

  const RESERVED = /^\/(explore|reels?|p|tv|stories|direct|accounts|about|legal|developer|challenge|emails|web|api|graphql|ajax|static|login|logout|create|your_activity|notifications|session|privacy|terms|help|lite|nametag|oauth|directory|topics|ar|sitemap)(\/|$)/i;
  const onProfile = () =>
    /^\/[\w.]{1,30}\/?((followers|following)\/?)?$/.test(location.pathname) && !RESERVED.test(location.pathname);

  function apply() {
    document.getElementById("north-ig-style")?.remove();
    if (!settings?.enabled || window.northPaused?.()) return;
    let css = "";
    const profile = settings.profiles?.allow && onProfile();
    // On a profile the grid tiles are /p/ links; messages-only mode would hide
    // them all, so that one selector sits out while a profile is open.
    if (settings.messagesOnly?.instagram) css += profile ? DM_ONLY_CSS.replace('a[href^="/p/"], ', "") : DM_ONLY_CSS;
    else if (settings.shorts?.enabled) css += REELS_ONLY_CSS;
    if (profile) css += PROFILE_CSS;
    if (!css) return;
    const style = document.createElement("style");
    style.id = "north-ig-style";
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  // The "press back twice" loophole: Chrome can restore this page from the
  // back/forward cache with a reel modal still open while the URL reads as an
  // allowed /direct path. A fresh load kills the stale modal and puts the
  // current URL back through the rules.
  window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });

  // Instagram is a single-page app: going from the inbox to a profile doesn't
  // reload, so the profile rules are re-applied when the address changes.
  let path = location.pathname;
  setInterval(() => { if (location.pathname !== path) { path = location.pathname; apply(); } }, 500);

  chrome.storage.local.get("settings", ({ settings: s }) => {
    settings = s || {};
    apply();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      settings = changes.settings.newValue || {};
      apply();
    }
  });
  // A pause takes the nav stripping with it, and the minute puts it back.
  window.northOnPauseChange?.(apply);
})();
