// Warming a personal server up.
//
// The player asks for a playlist and the server has to have media before it
// can answer. This call is the app saying "this match is about to be
// watched": the server starts fetching the best feed right away, so the
// first playlist is there when the player asks for it.
//
// It is also how a personal server is stopped again - a server that nobody
// watches should not keep pulling the feed.
//
// The page says who is watching. It registers itself with a name of its own
// when the match is opened, says "still here" every few seconds, and says
// goodbye when it is closed. The feed is pulled for as long as somebody is
// watching it, and stops the moment the last watching page is gone.
//
// POST   /api/media/subscribe?key=<stream_key>[&warm=2][&session=<name>]
// DELETE /api/media/subscribe?key=<stream_key>[&session=<name>]

import { channelIdFor, channelsForStream, getChannel, playbackWindow, touchChannel } from '@/lib/server/media/channels';
import { ensureIngest, stopIngest } from '@/lib/server/media/ingest';
import { resolvePersonalPool } from '@/lib/server/media/pool';
import { addWatcher, removeWatcher, watcherCount } from '@/lib/server/media/watchers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KEY = /^[a-zA-Z0-9._%\-/]{1,160}$/;
/** A channel that was asked for this recently is left alone. */
const IDLE_GRACE_MS = 20_000;

export async function POST(request: Request) {
  const { searchParams } = new URL(request.url);
  const key = searchParams.get('key') ?? '';
  const session = searchParams.get('session') ?? '';
  const warm = Number(searchParams.get('warm') ?? '1');

  if (!KEY.test(key)) {
    return Response.json({ error: 'key is required' }, { status: 400 });
  }

  // Check the selected channel without resolving every provider again.
  const channelId = searchParams.get('channel');
  if (channelId) {
    const channel = getChannel(channelId);
    if (!channel || channel.streamKey !== key) {
      return Response.json({ error: 'unknown channel' }, { status: 404 });
    }
    touchChannel(channelId);
    ensureIngest(channel);
    // An idle channel can still have a playable but expired window on disk.
    const available = (track: typeof channel) => {
      if (!track || !track.lastSegmentAt ||
        Date.now() - track.lastSegmentAt >= Math.max(45_000, track.targetDuration * 4_000)) return 0;
      return playbackWindow(track, Number(searchParams.get('since'))).reduce((sum, entry) => sum + entry.segment.duration, 0);
    };
    const audio = channel.audio && getChannel(channel.audio.channelId);
    const videoSeconds = available(channel);
    const seconds = channel.audio ? Math.min(videoSeconds, audio ? available(audio) : 0) : videoSeconds;
    return Response.json({ seconds, lastSegmentAt: channel.lastSegmentAt }, { headers: { 'cache-control': 'no-store' } });
  }

  // The page is watching. The first word of a watching page starts the
  // feed; the words after that are heartbeats, and they only say "still
  // here".
  const first = session ? addWatcher(key, session) : false;
  if (session && !first) {
    for (const channel of channelsForStream(key)) {
      ensureIngest(channel);
    }
    return Response.json(
      { key, servers: [], state: 'ready', watching: watcherCount(key) },
      { headers: { 'cache-control': 'no-store' } },
    );
  }

  let pool;
  try {
    pool = await resolvePersonalPool(key);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'resolution failed';
    return Response.json({ error: message }, { status: 504 });
  }

  // The best feeds start fetching now; the rest wait until somebody picks
  // them, so the app is not pulling a stream nobody is watching.
  const count = Number.isFinite(warm) ? Math.max(0, Math.min(3, Math.floor(warm))) : 1;
  for (const row of pool.rows.slice(0, count)) {
    // The row names the channel it is served by: the app starts fetching
    // that one, so the first playlist is there when the player asks for it.
    const channel = row.channelId
      ? getChannel(row.channelId)
      : getChannel(channelIdFor(key, row.slot, row.quality));
    if (channel) ensureIngest(channel);
  }

  return Response.json(
    { key, servers: pool.rows, state: pool.state, watching: watcherCount(key) },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const key = searchParams.get('key') ?? '';
  const session = searchParams.get('session') ?? '';

  if (!KEY.test(key)) {
    return Response.json({ error: 'key is required' }, { status: 400 });
  }

  // A watching page that is gone: the registry forgets it. The fetch loop
  // notices the empty registry on its own and stops within its idle grace -
  // not on the spot, because a page that is leaving and a player that is
  // still asking for its last segments are two things that happen at once,
  // and stopping the feed between them is what tears a running game down.
  if (session) {
    removeWatcher(key, session);
    return Response.json({ key, stopped: 0, watching: watcherCount(key) });
  }

  // Only channels nobody is asking for any more are stopped. A page that
  // closes while the player is still running must not take the server away
  // from it - the next playlist request starts the server again anyway.
  const now = Date.now();
  const channels = channelsForStream(key);
  let stopped = 0;
  for (const channel of channels) {
    if (now - channel.lastRequestAt < IDLE_GRACE_MS) continue;
    stopIngest(channel.id);
    stopped += 1;
  }

  return Response.json({ key, stopped });
}
