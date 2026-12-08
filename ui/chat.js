// Conversation view. Everything is rendered with DOM text nodes: model output,
// page titles and video metadata are untrusted text and never become markup.
import { approvalSummary, commandScopeText } from './approvals.js';
import { meterFrom, meterText } from './meter.js';

/** Split a server-sent-events buffer into complete frames. */
export function parseFrames(buffer) {
  const frames = [];
  let index;
  while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
    const block = buffer.slice(0, index);
    buffer = buffer.slice(index + (buffer[index] === '\r' ? 4 : 2));
    const frame = { data: '' };
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const at = line.indexOf(':'), field = at < 0 ? line : line.slice(0, at), value = at < 0 ? '' : line.slice(at + 1).replace(/^ /, '');
      if (field === 'data') frame.data += (frame.data ? '\n' : '') + value;
      else if (field === 'event' || field === 'id') frame[field] = value;
    }
    if (frame.data) frames.push(frame);
  }
  return { frames, rest: buffer };
}

/** Text and fenced code segments; nothing here is interpreted as HTML. */
export function segments(text) {
  const parts = [], fence = /```([a-zA-Z0-9_+-]{0,30})\n([\s\S]*?)```/g;
  let cursor = 0;
  for (const match of String(text || '').matchAll(fence)) {
    if (match.index > cursor) parts.push({ type: 'text', text: text.slice(cursor, match.index) });
    parts.push({ type: 'code', lang: match[1] || '', text: match[2].replace(/\n$/, '') });
    cursor = match.index + match[0].length;
  }
  if (cursor < String(text || '').length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts.filter(p => p.type === 'code' || p.text.trim());
}

/** Client-side preview of how @mentions will be handled. The server decides. */
export function mentionPreview(text, agents) {
  const names = new Map(agents.map(name => [name.toLowerCase(), name]));
  const found = [...String(text || '').matchAll(/(^|[\s(,;])@([a-zA-Z0-9][a-zA-Z0-9_.-]{0,63})/g)].map(m => ({ raw: m[2].replace(/[.]+$/, ''), index: m.index + m[1].length }));
  const unknown = [...new Set(found.filter(m => !names.has(m.raw.toLowerCase())).map(m => m.raw))];
  const leading = found[0] && !String(text).slice(0, found[0].index).trim() ? names.get(found[0].raw.toLowerCase()) || null : null;
  const later = [...new Set(found.slice(leading ? 1 : 0).map(m => names.get(m.raw.toLowerCase())).filter(name => name && name !== leading))];
  return { leading, later, unknown };
}

export function describeEvent(event) {
  switch (event?.type) {
    case 'start': return 'Run started';
    case 'model-request': return `Waiting for ${event.model || 'the model'} (step ${event.step || 1})`;
    case 'model-response': return 'Model replied';
    case 'tool-dispatch': return event.granted ? `${event.label || event.name}: ${event.requiresApproval ? 'needs approval' : 'running'}` : `${event.label || event.name}: not granted to this agent`;
    case 'approval': return `Approval ${event.allowed ? 'granted' : 'declined'}: ${event.action || 'action'}`;
    case 'tool-finish': return `${event.name}: ${event.outcome}`;
    case 'repeated-tool-failure': return 'Stopped repeated failing tool call';
    case 'finish': return `Run ${event.status}`;
    default: return '';
  }
}

const statusText = { running: 'Replying…', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
const linkLabel = { retrieved: 'retrieved', 'verified-metadata': 'metadata checked', unverified: 'unverified', 'unverified-insecure': 'unverified · not HTTPS' };
const clock = value => { const t = Math.max(0, Math.floor(value)), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`; };
/** Provider embed URL for a checked video, built only from a validated id. */
export function playerUrl(item) {
  if (item?.kind !== 'video' || item.verification !== 'metadata-verified') return null;
  if (item.provider === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(item.videoId || '')) return `https://www.youtube-nocookie.com/embed/${item.videoId}?rel=0`;
  if (item.provider === 'vimeo' && /^\d{1,12}$/.test(item.videoId || '')) return `https://player.vimeo.com/video/${item.videoId}?dnt=1`;
  return null;
}
/**
 * Vertical tree layout for one reply's recorded run graph: the reply at the top,
 * tool calls, sources, proposals and handoff replies indented beneath it. Pure,
 * so tests can check it without a DOM.
 */
export function graphLayout(nodes, edges, rootId, { width = 320, height = 44, gap = 10, indent = 18, limit = 60 } = {}) {
  const byId = new Map(nodes.map(n => [n.id, n])), children = new Map();
  for (const edge of edges) if (byId.has(edge.from) && byId.has(edge.to)) children.set(edge.from, [...(children.get(edge.from) || []), edge]);
  const items = [], links = [], seen = new Set();
  let reachable = 0;
  const visit = (id, depth, parent, relation) => {
    if (seen.has(id)) return;
    seen.add(id); reachable++;
    if (items.length < limit) {
      const x = 8 + Math.min(depth, 6) * indent, item = { node: byId.get(id), x, y: 8 + items.length * (height + gap), w: width - x - 8, h: height };
      items.push(item);
      if (parent) links.push({ from: parent, to: item, relation });
      parent = item;
    } else parent = null;
    for (const edge of children.get(id) || []) visit(edge.to, depth + 1, parent, edge.relation);
  };
  if (byId.has(rootId)) visit(rootId, 0, null);
  return { items, links: links.filter(l => l.from && l.to), width, height: items.length ? items.at(-1).y + height + 8 : 0, hidden: reachable - items.length };
}
let graphCount = 0;
function graphSvg(layout, title, summary) {
  const ns = 'http://www.w3.org/2000/svg', id = `run-graph-${++graphCount}`;
  const el = (tag, attrs = {}, text) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); if (text !== undefined) n.textContent = text; return n; };
  const svg = el('svg', { viewBox: `0 0 ${layout.width} ${layout.height}`, width: layout.width, height: layout.height, role: 'img', 'aria-labelledby': `${id}-title ${id}-desc`, class: 'run-graph-svg' });
  const marker = el('marker', { id: `${id}-arrow`, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' });
  marker.append(el('path', { d: 'M0,0 L8,4 L0,8 z', class: 'graph-arrow' }));
  const defs = el('defs'); defs.append(marker);
  svg.append(el('title', { id: `${id}-title` }, title), el('desc', { id: `${id}-desc` }, summary), defs);
  for (const link of layout.links) {
    const x = link.from.x + 10, top = link.from.y + link.from.h, mid = link.to.y + link.to.h / 2;
    svg.append(el('path', { d: `M${x},${top} V${mid} H${link.to.x - 2}`, class: `graph-edge${link.relation === 'proposal' || link.to.node.state === 'inferred' ? ' inferred' : ''}`, 'marker-end': `url(#${id}-arrow)` }));
  }
  const kinds = { turn: 'reply', tool: 'tool', source: 'source', handoff: 'handoff' };
  for (const item of layout.items) {
    const { node: n } = item, g = el('g', { class: `graph-box state-${n.state}` });
    const max = Math.max(8, Math.floor((item.w - 16) / 6.4)), label = n.label.length > max ? `${n.label.slice(0, max - 1)}…` : n.label;
    g.append(el('title', {}, `${kinds[n.kind] || n.kind}: ${n.label}. ${n.state}.${n.why ? ` ${n.why}` : ''}`),
      el('rect', { x: item.x, y: item.y, width: item.w, height: item.h, rx: 6 }),
      el('text', { x: item.x + 8, y: item.y + 15, class: 'graph-meta' }, `${kinds[n.kind] || n.kind} · ${n.state}`.toUpperCase()),
      el('text', { x: item.x + 8, y: item.y + 32, class: 'graph-label' }, label));
    svg.append(g);
  }
  return svg;
}
const turnPlain = turn => (turn.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');
const safeHref = value => { try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; } };
const duration = seconds => seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';

export function createChat({ api, token, notice, openRun, openTab, onThreads = () => {}, onOpenThread = () => {}, onDraftChange = () => {} }) {
  // preferred: a conversation another view asked to open; composing: home or
  // the sidebar is starting a new conversation, so show() must not pick one.
  let preferred = null, composing = false;
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = text; if (className) n.className = className; return n; };
  const button = (text, onClick, className) => { const b = node('button', text, className); b.type = 'button'; b.onclick = onClick; return b; };
  const run = fn => async (...args) => { try { await fn(...args); } catch (error) { notice(error.message); } };
  let projectId = null, threads = [], current = null, agents = [], agentDefs = [], profiles = {}, routes = {}, busyJob = false, visible = false;
  let stream = null, lastId = 0, epoch = null, reconnect = null, reconnectDelay = 1000, reloading = null;
  let focusTurn = null, pendingProfile = null, inspector = null, search = { providers: [], defaultProvider: 'wikipedia' };
  const drafts = new Map(), scrolls = new Map(), approvals = new Map(), activity = new Map(), rendered = new Map(), liveTexts = new Map(), deltaTurns = new Set();
  // The meter for each running reply; its time ticks without redrawing the turn.
  const meters = new Map();
  setInterval(() => { for (const line of document.querySelectorAll('.chat-meter[data-turn]')) { const text = meterText(meters.get(line.dataset.turn)); if (text && line.textContent !== text) line.textContent = text; } }, 1000);
  const log = $('chat-log'), input = $('chat-input');
  const announce = text => { $('chat-live').textContent = ''; requestAnimationFrame(() => { $('chat-live').textContent = text; }); };

  function nearBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
  function textBlock(text, links = []) {
    const wrap = node('div', undefined, 'chat-text');
    const statuses = new Map(links.map(l => [l.url, l.status]));
    for (const part of segments(text)) {
      if (part.type === 'code') { const pre = node('pre', undefined, 'chat-code'), code = node('code', part.text); if (part.lang) pre.dataset.lang = part.lang; pre.append(code); wrap.append(pre); continue; }
      for (const paragraph of part.text.split(/\n{2,}/)) {
        if (!paragraph.trim()) continue;
        const p = node('p');
        let cursor = 0;
        for (const match of paragraph.matchAll(/https?:\/\/[^\s<>"'`{}|\\^\])]+/gi)) {
          const raw = match[0].replace(/[.,;:!?*_~]+$/, ''), href = safeHref(raw);
          p.append(document.createTextNode(paragraph.slice(cursor, match.index)));
          if (href) {
            const a = node('a', raw); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer';
            const status = statuses.get(href) || 'unverified';
            a.setAttribute('aria-label', `${raw} (${linkLabel[status] || status}, opens outside NexusIDE)`);
            p.append(a, node('span', linkLabel[status] || status, `link-badge ${status}`));
          } else p.append(document.createTextNode(raw));
          cursor = match.index + raw.length;
        }
        p.append(document.createTextNode(paragraph.slice(cursor)));
        wrap.append(p);
      }
    }
    return wrap;
  }
  function turnElement(turn) {
    const article = node('article', undefined, `chat-turn ${turn.role}`);
    article.dataset.turn = turn.id;
    const head = node('header');
    head.append(node('strong', turn.role === 'user' ? 'You' : turn.agent || 'Agent'));
    if (turn.role === 'assistant') {
      head.append(node('span', statusText[turn.status] || turn.status, `chat-badge ${turn.status}`));
      if (turn.handoff) head.append(node('span', `handoff from ${turn.handoff.fromAgent}`, 'chat-badge handoff'));
      if (turn.provider?.model) head.append(node('small', turn.provider.name === 'demo' ? 'offline demo · not an AI answer' : `${turn.provider.profile || turn.provider.name} · ${turn.provider.model}`));
    }
    article.append(head);
    if (turn.handoff) article.append(node('p', `Goal: ${turn.handoff.reason.replace(/[.\s]+$/, '')}. Fresh context: reviewed answer, original request and evidence receipts only.`, 'helper'));
    const text = turn.parts?.filter(p => p.type === 'text').map(p => p.text).join('\n\n') || (turn.status === 'running' ? liveTexts.get(turn.id) || turn.live?.text || '' : '');
    if (text) article.append(textBlock(text, turn.links));
    for (const partial of turn.parts?.filter(p => p.type === 'partial') || []) {
      const block = node('div', undefined, 'chat-partial');
      block.append(node('p', 'Partial reply: stopped before it finished. Not checked, not used as context.', 'helper'), textBlock(partial.text, []));
      article.append(block);
    }
    for (const error of turn.parts?.filter(p => p.type === 'error') || []) article.append(node('p', error.text, 'chat-error'));
    if (turn.status === 'running') article.append(node('p', activity.get(turn.id) || 'Starting…', 'chat-activity'));
    if (turn.status === 'running' && meters.has(turn.id)) { const meter = node('p', meterText(meters.get(turn.id)), 'chat-meter'); meter.dataset.turn = turn.id; article.append(meter); }
    for (const [id, approval] of approvals) if (approval.turnId === turn.id) article.append(approvalCard(id, approval));
    if (turn.role === 'assistant' && turn.status !== 'running') {
      const actions = node('div', undefined, 'chat-turn-actions');
      const counts = (turn.evidence || []).filter(e => !e.supersededBy).length, unverified = (turn.links || []).filter(l => l.status.startsWith('unverified')).length;
      actions.append(button(`Evidence (${counts} checked${unverified ? `, ${unverified} unverified` : ''})`, () => { focusTurn = turn.id; inspector = null; renderTurns(); renderEvidence(); $('chat-evidence-title').tabIndex = -1; $('chat-evidence-title').focus(); }, 'text-button'));
      if (turn.runId) actions.append(button('Run record', run(() => openRun(turn.runId)), 'text-button'));
      if (turn.usage?.reported) actions.append(node('small', `${turn.usage.input} in · ${turn.usage.output} out tokens (provider-reported)${Number.isFinite(turn.usage.estimatedCost) ? ` · about $${turn.usage.estimatedCost < 0.01 ? turn.usage.estimatedCost.toFixed(4) : turn.usage.estimatedCost.toFixed(2)}` : ''}`));
      article.append(actions);
    }
    if (turn.role === 'assistant' && turn.id === focusTurn) article.classList.add('focused');
    return article;
  }
  function signature(turn) {
    return JSON.stringify([turn.status, turn.parts, turn.links, turn.evidence?.length, turn.proposals, liveTexts.get(turn.id)?.length || turn.live?.text?.length, activity.get(turn.id), JSON.stringify(meters.get(turn.id)?.totals), meters.get(turn.id)?.context?.chars, [...approvals].filter(([, a]) => a.turnId === turn.id).map(([id]) => id), turn.id === focusTurn]);
  }
  function renderTurns() {
    const stick = nearBottom();
    $('chat-empty').hidden = Boolean(current?.turns.length);
    const seen = new Set();
    let previous = $('chat-empty');
    for (const turn of current?.turns || []) {
      seen.add(turn.id);
      const key = signature(turn), cached = rendered.get(turn.id);
      let element = cached?.element;
      if (!cached || cached.key !== key) {
        const replacement = turnElement(turn);
        if (element) element.replaceWith(replacement); element = replacement;
        rendered.set(turn.id, { key, element });
      }
      if (previous.nextSibling !== element) previous.after(element);
      previous = element;
    }
    for (const [id, { element }] of rendered) if (!seen.has(id)) { element.remove(); rendered.delete(id); }
    if (stick) log.scrollTop = log.scrollHeight;
    $('chat-jump').hidden = stick || !current?.turns.length;
  }
  function approvalCard(id, approval) {
    const card = node('section', undefined, 'chat-approval');
    const request = approval.request || {};
    const what = approvalSummary(request);
    card.setAttribute('aria-label', `Approval required: ${what}`);
    card.append(node('h3', 'Approval required'), node('p', what));
    const scope = commandScopeText(request);
    if (scope) card.append(node('p', scope, 'approval-scope'));
    const details = node('details'); details.append(node('summary', 'Exact request'), node('pre', JSON.stringify(request, null, 2))); card.append(details);
    let deciding = false;
    for (const [label, allow] of [['Approve', true], ['Decline', false]]) card.append(button(label, run(async () => {
      if (deciding) return; deciding = true;
      try { await api('approval', 'POST', { id, allow }); approvals.delete(id); renderTurns(); renderApprovalSummary(); }
      finally { deciding = false; }
    }), allow ? 'primary' : ''));
    return card;
  }
  function renderApprovalSummary() {
    const count = [...approvals.values()].filter(a => a.threadId === current?.id).length;
    $('chat-approvals').replaceChildren(...(count ? [node('p', `${count} approval request${count === 1 ? '' : 's'} waiting in this conversation.`, 'chat-approval-note')] : []));
  }

  function evidenceCard(turn, item) {
    const card = node('article', undefined, `evidence-card ${item.kind}${item.stale ? ' stale' : ''}`);
    const href = safeHref(item.url);
    if (item.kind === 'video') {
      const glyph = node('div', '▶', 'video-glyph'); glyph.setAttribute('aria-hidden', 'true');
      card.append(glyph);
      const body = node('div');
      body.append(node('p', item.verification === 'metadata-verified' ? 'VIDEO · METADATA CHECKED' : 'VIDEO · NOT VERIFIED', 'evidence-kind'), node('h3', item.title || item.url));
      if (item.channel) body.append(node('p', `${item.channel}${item.durationSeconds ? ` · ${duration(item.durationSeconds)}` : ''}`, 'helper'));
      body.append(node('p', item.limitation || 'Metadata only.', 'helper'));
      const providerName = item.provider === 'vimeo' ? 'Vimeo' : 'YouTube';
      body.append(node('p', `Checked ${new Date(item.retrieved).toLocaleString()} via ${providerName} oEmbed.`, 'helper'));
      const actions = node('div', undefined, 'evidence-actions');
      if (href) { const a = node('a', `Open on ${providerName}`, 'evidence-open'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer'; actions.append(a); }
      const embed = playerUrl(item);
      if (embed && !item.supersededBy) actions.append(button('Load player', () => loadPlayer(card, item, embed, actions), 'text-button'));
      body.append(actions);
      if (item.verification === 'metadata-verified' && !item.supersededBy) body.append(transcriptBlock(turn, item));
      card.append(body);
      return card;
    }
    card.append(node('p', item.stale ? 'SOURCE · CHANGED SINCE CITED' : item.supersededBy ? 'SOURCE · EARLIER RETRIEVAL' : 'SOURCE · RETRIEVED', 'evidence-kind'), node('h3', item.title || item.url));
    card.append(node('p', `${item.publisher || new URL(item.url).hostname} · retrieved ${new Date(item.retrieved).toLocaleString()}${item.sha256 ? ` · sha256 ${item.sha256.slice(0, 12)}…` : ''}`, 'helper'));
    if (item.changedSincePrevious !== undefined) card.append(node('p', item.changedSincePrevious ? 'Content differs from the earlier retrieval; earlier citations may be stale.' : 'Content matches the earlier retrieval.', 'helper'));
    const row = node('div', undefined, 'evidence-actions');
    if (href) { const a = node('a', 'Open source', 'evidence-open'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer'; row.append(a); }
    if (!item.supersededBy) row.append(button('Recheck', () => acquireForm(turn, { url: item.url, kind: 'web', recheckOf: item.id }), 'text-button'));
    card.append(row);
    return card;
  }
  function loadPlayer(card, item, embed, actions) {
    // Click-to-load only. The provider receives the viewer's IP address and this
    // page's local origin; nothing autoplays and no other frame origin is allowed.
    const frame = document.createElement('iframe');
    frame.src = embed; frame.title = `${item.provider === 'vimeo' ? 'Vimeo' : 'YouTube'} player: ${item.title || item.url}`;
    frame.className = 'video-player'; frame.loading = 'lazy'; frame.allowFullscreen = true;
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
    frame.setAttribute('allow', 'encrypted-media; picture-in-picture; fullscreen');
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const note = node('p', `Player loaded from ${new URL(embed).hostname} at your request. ${item.provider === 'vimeo' ? 'Vimeo' : 'YouTube'} now receives your IP address and this page's local origin.`, 'helper');
    actions.querySelector('button')?.remove();
    card.append(frame, note);
    frame.focus();
  }
  function transcriptBlock(turn, item) {
    const box = node('div', undefined, 'transcript-block');
    if (!item.transcript) {
      box.append(node('p', 'No transcript. NexusIDE does not download captions; you can add one you have the right to use.', 'helper'), button('Add transcript…', () => transcriptForm(turn, item), 'text-button'));
      return box;
    }
    const t = item.transcript;
    box.append(node('p', `Transcript supplied by you (${t.origin}) · ${t.segments} segment${t.segments === 1 ? '' : 's'}${t.timed ? ', timed' : ''} · ${t.redactions} redaction${t.redactions === 1 ? '' : 's'} · not checked against the video. Agents can read it only after you approve.`, 'helper'));
    const row = node('div', undefined, 'evidence-actions');
    const list = node('ol', undefined, 'transcript-lines');
    row.append(button('Show transcript', run(async event => {
      const record = await api(`threads/${current.id}/transcripts/${t.id}`);
      list.replaceChildren(...record.segments.map(segment => {
        const li = node('li'), href = segment.url ? safeHref(segment.url) : null;
        if (href) { const a = node('a', clock(segment.start)); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer'; a.setAttribute('aria-label', `Open the video at ${clock(segment.start)}`); li.append(a, document.createTextNode(' ')); }
        li.append(document.createTextNode(segment.text));
        return li;
      }));
      event.target.remove();
    }), 'text-button'), button('Remove transcript', run(async () => {
      current = await api(`threads/${current.id}/transcripts/${t.id}`, 'DELETE', { projectId });
      announce('Transcript removed.'); renderEvidence();
    }), 'text-button'));
    box.append(row, list);
    return box;
  }
  function transcriptForm(turn, item) {
    const form = node('form', undefined, 'evidence-form');
    const text = node('textarea'); text.rows = 8; text.maxLength = 300000; text.required = true;
    const textLabel = node('label', 'Transcript (WebVTT, SRT, or text with optional 0:00 timestamps)'); textLabel.append(text);
    const file = node('input'); file.type = 'file'; file.accept = '.vtt,.srt,.txt,text/vtt,text/plain';
    const fileLabel = node('label', 'Or choose a file'); fileLabel.append(file);
    file.onchange = run(async () => { const chosen = file.files?.[0]; if (!chosen) return; if (chosen.size > 300000) throw new Error('Transcript file is larger than 300 KB.'); text.value = await chosen.text(); });
    const origin = node('input'); origin.maxLength = 300; origin.placeholder = 'For example: exported from the creator\'s caption file';
    const originLabel = node('label', 'Where it came from'); originLabel.append(origin);
    const submit = node('button', 'Save transcript', 'primary'); submit.type = 'submit';
    form.append(node('h3', `Add a transcript for ${item.title || item.url}`),
      node('p', 'Credentials such as API keys and tokens are redacted before saving. It is stored in this project only and labelled as supplied by you. Agents in this conversation must ask before reading it.', 'helper'),
      textLabel, fileLabel, originLabel, submit, button('Cancel', () => renderEvidence(), 'text-button'));
    form.onsubmit = run(async event => {
      event.preventDefault(); submit.disabled = true;
      try {
        current = await api(`threads/${current.id}/transcripts`, 'POST', { projectId, turnId: turn.id, evidenceId: item.id, text: text.value, ...(origin.value.trim() ? { origin: origin.value.trim() } : {}) });
        announce('Transcript saved.'); renderEvidence();
      } finally { submit.disabled = false; }
    });
    $('chat-evidence-body').replaceChildren(form); text.focus();
  }
  function acquireForm(turn, { url, kind, recheckOf, rights: rightsHint }) {
    const form = node('form', undefined, 'evidence-form');
    const host = new URL(url).hostname;
    form.append(node('h3', kind === 'video' ? 'Check video metadata' : recheckOf ? 'Retrieve again and compare' : 'Retrieve and verify this page'),
      node('p', kind === 'video' ? `One request to the provider's oEmbed endpoint for ${url}. Returns title and channel only.` : `One HTTPS request to ${host} (plus robots.txt). Query strings, redirects and private addresses are refused.`, 'helper'));
    let rights;
    if (kind === 'web') { rights = node('input'); rights.required = true; rights.maxLength = 1000; rights.value = rightsHint || 'unknown'; const label = node('label', 'Usage rights or unknown status'); label.append(rights); form.append(label); }
    const consent = node('input'); consent.type = 'checkbox'; consent.required = true;
    const label = node('label', undefined, 'evidence-consent'); label.append(consent, document.createTextNode(` I approve this request to ${kind === 'video' ? 'the video provider' : host}.`)); form.append(label);
    const submit = node('button', 'Approve and check', 'primary'); submit.type = 'submit';
    form.append(submit, button('Cancel', () => renderEvidence(), 'text-button'));
    form.onsubmit = run(async event => {
      event.preventDefault(); submit.disabled = true; submit.textContent = 'Checking…';
      try {
        current = await api(`threads/${current.id}/evidence`, 'POST', { projectId, turnId: turn.id, kind, url, approved: consent.checked, ...(rights ? { rights: rights.value } : {}), ...(recheckOf ? { recheckOf } : {}) });
        announce('Evidence updated.'); renderTurns(); renderEvidence();
      } finally { submit.disabled = false; submit.textContent = 'Approve and check'; }
    });
    $('chat-evidence-body').replaceChildren(form); form.querySelector('input')?.focus();
  }
  function searchForm(turn) {
    const form = node('form', undefined, 'evidence-form');
    const request = [...current.turns].reverse().find(t => t.role === 'user' && t.sequence < turn.sequence);
    const query = node('input'); query.required = true; query.minLength = 2; query.maxLength = 300; query.value = (request ? turnPlain(request) : '').replace(/@[\w.-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const queryLabel = node('label', 'Search for'); queryLabel.append(query);
    const select = node('select');
    for (const provider of search.providers) {
      const option = node('option', provider.available ? provider.label : `${provider.label} (set ${provider.keyEnv})`); option.value = provider.id; option.disabled = !provider.available;
      if (provider.id === search.defaultProvider && provider.available) option.selected = true;
      select.append(option);
    }
    const providerLabel = node('label', 'Search provider'); providerLabel.append(select);
    const note = node('p', '', 'helper');
    const consent = node('input'); consent.type = 'checkbox'; consent.required = true;
    const consentText = document.createTextNode('');
    const consentLabel = node('label', undefined, 'evidence-consent'); consentLabel.append(consent, consentText);
    const describe = () => { const chosen = search.providers.find(p => p.id === select.value); note.textContent = `${chosen?.note || ''} Results are suggestions; nothing is retrieved until you choose a result.`; consentText.textContent = ` I approve sending this query to ${chosen?.label || 'the provider'} (${chosen?.origin || ''}).`; consent.checked = false; };
    select.onchange = describe; describe();
    const submit = node('button', 'Approve and search', 'primary'); submit.type = 'submit';
    form.append(node('h3', 'Find sources'), queryLabel, providerLabel, note, consentLabel, submit, button('Cancel', () => renderEvidence(), 'text-button'));
    form.onsubmit = run(async event => {
      event.preventDefault(); submit.disabled = true; submit.textContent = 'Searching…';
      try {
        current = await api(`threads/${current.id}/search`, 'POST', { projectId, turnId: turn.id, provider: select.value, query: query.value, approved: consent.checked });
        announce('Search results added. They are not retrieved yet.'); renderEvidence();
      } finally { submit.disabled = false; submit.textContent = 'Approve and search'; }
    });
    $('chat-evidence-body').replaceChildren(form); query.focus();
  }
  function searchResults(turn) {
    const items = [];
    for (const found of [...(turn.searches || [])].reverse()) {
      const section = node('section', undefined, 'search-results');
      const label = search.providers.find(p => p.id === found.provider)?.label || found.provider;
      section.append(node('p', `${found.by === 'agent' ? `${turn.agent} searched` : 'You searched'} ${label} for "${found.query}" · ${new Date(found.searchedAt).toLocaleString()}`, 'helper'));
      if (!found.results.length) section.append(node('p', 'No results.', 'helper'));
      const list = node('ul', undefined, 'search-result-list');
      for (const result of found.results) {
        const li = node('li'), href = safeHref(result.url);
        const title = node('a', result.title); if (href) { title.href = href; title.target = '_blank'; title.rel = 'noopener noreferrer'; title.referrerPolicy = 'no-referrer'; }
        li.append(title, node('span', ` ${result.kind === 'video' ? 'video · ' : ''}${result.publisher || (href ? new URL(href).hostname : '')}`, 'helper'));
        if (result.snippet) li.append(node('p', result.snippet, 'search-snippet'));
        const retrieved = (turn.evidence || []).some(e => e.url === result.url && !e.supersededBy);
        if (retrieved) li.append(node('span', 'Retrieved', 'chat-badge'));
        else if (result.retrievable && turn.status !== 'running') li.append(button(result.kind === 'video' ? 'Check video metadata' : 'Retrieve and verify', () => acquireForm(turn, { url: result.url, kind: result.kind, rights: result.rightsHint }), 'text-button'));
        else if (!result.retrievable) li.append(node('p', result.reason || 'Not retrievable by NexusIDE.', 'helper'));
        list.append(li);
      }
      section.append(list); items.push(section);
    }
    return items;
  }
  async function handoffPanel(turn, agent, instruction) {
    const panel = node('section', undefined, 'handoff-panel');
    const web = node('input'); web.type = 'checkbox';
    const load = async () => {
      const preview = await api(`threads/${current.id}/handoff/preview`, 'POST', { projectId, fromTurnId: turn.id, toAgent: agent, instruction, webAccess: web.checked });
      const list = node('dl');
      for (const [term, value] of [['From → to', `${preview.fromAgent} → ${preview.toAgent}`], ['Why this agent', preview.instruction], ['Permissions (receiving agent’s own)', Object.entries(preview.permissions).map(([k, v]) => `${k}: ${v ? 'yes' : 'no'}`).join(' · ')],
        ['Tools', preview.allowedTools.join(', ') || 'none'], ['Budget', `${preview.budget.maxSteps} steps${preview.budget.maxRequests ? ` · ${preview.budget.maxRequests} requests` : ''}${preview.budget.maxTokens ? ` · ${preview.budget.maxTokens} tokens` : ''}`],
        ['Context sent', preview.contextRefs.map(r => `${r.role} (${r.kind})`).join(', ')], ['Not sent', preview.excluded.join('; ')]]) { const row = node('div'); row.append(node('dt', term), node('dd', value)); list.append(row); }
      const task = node('details'); task.append(node('summary', 'Exact handoff message'), node('pre', preview.task));
      const approve = button('Approve handoff and start', run(async () => {
        approve.disabled = true;
        try { await api(`threads/${current.id}/handoff`, 'POST', { projectId, fromTurnId: turn.id, toAgent: agent, instruction, webAccess: web.checked, demo: $('chat-demo').checked, approved: true, digest: preview.digest }); announce(`Handoff to ${agent} started.`); focusTurn = null; renderEvidence(); }
        finally { approve.disabled = false; }
      }), 'primary');
      panel.replaceChildren(node('h3', `Hand off to ${agent}`), list, task, webLabel, approve, button('Cancel', () => renderEvidence(), 'text-button'));
    };
    const webLabel = node('label', undefined, 'evidence-consent'); webLabel.append(web, document.createTextNode(' Allow web sources for this handoff (each request still needs approval)'));
    web.onchange = run(load);
    await load();
    $('chat-evidence-body').replaceChildren(panel); panel.querySelector('h3').tabIndex = -1; panel.querySelector('h3').focus();
  }
  function manualHandoff(turn) {
    const form = node('form', undefined, 'evidence-form');
    const select = node('select'); for (const name of agents.filter(n => n !== turn.agent)) { const o = node('option', name); o.value = name; select.append(o); }
    const goal = node('input'); goal.required = true; goal.maxLength = 1000; goal.value = 'Review this answer independently and challenge weak claims';
    const l1 = node('label', 'Receiving agent'); l1.append(select); const l2 = node('label', 'Goal'); l2.append(goal);
    const submit = node('button', 'Preview handoff', 'primary'); submit.type = 'submit';
    form.append(node('h3', 'Hand off this reply'), l1, l2, submit, button('Cancel', () => renderEvidence(), 'text-button'));
    form.onsubmit = run(async event => { event.preventDefault(); await handoffPanel(turn, select.value, goal.value); });
    $('chat-evidence-body').replaceChildren(form); select.focus();
  }
  async function inspect(turn, kind) {
    if (kind === 'graph') {
      const graph = await api(`threads/${current.id}/graph`);
      const layout = graphLayout(graph.nodes, graph.edges, turn.id);
      const shown = layout.items.map(item => item.node);
      const counts = Object.entries(shown.reduce((all, n) => ({ ...all, [n.state]: (all[n.state] || 0) + 1 }), {})).map(([state, count]) => `${count} ${state}`).join(', ');
      const summary = `${shown.length} step${shown.length === 1 ? '' : 's'} from recorded events: ${counts}.${layout.hidden ? ` ${layout.hidden} more not drawn.` : ''}`;
      const list = node('ol', undefined, 'run-graph');
      for (const item of shown) {
        const li = node('li', undefined, `graph-node ${item.state}`);
        li.append(node('span', item.state, `chat-badge graph-${item.state}`), node('span', ` ${item.kind}: ${item.label}`));
        if (item.why) li.append(node('small', ` · ${item.why}`));
        if (item.runId) li.append(button('Open run record', run(() => openRun(item.runId)), 'text-button'));
        list.append(li);
      }
      const details = node('details', undefined, 'run-graph-details'); details.open = true;
      details.append(node('summary', 'Steps and run records'), list);
      const figure = node('div', undefined, 'run-graph-figure');
      if (layout.items.length) figure.append(graphSvg(layout, `Run graph for reply ${turn.sequence}`, summary));
      inspector = [node('h3', 'Run graph (recorded events)'), node('p', summary, 'helper'), figure, details, node('p', graph.note, 'helper')];
    } else {
      const context = await api(`threads/${current.id}/turns/${turn.id}/context`);
      const items = [node('h3', 'Memory used by this reply')];
      if (!context.memories.length) items.push(node('p', context.run ? 'No memories were loaded for this reply.' : 'No run record is available.', 'helper'));
      for (const memory of context.memories) {
        const card = node('article', undefined, `memory-card ${memory.status}`);
        card.append(node('p', `${memory.layer} · ${memory.status.replaceAll('-', ' ')} · used revision ${memory.usedRevision}${memory.currentRevision ? `, current ${memory.currentRevision}` : ''}`, 'evidence-kind'));
        if (memory.text) card.append(node('p', memory.text));
        if (memory.scope) card.append(node('p', `${memory.scope === 'agent' ? `Agent: ${memory.agent}` : 'Project'}${memory.source ? ` · source ${memory.source}` : ''}${memory.expiresAt ? ` · expires ${new Date(memory.expiresAt).toLocaleDateString()}` : ''}`, 'helper'));
        items.push(card);
      }
      items.push(node('p', 'Edit, archive or delete notes in Memory. Agent-proposed memories always need approval.', 'helper'));
      if (context.run) {
        items.push(node('h3', 'Run summary'));
        const run = context.run;
        items.push(node('p', `${run.agent} · ${run.status} · ${run.profile || run.provider} · ${run.model}${run.webAccess ? ' · web sources allowed' : ''}`, 'helper'));
        if (run.execution) items.push(node('p', `${run.execution.attempted} tool attempts · ${run.execution.completed} completed · ${run.execution.failed} failed · ${run.execution.denied} denied. Tool completion is not independent verification.`, 'helper'));
        items.push(node('p', run.usage?.reported ? `${run.usage.input} input / ${run.usage.output} output tokens reported by the provider.` : 'Token usage was not reported by the provider.', 'helper'));
      }
      for (const item of context.evidence.filter(e => e.stored !== 'present' && e.stored !== 'not-stored')) items.push(node('p', `${item.title || item.url}: stored receipt ${item.stored === 'removed' ? 'was removed' : 'digest no longer matches'}; treat this citation as stale.`, 'chat-error'));
      inspector = items;
    }
    renderEvidence();
  }
  function renderEvidence() {
    const turn = current?.turns.find(t => t.id === focusTurn) || [...(current?.turns || [])].reverse().find(t => t.role === 'assistant' && t.status !== 'running');
    renderApprovalSummary();
    if (!turn) { $('chat-evidence-for').textContent = 'Select a reply to inspect its sources, memory and run record.'; $('chat-evidence-body').replaceChildren(); return; }
    $('chat-evidence-for').textContent = `Reply ${turn.sequence} from ${turn.agent}: ${statusText[turn.status] || turn.status}.`;
    const items = [];
    const evidence = (turn.evidence || []);
    const sources = evidence.filter(e => e.kind === 'web'), videos = evidence.filter(e => e.kind === 'video');
    items.push(node('h3', `Sources (${sources.filter(s => !s.supersededBy).length})`));
    if (!sources.length) items.push(node('p', 'No pages were retrieved for this reply. Any links in it are unverified suggestions.', 'helper'));
    items.push(...sources.map(s => evidenceCard(turn, s)));
    if (videos.length) { items.push(node('h3', `Videos (${videos.length})`)); items.push(...videos.map(v => evidenceCard(turn, v))); }
    const unverified = (turn.links || []).filter(l => l.status.startsWith('unverified'));
    if (unverified.length) {
      items.push(node('h3', `Unverified links (${unverified.length})`), node('p', 'Mentioned in the reply but never retrieved. They are suggestions, not citations.', 'helper'));
      const list = node('ul', undefined, 'unverified-links');
      for (const link of unverified) {
        const li = node('li'), href = safeHref(link.url);
        const a = node('a', link.url); if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer'; }
        li.append(a, node('span', link.kind === 'video' ? ' video suggestion' : '', 'helper'));
        if (link.status === 'unverified' && turn.status !== 'running') li.append(button(link.kind === 'video' ? 'Check video metadata' : 'Retrieve and verify', () => acquireForm(turn, { url: link.url, kind: link.kind })));
        list.append(li);
      }
      items.push(list);
    }
    if (turn.searches?.length) items.push(node('h3', 'Search results (not retrieved)'), ...searchResults(turn));
    if (turn.status !== 'running' && search.providers.length) items.push(button('Find sources…', () => searchForm(turn), 'text-button'));
    const proposals = (turn.proposals || []).filter(p => p.status === 'proposed');
    if (proposals.length || turn.status === 'completed') {
      items.push(node('h3', 'Handoffs'));
      for (const proposal of proposals) {
        const card = node('article', undefined, 'handoff-card');
        card.append(node('p', `Proposed by your message: @${proposal.agent}`, 'evidence-kind'), node('p', proposal.instruction));
        card.append(button('Preview handoff', run(() => handoffPanel(turn, proposal.agent, proposal.instruction))));
        items.push(card);
      }
      if (turn.status === 'completed') {
        // Reflection, bounded: a different agent reviews with a fresh context and
        // its own grants. The author never approves its own answer.
        const reviewer = agents.find(name => name !== turn.agent && /review/i.test(name)) || agents.find(name => name !== turn.agent);
        if (reviewer) items.push(button(`Request independent review (${reviewer})…`, run(() => handoffPanel(turn, reviewer, 'Review this reply independently against the original request. Check each factual claim against the attached evidence, list unsupported or contradicted claims and any disagreements with reasons, then give a verdict: accept, revise or reject.')), 'text-button'));
        items.push(button('Hand off this reply…', () => manualHandoff(turn), 'text-button'));
      }
    }
    items.push(node('h3', 'Inspect'));
    const row = node('div', undefined, 'evidence-actions');
    row.append(button('Memory and run', run(() => inspect(turn, 'context'))), button('Run graph', run(() => inspect(turn, 'graph'))));
    items.push(row);
    if (inspector) items.push(...inspector);
    $('chat-evidence-body').replaceChildren(...items);
  }

  function renderHeader() {
    const agentSelect = $('chat-agent'), profileSelect = $('chat-profile');
    const selectedAgent = agentSelect.value || current?.activeAgent || agents[0] || '';
    agentSelect.replaceChildren(...agents.map(name => { const o = node('option', name); o.value = name; return o; }));
    if (agents.includes(selectedAgent)) agentSelect.value = selectedAgent;
    // Name the route the server would actually use (same precedence as routeProvider).
    const agentDef = agentDefs.find(a => a.name === agentSelect.value);
    const routed = agentDef?.provider || (Object.hasOwn(routes, agentSelect.value) ? routes[agentSelect.value] : undefined) || routes.default || null;
    const options = [['', routed ? `Agent route (${profiles[routed]?.label || routed})` : 'Agent route (no model set up)'], ...Object.entries(profiles).filter(([, p]) => !p.disabled).map(([name, p]) => [name, `${p.label || name} · ${p.model}${p.local ? ' · local' : p.kind === 'claude-subscription' ? ' · subscription' : ' · cloud API'}`])];
    profileSelect.replaceChildren(...options.map(([value, text]) => { const o = node('option', text); o.value = value; return o; }));
    profileSelect.value = current?.providerProfile || '';
    // Choosing a profile before the first message starts the conversation.
    profileSelect.disabled = Boolean(current?.foreign);
    const usable = Object.values(profiles).some(p => !p.disabled);
    const note = !usable ? 'This project has no saved model profiles, so only Offline demo replies will work. Add a model in Connections, then choose it here.'
      : !routed && !current?.providerProfile ? 'This agent has no model route. Choose a profile for this conversation, or set a route in Connections.' : '';
    $('chat-profile-note').hidden = !note; $('chat-profile-note-text').textContent = note;
    $('chat-title').textContent = current ? current.title : 'Start a conversation';
    const state = $('chat-thread-state');
    state.hidden = !current?.foreign && current?.status !== 'archived';
    state.textContent = current?.foreign ? 'Read-only: another project location' : current?.status === 'archived' ? 'Archived' : '';
    $('chat-archive').hidden = !current || current.foreign;
    $('chat-archive').textContent = current?.status === 'archived' ? 'Restore' : 'Archive';
    const agent = agentDefs.find(a => a.name === agentSelect.value);
    $('chat-agent-summary').textContent = agent ? `${agent.name}: ${Object.entries(agent.permissions).filter(([, v]) => v).map(([k]) => k).join(', ') || 'no'} permissions${agent.memory ? ' · memory on' : ''}${agent.mcp?.length ? ` · MCP: ${agent.mcp.join(', ')}` : ''}. Tools are limited to these grants.` : '';
  }
  function renderThreads() {
    const query = $('chat-search').value.trim().toLowerCase();
    const item = thread => {
      const li = node('li'), b = button('', run(() => open(thread.id)), 'chat-thread');
      b.append(node('span', thread.title), node('small', `${thread.activeAgent || 'no agent'} · ${thread.turnCount || 0} turns${thread.foreign ? ' · other location' : ''}`));
      if (current?.id === thread.id) b.setAttribute('aria-current', 'true');
      li.append(b); return li;
    };
    const matches = threads.filter(t => !query || t.title.toLowerCase().includes(query));
    $('chat-threads').replaceChildren(...matches.filter(t => t.status !== 'archived').map(item));
    if (!matches.some(t => t.status !== 'archived')) $('chat-threads').append(node('li', query ? 'No matching conversations.' : 'No conversations yet.', 'helper'));
    $('chat-archived').replaceChildren(...matches.filter(t => t.status === 'archived').map(item));
  }
  function renderComposer() {
    const running = current?.turns.some(t => t.status === 'running');
    const readOnly = !current || current.foreign || current.status === 'archived';
    $('chat-send').disabled = Boolean(running || busyJob || (current && readOnly));
    $('chat-stop').hidden = !running;
    input.disabled = Boolean(current && readOnly);
    const preview = mentionPreview(input.value, agents);
    $('chat-mention').textContent = preview.unknown.length ? `No agent named ${preview.unknown.map(n => '@' + n).join(', ')}. The message will be refused; nothing is delegated.`
      : [preview.leading ? `This message goes to ${preview.leading}.` : '', preview.later.length ? `After the reply, a handoff to ${preview.later.join(', ')} will be proposed for your review.` : ''].filter(Boolean).join(' ');
    $('chat-hint').textContent = busyJob && !running ? 'Another task or reply is running. Wait for it or cancel it before sending.' : 'Enter sends · Shift+Enter adds a line. Web sources and commands still need your approval for each request.';
  }
  function renderAll() { renderHeader(); renderThreads(); renderTurns(); renderEvidence(); renderComposer(); }

  function handle(event) {
    if (event.type !== 'reset' && event.id <= lastId && event.epoch === epoch) return;
    epoch = event.epoch; lastId = event.id;
    if (event.type === 'reset') return reload();
    if (!current || event.threadId !== current.id) return;
    if (reloading) { reloading.push(event); return; }
    if (event.type === 'turn') {
      const index = current.turns.findIndex(t => t.id === event.turn.id);
      if (index < 0) current.turns.push(event.turn); else current.turns[index] = event.turn;
      if (event.turn.status !== 'running') { liveTexts.delete(event.turn.id); activity.delete(event.turn.id); deltaTurns.delete(event.turn.id); meters.delete(event.turn.id); }
    } else if (event.type === 'thread') { Object.assign(current, event.thread); $('chat-title').textContent = current.title; renderThreads(); }
    else if (event.type === 'delta') { deltaTurns.add(event.turnId); liveTexts.set(event.turnId, (liveTexts.get(event.turnId) || '') + event.text); }
    else if (event.type === 'run') {
      const label = describeEvent(event.event); if (label) activity.set(event.turnId, label);
      if (['model-request', 'model-response'].includes(event.event.type)) meters.set(event.turnId, meterFrom([event.event], meters.get(event.turnId)));
      if (event.event.type === 'text' && !deltaTurns.has(event.turnId)) liveTexts.set(event.turnId, [liveTexts.get(event.turnId), event.event.text].filter(Boolean).join('\n\n'));
    } else if (event.type === 'approval') { approvals.set(event.approval.id, { turnId: event.turnId, threadId: event.threadId, request: event.approval.request }); announce('Approval required in this conversation.'); }
    else if (event.type === 'approval-resolved') approvals.delete(event.approvalId);
    else if (event.type === 'done') {
      const turn = current.turns.find(t => t.id === event.turnId);
      announce(`Reply from ${turn?.agent || 'agent'} ${event.status}.`);
      refreshThreads();
    }
    renderTurns(); renderComposer();
    if (['turn', 'done', 'approval', 'approval-resolved'].includes(event.type)) renderEvidence();
  }
  async function reload() {
    if (!current) return;
    reloading = [];
    try {
      const fresh = await api(`threads/${current.id}`);
      if (fresh.id !== current?.id) return;
      current = fresh;
      for (const turn of current.turns) if (turn.live?.text) liveTexts.set(turn.id, turn.live.text);
    } finally {
      const buffered = reloading || []; reloading = null;
      for (const event of buffered) { lastId = Math.min(lastId, event.id - 1); handle(event); }
      renderAll();
    }
  }
  function disconnect() { stream?.abort(); stream = null; clearTimeout(reconnect); reconnect = null; }
  async function connect() {
    disconnect();
    if (!current || !visible) return;
    const controller = new AbortController(), threadId = current.id;
    stream = controller;
    try {
      const query = epoch ? `?epoch=${encodeURIComponent(epoch)}&after=${lastId}` : '';
      const response = await fetch(`/api/threads/${threadId}/stream${query}`, { headers: { authorization: 'Bearer ' + token }, signal: controller.signal });
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => ({}))).error || 'Conversation stream unavailable.');
      reconnectDelay = 1000;
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 2_000_000) throw new Error('Conversation stream frame too large.');
        const parsed = parseFrames(buffer); buffer = parsed.rest;
        for (const frame of parsed.frames) { try { handle(JSON.parse(frame.data)); } catch (error) { notice(error.message); } }
      }
    } catch (error) { if (controller.signal.aborted) return; if (/Too many/.test(error.message)) notice(error.message); }
    if (stream !== controller || current?.id !== threadId || !visible) return;
    reconnect = setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 10000);
  }

  async function refreshThreads() {
    const result = await api('threads');
    projectId = result.projectId; threads = result.threads;
    if (result.search) search = result.search;
    renderThreads();
    onThreads(threads);
  }
  async function open(id) {
    if (current) { drafts.set(current.id, input.value); scrolls.set(current.id, log.scrollTop); }
    disconnect();
    const thread = await api(`threads/${id}`);
    current = thread; lastId = 0; epoch = null; focusTurn = null; inspector = null; approvals.clear();
    for (const [, { element }] of rendered) element.remove();
    rendered.clear(); liveTexts.clear(); activity.clear(); deltaTurns.clear();
    for (const turn of current.turns) if (turn.live?.text) liveTexts.set(turn.id, turn.live.text);
    input.value = drafts.get(id) || '';
    if (thread.activeAgent && agents.includes(thread.activeAgent)) $('chat-agent').value = thread.activeAgent;
    renderAll();
    log.scrollTop = scrolls.has(id) ? scrolls.get(id) : log.scrollHeight;
    connect();
    onOpenThread(id);
  }
  async function create() {
    const thread = await api('threads', 'POST', { projectId, agent: $('chat-agent').value || undefined });
    await refreshThreads(); await open(thread.id); input.focus();
  }
  async function send() {
    const text = input.value.trim();
    if (!text) return;
    if (!current) await create();
    const preview = mentionPreview(text, agents);
    if (preview.unknown.length) throw new Error(`No agent named ${preview.unknown.map(n => '@' + n).join(', ')}. Nothing was sent.`);
    $('chat-send').disabled = true;
    try {
      await api(`threads/${current.id}/messages`, 'POST', { projectId, text, agent: $('chat-agent').value, demo: $('chat-demo').checked, allowCommands: $('chat-commands').checked, webAccess: $('chat-web').checked });
      input.value = ''; drafts.delete(current.id); onDraftChange(current.id, ''); announce('Message sent.');
      log.scrollTop = log.scrollHeight;
    } finally { renderComposer(); }
  }
  async function changeProfile(acknowledge = false) {
    const value = pendingProfile ?? ($('chat-profile').value || null);
    try {
      current = await api(`threads/${current.id}`, 'PATCH', { projectId, providerProfile: value, ...(acknowledge ? { acknowledgeTransmission: true } : {}) });
      pendingProfile = null; $('chat-consent').hidden = true; announce(`Model profile set to ${value || 'agent route'}.`); renderAll();
    } catch (error) {
      if (!/Confirm to continue/.test(error.message)) { pendingProfile = null; $('chat-profile').value = current.providerProfile || ''; throw error; }
      pendingProfile = value; $('chat-consent-text').textContent = error.message; $('chat-consent').hidden = false; $('chat-consent-confirm').focus();
    }
  }

  $('chat-new').onclick = run(create);
  $('chat-search').oninput = renderThreads;
  $('chat-composer').onsubmit = run(async event => { event.preventDefault(); await send(); });
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('chat-composer').requestSubmit(); } });
  input.addEventListener('input', () => { if (current) { drafts.set(current.id, input.value); onDraftChange(current.id, input.value); } renderComposer(); });
  $('chat-stop').onclick = run(async () => {
    const turn = current?.turns.find(t => t.status === 'running');
    if (turn) { await api(`threads/${current.id}/cancel`, 'POST', { turnId: turn.id }); announce('Stopping the reply…'); }
  });
  $('chat-agent').onchange = () => { renderHeader(); };
  $('chat-profile').onchange = run(async () => {
    const chosen = $('chat-profile').value || null;
    if (!current) await create();
    pendingProfile = chosen;
    await changeProfile();
  });
  $('chat-open-connections').onclick = () => openTab?.('settings');
  $('chat-consent-confirm').onclick = run(() => changeProfile(true));
  $('chat-consent-cancel').onclick = () => { pendingProfile = null; $('chat-consent').hidden = true; $('chat-profile').value = current?.providerProfile || ''; $('chat-profile').focus(); };
  $('chat-archive').onclick = run(async () => { current = await api(`threads/${current.id}`, 'PATCH', { projectId, status: current.status === 'archived' ? 'active' : 'archived' }); await refreshThreads(); renderAll(); });
  $('chat-jump').onclick = () => { log.scrollTop = log.scrollHeight; $('chat-jump').hidden = true; };
  log.addEventListener('scroll', () => { $('chat-jump').hidden = nearBottom(); });

  function setProfiles(config) {
    routes = config?.routes || {};
    profiles = Object.fromEntries(Object.entries(config?.providers || {}).map(([name, p]) => [name, { ...p, local: /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])[:/]/.test(p.baseUrl || '') }]));
  }
  return {
    async show() {
      visible = true;
      setProfiles(await api('config').catch(() => ({})));
      await refreshThreads();
      const wanted = preferred && threads.some(t => t.id === preferred) ? preferred : null; preferred = null;
      if (composing) return;
      if (wanted && wanted !== current?.id) await open(wanted);
      else if (!current && threads.some(t => t.status !== 'archived')) await open(threads.find(t => t.status !== 'archived').id);
      else { renderAll(); connect(); }
    },
    // Open a stored conversation from another view (home, sidebar, palette).
    // Load the conversation list without opening the view (sidebar and home).
    loadThreads: () => refreshThreads(),
    openThread(id) { preferred = id; openTab('chat'); },
    // Start a new conversation, optionally sending a first message from home.
    async compose({ text = '', agent, demo } = {}) {
      composing = true;
      try {
        openTab('chat');
        if (agent && agents.includes(agent)) $('chat-agent').value = agent;
        if (typeof demo === 'boolean') $('chat-demo').checked = demo;
        await create();
        if (text) { input.value = text; await send(); }
      } finally { composing = false; }
    },
    // Restore unsent drafts and the last open conversation after a restart.
    restore({ drafts: saved = {}, lastThread } = {}) {
      for (const [id, text] of Object.entries(saved)) if (!drafts.has(id)) drafts.set(id, text);
      if (current && !input.value && drafts.has(current.id)) { input.value = drafts.get(current.id); renderComposer(); }
      if (lastThread && !current) preferred ??= lastThread;
    },
    hide() { visible = false; disconnect(); },
    update(state) {
      const names = state.agents.map(a => a.name);
      agentDefs = state.agents;
      const agentsChanged = JSON.stringify(names) !== JSON.stringify(agents);
      agents = names;
      busyJob = state.jobs.some(j => j.status === 'running');
      // Polling is the fallback source of pending approvals, so a stream reset
      // or reconnect can never hide a request that is waiting for a decision.
      if (current) {
        const byJob = new Map(current.turns.filter(t => t.status === 'running' && t.jobId).map(t => [t.jobId, t.id]));
        const pending = state.approvals.filter(a => byJob.has(a.job));
        const ids = new Set(pending.map(a => a.id));
        let changed = false;
        for (const id of approvals.keys()) if (!ids.has(id)) { approvals.delete(id); changed = true; }
        for (const a of pending) if (!approvals.has(a.id)) { approvals.set(a.id, { turnId: byJob.get(a.job), threadId: current.id, request: a.request }); changed = true; }
        if (changed) { renderTurns(); renderApprovalSummary(); }
      }
      projectId = state.projectId || projectId;
      $('chat-project').textContent = state.root;
      $('chat-agents').replaceChildren(...state.agents.map(agent => {
        const li = node('li'), b = button(agent.name, () => { $('chat-agent').value = agent.name; renderHeader(); input.focus(); }, 'chat-agent-pick');
        li.append(b, node('small', Object.entries(agent.permissions).filter(([, v]) => v).map(([k]) => k).join(' · ') || 'no permissions')); return li;
      }));
      if (agentsChanged) renderHeader();
      renderComposer();
    },
  };
}
