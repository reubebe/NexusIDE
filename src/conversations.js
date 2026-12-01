import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { readState, writeState, safeName, compareAndSwapRecord, threadSummaries } from './state.js';
import { processIsAlive } from './locks.js';
import { parseVideoUrl } from './video-sources.js';

// Conversation threads are a durable layer over runAgent. A turn stores bounded
// prose and pointers (run, evidence, parent turn); run records stay the
// authoritative execution receipts and are never copied into a turn.
export const THREAD_SCHEMA = 1;
export const LIMITS = Object.freeze({ threads: 500, turns: 400, text: 100000, title: 200, history: 40000, links: 20, evidence: 40 });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TURN_STATUSES = new Set(['complete', 'running', 'completed', 'failed', 'cancelled', 'interrupted']);

export function checkId(value, label = 'thread') {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error(`Invalid ${label} id.`);
  return value;
}
export async function projectIdentity(root) {
  return createHash('sha256').update(await realpath(root)).digest('hex').slice(0, 24);
}
function boundedText(value, max = LIMITS.text) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}
function cleanTitle(value) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return text.slice(0, LIMITS.title) || 'New conversation';
}

export async function createThread(root, { title, agent, providerProfile = null } = {}) {
  if (agent !== undefined && agent !== null) safeName(agent);
  if (providerProfile !== null) safeName(providerProfile);
  const existing = await threadSummaries(root, 1000);
  if (existing.length >= LIMITS.threads) throw new Error('Thread limit reached; archive or remove older conversations first.');
  const now = new Date().toISOString();
  const thread = { schema: THREAD_SCHEMA, id: randomUUID(), projectId: await projectIdentity(root), title: cleanTitle(title), created: now, updatedAt: now,
    activeAgent: agent || null, providerProfile, status: 'active', revision: 1, turns: [], profileChanges: [] };
  await writeState(root, 'threads', `${thread.id}.json`, thread, { exclusive: true });
  return thread;
}

export async function listThreads(root) {
  const projectId = await projectIdentity(root);
  return (await threadSummaries(root, LIMITS.threads)).map(t => ({ ...t, foreign: t.projectId !== projectId }));
}

/**
 * Turns left "running" by a process that no longer exists are marked
 * interrupted, never completed. A live owner (another dashboard) is left alone.
 */
export async function reconcileThread(root, thread, { instance, activeTurns = new Set() } = {}) {
  let changed = false;
  const turns = [];
  for (const turn of thread.turns) {
    if (turn.status !== 'running' || activeTurns.has(turn.id)) { turns.push(turn); continue; }
    const owner = turn.owner || {};
    let ownerAlive = false;
    if (owner.instance && owner.instance === instance) ownerAlive = false;
    else if (owner.host && owner.host !== hostname()) ownerAlive = true; // Another host: status unknown, leave unchanged.
    else if (Number.isInteger(owner.pid) && owner.pid !== process.pid) ownerAlive = await processIsAlive(owner.pid) !== false;
    if (ownerAlive) { turns.push(turn); continue; }
    changed = true;
    turns.push({ ...turn, status: 'interrupted', finished: new Date().toISOString(), error: 'The process running this reply stopped before it finished. Partial work is kept; nothing was replayed.' });
  }
  if (!changed) return thread;
  const next = { ...thread, turns, revision: thread.revision + 1, updatedAt: new Date().toISOString() };
  try { await compareAndSwapRecord(root, 'threads', `${thread.id}.json`, thread.revision, next); return next; }
  catch (error) { if (error.code === 'ECONFLICT') return readState(root, 'threads', `${thread.id}.json`); throw error; }
}

export async function readThread(root, id, options = {}) {
  checkId(id);
  const thread = await readState(root, 'threads', `${id}.json`);
  const reconciled = await reconcileThread(root, thread, options);
  return { ...reconciled, foreign: reconciled.projectId !== await projectIdentity(root) };
}

/** Serialized read-modify-write per thread with SQLite compare-and-swap. */
const queues = new Map();
export function updateThread(root, id, mutate) {
  checkId(id);
  const key = `${root}\0${id}`;
  const previous = queues.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    // Mutations are functions of the current record, so a revision conflict
    // with another writer (for example restart reconciliation) is re-applied.
    for (let attempt = 0; ; attempt++) {
      const current = await readState(root, 'threads', `${id}.json`);
      if (current.projectId !== await projectIdentity(root)) throw new Error('This conversation belongs to another project location and is read-only here.');
      const draft = structuredClone(current);
      const result = await mutate(draft);
      if (result === false) return current;
      draft.revision = current.revision + 1;
      draft.updatedAt = new Date().toISOString();
      if (draft.turns.length > LIMITS.turns) throw new Error(`A conversation holds at most ${LIMITS.turns} turns. Start a new conversation.`);
      try { await compareAndSwapRecord(root, 'threads', `${id}.json`, current.revision, draft); return draft; }
      catch (error) { if (error.code !== 'ECONFLICT' || attempt >= 2) throw error; }
    }
  });
  queues.set(key, pending);
  return pending.finally(() => { if (queues.get(key) === pending) queues.delete(key); });
}

export function newTurn(thread, { role, agent = null, text = '', status, runId, jobId, parentTurnId, owner, handoff, error } = {}) {
  if (!['user', 'assistant'].includes(role)) throw new Error('Invalid turn role.');
  if (!TURN_STATUSES.has(status)) throw new Error('Invalid turn status.');
  const parts = [];
  if (text) parts.push({ type: 'text', text: boundedText(text) });
  if (error) parts.push({ type: 'error', text: boundedText(error, 2000) });
  return { id: randomUUID(), sequence: (thread.turns.at(-1)?.sequence || 0) + 1, role, agent, parts, status, created: new Date().toISOString(),
    ...(runId ? { runId } : {}), ...(jobId ? { jobId } : {}), ...(parentTurnId ? { parentTurnId } : {}), ...(owner ? { owner } : {}), ...(handoff ? { handoff } : {}), evidence: [], links: [] };
}

export function turnText(turn) {
  return (turn?.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');
}

/** Prior prose for continuity: user and finished assistant text only, newest kept. */
export function threadHistory(thread, beforeTurnId, max = LIMITS.history) {
  const lines = [];
  for (const turn of thread.turns) {
    if (turn.id === beforeTurnId) break;
    if (turn.role === 'assistant' && turn.status !== 'completed') continue;
    const text = turnText(turn);
    if (text) lines.push(`${turn.role === 'user' ? 'user' : `assistant (${turn.agent || 'agent'})`}: ${text}`);
  }
  const joined = lines.join('\n\n');
  return joined.length > max ? joined.slice(-max) : joined;
}

const urlPattern = /https?:\/\/[^\s<>"'`{}|\\^\])]+/gi;
export function extractLinks(text) {
  const found = [];
  for (const match of String(text || '').matchAll(urlPattern)) {
    const raw = match[0].replace(/[.,;:!?*_~]+$/, '');
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (url.username || url.password) continue;
    if (!found.includes(url.href)) found.push(url.href);
    if (found.length >= LIMITS.links) break;
  }
  return found;
}

/**
 * Every URL in an answer is classified against evidence that this run actually
 * retrieved. Anything else is an unverified suggestion, never a citation.
 */
export function classifyLinks(text, evidence = []) {
  return extractLinks(text).map(url => {
    const video = parseVideoUrl(url);
    if (video) {
      const match = evidence.find(e => e.kind === 'video' && e.provider === video.provider && e.videoId === video.videoId && e.verification === 'metadata-verified');
      return match ? { url, kind: 'video', status: 'verified-metadata', evidenceId: match.id } : { url, kind: 'video', status: 'unverified' };
    }
    const match = evidence.find(e => e.kind === 'web' && e.url === url);
    if (match) return { url, kind: 'web', status: 'retrieved', evidenceId: match.id };
    return { url, kind: 'web', status: new URL(url).protocol === 'https:' ? 'unverified' : 'unverified-insecure' };
  });
}

/**
 * @mentions name agents explicitly. The first leading mention selects the agent
 * for this message; later mentions become handoff proposals that need preview
 * and approval. Unknown names are denied, never guessed.
 */
export function parseMentions(text, agentNames) {
  const names = new Map(agentNames.map(name => [name.toLowerCase(), name]));
  const mentions = [];
  for (const match of String(text || '').matchAll(/(^|[\s(,;])@([a-zA-Z0-9][a-zA-Z0-9_.-]{0,63})/g)) {
    const raw = match[2].replace(/[.]+$/, ''), index = match.index + match[1].length;
    mentions.push({ raw, agent: names.get(raw.toLowerCase()) || null, index });
  }
  const leading = mentions[0] && /^\s*$/.test(String(text).slice(0, mentions[0].index)) ? mentions[0] : null;
  const denied = [...new Set(mentions.filter(m => !m.agent).map(m => m.raw))];
  const proposals = [];
  for (const mention of mentions) {
    if (!mention.agent || mention === leading || proposals.some(p => p.agent === mention.agent)) continue;
    // The instruction is the sentence that contains the mention.
    const before = text.slice(0, mention.index), after = text.slice(mention.index);
    // Sentence punctuation must be followed by whitespace, so URLs and file names stay intact.
    let start = 0;
    for (const boundary of before.matchAll(/[.?!](?=\s)|\n/g)) start = boundary.index + 1;
    const endMatch = after.search(/[.?!\n](\s|$)/);
    const sentence = (before.slice(start) + (endMatch < 0 ? after : after.slice(0, endMatch + 1))).trim().slice(0, 1000);
    proposals.push({ agent: mention.agent, instruction: sentence });
  }
  return { agent: leading?.agent || null, deniedMentions: denied, proposals };
}

const graphState = { completed: 'executed', failed: 'blocked', denied: 'blocked', unverified: 'requested' };
/**
 * A readable control-flow and evidence graph built only from recorded events.
 * It never simulates execution; nodes without a receipt are labelled inferred.
 */
export function threadGraph(thread, runs) {
  const nodes = [], edges = [];
  for (const turn of thread.turns.filter(t => t.role === 'assistant')) {
    const run = turn.runId ? runs.get(turn.runId) : undefined;
    const status = turn.status === 'cancelled' ? 'cancelled' : turn.status === 'completed' ? 'executed' : turn.status === 'running' ? 'requested' : 'blocked';
    nodes.push({ id: turn.id, kind: 'turn', label: `${turn.agent || 'agent'} reply`, state: status, status: turn.status, runId: turn.runId || null, receipt: run ? 'run-record' : 'missing',
      why: turn.handoff ? `Handoff from ${turn.handoff.fromAgent}: ${turn.handoff.reason}` : turn.mentionSelected ? 'Selected by @mention' : 'Selected in the conversation' });
    if (turn.parentTurnId) edges.push({ from: turn.parentTurnId, to: turn.id, relation: 'handoff' });
    if (!run) continue;
    const pending = new Map();
    for (const event of run.events || []) {
      if (event.type === 'tool-dispatch') {
        const node = { id: `${turn.id}:${event.callId}`, kind: 'tool', label: event.label || event.name, state: event.granted ? 'requested' : 'blocked', runId: run.id, sequence: event.sequence, at: event.at };
        pending.set(event.callId, node); nodes.push(node); edges.push({ from: turn.id, to: node.id, relation: 'dispatch' });
      } else if (event.type === 'approval' && pending.has(event.callId)) {
        pending.get(event.callId).state = event.allowed ? 'approved' : 'blocked';
        pending.get(event.callId).approval = event.allowed ? 'granted' : 'declined';
      } else if (event.type === 'tool-finish' && pending.has(event.callId)) {
        const node = pending.get(event.callId);
        node.state = graphState[event.outcome] || 'requested';
        node.outcome = event.outcome;
      }
    }
    if (run.status === 'cancelled') for (const node of pending.values()) if (node.state === 'requested' || node.state === 'approved') node.state = 'cancelled';
    for (const source of run.sources || []) {
      const id = `${turn.id}:source:${source.id}`;
      nodes.push({ id, kind: 'source', label: source.title || source.url, state: source.verification === 'unavailable' ? 'blocked' : 'verified', runId: run.id, url: source.url });
      edges.push({ from: turn.id, to: id, relation: 'evidence' });
    }
    for (const proposal of turn.proposals || []) {
      const id = `${turn.id}:proposal:${proposal.agent}`;
      if (proposal.status === 'proposed') { nodes.push({ id, kind: 'handoff', label: `Proposed: ${proposal.agent}`, state: 'inferred', why: proposal.instruction }); edges.push({ from: turn.id, to: id, relation: 'proposal' }); }
    }
  }
  return { nodes: nodes.slice(-400), edges: edges.slice(-600), note: 'Built from recorded run events. Tool completion is not independent verification of the requested outcome.' };
}

export { uuid as UUID_PATTERN };
