// The run meter: how full the context is, tokens, estimated cost and time.
// Only recorded numbers are shown; anything unknown is left out.
const short = n => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
const seconds = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

/** Folds run events into meter state. */
export function meterFrom(events = [], meter = {}) {
  const next = { ...meter };
  for (const event of events) {
    if (!next.startedAt && event.at) next.startedAt = event.at;
    if (event.at) next.lastAt = event.at;
    if (event.type === 'model-request' && event.context?.limit) next.context = event.context;
    if (event.type === 'model-response') {
      if (event.totals) next.totals = event.totals;
      if (event.cost !== undefined) next.cost = event.cost;
    }
  }
  return next;
}

/** One line, for example "Context 12% (19k of 160k characters) · 1,284 tokens · about $0.0021 · 42 s so far". */
export function meterText(meter, { now = Date.now(), running = true } = {}) {
  if (!meter) return '';
  const parts = [];
  if (meter.context?.limit) parts.push(`context ${Math.min(100, Math.round(meter.context.chars / meter.context.limit * 100))}% (${short(meter.context.chars)} of ${short(meter.context.limit)} characters)`);
  const tokens = (meter.totals?.input || 0) + (meter.totals?.output || 0);
  if (tokens) parts.push(`${tokens.toLocaleString('en')} tokens${meter.totals.reported === false ? ' (some not reported)' : ''}`);
  else if (meter.totals?.reported === false) parts.push('tokens not reported');
  if (Number.isFinite(meter.cost)) parts.push(`about $${meter.cost < 0.01 ? meter.cost.toFixed(4) : meter.cost.toFixed(2)}`);
  if (meter.startedAt) {
    const started = Date.parse(meter.startedAt), ended = meter.finishedAt ? Date.parse(meter.finishedAt) : now;
    if (Number.isFinite(started) && Number.isFinite(ended)) parts.push(running ? `${seconds(ended - started)} so far` : seconds(ended - started));
  }
  if (!parts.length) return '';
  const line = parts.join(' · ');
  return line[0].toUpperCase() + line.slice(1);
}
