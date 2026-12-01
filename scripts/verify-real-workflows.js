// Real agent workflows against a local model, on a disposable project.
//
//   node scripts/verify-real-workflows.js [--app /Applications/NexusIDE.app] [--model qwen3:8b] [--receipt path]
//
// With --app, the runtime files inside that bundle are exercised (run it with the
// bundle's own node: <app>/Contents/Resources/runtime/bin/node). Inference goes
// only to Ollama on 127.0.0.1: no cloud provider, no credential, no external
// network. Model output varies, so the receipt records what happened instead of
// assuming a particular answer.
import { mkdtemp, rm, writeFile, readFile, access, mkdir } from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const argument = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const repo = fileURLToPath(new URL('../', import.meta.url));
const app = argument('--app');
const base = app ? path.join(app, 'Contents/Resources/app') : repo;
const model = argument('--model') || 'qwen3:8b';
const receiptPath = argument('--receipt') || path.join(repo, 'docs/evidence/2026-11-30/real-workflows.json');
const { startServer } = await import(pathToFileURL(path.join(base, 'src/server.js')).href);
const { defaults, installAgent } = await import(pathToFileURL(path.join(base, 'src/agents.js')).href);

const receipt = { version: 1, at: new Date().toISOString(), runtime: app ? `bundle: ${app.replace(os.homedir(), '~')}` : 'repository', node: process.version, model, provider: 'Ollama on 127.0.0.1 (OpenAI-compatible endpoint)', checks: [], notes: [], verified: false };
const check = (name, ok, detail = {}) => { receipt.checks.push({ name, ok: Boolean(ok), ...detail }); console.log(`${ok ? 'ok' : 'FAILED'} ${name}`); if (!ok) throw new Error(`${name} failed: ${JSON.stringify(detail).slice(0, 400)}`); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const tags = await (await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(5000) })).json();
if (!tags.models.some(m => m.name === model)) throw new Error(`Ollama does not have ${model} installed.`);
const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-real-workflow-')), home = await mkdtemp(path.join(os.tmpdir(), 'nexus-real-home-'));
let server;
async function start() {
  server = await startServer({ root, port: 0, preferencesHome: home, accountHome: home });
  const origin = new URL(server.url).origin, headers = { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' };
  return async (route, method = 'GET', body) => {
    const response = await fetch(origin + '/api/' + route, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${data.error || ''}`);
    return data;
  };
}
async function waitForJob(api, id, { approve = () => true, limitMs = 8 * 60_000 } = {}) {
  const decided = [];
  for (const started = Date.now(); Date.now() - started < limitMs;) {
    const state = await api('state');
    for (const approval of state.approvals.filter(a => a.job === id && !decided.some(d => d.id === a.id))) {
      const allow = approve(approval.request);
      decided.push({ id: approval.id, request: approval.request, allow });
      await api('approval', 'POST', { id: approval.id, allow });
    }
    const job = state.jobs.find(j => j.id === id);
    if (job && job.status !== 'running') return { job, decided };
    await pause(500);
  }
  throw new Error('Timed out waiting for the job.');
}

try {
  await writeFile(path.join(root, 'README.md'), '# Parser demo\n\nA tiny disposable project used to verify NexusIDE workflows.\n');
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'parse.js'), 'export function parse(text) {\n  return text.split(",").map(item => item.trim());\n}\n');
  for (const agent of defaults) await installAgent(root, agent);
  let api = await start();
  await api('config', 'PUT', { version: 1, providers: { local: { kind: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1', model, timeoutMs: 120000, label: `Ollama ${model}` } }, routes: { default: 'local' }, limits: { maxSteps: 8, maxContextChars: 60000 }, mcp: {} });
  check('model-route-saved', (await api('config')).routes.default === 'local');

  // 1. One agent, live model, read-only.
  let launch = await api('run', 'POST', { agent: 'architect', task: 'Read src/parse.js and describe in two sentences what parse() returns for an empty string.', demo: false });
  let { job } = await waitForJob(api, launch.id);
  const run = await api('runs/' + encodeURIComponent(job.result));
  check('single-agent-live-run', job.status === 'completed' && run.model === model && run.usage?.reported === true, { status: job.status, provider: run.provider, model: run.model, modelRequests: job.events.filter(e => e.type === 'model-request').length, usage: run.usage });
  receipt.notes.push(`Single agent answer (first 300 chars): ${(run.messages.filter(m => m.role === 'assistant' && m.content).at(-1)?.content || '').slice(0, 300)}`);

  // 2. A team built in the dashboard format, with a forced approval gate on the writer.
  const team = await api('teams/real-pair', 'PUT', { workflow: { steps: [
    { id: 'plan', agent: 'architect', task: 'Read src/parse.js and state, in at most three sentences, the smallest change so parse("") returns an empty array.' },
    { id: 'apply', agent: 'coder', task: 'Write a file named NOTES.md containing one sentence that summarises the upstream plan. Use the write_file tool once. Do not change other files.', dependsOn: ['plan'] },
  ] } });
  check('team-saved-with-forced-approval', team.steps[1].approval === true, { steps: team.steps });
  launch = await api('run', 'POST', { team: 'real-pair', task: 'Make parse() safe for empty input.', demo: false });
  const teamRun = await waitForJob(api, launch.id, { approve: request => request.type === 'workflow' || request.path === 'NOTES.md' || /NOTES\.md$/.test(request.path || '') });
  job = teamRun.job;
  const finishes = job.events.filter(e => e.type === 'step-finish').map(e => `${e.step}:${e.status}`);
  check('team-live-run-with-approval', job.status === 'completed' && job.team?.name === 'real-pair' && finishes.includes('plan:completed') && finishes.includes('apply:completed'), { status: job.status, error: job.error, finishes, decisions: teamRun.decided.map(d => ({ type: d.request.type, step: d.request.step, path: d.request.path, allow: d.allow })) });
  const notes = await readFile(path.join(root, 'NOTES.md'), 'utf8').catch(() => null);
  receipt.notes.push(notes ? `The coder step wrote NOTES.md after approval: ${notes.trim().slice(0, 200)}` : 'The coder step completed without writing NOTES.md (model output varies); the approval gate still ran before the step.');
  check('workflow-gate-asked-before-writer', teamRun.decided.some(d => d.request.type === 'workflow' && d.request.step === 'apply'));

  // 3. A conversation with the live model, then interface state for recovery.
  const threads = await api('threads');
  let thread = await api('threads', 'POST', { projectId: threads.projectId, agent: 'architect' });
  await api(`threads/${thread.id}/messages`, 'POST', { projectId: threads.projectId, text: 'In one sentence, what does this project contain?', agent: 'architect', demo: false, allowCommands: false, webAccess: false });
  for (let i = 0; i < 480; i++) { thread = await api(`threads/${thread.id}`); if (thread.turns.length && !thread.turns.some(t => t.status === 'running')) break; await pause(500); }
  const reply = thread.turns.at(-1);
  check('conversation-live-reply', reply.status === 'completed', { status: reply.status, turns: thread.turns.length });
  await api('ui-state', 'PATCH', { lastView: 'chat', lastThread: thread.id, drafts: { [thread.id]: 'Unsent follow-up question' }, layout: { inspectorOpen: true, inspector: 340, sections: { knowledge: true } } });
  await api('preferences', 'PUT', { appearance: { theme: 'ocean', textSize: 16, motion: 'reduce', terminal: 'theme' } });

  // 4. Interrupt a reply by stopping the runtime mid-stream, then restart.
  await api(`threads/${thread.id}/messages`, 'POST', { projectId: threads.projectId, text: 'List five possible tests for parse(), one per line, with a short reason for each.', agent: 'architect', demo: false, allowCommands: false, webAccess: false });
  for (let i = 0; i < 40; i++) { const live = await api(`threads/${thread.id}`); if (live.turns.at(-1)?.status === 'running') break; await pause(250); }
  await pause(1500);
  await server.close();
  api = await start();
  const recovered = await api(`threads/${thread.id}`);
  const interrupted = recovered.turns.at(-1);
  const earlier = recovered.turns.find(t => t.id === reply.id);
  check('session-recovery-after-interruption', earlier?.status === 'completed' && interrupted.id !== reply.id && interrupted.status !== 'running', { turns: recovered.turns.map(t => t.status), earlierReply: earlier?.status, interruptedTurn: interrupted.status, partialTextKept: Boolean(interrupted.parts?.some?.(p => p.type === 'partial') || interrupted.live?.text) });
  const ui = await api('ui-state'), prefs = await api('preferences');
  check('interface-state-restored', ui.lastThread === thread.id && ui.drafts[thread.id] === 'Unsent follow-up question' && ui.layout.inspector === 340 && ui.layout.sections.knowledge === true, { ui });
  check('appearance-restored', prefs.persisted === true && prefs.appearance.theme === 'ocean' && prefs.appearance.textSize === 16, prefs);
  await access(path.join(home, '.nexus', 'preferences', 'appearance.json'));
  receipt.verified = true;
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  await server?.close().catch(() => {});
  await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true });
  await mkdir(path.dirname(receiptPath), { recursive: true });
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ verified: receipt.verified, error: receipt.error, checks: receipt.checks.map(c => `${c.ok ? 'ok' : 'FAILED'} ${c.name}`) }, null, 2));
}
