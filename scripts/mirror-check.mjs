// Checks the app's own mirror scraper.
//
// The mirror layer reads the schedule off the mirror's own pages, resolves a
// channel to its edge, mints the token the edge hands out, and measures the
// playlist the way every other candidate is measured. Nothing here trusts a
// third-party API: the pages themselves are the source.
//
// This makes sure that holds:
//
//   - the board carries the mirror's events, matched to no one's name but
//     the teams on the line
//   - the edge answers its token door, the hosted playlist is a real HLS
//     window with segments, and a segment answers with MPEG-TS video
//   - the servers a mirror match resolves to are the app's own, and the
//     player is only ever pointed at this app
//
// Run with: node scripts/mirror-check.mjs
//   BASE   the app server (default http://127.0.0.1:3899)

const BASE = process.env.BASE || 'http://127.0.0.1:3899';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, pass: Boolean(condition), detail });
}

async function getJson(path) {
  const response = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`GET ${path} failed (${response.status})`);
  return response.json();
}

/* ------------------------------------------------------------------ */
/* The board                                                           */
/* ------------------------------------------------------------------ */

const board = await getJson('/api/provider/streams');
const streams = Array.isArray(board.streams) ? board.streams : [];
const mirror = streams.filter((stream) => String(stream.stream_key ?? '').startsWith('daddylive-'));

check('the board carries the mirror schedule', mirror.length > 0, `${mirror.length} events`);
check(
  'the mirror events name teams on both sides',
  mirror.every((stream) => Boolean(stream.team1?.name) && Boolean(stream.team2?.name)),
  'every event has two sides',
);
check(
  'the mirror keys stay inside the key alphabet',
  mirror.every((stream) => /^daddylive-[0-9-]+$/.test(String(stream.stream_key ?? ''))),
  'no colons, no flags',
);
/**
 * The mirror writes the games of the US day in its own clock, so the hour of
 * an event is not the hour it is on at this machine. The app places every
 * event on the day that is closest to now and marks it on when it is inside
 * the window around that hour.
 *
 * The check asks the same question the app answers: is the event inside its
 * window? A mirror that has nothing on right now is not a failure - the
 * slate runs with the US evening - so what is checked is the rule, on every
 * event the board carries.
 */
const nowSeconds = Math.floor(Date.now() / 1000);
const onAir = (stream) => {
  const at = Number(stream.match_timestamp ?? 0);
  if (!at) return false;
  const delta = Math.abs(nowSeconds - at);
  return delta < 2.5 * 3600 || delta > 21.5 * 3600;
};
const live = mirror.filter((stream) => Array.isArray(stream.live_sources) && stream.live_sources.includes('live'));
const mislaid = mirror.filter((stream) => onAir(stream) !== (stream.live_sources ?? []).includes('live'));
check(
  'the mirror events are marked by their own clock',
  mislaid.length === 0,
  mislaid.length === 0 ? `${live.length} on air of ${mirror.length}` : `${mislaid.length} of ${mirror.length} are marked wrong`,
);

/* ------------------------------------------------------------------ */
/* One live event, end to end                                          */
/* ------------------------------------------------------------------ */

const sample = live[0] ?? mirror[0];
if (sample) {
  const key = sample.stream_key;
  const servers = await getJson(`/api/servers?key=${encodeURIComponent(key)}`);
  const rows = Array.isArray(servers.servers) ? servers.servers : [];

  check(
    'every mirror server is the app itself',
    rows.every((row) => String(row.proxyUrl ?? '').startsWith('/api/media/manifest')),
    `${rows.length} servers`,
  );
  check(
    'no mirror server names another host',
    rows.every((row) => !/https?:\/\//i.test(String(row.proxyUrl ?? ''))),
    'the player is pointed at this app',
  );
  check(
    'every mirror server says where its feed came from',
    rows.every((row) => Boolean(String(row.label ?? '').trim()) || Boolean(String(row.backendLabel ?? '').trim())),
    'labels are carried',
  );

  const top = rows.find((row) => String(row.proxyUrl ?? '').startsWith('/api/media/manifest'));
  if (top?.proxyUrl) {
    const manifest = await fetch(`${BASE}${top.proxyUrl}`, { cache: 'no-store' });
    const body = await manifest.text();
    const segmentLines = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('/api/media/segment'));
    const isPlaylist = body.includes('#EXTM3U');
    check(
      'the hosted playlist answers with the app media',
      manifest.ok && isPlaylist && segmentLines.length > 0,
      !manifest.ok
        ? `status ${manifest.status}`
        : !isPlaylist
          ? 'the answer is not an HLS playlist'
          : segmentLines.length === 0
            ? 'the playlist has no hosted video segments'
            : `${segmentLines.length} hosted segment(s), sequence ${body.match(/MEDIA-SEQUENCE:(\d+)/)?.[1] ?? '?'}`,
    );

    const segmentPath = manifest.ok ? segmentLines[0] : '';
    if (segmentPath) {
      const segment = await fetch(`${BASE}${segmentPath}`, { cache: 'no-store' });
      const head = Buffer.from(await segment.arrayBuffer()).subarray(0, 4);
      check(
        'the hosted segment is video',
        segment.ok && head[0] === 0x47,
        `status ${segment.status}, first bytes ${head.toString('hex') || 'none'} (0x47 is an MPEG-TS packet)`,
      );
    } else {
      check(
        'the hosted segment is video',
        false,
        manifest.ok ? 'there is no hosted segment to fetch' : `playlist status ${manifest.status}`,
      );
    }
  } else {
    check('the hosted playlist answers with the app media', false, 'the event has no hosted playlist');
    check('the hosted segment is video', false, 'there is no hosted playlist to take a segment from');
  }
}

/* ------------------------------------------------------------------ */
/* The answer                                                          */
/* ------------------------------------------------------------------ */

const failed = results.filter((entry) => !entry.pass);
for (const entry of results) {
  console.log(`${entry.pass ? 'ok ' : 'FAIL'} ${entry.name}${entry.detail ? `  (${entry.detail})` : ''}`);
}
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length > 0 ? 1 : 0);
