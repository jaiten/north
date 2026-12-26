const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const { parseStamp } = require('../content/dm-items.js');
test('reads current-day and relative times without treating read receipts as sends', () => {
  const now = new Date(2026, 11, 4, 15, 43).getTime();
  assert.equal(parseStamp('Fri 3:42 PM', now), now - 60000);
  assert.equal(parseStamp('a minute ago', now), now - 60000);
  assert.equal(parseStamp('Lunch at 12:30?', now), null);
  assert.equal(parseStamp('Seen at 3:42 PM', now), null);
});

const data = {
  settings: {enabled:true, shorts:{enabled:true, allowSharedLinks:true, sharedWindowHours:24}, messagesOnly:{instagram:true}},
  sentItems: { Legacy: {ts:Date.now(),platform:'ig'} }
};
const event = {addListener(){}};
let dispatch;
const chrome = {
  storage: {onChanged:event, local:{async get(key){return {[key]:structuredClone(data[key])};}, async set(items){Object.assign(data,structuredClone(items));}}},
  tabs:{onActivated:event,onRemoved:event,onCreated:event,onUpdated:event}, webNavigation:{onBeforeNavigate:event,onHistoryStateUpdated:event,onCommitted:event},
  windows:{onFocusChanged:event}, idle:{setDetectionInterval(){},onStateChanged:event},
  runtime:{onInstalled:event,onStartup:event,onMessage:{addListener(fn){dispatch = fn;}}}, alarms:{onAlarm:event}
};
const worker = vm.createContext({chrome, structuredClone, URL, URLSearchParams, Date});
vm.runInContext(fs.readFileSync(require.resolve('../src/background.js'), 'utf8'), worker);
const dm = 'https://www.instagram.com/direct/t/123/';
const ig = path => 'https://www.instagram.com' + path;
const t = Date.now();
const report = (items, url = dm, frameId = 0) => new Promise(resolve => dispatch({type:'dmItems', items},{tab:{url},frameId},resolve));
const share = (path, ts) => ({url:ig(path),ts});
const verdict = url => worker.evaluate(url,{tabId:1});
test('allows recent shares by exact item and leaves other protections in force', async () => {
  const matches = await Promise.all([
    report([share('/p/PostCode/', t - 180000), share('/reel/Expired/', t - 86400001), share('/reel/Undated/', 0), share('/reel/Future/', t + 90000)]),
    report([share('/friend/reel/ReelCode/', t - 120000), share('/stories/friend/123456/', t - 60000), share('/tv/VideoCode/', t - 30000)]),
  ]);
  assert.deepEqual(matches.map(x=>x.recorded),[2,3]);
  vm.runInContext(`tabNav.set(1, { lastUrl: '${dm}' })`, worker);
  for (const path of ['/p/PostCode/?img_index=3','/reel/PostCode/','/friend/reel/ReelCode/','/stories/friend/123456/','/tv/VideoCode/']) {
    assert.equal(await verdict(ig(path)),null,path);
  }
  for (const path of ['/reel/Undated/','/reel/Expired/','/reel/Future/','/reel/Legacy/','/reels/','/reel/Next/','/reel/PostCode/related/','/stories/friend/654321/','/stories/highlights/123456/']) {
    assert((await verdict(ig(path)))?.reason,path);
  }
  assert.equal((await verdict('https://www.youtube.com/shorts/PostCode/')).reason, 'shorts');
  assert.equal((await report([share('/reel/Fake/',t)], 'https://instagram.com.evil.example/direct/t/123/')).recorded,0);
  assert.equal((await report([share('/reel/Fake/',t)], dm, 1)).ok,false);
  assert.equal((await report([share('/reel/Expired/', t)])).recorded,1);
  assert.equal(await verdict(ig('/reel/Expired/')),null);
  data.settings.sites = [{pattern:'instagram.com',mode:'always'}];
  vm.runInContext('cache.settings = null', worker);
  assert.equal((await verdict(ig('/p/PostCode/'))).reason,'blocklist');
  // Pasted in, or from another app: one at a time, window or not.
  data.settings.sites = [];
  vm.runInContext('cache.settings = null; tabNav.clear()', worker);
  assert.equal(await verdict(ig('/reel/Pasted/')),null);
  assert.equal((await verdict(ig('/reel/PastedNext/'))).reason,'shorts');
  data.sharePass = {};
  vm.runInContext('passCache = null', worker);
  data.settings.shorts.sharedWindowHours = 0;
  data.settings.sites = [];
  vm.runInContext('cache.settings = null', worker);
  assert.equal(await verdict(ig('/reel/LegacyLane/')),null);
  assert.equal((await verdict(ig('/reel/AnotherLegacy/'))).reason,'shorts');
});

test('reads send times in other languages and refuses ambiguous ones', () => {
  const now = new Date(2026, 11, 4, 16, 43).getTime();
  const at = (...a) => new Date(2026, ...a).getTime();
  assert.equal(parseStamp('28 de noviembre a las 15:42', now, 'es'), at(10, 28, 15, 42));
  assert.equal(parseStamp('mar 15:42', now, 'es'), at(11, 1, 15, 42)); // Tuesday, not March
  assert.equal(parseStamp('gestern 15:42', now, 'de'), at(11, 3, 15, 42));
  assert.equal(parseStamp('il y a 7 minutes', now, 'fr'), now - 7 * 60000);
  assert.equal(parseStamp('昨日 15:42', now, 'ja'), at(11, 3, 15, 42));
  assert.equal(parseStamp('5.11.', now, 'de'), null);
  assert.equal(parseStamp('almuerzo a las 12:30?', now, 'es'), null);
  assert.equal(parseStamp('visto ayer', now, 'es'), null);
});
