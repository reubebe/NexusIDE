import { randomUUID } from 'node:crypto';

/**
 * Authenticated, bounded server-sent events for conversation threads.
 * Event ids are monotonic per thread within one server instance (epoch).
 * Reconnecting clients replay retained events after their last id; when that
 * is impossible (restart or evicted history) they receive `reset` and reload
 * the persisted thread instead of guessing. Slow readers are disconnected
 * rather than buffered without limit.
 */
export function createThreadStreams({ maxEvents = 600, maxSubscribers = 24, maxQueuedBytes = 1_000_000, heartbeatMs = 15000, maxThreads = 100 } = {}) {
  const epoch = randomUUID();
  const streams = new Map();
  // Ids are monotonic across the hub, so a recreated stream never reuses ids.
  // `floor` is the newest id a stream can no longer replay after.
  let subscribers = 0, closed = false, nextId = 1;
  const stream = id => {
    let entry = streams.get(id);
    if (!entry) {
      // Retained replay buffers are bounded: idle threads beyond the limit are
      // forgotten oldest first, and their readers simply reload on reconnect.
      if (streams.size >= maxThreads) for (const [key, value] of streams) { if (!value.subscribers.size) { streams.delete(key); break; } }
      entry = { floor: nextId - 1, events: [], subscribers: new Set() }; streams.set(id, entry);
    }
    return entry;
  };
  const frame = event => `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  function drop(res, entry) {
    if (entry?.subscribers.delete(res)) subscribers--;
    if (!res.writableEnded) res.end();
  }
  function write(res, text, entry) {
    if (res.writableEnded || res.destroyed) return drop(res, entry);
    res.write(text);
    // Backpressure: a reader that falls this far behind reconnects and replays.
    if (res.writableLength > maxQueuedBytes) drop(res, entry);
  }
  const heartbeat = setInterval(() => {
    for (const entry of streams.values()) for (const res of entry.subscribers) write(res, ': keepalive\n\n', entry);
  }, heartbeatMs);
  heartbeat.unref?.();
  return {
    epoch,
    latest(threadId) { return streams.get(threadId)?.events.at(-1)?.id ?? 0; },
    publish(threadId, event) {
      const entry = stream(threadId);
      const published = { ...event, id: nextId++, threadId, epoch, at: new Date().toISOString() };
      entry.events.push(published);
      if (entry.events.length > maxEvents) entry.floor = entry.events.shift().id;
      for (const res of [...entry.subscribers]) write(res, frame(published), entry);
      return published;
    },
    subscribe(threadId, req, res, { after, clientEpoch } = {}) {
      if (closed) throw new Error('Dashboard is shutting down.');
      if (subscribers >= maxSubscribers) throw Object.assign(new Error('Too many open conversation streams. Close other dashboard tabs.'), { status: 429 });
      const entry = stream(threadId);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      res.write('retry: 2000\n\n');
      const resumable = clientEpoch === epoch && Number.isSafeInteger(after) && after >= entry.floor && after < nextId;
      if (resumable) { for (const event of entry.events) if (event.id > after) write(res, frame(event), entry); }
      else write(res, frame({ type: 'reset', id: nextId - 1, threadId, epoch, reason: clientEpoch && clientEpoch !== epoch ? 'server-restarted' : 'replay-unavailable' }), entry);
      if (res.writableEnded) return;
      entry.subscribers.add(res); subscribers++;
      const cleanup = () => drop(res, entry);
      req.once('close', cleanup); res.once('close', cleanup);
    },
    close() {
      closed = true;
      clearInterval(heartbeat);
      for (const entry of streams.values()) for (const res of [...entry.subscribers]) drop(res, entry);
    },
  };
}
