# Interaction audit, December 2026

A follow-up to `retention-audit-2026-12.md`. That one asked why people leave.
This one went through each interaction and checked that it does what it says.

**Method.** The unpacked extension ran in Chromium with every site stubbed. Each
bug marked *probe* was reproduced on 1.5.2 first, then run again after the fix.
The others were found by reading the code; most have a test in
`tests/rules.test.cjs`.

The main thing the first audit missed: Chrome stops an extension's background
worker after about 30 seconds without events, and its variables go with it. The
probes here stop the worker on purpose. Run the tests with
`node --test tests/*.cjs`.

## Fixed: blocks that didn't hold

| What happened | Cause |
|---|---|
| **Daily limits barely counted** (*probe: 0 of ~15 seconds*). "30 min a day" is one of three choices in onboarding. | The running clock was a variable in the worker |
| Watching a video stopped the clock after two minutes | No mouse or keyboard input was treated as nobody there |
| Tabs loading in the background took the time (*probe*) | Any tab finishing loading became "the current site" |
| Any address with a stray `%` skipped every rule (*probe*) | Decoding threw, and the page loaded |
| A tab already open on a site stayed open after the site was added (*probe*) | Tabs were only checked when they navigated |
| Shorts from the YouTube feed opened as "shared links" (*probe*) | Where the tab came from was lost with the worker |
| Turning North off ended a lockdown, which has "no off switch" (*probe*) | The master switch was checked first |
| Overnight weekday hours missed Friday night and covered Sunday night | Hours after midnight were matched to the wrong day |
| YouTube keywords and topic mode ignored current video cards (*probe*) | YouTube changed its card markup |

## Fixed: North getting in the way

| What happened | Now |
|---|---|
| Posts friends sent were blocked after ~30 seconds in a chat (*probe*) | Open |
| Instagram "copy link" addresses (`/share/…`) were blocked (*probe*) | Judged by where they lead |
| Taking over 30 seconds in the "add a site" dialog cost the wait and challenge (*probe*) | Free if the dialog opened in time |
| Reloading settings ended the free period on new sites | It's saved with the site |
| *Adding* blocked hours cost the challenge (*probe*) | Only opening up time does |
| "Schedule" could be saved with no hours, so it never blocked (*probe*) | Starts with weekdays 9–5, and needs one window |
| The block page never noticed that a block had ended (*probe*) | Offers "Continue" |
| "Go somewhere better" led to another block page in a lockdown (*probe*) | Goes to a site that opens |
| A 30-minute maximum unlock never offered 30 minutes (*probe*) | Offered |
| Unlocking was impossible to write in Cyrillic, Japanese, Arabic and so on | Any alphabet counts |
| A refused shared video didn't say why | Says it was already opened, or how many minutes are left |
| Two settings tabs undid each other's changes (*probe*) | They stay in step |
| Importing an older backup broke the settings page (*probe*) | Works |
| Calm news could blank a whole article (*probe*) | Page wrappers are left alone |
| Turning off short-video blocking left Shorts hidden on YouTube (*probe*) | They come back |
| Ending a focus session early sent "You stayed with it the whole way" | Only finished sessions do |
| A focus session with North off counted down and blocked nothing | Starting one turns North on |
| Settings said 18+ blocking can't be switched off, but it stops when North is off | The wording says it holds while North is on |
| A nudge every minute for the last five minutes | At five minutes and at one |

## Added in 1.6.0

- Pasted links open one at a time again while a recent-shares window is on.
  Inside a conversation the window is still the whole rule.
- Reels are hidden in the Instagram and Facebook feeds, and Spotlight links on
  Snapchat.
- Settings offers to reload tabs that were open before North was installed.
- Send times are read in the languages the browser knows, not only English. A
  format North can't read still stays blocked.
- "Close this tab" and "This shouldn't be blocked" on the block page.
- The default wait is 30 seconds for anyone who hasn't chosen one.
- Today's count on the toolbar icon, and an opt-in Sunday summary.
- Lockdown runs up to 24 hours everywhere it's described.

## Checked on live YouTube (1.6.2, blank profile, light and dark)

Fullscreen comments open, load, load more, and close by scrolling or ×. The
live page showed what the stand-in couldn't: YouTube had renamed its colour
variables, leaving the comments dark on dark in its light theme, and the calm
home message white on white. Both fixed.

## Not verified

- Instagram, Facebook, LinkedIn, X and Twitch need a signed-in account, so their
  page layouts weren't checked. That includes the new feed hiding, which was
  tested on stand-in pages. Firefox wasn't run.
