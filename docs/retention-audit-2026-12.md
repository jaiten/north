# Retention audit, December 2026

North collects no usage data, so this audit can't measure churn directly. It
reads the code, then drives the real extension in Chromium through a first
install and everyday use, looking for the moments where a new user decides
North isn't worth keeping.

**Method.** The unpacked extension was loaded into Chromium with Playwright.
Every site was stubbed locally, and the navigation rules were exercised the way
a user meets them. The probes that matter are listed under each finding.

## The short version

North is built so that **removing a protection is expensive, but uninstalling
is three clicks**. Once someone hits a block they didn't expect, the cheapest
way out is to remove North. The wait and the 20-word journal are meant to
interrupt an impulse, but they apply just as much to a reasonable fix. Most of
the findings below are cases where normal, healthy use runs into that friction.

## Findings, most damaging first

### 1. Normal social use broke, and the only way out was uninstalling *(fixed in 1.5)*
- Probe: three reels from the same friend in a DM thread. The first opened,
  the second was blocked for 10 minutes, and re-opening the first was blocked
  permanently.
- Probe: in messages-only mode, tapping a friend's name opened a block page
  (`instagram.com/<user>/`, `x.com/<user>`, `linkedin.com/in/<user>`).
- Both happen in the first hour for anyone who turns on Instagram messages-only
  during onboarding, and the welcome screen offers exactly that. A user who
  can't watch what their friends send or look at who messaged them doesn't
  read this as focus. They read it as the extension being broken.
- 1.5 adds a time window for shared items and an optional profiles switch (see
  the README).

### 2. Focus sessions do nothing for new users *(fixed in 1.5)*
- Probe: start a 25-minute focus session with an empty blocklist, then open
  reddit.com: it loads.
- Nothing is blocked until the user adds sites, and the popup's main action is
  "Start focusing". A new user who presses the biggest button and sees no
  effect concludes North doesn't work.
- 1.5 shows "Your blocklist is empty…" under the button, and onboarding now
  opens with "What pulls you away?": pick sites, choose always / 30 min a day /
  weekdays 9–5, then the protections. Skipping is allowed but deliberate.

### 3. Onboarding sells fear before value *(fixed in 1.5)*
- The welcome screen says "Hard to undo" five times. Its first decision is how
  long to be locked out, and it ends with "weakening them takes a little work.
  That's deliberate." No site gets blocked during onboarding, so the first
  thing a user learns is how hard North will be to escape.
- 1.5 leads with the payoff (step 1 picks sites), and the tags now read
  "Pause to undo" with copy that says nothing is permanent. Still worth
  trying: a 30-second default wait instead of 60.

### 4. Leaks make North look flimsy *(fixed in 1.5)*
- `youtube.com/@channel/shorts` loaded the Shorts feed. Now blocked.
- `instagram.com/<user>/reel/<id>` bypassed the short-video block. Now blocked.
- In X messages-only mode, any handle starting with "i" loaded
  (`x.com/ilovecats`), because the allowlist checked prefixes rather than path
  segments. Now fixed.
- Incognito isn't covered unless the user turns it on in Chrome. There's a
  banner, but the gap is a one-step bypass that tells a motivated user North
  can't hold.

### 5. Nothing brings anyone back *(not changed)*
- After day three, the only notifications are "focus session complete" and
  "lockdown complete". Stats live two clicks deep, in the options page. There's
  no weekly summary, no streak, and nothing on the toolbar icon.
- Suggestion: a badge on the icon with today's blocked count, and an opt-in
  Sunday notification ("You skipped the feed 41 times this week, about 5
  hours"). Both stay on-device, so the privacy promise holds.

### 6. Without site access North silently does nothing *(fixed in 1.5)*
- The README notes that Firefox treats host permissions as optional. Nothing
  in the code calls `permissions.request`, so on Firefox North installs, shows
  its UI, and blocks nothing until the user finds about:addons. If North is
  listed on AMO, this alone could explain near-total churn there.
- The same happens in Chrome when site access is set to "On click".
- 1.5 checks access on the settings page and in the popup, says plainly that
  nothing is being blocked, and offers a one-click "Allow site access".

### 7. You can't see why people leave *(not changed)*
- The goodbye page links to a feedback form, which is good. But "Tell me why
  you left" is a blank form. One tap on a reason ("blocked something I needed",
  "too hard to change settings", "didn't seem to work", "switched blockers")
  gets several times more answers. Pass the version and install age in the
  uninstall URL's query string (no personal data) so answers can be grouped.
- Chrome Web Store's weekly-users chart is the only retention signal today.
  Compare it with installs per week to know whether a change helped.

## What 1.5 changes, at a glance

| Problem | Change |
|---|---|
| Friends' reels: one per thread per 10 min | Optional window: everything sent in the last 1h / 6h / 24h / 3d / 7d opens; listed in the popup |
| Profiles blocked in messages-only | "Let me view profiles": the profile page opens, the grid can't be clicked, the Reels tab is hidden |
| Focus with an empty list does nothing | Onboarding starts by picking sites; popup warns if the list is still empty |
| YouTube channel Shorts tab, `/<user>/reel/` URLs, X `/i` prefix leak | Blocked / fixed |
| Accounts like `instagram.com/reelsmith` blocked as short video | Paths matched by whole segment |
| No site access means no blocking, silently | Banner and popup warning with one-click grant |
| "Hard to undo" fear in onboarding | "Pause to undo", softer copy |

## Known limits of the 1.5 changes
- Send times are read from text in the conversation. The parser understands
  English formats ("Today 3:42 PM", "Yesterday", "Mon", "Nov 28", "3h"). A
  link with no readable time falls back to the one-at-a-time rule; it is never
  treated as recent. This hasn't been tested against the live Instagram,
  Messenger or X DOM, which change often. Check it on a real account before
  release.
- If Instagram renders shared reels in DMs as buttons rather than links, the
  reader finds nothing and the one-at-a-time rule applies as before.
- Someone can still message reels to themselves to get them through. That was
  true before this change as well.
