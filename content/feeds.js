// North — Facebook and Snapchat content script
// Hides Reels and Spotlight where they turn up inside other pages. Their own
// addresses are blocked by the background worker.

(() => {
  let settings = null;

  // Scoped to the feed and the site's navigation, so a reel someone sent in
  // Messenger stays visible. Feed posts keep a thin strip: with no height at
  // all, the end of the feed would stay in view and keep loading more.
  const FACEBOOK_CSS = `
    :is([role="feed"], [role="main"]) [aria-label="Reels"]:not([role="main"]),
    [role="navigation"] a[href*="/reel/"], [role="banner"] a[href*="/reel/"],
    [role="navigation"] a[href*="/reels/"] { display: none !important; }
    [role="feed"] > div:has(a[href*="/reel/"]) > * { display: none !important; }
    [role="feed"] > div:has(a[href*="/reel/"])::before {
      content: "Reel hidden by North"; display: block; padding: 18px 16px;
      font: 13px/1.4 system-ui, sans-serif; opacity: .55;
    }`;
  const SNAPCHAT_CSS = `
    a[href^="/spotlight"], a[href*="snapchat.com/spotlight"] { display: none !important; }`;

  const css = /(^|\.)snapchat\.com$/.test(location.hostname) ? SNAPCHAT_CSS : FACEBOOK_CSS;

  function apply() {
    document.getElementById("north-feeds-style")?.remove();
    if (!settings?.enabled || window.northPaused?.() || !settings.shorts?.enabled) return;
    const style = document.createElement("style");
    style.id = "north-feeds-style";
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  chrome.storage.local.get("settings", ({ settings: s }) => { settings = s || {}; apply(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) { settings = changes.settings.newValue || {}; apply(); }
  });
  window.northOnPauseChange?.(apply);
})();
