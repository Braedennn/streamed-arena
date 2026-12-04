// Drives a running Streamed Arena TV through Chromium's remote-debugging port.
// Start the TV with ELECTRON_DEBUG_PORT=9284, then run:
//   node scripts/tv-remote-check.mjs
// TV_SKIP_PLAYBACK=1 checks only navigation. TV_REQUIRE_PLAYBACK=1 makes a
// provider-wide lack of a playable live door a failed check instead of a note.

import assert from 'node:assert/strict';

const PORT = Number(process.env.TV_DEBUG_PORT || 9284);
const STORE_KEY = 'streamed-arena.tv.preferences';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
function pass(message) {
  passed += 1;
  console.log(`ok   ${message}`);
}

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = targets.find((entry) => entry.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\/tv/.test(entry.url));
if (!target) throw new Error('No Streamed Arena TV page is attached to the debugger');
const origin = new URL(target.url).origin;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const pending = new Map();
const requests = [];
ws.addEventListener('message', (event) => {
  const message = JSON.parse(String(event.data));
  if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
  if (!message.id) return;
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  clearTimeout(waiter.timer);
  if (message.error) waiter.reject(new Error(message.error.message));
  else waiter.resolve(message.result);
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} did not answer within 30s`));
    }, 30_000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const answer = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (answer.exceptionDetails) {
    throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text || 'Evaluation failed');
  }
  return answer.result?.value;
}
async function waitFor(expression, timeout = 90_000) {
  const until = Date.now() + timeout;
  let lastError;
  while (Date.now() < until) {
    try {
      if (await evaluate(expression)) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`Timed out: ${expression}${lastError ? ` (${lastError.message})` : ''}`);
}
async function navigate(path) {
  await call('Page.navigate', { url: `${origin}${path}` });
  await call('Page.bringToFront');
  await waitFor(`location.pathname === ${JSON.stringify(path.split('?')[0])} && document.readyState === 'complete'`);
  // SSR controls can be focusable just before the remote listener hydrates.
  await sleep(1_500);
}
async function press(key, code = key) {
  const virtual = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27 }[key] ?? 0;
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual });
  await sleep(180);
}
async function active() {
  return evaluate(`(() => {
    const element = document.activeElement;
    return element ? {
      text: (element.textContent || '').trim(),
      label: element.getAttribute('aria-label') || '',
      row: element.getAttribute('data-tv-row') || '',
      nav: Boolean(element.closest('[data-tv-nav]')),
      main: Boolean(element.closest('[data-tv-main]')),
      current: element.getAttribute('aria-current') || '',
      entry: element.hasAttribute('data-tv-entry'),
    } : null;
  })()`);
}
async function clickNav(label, path) {
  await call('Page.bringToFront');
  // React reveals streamed Suspense content from an animation frame. A hidden
  // debugger window can leave the real links inside their hidden server
  // boundary; focusing those nodes does nothing, so wait for the visible TV.
  await waitFor(`document.visibilityState === 'visible' && (() => {
    const item = [...document.querySelectorAll('[data-tv-nav] [data-tv-focus]')]
      .find((entry) => (entry.textContent || '').trim() === ${JSON.stringify(label)});
    return Boolean(item && item.getClientRects().length > 0 && item.getBoundingClientRect().width > 0);
  })()`, 10_000);
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('[data-tv-nav] [data-tv-focus]')]
      .find((entry) => (entry.textContent || '').trim() === ${JSON.stringify(label)});
    if (!item) throw new Error('Missing navigation item: ' + ${JSON.stringify(label)});
    item.focus();
  })()`);
  await press('Enter');
  await waitFor(`location.pathname === ${JSON.stringify(path)}`);
  await sleep(500);
}
async function setStored(raw) {
  await evaluate(`(async () => {
    const raw = ${JSON.stringify(raw)};
    if (raw === null) localStorage.removeItem(${JSON.stringify(STORE_KEY)});
    else localStorage.setItem(${JSON.stringify(STORE_KEY)}, raw);
    if (window.arenaStore) await window.arenaStore.set(${JSON.stringify(STORE_KEY)}, raw);
  })()`);
}
async function setPreferences(preferences) {
  await setStored(JSON.stringify(preferences));
}
async function board() {
  return evaluate(`fetch('/api/provider/streams', { cache: 'no-store' })
    .then((response) => response.ok ? response.json() : { streams: [] })
    .then((payload) => payload.streams || [])`);
}
async function waitForBoardPage() {
  await waitFor(`Boolean(document.querySelector('[data-tv-main]') && !document.querySelector('.skeleton') && document.querySelector('[data-tv-main] section'))`);
}
async function pageCategories() {
  return evaluate(`(async () => {
    const labels = [...document.querySelectorAll('[data-tv-main] button[data-tv-focus][aria-label]')]
      .map((element) => element.getAttribute('aria-label') || '');
    const response = await fetch('/api/provider/streams', { cache: 'no-store' });
    const payload = await response.json();
    return labels.map((label) => {
      const row = (payload.streams || []).find((entry) => label.startsWith(entry.name + ', '));
      return { label, category: row ? (row.category || 'other').toLowerCase() : 'unknown' };
    });
  })()`);
}
async function assertOnlySport(sport, description, requireCards = true) {
  await waitForBoardPage();
  const cards = await pageCategories();
  if (requireCards) assert.ok(cards.length > 0, `${description}: expected cards`);
  assert.ok(cards.every((card) => card.category === sport), JSON.stringify(cards.filter((card) => card.category !== sport).slice(0, 3)));
  pass(`${description} contains only ${sport} (${cards.length} cards)`);
}

await call('Page.enable');
await call('Runtime.enable');
await call('Network.enable');
await call('Page.bringToFront');
const original = await evaluate(`window.arenaStore
  ? window.arenaStore.get(${JSON.stringify(STORE_KEY)})
  : localStorage.getItem(${JSON.stringify(STORE_KEY)})`);
let playbackVerified = false;
let primaryError = null;

try {
  const rows = await board();
  const liveRows = rows.filter((row) => (row.live_sources || []).length > 0);
  assert.ok(liveRows.length > 0, 'The board needs at least one live row for this integration check');
  const count = (list, sport) => list.filter((row) => (row.category || 'other').toLowerCase() === sport).length;
  const liveSports = [...new Set(liveRows.map((row) => (row.category || 'other').toLowerCase()))]
    .sort((a, b) => count(liveRows, b) - count(liveRows, a));
  const liveSport = liveSports.includes('basketball') ? 'basketball' : liveSports[0];
  const upcomingRows = rows.filter((row) => Number(row.match_timestamp) > Date.now() / 1000 - 15 * 60);
  const upcomingSport = count(upcomingRows, 'basketball') > 0
    ? 'basketball'
    : (upcomingRows[0]?.category || 'other').toLowerCase();

  await setPreferences({ sports: [liveSport], teams: [], asked: true });
  await navigate('/tv/live');
  await assertOnlySport(liveSport, 'Preference-scoped Live');

  const otherSport = liveSports.find((sport) => sport !== liveSport) ?? 'a-different-sport';
  await setPreferences({ sports: [otherSport], teams: [], asked: true });
  await navigate(`/tv/sports/${liveSport}`);
  await clickNav('Live now', '/tv/live');
  assert.equal(await evaluate(`new URLSearchParams(location.search).get('sport')`), liveSport);
  await assertOnlySport(liveSport, 'Explicit-sport Live');

  await navigate(`/tv/sports/${upcomingSport}`);
  await clickNav('Schedule', '/tv/schedule');
  assert.equal(await evaluate(`new URLSearchParams(location.search).get('sport')`), upcomingSport);
  await assertOnlySport(upcomingSport, 'Explicit-sport Schedule');

  // Home needs a populated rail for the spine-crossing and rail-walking
  // checks below. The Live preference above may name a sport with no Home
  // cards; use the sport whose scheduled board was just verified instead.
  await setPreferences({ sports: [upcomingSport], teams: [], asked: true });
  await navigate('/tv');
  await waitForBoardPage();
  await evaluate(`document.querySelector('[data-tv-main] [data-tv-entry]')?.focus()`);
  await press('ArrowLeft');
  assert.equal((await active()).current, 'page');
  assert.equal((await active()).text, 'Home');
  await press('ArrowDown');
  assert.equal((await active()).text, 'Live now');
  await press('ArrowRight');
  const crossedToContent = await active();
  assert.equal(crossedToContent.main, true, JSON.stringify(crossedToContent));
  assert.equal(crossedToContent.entry, true, JSON.stringify(crossedToContent));
  await press('ArrowLeft');
  assert.equal((await active()).text, 'Home');
  await evaluate(`(() => {
    const sports = [...document.querySelectorAll('[data-tv-nav] [data-tv-focus]')]
      .find((element) => (element.textContent || '').trim() === 'Sports');
    sports?.focus();
    document.querySelector('[data-tv-main] [data-tv-entry]')?.focus();
  })()`);
  await press('ArrowLeft');
  assert.equal((await active()).text, 'Home');
  pass('Remote arrows cross the spine through the active page and its entry');

  const belowHero = await evaluate(`(() => {
    const hero = document.querySelector('[data-tv-main] [data-tv-row="hero"][data-tv-focus]');
    if (!hero) return null;
    hero.focus();
    const candidates = [...document.querySelectorAll('[data-tv-main] [data-tv-focus]')]
      .filter((element) => element !== hero && element.getBoundingClientRect().top > hero.getBoundingClientRect().bottom - 48)
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    const row = candidates[0]?.getAttribute('data-tv-row');
    const first = candidates
      .filter((element) => element.getAttribute('data-tv-row') === row)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
    return first ? { row, label: first.getAttribute('aria-label') || '' } : null;
  })()`);
  assert.ok(belowHero, 'A content row is available below Spotlight');
  await press('ArrowDown');
  assert.equal((await active()).row, belowHero.row);
  assert.equal((await active()).label, belowHero.label);
  pass('Spotlight moves down to the left of the immediate content row');

  const rail = await evaluate(`(() => {
    const rows = [...new Set([...document.querySelectorAll('[data-tv-main] [data-tv-row]')]
      .map((element) => element.getAttribute('data-tv-row'))
      .filter((row) => row && !row.startsWith('hero')))];
    const wanted = rows.find((row) => document.querySelectorAll('[data-tv-row="' + row + '"]').length > 1);
    if (!wanted) return null;
    const first = document.querySelector('[data-tv-row="' + wanted + '"]');
    first.focus();
    return { row: wanted, label: first.getAttribute('aria-label') || '' };
  })()`);
  assert.ok(rail, 'A multi-card rail is available');
  await press('ArrowRight');
  assert.equal((await active()).row, rail.row);
  assert.notEqual((await active()).label, rail.label);
  pass('Remote arrows walk within a rail');

  await evaluate(`(() => { window.__tvFocusBeforePoll = document.activeElement; return true; })()`);
  await sleep(33_000);
  // Countdown text changes while the board is open. Identity, not the label,
  // proves that polling neither remounted the card nor moved its focus.
  assert.equal(await evaluate(`document.activeElement === window.__tvFocusBeforePoll`), true);
  await evaluate(`delete window.__tvFocusBeforePoll`);
  pass('Focus survives a live board refresh without card remounts');

  await navigate('/tv/search');
  await waitFor(`document.activeElement?.getAttribute('data-tv-row') === 'search-input'`);
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="On-screen keyboard"]'))`), false);
  assert.equal(await evaluate(`document.body.innerText.includes('Remote ready')`), false);
  await call('Input.insertText', { text: 'aa' });
  await waitFor(`document.querySelector('input')?.value === 'aa'`);
  pass('Search uses a native input without the custom keyboard or Remote ready card');
  await press('Escape');
  await waitFor(`location.pathname !== '/tv/search'`);
  pass('Remote Back leaves Search');

  const teamRow = rows.find((row) => [row.team1?.name, row.team2?.name].some((name) => (name || '').trim().length > 2));
  assert.ok(teamRow, 'The board needs a named team for the My teams check');
  const teamName = [teamRow.team1?.name, teamRow.team2?.name].find((name) => (name || '').trim().length > 2).trim();
  await setPreferences({ sports: [], teams: [], asked: true });
  await navigate('/tv/teams/add');
  await waitFor(`document.activeElement?.getAttribute('data-tv-row') === 'add-teams-input'`);
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-tv-search-results]'))`), false);
  await call('Input.insertText', { text: teamName });
  await waitFor(`Boolean(document.querySelector('[aria-label=' + JSON.stringify('Follow ' + ${JSON.stringify(teamName)}) + ']'))`);
  await evaluate(`(() => {
    const input = document.querySelector('input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Cleveland');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[aria-label="Follow Cleveland Cavaliers"]'))`, 20_000);
  await evaluate(`(() => {
    const input = document.querySelector('input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(teamName)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[aria-label=' + JSON.stringify('Follow ' + ${JSON.stringify(teamName)}) + ']'))`);
  await press('ArrowDown');
  await waitFor(`document.activeElement?.getAttribute('aria-label') === 'Follow ' + ${JSON.stringify(teamName)}`);
  await press('Enter');
  await waitFor(`(window.arenaStore ? window.arenaStore.get(${JSON.stringify(STORE_KEY)}) : Promise.resolve(localStorage.getItem(${JSON.stringify(STORE_KEY)}))).then((raw) => (JSON.parse(raw).teams || []).includes(${JSON.stringify(teamName)}))`);
  pass('Add teams reveals query-only results and saves a followed team');

  await clickNav('My teams', '/tv/teams');
  await waitFor(`Boolean(document.querySelector('[aria-label=' + JSON.stringify('Unfollow ' + ${JSON.stringify(teamName)}) + ']'))`);
  await call('Page.reload', { ignoreCache: true });
  await waitFor(`Boolean(document.querySelector('[aria-label=' + JSON.stringify('Unfollow ' + ${JSON.stringify(teamName)}) + ']'))`);
  await evaluate(`document.querySelector('[aria-label=' + JSON.stringify('Unfollow ' + ${JSON.stringify(teamName)}) + ']').focus()`);
  await press('Enter');
  await waitFor(`(window.arenaStore ? window.arenaStore.get(${JSON.stringify(STORE_KEY)}) : Promise.resolve(localStorage.getItem(${JSON.stringify(STORE_KEY)}))).then((raw) => !(JSON.parse(raw).teams || []).includes(${JSON.stringify(teamName)}))`);
  pass('Followed teams survive reload and can be removed individually');

  await clickNav('Settings', '/tv/preferences');
  await waitFor(`document.querySelectorAll('[data-tv-row="sports-options"]').length > 0`);
  assert.equal(await evaluate(`document.body.innerText.includes('Follow your teams')`), false);
  assert.equal(await evaluate(`document.body.innerText.includes('Continue to teams')`), false);
  await evaluate(`document.querySelector('[data-tv-nav] [aria-current="page"]').focus()`);
  await sleep(250);
  const navFocus = await evaluate(`(() => {
    const style = getComputedStyle(document.activeElement);
    return { transform: style.transform, outline: style.outlineColor, shadow: style.boxShadow };
  })()`);
  assert.notEqual(navFocus.transform, 'none');
  assert.ok(!navFocus.outline.includes('229, 45, 60') && !navFocus.shadow.includes('229, 45, 60'));
  pass('Settings manages app sports only and remote focus is neutral motion');

  await setPreferences({ sports: [], teams: [], asked: false });
  await call('Page.navigate', { url: `${origin}/tv` });
  await waitFor(`location.pathname === '/tv/preferences' && location.search.includes('first=1')`);
  await waitFor(`document.activeElement?.hasAttribute('data-tv-back')`);
  await press('Enter');
  await waitFor(`location.pathname === '/tv'`);
  const saved = JSON.parse(await evaluate(`(window.arenaStore ? window.arenaStore.get(${JSON.stringify(STORE_KEY)}) : Promise.resolve(localStorage.getItem(${JSON.stringify(STORE_KEY)})))`));
  assert.equal(saved.asked, true);
  await call('Page.reload', { ignoreCache: true });
  await sleep(2_000);
  assert.equal(await evaluate(`location.pathname`), '/tv');
  pass('First-run Skip persists and is never asked again');

  if (process.env.TV_SKIP_PLAYBACK !== '1') {
    const requested = process.env.TV_STREAM_KEY
      ? liveRows.find((row) => row.stream_key === process.env.TV_STREAM_KEY)
      : null;
    if (process.env.TV_STREAM_KEY && !requested) {
      throw new Error(`The requested major stream is not live on the board: ${process.env.TV_STREAM_KEY}`);
    }
    // Exercise the real scoreboard's high-profile events, not an arbitrary
    // provider-only row. College football is first because its large Saturday
    // board is where station mismatches and concurrent scraper load show up.
    const collegeFootball = liveRows.filter((row) => row.stream_key.startsWith('espn_football_college-football_'));
    const otherScoreboardRows = liveRows.filter(
      (row) => row.stream_key.startsWith('espn_') && !row.stream_key.startsWith('espn_football_college-football_'),
    );
    const playbackRows = requested ? [requested] : [...collegeFootball, ...otherScoreboardRows];
    let watched = null;
    for (const row of playbackRows.slice(0, 5)) {
      requests.length = 0;
      await navigate(`/tv/watch?id=${encodeURIComponent(row.stream_key)}`);
      try {
        await waitFor(`Boolean(document.querySelector('video') && document.querySelector('[data-tv-row="player"] button'))`, 300_000);
        if (await evaluate(`document.querySelector('video')?.paused`)) {
          await evaluate(`document.querySelector('[data-tv-row="player"] button')?.focus()`);
          await press('Enter');
        }
        // A decoded first fragment is not permission to start: the player
        // waits for its opening reserve. Wait for picture time, not merely
        // readyState 4, and leave enough time for that reserve to accumulate.
        await waitFor(`document.querySelector('video')?.readyState === 4 && !document.querySelector('video')?.paused && document.querySelector('video')?.currentTime > 0`, 300_000);
        assert.ok(
          await evaluate(`document.querySelector('video').buffered.end(document.querySelector('video').buffered.length - 1) - document.querySelector('video').currentTime >= 55`),
          'Playback advanced before the opening buffer reserve existed',
        );
        watched = row;
        break;
      } catch (error) {
        if (requested) throw error;
        await evaluate(`document.querySelector('[data-tv-back]')?.click()`);
        await sleep(500);
      }
    }

    if (watched) {
      assert.equal(await evaluate(`document.querySelectorAll('iframe').length`), 0);
      const beforeTime = await evaluate(`document.querySelector('video').currentTime`);
      const beforeSegments = requests.filter((url) => url.includes('/api/media/segment')).length;
      await sleep(8_000);
      const afterTime = await evaluate(`document.querySelector('video').currentTime`);
      const afterSegments = requests.filter((url) => url.includes('/api/media/segment')).length;
      assert.ok(afterTime > beforeTime, `Playback did not advance: ${beforeTime} -> ${afterTime}`);
      assert.ok(afterSegments > beforeSegments, 'No new localhost segments arrived');
      assert.ok(requests.some((url) => url.includes('/api/media/manifest')));
      const externalMedia = requests.filter((url) => /^https?:/.test(url) && !url.startsWith(origin) && /\.(m3u8|ts)(?:\?|$)/.test(url));
      assert.deepEqual(externalMedia, []);
      playbackVerified = true;
      pass(`Fullscreen live playback advances at readyState 4 (${watched.name})`);
      pass('All manifests and segments come from the TV localhost server; no iframe or third-party player');

      if (process.env.TV_EXPECT_SERVICE) {
        const expectedService = process.env.TV_EXPECT_SERVICE.toLowerCase();
        if (process.env.TV_REQUIRE_BACKUP === '1') {
          await waitFor(`fetch('/api/servers?key=' + encodeURIComponent(${JSON.stringify(watched.stream_key)}))
            .then((response) => response.json())
            .then((pool) => (pool.services || []).some((service) => service.id !== ${JSON.stringify(expectedService)} && service.doors > 0))`, 90_000);
        }
        const primary = await evaluate(`(async () => {
          const key = ${JSON.stringify(watched.stream_key)};
          const [status, pool] = await Promise.all([
            fetch('/api/media/status').then((response) => response.json()),
            fetch('/api/servers?key=' + encodeURIComponent(key)).then((response) => response.json()),
          ]);
          const channel = (status.channels || []).find((entry) => entry.streamKey === key);
          const current = (channel?.upstream || []).find((entry) => entry.serverId === channel.reading);
          return {
            provider: current?.provider || '',
            services: pool.services || [],
          };
        })()`);
        const providerName = expectedService === 'strmfree' ? 'streamfree' : expectedService;
        assert.equal(primary.provider.toLowerCase(), providerName, `Wrong primary service: ${primary.provider}`);
        assert.equal(primary.services[0]?.id, expectedService, 'The primary service is not first in the service pool');
        if (expectedService === 'strmfree') {
          assert.ok(primary.services[0]?.doors >= 3, 'The STRMfree CDN/origin/mirror matrix is incomplete');
        }
        pass(`${expectedService} is the measured primary service with its backup doors`);

        if (process.env.TV_REQUIRE_BACKUP === '1') {
          assert.ok(
            primary.services.some((service) => service.id !== expectedService && service.doors > 0),
            `No non-${expectedService} failover is available: ${JSON.stringify(primary.services)}`,
          );
          pass(`Direct/scraper failover remains available behind ${expectedService}`);
        }
      }

      if (process.env.TV_EXPECT_NETWORK) {
        const expectedNetwork = process.env.TV_EXPECT_NETWORK;
        const upstreamLabels = await evaluate(`fetch('/api/media/status').then((response) => response.json()).then((payload) => {
          const channel = (payload.channels || []).find((entry) => entry.streamKey === ${JSON.stringify(watched.stream_key)});
          // STRMfree names the game rather than the station. Station matching
          // applies to the station-publishing scraper doors behind it.
          return (channel?.upstream || [])
            .filter((entry) => (entry.provider || '').toLowerCase() !== 'streamfree')
            .map((entry) => entry.label || '');
        })`);
        assert.ok(upstreamLabels.length > 0, 'The watched channel has no named upstream stations');
        assert.ok(
          upstreamLabels.every((label) => label.toUpperCase().includes(expectedNetwork.toUpperCase())),
          `Wrong station(s) for ${watched.name}: ${upstreamLabels.join(', ')}`,
        );
        pass(`Every station-named scraper door is the expected ${expectedNetwork} station (${upstreamLabels.join(', ')})`);
      }

      if (process.env.TV_REQUIRE_FAILOVER === '1') {
        await evaluate(`(() => {
          window.__tvFailoverVideo = document.querySelector('video');
          window.__tvFailoverLoadStarts = 0;
          window.__tvFailoverVideo?.addEventListener('loadstart', () => window.__tvFailoverLoadStarts += 1);
        })()`);
        const dropped = await evaluate(`(async () => {
          const key = ${JSON.stringify(watched.stream_key)};
          const before = await fetch('/api/media/status').then((response) => response.json());
          const channel = (before.channels || []).find((entry) => entry.streamKey === key);
          if (!channel) throw new Error('The playing channel disappeared before failover');
          let result;
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const response = await fetch('/api/media/status?channel=' + encodeURIComponent(channel.id) + '&drop=current', { method: 'POST' });
            result = await response.json();
            if (result.moved) break;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
          return {
            before: channel.reading,
            beforeManifestAt: channel.lastManifestAt,
            after: result.reading,
            moved: result.moved,
            failovers: result.failovers,
          };
        })()`);
        assert.ok(dropped.moved, 'The current upstream could not be dropped');
        assert.notEqual(dropped.after, dropped.before, 'Failover stayed on the dropped upstream');
        await waitFor(`document.querySelector('video')?.readyState === 4 && fetch('/api/media/status')
          .then((response) => response.json())
          .then((payload) => {
            const channel = (payload.channels || []).find((entry) => entry.streamKey === ${JSON.stringify(watched.stream_key)});
            return channel?.reading === ${JSON.stringify(dropped.after)} && channel.lastManifestAt > ${JSON.stringify(dropped.beforeManifestAt)};
          })`, 45_000);
        const failoverSegments = requests.filter((url) => url.includes('/api/media/segment')).length;
        const failoverTime = await evaluate(`document.querySelector('video').currentTime`);
        let failoverAdvanced = false;
        // The existing deep reserve can satisfy the player for a while after
        // the door changes. Wait for real playback and a replacement segment,
        // rather than requiring a network request on an arbitrary short clock.
        for (let attempt = 0; attempt < 90; attempt += 1) {
          await sleep(1_000);
          const moreMedia = requests.filter((url) => url.includes('/api/media/segment')).length > failoverSegments;
          const advanced = await evaluate(`document.querySelector('video')?.currentTime > ${JSON.stringify(failoverTime)}`);
          if (moreMedia && advanced) {
            failoverAdvanced = true;
            break;
          }
        }
        assert.ok(failoverAdvanced, 'Playback or localhost media did not continue after failover');
        assert.ok(
          await evaluate(`document.querySelector('video') === window.__tvFailoverVideo`),
          'Failover replaced the video element and restarted the player',
        );
        assert.equal(
          await evaluate(`window.__tvFailoverLoadStarts`),
          0,
          'Failover reloaded the media element instead of preserving its buffer',
        );
        pass(`Dropping the active upstream keeps the same player and moves to another door (${dropped.before} -> ${dropped.after})`);
      }

      await evaluate(`(() => { document.querySelector('[data-tv-row="player"] button')?.focus(); return true; })()`);
      await sleep(4_800);
      assert.equal(await evaluate(`document.querySelector('[data-tv-controls]')?.getAttribute('aria-hidden')`), 'true');
      assert.equal(await evaluate(`document.activeElement?.closest('[data-tv-row="player"]') === null`), true);
      await press('ArrowUp');
      await waitFor(`document.querySelector('[data-tv-controls]')?.getAttribute('aria-hidden') === 'false'`, 5_000);
      pass('Player controls idle even while focused, then wake on the remote');

      await press('ArrowRight');
      await waitFor(`document.activeElement?.textContent?.includes('Back to browse')`, 5_000);
      await sleep(350);
      const backStyle = await evaluate(`(() => {
        const button = document.activeElement;
        const style = getComputedStyle(button);
        return { background: style.backgroundColor, color: style.color, outline: style.outlineColor, shadow: style.boxShadow };
      })()`);
      assert.equal(backStyle.background, 'rgb(255, 255, 255)');
      assert.equal(backStyle.color, 'rgb(0, 0, 0)');
      assert.ok(!backStyle.outline.includes('229, 45, 60') && !backStyle.shadow.includes('229, 45, 60'));
      pass('The selected player button is white/black without a red focus box');

      await press('Escape');
      await waitFor(`location.pathname !== '/tv/watch'`);
      await waitFor(`fetch('/api/media/status').then((response) => response.json()).then((payload) => {
        const channel = (payload.channels || []).find((entry) => entry.streamKey === ${JSON.stringify(watched.stream_key)});
        return !channel || !channel.ingesting;
      })`, 70_000);
      pass('Back unsubscribes and stops the watched channel ingest');
    } else {
      const message = 'No ready live door was available on the requested major scoreboard rows; playback remains unverified';
      if (process.env.TV_REQUIRE_PLAYBACK === '1') throw new Error(message);
      console.log(`note ${message}`);
    }
  }
} catch (error) {
  primaryError = error;
  throw error;
} finally {
  try {
    await setStored(original);
    await navigate('/tv');
  } catch (cleanupError) {
    if (!primaryError) throw cleanupError;
    console.error(`Cleanup also failed; preserving the original failure: ${cleanupError.message}`);
  } finally {
    ws.close();
  }
}

console.log(`\n${passed} packaged TV integration checks passed${playbackVerified ? ', including live playback' : ''}`);
