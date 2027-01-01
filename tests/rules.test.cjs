const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(require.resolve('../src/background.js'), 'utf8');
const DAY = [0, 1, 2, 3, 4, 5, 6];

/**
 * A browser with one tab. start() loads a fresh worker over the same storage,
 * which is what happens every time Chrome stops an idle one.
 */
function browser(settings = {}) {
  const local = { settings }, session = {}, notes = [];
  const tab = { id: 1, active: true, audible: false, url: 'https://example.com/' };
  const world = { local, session, notes, tab, idle: 'active', focused: true, now: new Date().setHours(12, 0, 0, 0) }; // noon, so moving the clock stays in one day
  const area = data => ({
    async get(keys) { return structuredClone(Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, data[k]]))); },
    async set(items) { Object.assign(data, structuredClone(items)); }
  });
  world.start = () => {
    const heard = {};
    const on = name => ({ addListener(fn) { heard[name] = fn; } });
    const chrome = {
      storage: { onChanged: on('storage'), local: area(local), session: area(session) },
      tabs: { onActivated: on('activated'), onRemoved: on('removed'), onCreated: on('created'), onUpdated: on('updated'),
        async query() { return [tab]; }, async get() { return tab; }, async sendMessage() {},
        async update(id, { url }) { tab.url = url; } },
      webNavigation: { onBeforeNavigate: on('before'), onHistoryStateUpdated: on('history'), onCommitted: on('committed') },
      windows: { WINDOW_ID_NONE: -1, onFocusChanged: on('focus'), async getLastFocused() { return { id: 1, focused: world.focused }; } },
      idle: { setDetectionInterval() {}, onStateChanged: on('idle'), async queryState() { return world.idle; } },
      runtime: { onInstalled: on('installed'), onStartup: on('startup'), onMessage: on('message'),
        getURL: p => 'chrome-extension://north/' + p, getManifest: () => ({ version: '0' }), setUninstallURL() {} },
      alarms: { onAlarm: on('alarm'), create() {}, clear() {} },
      notifications: { create(...a) { notes.push(a.at(-1).title); } }
    };
    class Clock extends Date {
      constructor(...a) { super(...(a.length ? a : [world.now])); }
      static now() { return world.now; }
    }
    const worker = vm.createContext({ chrome, structuredClone, URL, URLSearchParams, Date: Clock });
    vm.runInContext(source, worker);
    world.worker = worker;
    world.heard = heard;
    world.send = msg => new Promise(resolve => heard.message(msg, { tab }, resolve));
    return world;
  };
  return world.start();
}
const always = pattern => ({ id: pattern, pattern, mode: 'always', schedule: [], limitMins: 30 });

test('an address with a stray % is still judged', async () => {
  const b = browser({ sites: [always('reddit.com')], keywords: ['celebrity gossip'] });
  assert.equal((await b.worker.evaluate('https://reddit.com/search?q=100%')).reason, 'blocklist');
  assert.equal((await b.worker.evaluate('https://example.com/?q=celebrity+gossip')).reason, 'keyword');
  assert.equal(await b.worker.evaluate('https://example.com/?q=100%'), null);
});

test('an overnight window belongs to the day it opens', () => {
  const { inSchedule } = browser().worker;
  const weekdays = [{ days: [1, 2, 3, 4, 5], start: '22:00', end: '06:00' }];
  const at = (day, h) => new Date(2026, 11, 6 + day, h); // 6 December 2026 is a Sunday
  assert.equal(inSchedule(weekdays, at(5, 23)), true);
  assert.equal(inSchedule(weekdays, at(6, 2)), true, 'Friday night runs into Saturday');
  assert.equal(inSchedule(weekdays, at(1, 2)), false, 'Sunday night was never chosen');
  assert.equal(inSchedule([{ days: DAY, start: '00:00', end: '00:00' }], at(3, 12)), true);
});

test('time on a site is counted while the worker keeps being stopped', async () => {
  const b = browser({ sites: [{ ...always('example.com'), mode: 'limit', limitMins: 3 }] });
  const minute = async () => { b.now += 60e3; b.start(); await b.heard.alarm({ name: 'tick' }); };
  await b.heard.alarm({ name: 'tick' });
  await minute(); await minute();
  assert.equal(Object.values(b.local.usage)[0]['example.com'], 120);
  b.idle = 'idle'; b.tab.audible = true;  // watching a video, hands off the mouse
  await minute();
  assert.match(b.tab.url, /blocked\.html\?reason=limit/);
});

test('time away or asleep is not counted', async () => {
  const b = browser();
  await b.worker.trackNow();
  b.focused = false; b.now += 10e3; await b.worker.trackNow();
  b.now += 60e3; b.focused = true; await b.worker.trackNow();
  b.now += 5 * 3600e3; await b.worker.trackNow();
  assert.equal(Object.values(b.local.usage)[0]['example.com'], 10 + 90);
});

test('where a tab came from survives the worker', async () => {
  const b = browser({ messagesOnly: { instagram: true } });
  await b.worker.enforceOnTab(1, 'https://www.instagram.com/direct/t/9/');
  b.start();
  assert.equal(await b.worker.enforceOnTab(1, 'https://www.instagram.com/p/FromFriend/'), false);
  await b.worker.enforceOnTab(2, 'https://www.youtube.com/');
  b.start();
  assert.equal(await b.worker.enforceOnTab(2, 'https://www.youtube.com/shorts/feed1'), true);
  // The block page isn't an outside source, so trying again changes nothing.
  await b.worker.enforceOnTab(2, 'chrome-extension://north/pages/blocked.html?reason=shorts');
  b.now += 5000;
  assert.equal(await b.worker.enforceOnTab(2, 'https://www.youtube.com/shorts/feed1'), true);
});

test('a share link passes through, and a refused share says why', async () => {
  const b = browser({ messagesOnly: { instagram: true } });
  const reel = id => `https://www.instagram.com/reel/${id}/`;
  assert.equal(await b.worker.enforceOnTab(3, 'https://www.instagram.com/share/reel/token/'), false);
  assert.equal(await b.worker.enforceOnTab(3, reel('Real')), false);
  assert.match((await b.worker.evaluate(reel('Second'), { tabId: 4 })).detail, /^wait:\d+$/);
  b.now += 11 * 60e3;
  assert.equal((await b.worker.evaluate(reel('Real'), { tabId: 4 })).detail, 'seen');
});

test('lockdown holds with North switched off, and its allowlist is fixed', async () => {
  const b = browser({ enabled: false, lockdownAllow: ['docs.google.com'] });
  assert.equal(await b.worker.evaluate('https://reddit.com/'), null);
  await b.send({ type: 'startLockdown', minutes: 15 });
  assert.equal((await b.worker.evaluate('https://reddit.com/')).reason, 'lockdown');
  await b.send({ type: 'saveSettings', settings: { enabled: false, lockdownAllow: ['reddit.com'] } });
  assert.deepEqual([...b.local.settings.lockdownAllow], ['docs.google.com']);
});

test('a focus session switches North on, and only a finished one is praised', async () => {
  const b = browser({ enabled: false, sites: [always('reddit.com')] });
  await b.send({ type: 'startFocus', minutes: 25 });
  assert.equal((await b.worker.evaluate('https://reddit.com/')).reason, 'focus');
  b.now += 5 * 60e3;
  await b.send({ type: 'endFocus' });
  assert.deepEqual(b.notes, []);
  await b.send({ type: 'startFocus', minutes: 25 });
  b.now += 26 * 60e3;
  // The alarm and the popup both notice the end.
  await Promise.all([b.heard.alarm({ name: 'focus-end' }), b.send({ type: 'getDashboard' })]);
  assert.deepEqual(b.notes, ['North: session complete']);
  assert.equal(Object.values(b.local.stats).reduce((n, d) => n + d.focusMinutes, 0), 30);
});

test('the journal accepts any alphabet, and still refuses mash', () => {
  const { journalNoteOk } = browser().worker;
  assert.equal(journalNoteOk('мне нужно ответить другу по поводу встречи завтра утром а потом я сразу закрою сайт и вернусь к своей работе над проектом'), true);
  assert.equal(journalNoteOk('友達に明日の会議について返事をする必要があります。終わったらすぐに閉じます。'), true);
  assert.equal(journalNoteOk('I need to answer one message about the meeting tomorrow and then I will close this and go back to work'), true);
  assert.equal(journalNoteOk('need it '.repeat(12)), false);
  assert.equal(journalNoteOk('sdf jkl qwr tpl zxc vbn mnb hgf dsq wrt plk jhg fds zxv bnm qwt rtp lkj hgd fsz'), false);
});

test('the weekly summary is opt-in, comes once, and is never stale', async () => {
  const key = '2026-12-05';
  const b = browser({ buddy: { weekly: false } });
  b.local.stats = { [key]: { blocks: { 'reddit.com': 41 }, focusMinutes: 90 } };
  const tick = async (...at) => { b.now = new Date(2026, 11, ...at).getTime(); b.start(); await b.heard.alarm({ name: 'tick' }); };
  const weekly = () => b.notes.filter(n => n === 'Your week with North').length;
  await tick(6, 18, 1);                    // Sunday evening, switched off
  assert.equal(weekly(), 0);
  b.local.settings.buddy.weekly = true;
  await tick(6, 19);                       // switched on: waits for next Sunday
  assert.equal(weekly(), 0);
  b.local.stats['2026-12-12'] = { blocks: { 'reddit.com': 3 }, focusMinutes: 0 };
  await tick(13, 17, 59);
  assert.equal(weekly(), 0);
  await tick(13, 18, 1); await tick(13, 18, 2);
  assert.equal(weekly(), 1);
  b.local.stats['2026-12-19'] = { blocks: { 'reddit.com': 3 }, focusMinutes: 0 };
  await tick(22, 9);                       // back on Tuesday: too late to be news
  assert.equal(weekly(), 1);
});

test('a pass granted as the worker wakes is seen by every check of that page', async () => {
  const b = browser({ messagesOnly: { instagram: true } });
  b.session.tabUrls = { 1: 'https://www.instagram.com/direct/t/1/' };
  b.start();
  // The first listener reads the stored passes quickly, the second slowly.
  const slow = b.worker.chrome.storage.local, get = slow.get;
  let reads = 0;
  slow.get = async keys => {
    const data = await get(keys);
    if (keys === 'sharePass' && reads++) await new Promise(r => setTimeout(r, 30));
    return data;
  };
  const url = 'https://www.instagram.com/p/PostA/';
  await Promise.all([b.worker.enforceOnTab(1, url), b.worker.enforceOnTab(1, url)]);
  assert.equal(b.tab.url, 'https://example.com/', 'never sent to the block page');
});
