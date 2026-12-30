// North — YouTube content script
// Hides Shorts everywhere, optionally the home feed / related / comments,
// hides videos whose title or channel matches blocked keywords, and opens the
// player in theatre mode once the related sidebar is gone. In fullscreen,
// scrolling down opens the comments instead of YouTube's grid of more videos.

(() => {
  let settings = null;

  const SHORTS_CSS = `
    ytd-rich-shelf-renderer[is-shorts],
    ytd-reel-shelf-renderer,
    ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
    grid-shelf-view-model,
    ytm-shorts-lockup-view-model,
    ytd-guide-entry-renderer:has(a#endpoint[title="Shorts"]),
    ytd-mini-guide-entry-renderer:has(a[title="Shorts"]),
    yt-chip-cloud-chip-renderer:has(yt-formatted-string[title="Shorts"]),
    a[title="Shorts"][href^="/shorts"],
    ytd-rich-item-renderer:has(a[href^="/shorts"]) {
      display: none !important;
    }`;

  const HOME_FEED_CSS = `
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer #contents,
    ytd-browse[page-subtype="home"] ytd-feed-filter-chip-bar-renderer {
      display: none !important;
    }`;

  // A softer alternative to hiding the home feed: keep just the first three
  // recommendations and drop the All / Gaming / Music chip bar. Hiding the
  // continuation sentinel stops infinite scroll from loading a fourth.
  //
  // Thumbnails stay at their native size on purpose. We used to force
  // --ytd-rich-grid-items-per-row to shrink them, but YouTube only reads that
  // variable for each card's width — row height and the grid's vertical
  // offsets are measured in its own script from its own column count. With
  // the two disagreeing, cards were laid out over the space above them and
  // the top of every thumbnail was clipped. Three cards at the size YouTube
  // picked is quiet enough.
  const CALM_HOME_CSS = `
    ytd-browse[page-subtype="home"] ytd-feed-filter-chip-bar-renderer { display: none !important; }
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer #contents > ytd-rich-item-renderer:nth-of-type(n+4),
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer #contents > ytd-rich-section-renderer,
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer #contents > ytd-continuation-item-renderer {
      display: none !important;
    }
    /* Layout variant that wraps cards in rows: keep the first row, first three. */
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents > ytd-rich-grid-row:nth-of-type(n+2),
    ytd-browse[page-subtype="home"] ytd-rich-grid-row #contents > ytd-rich-item-renderer:nth-of-type(n+4) {
      display: none !important;
    }
    /* The chip bar is gone, so nothing should still be pulled up under it. */
    ytd-browse[page-subtype="home"] ytd-rich-grid-renderer #contents {
      margin-top: 0 !important;
    }`;

  const RELATED_CSS = `
    ytd-watch-flexy #secondary ytd-watch-next-secondary-results-renderer,
    ytd-watch-flexy #related,
    /* the wall of "watch next" thumbnails YouTube overlays once a video ends */
    .html5-endscreen,
    .ytp-endscreen-content,
    .ytp-ce-element {
      display: none !important;
    }`;

  const COMMENTS_CSS = `
    ytd-comments#comments,
    ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"] {
      display: none !important;
    }`;

  // The grid of more videos that slides up when you scroll in fullscreen, and
  // the strip of it that peeks out above the controls. YouTube lifts the
  // controls by the peek height, so that goes to zero with it.
  const FS_GRID_CSS = player => `
    ${player} .ytp-fullscreen-grid { display: none !important; }
    ${player} { --ytp-grid-peek-height: 0px !important; }`;

  // YouTube sets display:none on everything around the player in fullscreen,
  // comments included. While the sheet is open that column is laid out again,
  // invisible and unclickable, and only the comments show: a strip along
  // the bottom of the video.
  const FS_COMMENTS_CSS = `
    /* YouTube's own colours, under their current and older names, so the panel
       always matches the comment text. The last resort follows its theme. */
    html {
      --north-fs-bg: var(--yt-sys-color-baseline--base-background, var(--yt-spec-base-background, #fff));
      --north-fs-text: var(--yt-sys-color-baseline--text-primary, var(--yt-spec-text-primary, #0f0f0f));
      --north-fs-dim: var(--yt-sys-color-baseline--text-secondary, var(--yt-spec-text-secondary, #606060));
      --north-fs-line: var(--yt-spec-10-percent-layer, rgba(0, 0, 0, .1));
    }
    html[dark] {
      --north-fs-bg: var(--yt-sys-color-baseline--base-background, var(--yt-spec-base-background, #0f0f0f));
      --north-fs-text: var(--yt-sys-color-baseline--text-primary, var(--yt-spec-text-primary, #f1f1f1));
      --north-fs-dim: var(--yt-sys-color-baseline--text-secondary, var(--yt-spec-text-secondary, #aaa));
      --north-fs-line: var(--yt-spec-10-percent-layer, rgba(255, 255, 255, .2));
    }
    html.north-fs-comments ytd-watch-flexy[fullscreen] :is(#columns, #single-column-container):has(ytd-comments#comments) {
      display: block !important; position: fixed !important; inset: 0 !important;
      z-index: 2100 !important; margin: 0 !important; padding: 0 !important;
      max-width: none !important; min-width: 0 !important;
      visibility: hidden !important; pointer-events: none !important;
    }
    html.north-fs-comments ytd-watch-flexy[fullscreen] #secondary,
    html.north-fs-comments ytd-watch-flexy[fullscreen] #related { display: none !important; }
    /* Any of these on a parent would pin the panel to it, not to the screen. */
    html.north-fs-comments ytd-watch-flexy[fullscreen] :is(#columns, #single-column-container) :has(ytd-comments#comments) {
      transform: none !important; filter: none !important; contain: none !important;
      will-change: auto !important; view-transition-name: none !important;
      overflow: visible !important;
    }
    /* A strip along the bottom, an eighth of the screen: one or two comments
       at a time, with the video still in view. */
    html { --north-fs-h: clamp(108px, 12.5vh, 180px); }
    html.north-fs-comments ytd-watch-flexy[fullscreen] ytd-comments#comments {
      display: block !important; visibility: visible !important; pointer-events: auto !important;
      position: fixed !important; left: 50% !important; bottom: 0 !important;
      width: min(960px, 100vw) !important; height: var(--north-fs-h) !important; margin: 0 0 0 max(-480px, -50vw) !important;
      min-height: 0 !important; box-sizing: border-box !important; padding: 12px 56px 12px 20px !important;
      overflow-y: auto !important; overscroll-behavior: contain; scrollbar-width: none;
      /* Comments load in above the spinner; without this the list opens partway down. */
      overflow-anchor: none !important;
      background: var(--north-fs-bg);
      color: var(--north-fs-text);
      border-radius: 14px 14px 0 0; box-shadow: 0 -8px 32px rgba(0, 0, 0, .4);
    }
    /* Only who said what. Replying, sorting and threads are for the full page. */
    html.north-fs-comments ytd-watch-flexy[fullscreen] ytd-comments#comments :is(
      ytd-comments-header-renderer, ytd-comment-replies-renderer, #replies, #toolbar,
      ytd-comment-engagement-bar, #action-menu, .threadline, .thread-hitbox) { display: none !important; }
    html.north-fs-comments ytd-watch-flexy[fullscreen] ytd-comments#comments ytd-comment-thread-renderer {
      margin: 0 0 12px !important; padding: 0 !important;
    }
    /* Keep the player's controls and captions above the strip. */
    html.north-fs-comments #movie_player .ytp-chrome-bottom { bottom: var(--north-fs-h) !important; }
    html.north-fs-comments #movie_player .ytp-fullscreen-quick-actions { display: none !important; }
    html.north-fs-comments #movie_player .caption-window.ytp-caption-window-bottom { margin-bottom: var(--north-fs-h) !important; }
    #north-fs-bar {
      position: fixed; z-index: 2101; bottom: calc(var(--north-fs-h) - 44px);
      left: 50%; margin-left: calc(min(480px, 50vw) - 46px);
    }
    #north-fs-bar button {
      width: 36px; height: 36px; border: 0; border-radius: 50%; cursor: pointer;
      background: none; color: var(--north-fs-dim); font-size: 20px; line-height: 1;
    }
    #north-fs-bar button:hover { background: var(--north-fs-line); }
    @media (prefers-reduced-motion: no-preference) {
      html.north-fs-comments ytd-watch-flexy[fullscreen] ytd-comments#comments,
      #north-fs-bar { animation: north-fs-in .22s ease-out; }
      @keyframes north-fs-in { from { transform: translateY(var(--north-fs-h)); } }
    }`;

  // The whole left rail: expanded guide, mini guide and the hamburger that
  // opens them. The top bar (logo, search, account) stays. History, liked
  // videos and playlists still open by direct URL — on purpose.
  const SIDEBAR_CSS = `
    tp-yt-app-drawer#guide,
    #guide.ytd-app,
    ytd-mini-guide-renderer,
    #guide-button.ytd-masthead,
    ytd-masthead #guide-button {
      display: none !important;
    }
    #page-manager.ytd-app {
      margin-left: 0 !important;
    }`;

  // Sidebar promo destinations: Movies & TV, Music, Live. Matched by title
  // (English UI) and by their stable hrefs as a locale-proof fallback.
  const EXPLORE_CSS = `
    ytd-guide-entry-renderer:has(a#endpoint[title="Movies & TV"]),
    ytd-guide-entry-renderer:has(a#endpoint[title="Movies"]),
    ytd-guide-entry-renderer:has(a#endpoint[title="Music"]),
    ytd-guide-entry-renderer:has(a#endpoint[title="Live"]),
    ytd-guide-entry-renderer:has(a#endpoint[href="/feed/storefront"]),
    ytd-guide-entry-renderer:has(a#endpoint[href^="/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ"]),
    ytd-guide-entry-renderer:has(a#endpoint[href^="/channel/UC4R8DWoMoI7CAwX8_LjQHig"]),
    ytd-guide-entry-renderer:has(a#endpoint[href^="/gaming"]) {
      display: none !important;
    }`;

  const SUBS_CSS = `
    ytd-guide-entry-renderer:has(a[href="/feed/subscriptions"]),
    ytd-mini-guide-entry-renderer:has(a[href="/feed/subscriptions"]),
    ytd-browse[page-subtype="subscriptions"] ytd-rich-grid-renderer #contents,
    ytd-browse[page-subtype="subscriptions"] ytd-section-list-renderer #contents,
    /* the sidebar list of subscribed channels: remember who you came for */
    ytd-guide-section-renderer:has(a#endpoint[href^="/@"]) {
      display: none !important;
    }`;

  const active = () => !!settings?.enabled && !window.northPaused?.();
  const fullscreenCommentsOn = () => active() && !settings.youtube?.hideComments &&
    settings.youtube?.fullscreenComments !== false;

  function applyStyles() {
    document.getElementById("north-yt-style")?.remove();
    if (!settings?.enabled || window.northPaused?.()) return;
    let css = "";
    if (settings.shorts?.enabled) css += SHORTS_CSS;
    if (settings.youtube?.hideHomeFeed) css += HOME_FEED_CSS;
    else if (settings.youtube?.calmHomeFeed) css += CALM_HOME_CSS;
    if (settings.youtube?.hideRelated) css += RELATED_CSS;
    if (settings.youtube?.hideComments) css += COMMENTS_CSS;
    // "Hide related" means the grid too. Otherwise it only gives way while the
    // video plays; at the end it is YouTube's end screen.
    if (settings.youtube?.hideRelated) css += FS_GRID_CSS(".html5-video-player");
    else if (fullscreenCommentsOn()) css += FS_GRID_CSS(".html5-video-player:not(.ended-mode)");
    if (fullscreenCommentsOn()) css += FS_COMMENTS_CSS;
    if (settings.youtube?.hideSubscriptions) css += SUBS_CSS;
    if (settings.youtube?.hideSidebar !== false) css += SIDEBAR_CSS;
    else if (settings.youtube?.hideExplore !== false) css += EXPLORE_CSS;
    if (!css) return;
    const style = document.createElement("style");
    style.id = "north-yt-style";
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  // --- Calm placeholder when the home feed is hidden -----------------------

  function ensureFeedPlaceholder() {
    const isHome = location.pathname === "/" && !location.search &&
      settings?.youtube?.hideHomeFeed;
    const isSubs = location.pathname.startsWith("/feed/subscriptions") &&
      settings?.youtube?.hideSubscriptions;
    if (!settings?.enabled || window.northPaused?.() || (!isHome && !isSubs)) {
      document.getElementById("north-yt-placeholder")?.remove();
      return;
    }
    const grid = document.querySelector(
      'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer,' +
      'ytd-browse[page-subtype="subscriptions"] ytd-rich-grid-renderer,' +
      'ytd-browse[page-subtype="subscriptions"] ytd-section-list-renderer');
    if (!grid || document.getElementById("north-yt-placeholder")) return;
    const card = document.createElement("div");
    card.id = "north-yt-placeholder";
    card.innerHTML = `
      <div class="north-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 19 20.5 12 17 5 20.5Z"/></svg></div>
      <h2>Search with intention</h2>
      <p>North hid the feed so it can't choose for you.<br>
      If you came here for something specific, search for it. If not, something better is probably waiting.</p>`;
    const style = document.createElement("style");
    style.textContent = `
      #north-yt-placeholder { max-width: 460px; margin: 12vh auto; text-align: center;
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--yt-sys-color-baseline--text-primary, var(--yt-spec-text-primary, ${document.documentElement.hasAttribute("dark") ? "#f1f1f1" : "#0f0f0f"})); }
      #north-yt-placeholder .north-mark { width: 56px; height: 56px; margin: 0 auto 20px;
        display: grid; place-items: center; font-size: 24px; color: #fff;
        border-radius: 16px; background: linear-gradient(150deg,#4e8c6a,#356b52 52%,#24503c); }
      #north-yt-placeholder .north-mark svg { width: 54%; height: 54%; fill: #fff; }
      #north-yt-placeholder h2 { font-size: 22px; font-weight: 600; margin: 0 0 10px; }
      #north-yt-placeholder p { font-size: 14px; line-height: 1.6; opacity: .75; margin: 0; }`;
    card.appendChild(style);
    grid.parentElement.insertBefore(card, grid);
  }

  // --- Theatre mode when the related rail is hidden -----------------------

  // With "up next" gone, the player sits in a narrow column beside a column
  // of nothing. Theatre mode gives that width back. Engaged once per video:
  // if you put the player back to the default size, it stays where you put it.
  let theatreTried = false;

  function ensureTheatre() {
    if (!settings?.enabled || window.northPaused?.()) return;
    if (!settings.youtube?.hideRelated || settings.youtube?.theatreMode === false) return;
    if (theatreTried || location.pathname !== "/watch") return;
    const flexy = document.querySelector("ytd-watch-flexy");
    const sizeButton = document.querySelector(".ytp-size-button");
    // Player not mounted yet — a later mutation brings us back.
    if (!flexy || !sizeButton) return;
    theatreTried = true;
    // YouTube remembers the choice itself, so most loads are already wide.
    if (!flexy.hasAttribute("theater")) sizeButton.click();
  }

  // --- Fullscreen: scroll down for comments ---------------------------------

  // Enough travel to be a scroll and not a brush of the trackpad.
  const FS_OPEN_PX = 60;
  // A flick keeps sending wheel events for a while. One flick should open the
  // sheet or close it, not both, and not race through the comments either.
  const FS_SETTLE_MS = 350;
  // A trackpad coasts for longer than that. The flick that opened the comments
  // is ignored to its end, but someone who just keeps scrolling gets through.
  const FS_COAST_MS = 1500;
  // Things in the player that scroll by themselves.
  const FS_SCROLLERS = ".ytp-popup, .ytp-panel, .ytp-playlist-menu, ytd-live-chat-frame, #chat, " +
    "ytd-playlist-panel-renderer, ytd-engagement-panel-section-list-renderer, tp-yt-paper-dialog, ytd-popup-container";
  const fs = { travel: 0, lastWheel: 0, quietUntil: 0, coastUntil: 0 };

  const sheetOpen = () => document.documentElement.classList.contains("north-fs-comments");

  /** The comments, if this video has them (live streams don't). */
  function commentsEl() {
    const el = document.querySelector("ytd-watch-flexy[fullscreen] ytd-comments#comments");
    return el && !el.hidden && document.fullscreenElement?.contains(el) ? el : null;
  }

  function openSheet(comments) {
    document.documentElement.classList.add("north-fs-comments");
    comments.scrollTop = 0;
    const bar = document.createElement("div");
    bar.id = "north-fs-bar";
    const close = document.createElement("button");
    close.textContent = "×";
    close.setAttribute("aria-label", "Close comments");
    close.title = "Close comments (or scroll up)";
    close.addEventListener("click", closeSheet);
    bar.append(close);
    document.body.appendChild(bar);
    // The rest of the opening flick isn't meant for the comments. YouTube can
    // take a while to lay them out, so the wait starts once they're drawn.
    fs.quietUntil = Infinity;
    fs.coastUntil = Date.now() + FS_COAST_MS;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (sheetOpen()) fs.quietUntil = Date.now() + FS_SETTLE_MS;
    }));
    // YouTube loads comments when they scroll into view, and in fullscreen
    // nothing scrolls. This gives its check a nudge.
    window.dispatchEvent(new Event("scroll"));
  }

  function closeSheet() {
    if (!sheetOpen()) return;
    document.documentElement.classList.remove("north-fs-comments");
    document.getElementById("north-fs-bar")?.remove();
    fs.travel = 0;
    fs.coastUntil = 0;
    fs.quietUntil = Date.now() + FS_SETTLE_MS;
  }

  function onWheel(e) {
    if (!document.fullscreenElement || e.ctrlKey || !active()) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const comments = fullscreenCommentsOn() ? commentsEl() : null;
    const inside = !!comments && comments.contains(e.target);
    if (!inside && e.target.closest?.(FS_SCROLLERS)) return;

    // Without comments to show, YouTube's grid keeps the gesture, unless the
    // user has asked for no related videos.
    if (!comments && !settings.youtube?.hideRelated) return;
    const player = e.target.closest?.("#movie_player");
    if (!comments && !player) return;

    const swallow = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (!comments) { swallow(); return; }

    // deltaMode 1 counts lines, 2 counts pages.
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
    const now = Date.now();
    // When it was scrolled, not when a busy page got round to it: otherwise
    // one flick can look like two.
    const newGesture = e.timeStamp - fs.lastWheel > 200;
    fs.lastWheel = e.timeStamp;
    if (newGesture) { fs.travel = 0; fs.fromTop = comments.scrollTop <= 0; }

    if (newGesture) fs.coastUntil = 0;
    if (now < Math.max(fs.quietUntil, fs.coastUntil)) { swallow(); return; }

    if (!sheetOpen()) {
      // The end screen is YouTube's grid, and it's allowed to be there.
      if (document.querySelector("#movie_player.ended-mode") && !settings.youtube?.hideRelated) return;
      swallow();
      fs.travel = dy > 0 ? fs.travel + dy : 0;
      if (fs.travel >= FS_OPEN_PX) openSheet(comments);
      return;
    }
    // Up from the top closes it, but only if the scroll began at the top:
    // flicking back up through a thread should stop there.
    if (dy < 0 && comments.scrollTop <= 0 && fs.fromTop) { swallow(); closeSheet(); return; }
    // Over the video, the wheel still moves the comments.
    if (!inside) { swallow(); comments.scrollBy(0, dy); }
  }

  // --- Keyword filtering of video renderers --------------------------------

  function keywordList() {
    const a = settings?.keywords || [];
    const b = settings?.youtube?.titleKeywords || [];
    return [...a, ...b].map(k => k.toLowerCase()).filter(Boolean);
  }

  const RENDERERS = [
    "ytd-rich-item-renderer", "ytd-video-renderer", "ytd-compact-video-renderer",
    "ytd-grid-video-renderer", "ytd-playlist-renderer", "ytd-radio-renderer",
    "yt-lockup-view-model"
  ].join(",");

  // Older cards name their parts by id. The current ones (yt-lockup-view-model)
  // have an <h3> and a metadata block whose first row is the channel.
  function cardText(el) {
    const title = el.querySelector("#video-title, h3")?.textContent || "";
    const channel = el.querySelector(
      'ytd-channel-name, #channel-name, yt-content-metadata-view-model [class*="metadata-row"]')?.textContent || "";
    return (title + " " + channel).trim().toLowerCase();
  }

  function filterVideos() {
    if (!active()) return;
    const blockKws = keywordList();
    const allowKws = (settings.youtube?.allowedKeywords || []).map(k => k.toLowerCase());
    const topicMode = settings.youtube?.topicMode && allowKws.length > 0;
    if (!blockKws.length && !topicMode) return;

    for (const el of document.querySelectorAll(RENDERERS)) {
      // YouTube fills cards in late and reuses them for other videos, so a
      // card is judged again whenever its text changes.
      const text = cardText(el);
      if (!text || judged.get(el) === text) continue;
      judged.set(el, text);
      const blocked = blockKws.some(k => text.includes(k));
      // Topic mode: in feeds and search, only videos matching your topics survive.
      const offTopic = topicMode && !allowKws.some(k => text.includes(k));
      if (blocked || offTopic) {
        el.setAttribute("data-north-hidden", "");
        el.style.setProperty("display", "none", "important");
      } else unhide(el);
    }
  }

  let judged = new WeakMap(); // card -> the text it was last judged on

  function unhide(el) {
    if (!el.hasAttribute("data-north-hidden")) return;
    el.removeAttribute("data-north-hidden");
    el.style.removeProperty("display");
  }

  // --- Wiring ----------------------------------------------------------------

  let scheduled = false;
  function onMutate() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      filterVideos();
      ensureFeedPlaceholder();
      ensureTheatre();
    }, 250);
  }

  function boot() {
    applyStyles();
    const obs = new MutationObserver(onMutate);
    const start = () => {
      if (!document.body) return requestAnimationFrame(start);
      obs.observe(document.body, { childList: true, subtree: true });
      onMutate();
    };
    start();
    // YouTube SPA navigation
    window.addEventListener("yt-navigate-finish", () => {
      closeSheet(); // autoplay moved on to a video with its own comments
      theatreTried = false;
      onMutate();
    });

    // Capture, on window: ahead of the player, which would open its grid.
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) closeSheet(); });

    // A back/forward-cache restore can resurrect a page that should be
    // blocked. A fresh load puts it back through the rules.
    window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });

    // Report playback position so a mid-video block can resume, not restart.
    setInterval(() => {
      if (location.pathname !== "/watch") return;
      const video = document.querySelector("video.html5-main-video, video");
      const vid = new URLSearchParams(location.search).get("v");
      if (video && vid && video.currentTime > 10) {
        chrome.runtime.sendMessage({ type: "ytTime", videoId: vid, t: video.currentTime }).catch(() => {});
      }
    }, 5000);
  }

  chrome.storage.local.get("settings", ({ settings: s }) => {
    settings = s || {};
    boot();
  });
  // Re-style and re-judge every video card that was already on the page.
  function refresh() {
    applyStyles();
    theatreTried = false;
    if (!fullscreenCommentsOn()) closeSheet();
    judged = new WeakMap();
    document.querySelectorAll("[data-north-hidden]").forEach(unhide);
    onMutate();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      settings = changes.settings.newValue || {};
      refresh();
    }
  });
  // A pause takes the hiding with it, and the minute puts it back.
  window.northOnPauseChange?.(refresh);
})();
