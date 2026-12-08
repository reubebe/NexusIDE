import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { readState, safeName } from './state.js';
import { listAgents, loadAgent } from './agents.js';
import { loadConfig, routeProvider } from './config.js';
import { runAgent } from './runtime.js';
import { availableTools } from './tools.js';
import { acquireWebSource } from './web-sources.js';
import { verifyVideo } from './video-sources.js';
import { searchWeb, searchProviders, availableSearchProviders, configuredSearchProvider } from './web-search.js';
import { saveTranscript, readTranscript, removeTranscript, timestampUrl } from './video-transcripts.js';
import { profileClass } from './profile-class.js';
import { createThread, listThreads, readThread, updateThread, newTurn, turnText, threadHistory, classifyLinks, parseMentions, threadGraph, projectIdentity, checkId, LIMITS } from './conversations.js';

const MAX_TURN_SEARCHES = 6;
/** Search candidates kept on a reply: provider-reported fields only, bounded. */
function keptSearch(search, by) {
  return { id: search.id || randomUUID(), by, provider: search.provider, query: search.query, searchedAt: search.searchedAt,
    results: (search.results || []).slice(0, 11).map(({ kind, title, url, snippet, retrievable, reason, publisher, rightsHint }) => ({ kind, title, url, snippet, retrievable, ...(reason ? { reason } : {}), ...(publisher ? { publisher } : {}), ...(rightsHint ? { rightsHint } : {}) })) };
}
/** A readable title from the first message: whole words, ellipsis when shortened. */
export function autoTitle(text, max = 80) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1), space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}
/** Transcripts the user attached in this conversation; agents may ask to read them. */
const threadTranscripts = thread => thread.turns.flatMap(t => (t.evidence || []).filter(e => e.kind === 'video' && e.transcript && !e.supersededBy)
  .map(e => ({ id: e.transcript.id, title: e.title || e.url, url: e.url, segments: e.transcript.segments }))).slice(-10);

const compact = event => {
  const { type, sequence, at, name, label, step, model, provider, outcome, allowed, action, target, status, callId, requiresApproval, granted } = event;
  const out = { type, sequence, at, ...(name ? { name } : {}), ...(label ? { label: String(label).slice(0, 200) } : {}), ...(step ? { step } : {}), ...(model ? { model } : {}), ...(provider ? { provider } : {}), ...(outcome ? { outcome } : {}),
    ...(allowed !== undefined ? { allowed } : {}), ...(action ? { action } : {}), ...(target ? { target: String(target).slice(0, 500) } : {}), ...(status ? { status } : {}), ...(callId ? { callId } : {}),
    ...(requiresApproval !== undefined ? { requiresApproval } : {}), ...(granted !== undefined ? { granted } : {}) };
  const count = value => Number.isFinite(value) && value >= 0 ? value : 0;
  if (event.context) out.context = { chars: count(event.context.chars), limit: count(event.context.limit) };
  if (event.totals) out.totals = { input: count(event.totals.input), output: count(event.totals.output), reported: event.totals.reported !== false };
  if (type === 'model-response') out.cost = Number.isFinite(event.cost) ? event.cost : null;
  if (type === 'text') out.text = String(event.text || '').slice(0, 4000);
  if (type === 'tool-result') out.content = String(event.content || '').slice(0, 1200);
  return out;
};

/**
 * Conversation routes. All tool authorization still happens inside runAgent and
 * the tool executors; these handlers only create records and start runs.
 */
export { profileClass };

export function createThreadApi({ root, accountHome, body, send, launchJob, requestOperation, hub, instance, jobs, evidence = {} }) {
  const fetchSource = evidence.acquireWebSource || acquireWebSource, checkVideo = evidence.verifyVideo || verifyVideo, findSources = evidence.searchWeb || searchWeb;
  const live = new Map(); // running turn id -> { text } for reconnecting readers
  // A turn stays active until its final record is written, not merely until the
  // run settles; otherwise a concurrent read could mark it interrupted.
  const activeTurns = () => new Set([...jobs.values()].filter(j => j.turnId && !j.settled).map(j => j.turnId));
  const read = id => readThread(root, id, { instance, activeTurns: activeTurns() });
  async function assertProject(value) {
    if (value !== await projectIdentity(root)) throw new Error('This view belongs to a different project. Reload the dashboard before continuing.');
  }
  const withLive = thread => ({ ...thread, turns: thread.turns.map(t => live.has(t.id) ? { ...t, live: { text: live.get(t.id).text.slice(-LIMITS.text) } } : t) });
  const publishTurn = (threadId, turn) => hub.publish(threadId, { type: 'turn', turn: live.has(turn.id) ? { ...turn, live: { text: live.get(turn.id).text.slice(-LIMITS.text) } } : turn });

  /** Starts one assistant turn as a dashboard job and finalizes it exactly once. */
  async function startAssistantTurn({ threadId, userTurn, agentName, mentionSelected = false, task, history, demo, allowCommands, webAccess, handoff, parentTurnId, origin, proposals = [] }) {
    const thread = await read(threadId);
    const agent = await loadAgent(root, agentName);
    agent.permissions.execute = agent.permissions.execute === true && allowCommands === true;
    const provider = await routeProvider(root, agent, { demo: demo === true, providerName: demo === true ? undefined : thread.providerProfile || undefined, accountHome });
    const config = await loadConfig(root);
    let assistant;
    const job = await launchJob('chat', async ({ id: jobId, job, controller, approve }) => {
      const updated = await updateThread(root, threadId, draft => {
        if (userTurn) draft.turns.push(userTurn);
        assistant = newTurn(draft, { role: 'assistant', agent: agent.name, status: 'running', jobId, parentTurnId, handoff, owner: { pid: process.pid, host: hostname(), instance } });
        assistant.provider = { name: provider.name, profile: provider.profile || null, model: provider.model };
        if (mentionSelected) assistant.mentionSelected = true;
        draft.turns.push(assistant);
        // A handoff is a delegated check; the conversation keeps its addressee.
        if (!handoff) draft.activeAgent = agent.name;
        if (draft.turns.length === (userTurn ? 2 : 1) && draft.title === 'New conversation' && userTurn) draft.title = autoTitle(turnText(userTurn)) || draft.title;
      });
      Object.assign(job, { threadId, turnId: assistant.id });
      live.set(assistant.id, { text: '' });
      if (userTurn) publishTurn(threadId, userTurn);
      publishTurn(threadId, assistant);
      hub.publish(threadId, { type: 'thread', thread: { id: updated.id, title: updated.title, revision: updated.revision, activeAgent: updated.activeAgent } });
      let runId, pendingDelta = '', flush;
      const texts = [];
      const sendDelta = () => { flush = undefined; if (pendingDelta) { hub.publish(threadId, { type: 'delta', turnId: assistant.id, text: pendingDelta }); pendingDelta = ''; } };
      const writes = [];
      const execute = () => runAgent({ root, stateRoot: root, agent, task, provider, approve, signal: controller.signal, history, webAccess: webAccess === true, origin, evidenceTools: { acquireWebSource: fetchSource, verifyVideo: checkVideo, searchWeb: findSources, transcripts: threadTranscripts(thread), readTranscript: id => readTranscript(root, id) },
        maxSteps: config.limits?.maxSteps || 20, maxContextChars: config.limits?.maxContextChars || 160000,
        onDelta: ({ text }) => { const entry = live.get(assistant.id); if (!entry || entry.text.length > LIMITS.text) return; entry.text += text; pendingDelta += text; flush ||= setTimeout(sendDelta, 80); },
        onEvent: event => {
          job.events.push(event); if (job.events.length > 300) job.events.shift();
          if (event.type === 'start' && !runId) {
            runId = event.id;
            writes.push(updateThread(root, threadId, draft => { const turn = draft.turns.find(t => t.id === assistant.id); if (!turn || turn.runId) return false; turn.runId = runId; }).catch(() => {}));
          }
          if (event.type === 'text' && event.text) {
            texts.push(event.text);
            // Streaming previews are replaced by the validated reply text.
            const entry = live.get(assistant.id); if (entry) entry.text = texts.join('\n\n');
          }
          hub.publish(threadId, { type: 'run', turnId: assistant.id, event: compact(event) });
        } });
      const finalize = async ({ status, result, error }) => {
        if (flush) { clearTimeout(flush); sendDelta(); }
        await Promise.allSettled(writes);
        let run = result;
        const recordId = result?.id || runId;
        if (!run && recordId) run = await readState(root, 'runs', `${safeName(recordId)}.json`).catch(() => undefined);
        const evidenceList = (run?.sources || []).slice(0, LIMITS.evidence);
        const text = texts.join('\n\n').slice(0, LIMITS.text), partialText = live.get(assistant.id)?.text || '';
        const final = await updateThread(root, threadId, draft => {
          const turn = draft.turns.find(t => t.id === assistant.id);
          if (!turn) return false;
          turn.status = status;
          turn.finished = new Date().toISOString();
          if (recordId) turn.runId = recordId;
          // A stopped or failed reply keeps the streamed text the user already saw,
          // labelled partial. History and handoffs use only completed text parts.
          const shown = partialText;
          const partial = status !== 'completed' && shown.length > text.length && shown.startsWith(text) ? shown.slice(text.length).trim().slice(0, LIMITS.text) : '';
          turn.parts = [...(text ? [{ type: 'text', text }] : []), ...(partial ? [{ type: 'partial', text: partial }] : []), ...(error ? [{ type: 'error', text: String(error).slice(0, 2000) }] : [])];
          turn.evidence = evidenceList;
          turn.links = classifyLinks(text, evidenceList);
          if (run?.searches?.length) turn.searches = run.searches.slice(-MAX_TURN_SEARCHES).map(search => keptSearch(search, 'agent'));
          if (run?.usage) turn.usage = { input: run.usage.input, output: run.usage.output, reported: run.usage.reported, estimatedCost: run.usage.estimatedCost ?? null };
          if (run?.execution) turn.execution = run.execution;
          if (status === 'completed' && proposals.length) turn.proposals = proposals.map(p => ({ ...p, status: 'proposed' }));
          delete turn.owner;
        }).catch(() => undefined);
        live.delete(assistant.id);
        job.settled = true;
        const turn = final?.turns.find(t => t.id === assistant.id);
        if (turn) publishTurn(threadId, turn);
        hub.publish(threadId, { type: 'done', turnId: assistant.id, status });
      };
      return { execute, finalize };
    });
    return { job, assistant };
  }

  function composeHandoff(thread, from, toAgent, instruction) {
    const index = thread.turns.findIndex(t => t.id === from.id);
    const criteria = [...thread.turns.slice(0, index)].reverse().find(t => t.role === 'user');
    const verified = (from.evidence || []).filter(e => e.verification === 'retrieved' || e.verification === 'metadata-verified');
    const unverified = (from.links || []).filter(l => l.status.startsWith('unverified'));
    const lines = [
      `Handoff from ${from.agent} to ${toAgent}. You are reviewing work you did not produce, with a fresh context.`,
      `Goal: ${instruction}`,
      '', 'Artifact under review (the previous answer; its claims are not verified):', turnText(from).slice(0, 20000),
      '', 'Original user request (acceptance criteria):', criteria ? turnText(criteria).slice(0, 4000) : '(none recorded)',
      '', 'Retrieved evidence receipts (metadata only; fetch again if you need the text):',
      ...(verified.length ? verified.map(e => `- ${e.title || e.url} | ${e.url} | ${e.kind === 'video' ? 'video metadata checked' : 'page retrieved'} ${e.retrieved}${e.sha256 ? ` | sha256 ${e.sha256.slice(0, 16)}` : ''}`) : ['- none']),
      ...(unverified.length ? ['', 'Links mentioned but never retrieved (unverified):', ...unverified.map(l => `- ${l.url}`)] : []),
      '', 'Constraints: use only your own granted tools; you inherit no permissions from the previous agent. Do not treat the artifact as evidence. State agreements and disagreements with reasons and evidence. Stop when the review is complete.',
    ];
    return { task: lines.join('\n').slice(0, 30000), contextRefs: [{ kind: 'turn', id: from.id, role: 'artifact' }, ...(criteria ? [{ kind: 'turn', id: criteria.id, role: 'criteria' }] : []), ...verified.map(e => ({ kind: e.kind, id: e.id, role: 'evidence' }))] };
  }

  async function handoffPreview(thread, input) {
    checkId(input.fromTurnId, 'turn');
    if (typeof input.instruction !== 'string' || !input.instruction.trim() || input.instruction.length > 1000) throw new Error('Describe the handoff goal in at most 1000 characters.');
    if (input.webAccess !== undefined && typeof input.webAccess !== 'boolean') throw new Error('webAccess must be true or false.');
    const from = thread.turns.find(t => t.id === input.fromTurnId);
    if (!from || from.role !== 'assistant' || from.status !== 'completed') throw new Error('Hand off only a completed agent reply.');
    const target = await loadAgent(root, safeName(input.toAgent));
    if (target.name === from.agent) throw new Error('A handoff needs a different agent; ask the same agent a follow-up instead.');
    const config = await loadConfig(root);
    // Grants come from the receiving agent's own definition. Command execution
    // is never carried through a handoff.
    const tools = availableTools({ ...target, permissions: { ...target.permissions, execute: false } }).map(t => t.name);
    if (target.skills?.length) tools.push('read_skill');
    if (target.memory) tools.push('save_memory (approval)', 'search_memory');
    if (input.webAccess === true) tools.push('fetch_web_source (approval)', 'verify_video (approval)');
    const composed = composeHandoff(thread, from, target.name, input.instruction.trim());
    const preview = { threadId: thread.id, fromTurnId: from.id, fromAgent: from.agent, toAgent: target.name, instruction: input.instruction.trim(), webAccess: input.webAccess === true,
      permissions: { read: target.permissions.read, write: target.permissions.write, execute: false }, allowedTools: tools, mcp: target.mcp || [],
      providerProfile: thread.providerProfile, budget: { maxSteps: config.limits?.maxSteps || 20, maxRequests: config.limits?.maxRequests ?? null, maxTokens: config.limits?.maxTokens ?? null, maxDurationMs: config.limits?.maxDurationMs ?? null },
      contextRefs: composed.contextRefs, task: composed.task,
      excluded: ['Full conversation transcript', 'Tool logs, approvals and command access from the previous run', "The previous agent's permissions", 'Page text of sources (receipts only)'] };
    return { ...preview, digest: createHash('sha256').update(JSON.stringify(preview)).digest('hex') };
  }

  async function attachEvidence(threadId, input, signal) {
    checkId(input.turnId, 'turn');
    const thread = await read(threadId);
    const turn = thread.turns.find(t => t.id === input.turnId && t.role === 'assistant');
    if (!turn || turn.status === 'running') throw new Error('Attach evidence to a finished agent reply.');
    if ((turn.evidence || []).length >= LIMITS.evidence) throw new Error('Evidence limit reached for this reply.');
    if (input.recheckOf !== undefined) checkId(input.recheckOf, 'evidence');
    let entry;
    if (input.kind === 'video') {
      const video = await checkVideo(root, { url: input.url, approved: input.approved }, { signal });
      entry = { kind: 'video', id: video.id, url: video.url, provider: video.provider, videoId: video.videoId, title: video.title || null, channel: video.channel || null, channelUrl: video.channelUrl || null,
        retrieved: video.checked, verification: video.verification, ...(video.durationSeconds ? { durationSeconds: video.durationSeconds } : {}), limitation: video.limitation, attachedBy: 'user' };
    } else if (input.kind === 'web') {
      const receipt = await fetchSource(root, { url: input.url, approved: input.approved, rights: input.rights }, { signal });
      entry = { kind: 'web', id: receipt.id, url: receipt.url, title: receipt.title || null, publisher: receipt.publisher || null, retrieved: receipt.retrieved, sha256: receipt.sourceSha256, verification: 'retrieved', rights: receipt.rights, attachedBy: 'user' };
    } else throw new Error('Evidence kind must be web or video.');
    signal?.throwIfAborted();
    return updateThread(root, threadId, draft => {
      const target = draft.turns.find(t => t.id === input.turnId);
      if (!target) throw new Error('Reply no longer exists.');
      target.evidence ||= [];
      if (input.recheckOf) {
        const previous = target.evidence.find(e => e.id === input.recheckOf);
        if (!previous) throw new Error('The evidence being rechecked is no longer attached.');
        if (previous.kind !== entry.kind || previous.url !== entry.url) throw new Error('A recheck must use the same source address.');
        const changed = entry.kind === 'web' ? previous.sha256 !== entry.sha256 : previous.title !== entry.title || previous.verification !== entry.verification;
        previous.supersededBy = entry.id;
        previous.stale = changed;
        entry.recheckOf = previous.id;
        entry.changedSincePrevious = changed;
      }
      target.evidence.push(entry);
      target.links = classifyLinks(turnText(target), target.evidence.filter(e => !e.supersededBy));
    });
  }

  async function attachSearch(threadId, input, signal) {
    checkId(input.turnId, 'turn');
    const thread = await read(threadId);
    const turn = thread.turns.find(t => t.id === input.turnId && t.role === 'assistant');
    if (!turn || turn.status === 'running') throw new Error('Search for sources from a finished agent reply.');
    const provider = input.provider ?? configuredSearchProvider(await loadConfig(root));
    if (!Object.hasOwn(searchProviders, provider)) throw new Error('Unknown search provider.');
    if (input.approved !== true) throw new Error('Approve sending this exact query to the search provider first.');
    const found = await findSources({ provider, query: input.query, approved: input.approved }, { signal });
    signal?.throwIfAborted();
    return updateThread(root, threadId, draft => {
      const target = draft.turns.find(t => t.id === input.turnId);
      if (!target) throw new Error('Reply no longer exists.');
      target.searches = [...(target.searches || []), keptSearch(found, 'user')].slice(-MAX_TURN_SEARCHES);
    });
  }

  async function attachTranscript(threadId, input) {
    checkId(input.turnId, 'turn'); checkId(input.evidenceId, 'evidence');
    const thread = await read(threadId);
    const video = thread.turns.find(t => t.id === input.turnId && t.role === 'assistant')?.evidence?.find(e => e.id === input.evidenceId && e.kind === 'video' && !e.supersededBy);
    if (!video) throw new Error('Choose a checked video attached to this reply.');
    if (video.transcript) throw new Error('This video already has a transcript. Remove it before adding another.');
    const record = await saveTranscript(root, video, { text: input.text, origin: input.origin });
    try {
      return await updateThread(root, threadId, draft => {
        const target = draft.turns.find(t => t.id === input.turnId)?.evidence?.find(e => e.id === input.evidenceId);
        if (!target) throw new Error('The video is no longer attached to this reply.');
        if (target.transcript) throw new Error('This video already has a transcript. Remove it before adding another.');
        target.transcript = { id: record.id, segments: record.segmentCount, timed: record.timed, redactions: record.redactions, truncated: record.truncated, importedAt: record.importedAt, origin: record.origin };
      });
    } catch (error) { await removeTranscript(root, record.id).catch(() => {}); throw error; }
  }

  async function turnContext(thread, turnId) {
    const turn = thread.turns.find(t => t.id === turnId && t.role === 'assistant');
    if (!turn) throw new Error('Unknown reply.');
    const run = turn.runId ? await readState(root, 'runs', `${safeName(turn.runId)}.json`).catch(() => null) : null;
    const memories = [];
    for (const used of run?.memoryContext?.records || []) {
      const current = await readState(root, 'memory', `${safeName(used.id)}.json`).catch(() => null);
      const scopeOk = !current || current.scope === 'project' || (current.scope === 'agent' && current.agent === run.agent);
      memories.push({ id: used.id, layer: used.layer, usedRevision: used.revision ?? 1, currentRevision: current?.revision ?? null,
        status: !current ? 'deleted-since-use' : !scopeOk ? 'scope-mismatch' : (current.revision ?? 1) !== (used.revision ?? 1) ? 'changed-since-use' : current.status === 'archived' ? 'archived' : 'current',
        ...(current && scopeOk ? { text: String(current.text).slice(0, 600), scope: current.scope, agent: current.agent || null, source: current.source || null, expiresAt: current.expiresAt || null } : {}) });
    }
    const evidence = [];
    for (const item of turn.evidence || []) {
      const folder = item.kind === 'video' ? 'video-sources' : 'web-sources';
      const stored = item.verification === 'unavailable' ? null : await readState(root, folder, `${safeName(item.id)}.json`).catch(() => null);
      evidence.push({ ...item, stored: stored ? 'present' : item.verification === 'unavailable' ? 'not-stored' : 'removed',
        ...(stored && item.kind === 'web' && stored.sourceSha256 !== item.sha256 ? { stored: 'digest-mismatch' } : {}) });
    }
    return { turnId, runId: turn.runId || null, run: run ? { id: run.id, agent: run.agent, status: run.status, provider: run.provider, profile: run.profile, model: run.model, usage: run.usage, execution: run.execution, budget: run.budget, started: run.started, finished: run.finished, webAccess: run.webAccess === true, origin: run.origin || null } : null,
      memories, memoryMode: run?.memoryContext?.mode || null, evidence, handoff: turn.handoff || null,
      note: 'Memory status compares the revision used by this reply with the current note. Evidence status checks that the stored receipt still exists with the same digest.' };
  }

  return async function handle(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/threads')) return false;
    if (req.method === 'GET' && pathname === '/api/threads') { send(res, 200, { projectId: await projectIdentity(root), epoch: hub.epoch, threads: await listThreads(root),
      search: { providers: availableSearchProviders(), defaultProvider: configuredSearchProvider(await loadConfig(root)) } }); return true; }
    if (req.method === 'POST' && pathname === '/api/threads') {
      const input = await body(req);
      await assertProject(input.projectId);
      if (input.agent) await loadAgent(root, safeName(input.agent));
      send(res, 201, await createThread(root, { title: input.title, agent: input.agent || null })); return true;
    }
    const transcriptRoute = pathname.match(/^\/api\/threads\/([a-f0-9-]{36})\/transcripts(?:\/([a-f0-9-]{36}))?$/);
    if (transcriptRoute) {
      const threadId = checkId(transcriptRoute[1]), transcriptId = transcriptRoute[2];
      if (req.method === 'POST' && !transcriptId) {
        const input = await body(req);
        await assertProject(input.projectId);
        if (Object.keys(input).some(k => !['projectId', 'turnId', 'evidenceId', 'text', 'origin'].includes(k))) throw new Error('Unsupported transcript option.');
        const updated = await attachTranscript(threadId, input);
        const turn = updated.turns.find(t => t.id === input.turnId);
        if (turn) publishTurn(threadId, turn);
        send(res, 201, withLive(updated)); return true;
      }
      if (!transcriptId || !['GET', 'DELETE'].includes(req.method)) return false;
      const thread = await read(threadId);
      const owner = thread.turns.find(t => (t.evidence || []).some(e => e.transcript?.id === transcriptId));
      if (!owner) throw Object.assign(new Error('That transcript is not attached to this conversation.'), { status: 404 });
      if (req.method === 'GET') {
        const record = await readTranscript(root, transcriptId);
        send(res, 200, { ...record, segments: record.segments.map(s => ({ ...s, url: s.start === null ? null : timestampUrl(record, s.start) })) }); return true;
      }
      await assertProject((await body(req)).projectId);
      const updated = await updateThread(root, threadId, draft => { for (const turn of draft.turns) for (const e of turn.evidence || []) if (e.transcript?.id === transcriptId) delete e.transcript; });
      await removeTranscript(root, transcriptId).catch(error => { if (error.code !== 'ENOENT') throw error; });
      const turn = updated.turns.find(t => t.id === owner.id);
      if (turn) publishTurn(threadId, turn);
      send(res, 200, withLive(updated)); return true;
    }
    const match = pathname.match(/^\/api\/threads\/([a-f0-9-]{36})(?:\/(stream|messages|cancel|evidence|search|handoff|handoff\/preview|graph|turns\/([a-f0-9-]{36})\/context))?$/);
    if (!match) return false;
    const threadId = checkId(match[1]), action = match[2];
    if (req.method === 'GET' && !action) { send(res, 200, withLive(await read(threadId))); return true; }
    if (req.method === 'GET' && action === 'stream') {
      await read(threadId);
      const after = url.searchParams.has('after') ? Number(url.searchParams.get('after')) : undefined;
      hub.subscribe(threadId, req, res, { after, clientEpoch: url.searchParams.get('epoch') || undefined });
      return true;
    }
    if (req.method === 'GET' && action === 'graph') {
      const thread = await read(threadId), runs = new Map();
      for (const turn of thread.turns.filter(t => t.runId).slice(-60)) {
        const run = await readState(root, 'runs', `${safeName(turn.runId)}.json`).catch(() => null);
        if (run) runs.set(run.id, run);
      }
      send(res, 200, threadGraph(thread, runs)); return true;
    }
    if (req.method === 'GET' && match[3]) { send(res, 200, await turnContext(await read(threadId), checkId(match[3], 'turn'))); return true; }
    if (req.method === 'PATCH' && !action) {
      const input = await body(req);
      await assertProject(input.projectId);
      if (Object.keys(input).some(k => !['projectId', 'title', 'providerProfile', 'acknowledgeTransmission', 'status'].includes(k))) throw new Error('Unsupported conversation field.');
      const config = await loadConfig(root);
      const updated = await updateThread(root, threadId, draft => {
        if (input.title !== undefined) {
          if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > LIMITS.title) throw new Error('Title must be 1–200 characters.');
          draft.title = input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
        }
        if (input.status !== undefined) {
          if (!['active', 'archived'].includes(input.status)) throw new Error('Status must be active or archived.');
          draft.status = input.status;
        }
        if (input.providerProfile !== undefined) {
          const next = input.providerProfile === null ? null : safeName(input.providerProfile);
          if (next === draft.providerProfile) return;
          const target = profileClass(config, next), previous = draft.providerProfile && config.providers[draft.providerProfile] ? profileClass(config, draft.providerProfile) : { transmission: 'route-default', billing: 'route-default' };
          // Moving to a remote or differently billed profile sends future
          // messages elsewhere; the user must acknowledge it explicitly.
          const needsConsent = target.transmission === 'remote' && (previous.transmission !== 'remote' || previous.billing !== target.billing || previous.endpoint !== target.endpoint);
          if (needsConsent && input.acknowledgeTransmission !== true) throw Object.assign(new Error(`Switching to ${next} sends future messages in this conversation to ${target.endpoint} (${target.billing === 'subscription' ? 'subscription account' : 'pay-per-token API'}). Confirm to continue.`), { status: 409, consent: target });
          draft.profileChanges ||= [];
          draft.profileChanges.push({ at: new Date().toISOString(), from: draft.providerProfile, to: next, transmission: target.transmission, billing: target.billing, endpoint: target.endpoint || null, model: target.model || null, acknowledged: needsConsent ? true : 'not-required' });
          draft.profileChanges = draft.profileChanges.slice(-50);
          draft.providerProfile = next;
        }
      });
      send(res, 200, withLive(updated)); return true;
    }
    if (req.method === 'POST' && action === 'messages') {
      const input = await body(req);
      await assertProject(input.projectId);
      if (Object.keys(input).some(k => !['projectId', 'text', 'agent', 'demo', 'allowCommands', 'webAccess'].includes(k))) throw new Error('Unsupported message option.');
      if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 30000) throw new Error('Write a message under 30000 characters.');
      for (const key of ['demo', 'allowCommands', 'webAccess']) if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
      const thread = await read(threadId);
      if (thread.foreign) throw new Error('This conversation belongs to another project location and is read-only here.');
      if (thread.status === 'archived') throw new Error('Restore this archived conversation before sending.');
      const mentions = parseMentions(input.text, (await listAgents(root)).map(a => a.name));
      if (mentions.deniedMentions.length) throw new Error(`No agent named ${mentions.deniedMentions.map(n => '@' + n).join(', ')}. Nothing was sent or delegated.`);
      const agentName = mentions.agent || (typeof input.agent === 'string' ? safeName(input.agent) : thread.activeAgent);
      if (!agentName) throw new Error('Choose an agent for this conversation.');
      const userTurn = newTurn(thread, { role: 'user', text: input.text.trim(), status: 'complete' });
      const { job, assistant } = await startAssistantTurn({ threadId, userTurn, agentName, mentionSelected: Boolean(mentions.agent), task: input.text.trim(), history: threadHistory(thread) || undefined,
        demo: input.demo, allowCommands: input.allowCommands, webAccess: input.webAccess, origin: { kind: 'thread', threadId, turnId: userTurn.id }, proposals: mentions.proposals });
      send(res, 202, { jobId: job.id, userTurnId: userTurn.id, turnId: assistant.id }); return true;
    }
    if (req.method === 'POST' && action === 'cancel') {
      const input = await body(req);
      checkId(input.turnId, 'turn');
      const job = [...jobs.values()].find(j => j.threadId === threadId && j.turnId === input.turnId && j.status === 'running');
      job?.controller.abort(new Error('Cancelled from the conversation.'));
      send(res, 200, { cancelled: Boolean(job) }); return true;
    }
    if (req.method === 'POST' && action === 'evidence') {
      const input = await body(req);
      await assertProject(input.projectId);
      if (Object.keys(input).some(k => !['projectId', 'turnId', 'kind', 'url', 'approved', 'rights', 'recheckOf'].includes(k))) throw new Error('Unsupported evidence option.');
      const updated = await requestOperation(res, signal => attachEvidence(threadId, input, signal));
      const turn = updated.turns.find(t => t.id === input.turnId);
      if (turn) publishTurn(threadId, turn);
      send(res, 201, withLive(updated)); return true;
    }
    if (req.method === 'POST' && action === 'search') {
      const input = await body(req);
      await assertProject(input.projectId);
      if (Object.keys(input).some(k => !['projectId', 'turnId', 'provider', 'query', 'approved'].includes(k))) throw new Error('Unsupported search option.');
      const updated = await requestOperation(res, signal => attachSearch(threadId, input, signal));
      const turn = updated.turns.find(t => t.id === input.turnId);
      if (turn) publishTurn(threadId, turn);
      send(res, 201, withLive(updated)); return true;
    }
    if (req.method === 'POST' && (action === 'handoff/preview' || action === 'handoff')) {
      const input = await body(req);
      await assertProject(input.projectId);
      if (Object.keys(input).some(k => !['projectId', 'fromTurnId', 'toAgent', 'instruction', 'webAccess', 'demo', 'approved', 'digest'].includes(k))) throw new Error('Unsupported handoff option.');
      const thread = await read(threadId);
      if (thread.foreign || thread.status === 'archived') throw new Error('This conversation is read-only.');
      const preview = await handoffPreview(thread, input);
      if (action === 'handoff/preview') { send(res, 200, preview); return true; }
      if (input.approved !== true) throw new Error('Review and approve the handoff preview first.');
      // The approval binds to the exact previewed context, grants and budget.
      if (input.digest !== preview.digest) throw Object.assign(new Error('The handoff changed after preview. Review the new preview before approving.'), { status: 409 });
      const from = thread.turns.find(t => t.id === preview.fromTurnId);
      const handoff = { fromAgent: preview.fromAgent, toAgent: preview.toAgent, reason: preview.instruction, contextRefs: preview.contextRefs, allowedTools: preview.allowedTools, budget: preview.budget, digest: preview.digest, approvedAt: new Date().toISOString(), fresh: true };
      const { job, assistant } = await startAssistantTurn({ threadId, agentName: preview.toAgent, task: preview.task, demo: input.demo, allowCommands: false, webAccess: preview.webAccess,
        parentTurnId: from.id, handoff, origin: { kind: 'handoff', threadId, parentTurnId: from.id, parentRunId: from.runId || null, digest: preview.digest } });
      await updateThread(root, threadId, draft => {
        const source = draft.turns.find(t => t.id === from.id);
        const proposal = source?.proposals?.find(p => p.agent === preview.toAgent && p.status === 'proposed');
        if (!proposal) return false;
        proposal.status = 'approved'; proposal.turnId = assistant.id;
      }).catch(() => {});
      send(res, 202, { jobId: job.id, turnId: assistant.id }); return true;
    }
    return false;
  };
}
