// Capture the real dashboard against a disposable, entirely synthetic project.
// No existing Nexus/Chrome process, project state, provider, or terminal is used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaults, installAgent } from '../src/agents.js';
import { saveConfig } from '../src/config.js';
import { remember } from '../src/memory.js';
import { startServer } from '../src/server.js';
import { createBoardTask, updateBoardTask } from '../src/task-board.js';
import { planTask } from '../src/planner.js';
import { createHash } from 'node:crypto';
import { runBoxliteCommand } from '../src/sandbox-changes.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const images = path.join(repository, 'docs', 'assets', 'guide');
const chromePath = process.env.NEXUS_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const task = 'Review the project structure and propose a small, testable improvement.';
const chatMessage = '@architect How should we add a reversible SQLite migration? Then ask @reviewer to check the plan.';
const receipt = { verified: false, syntheticWorkspace: true, realModelRequests: 0, screenshots: [], checks: [] };
let temporary, server, chrome, connection;

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function devtoolsTargets(port) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (chrome.exitCode !== null) throw new Error('Isolated Chrome exited before DevTools became ready.');
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return await response.json();
    } catch {}
    await pause(100);
  }
  throw new Error('Isolated Chrome DevTools did not become ready.');
}

async function connect(endpoint) {
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DevTools connection timed out.')), 10000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('DevTools connection failed.')); }, { once: true });
  });
  let id = 0;
  const pending = new Map(), listeners = new Set();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!message.id) { for (const listener of listeners) listener(message); return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('DevTools connection closed.')); }
    pending.clear();
  });
  return {
    close: () => socket.close(),
    onEvent: listener => listeners.add(listener),
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`DevTools timed out: ${method}`)); }, 15000);
      pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    }),
  };
}

async function evaluate(expression) {
  const response = await connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result.value;
}

async function until(expression, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(expression)) return;
    await pause(80);
  }
  throw new Error(`Dashboard did not become ready: ${description}`);
}

async function selectTab(tab) {
  await evaluate(`document.querySelector('[data-tab="${tab}"]').click(); window.scrollTo(0, 0)`);
  await until(`!document.getElementById(${JSON.stringify(tab)}).hidden`, `${tab} tab`);
  // Wait for layout, image decoding, and the app's asynchronous tab reads.
  await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
}

async function viewport(width, height) {
  await connection.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.scrollTo(0, 0)');
}

async function screenshot(name) {
  const shot = await connection.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(images, name), Buffer.from(shot.data, 'base64'));
  receipt.screenshots.push(`docs/assets/guide/${name}`);
}

try {
  await access(chromePath);
  temporary = await mkdtemp(path.join(os.tmpdir(), 'nexus-guide-'));
  const root = path.join(temporary, 'example-project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# Example project\n\nA synthetic project used only for NexusIDE guide screenshots.\n');
  await saveConfig(root, { version: 1, providers: { 'guide-demo': { kind: 'demo', model: 'offline-demo' } }, routes: { default: 'guide-demo' }, mcp: {} });
  for (const agent of defaults) await installAgent(root, { ...agent, memory: true });
  await remember(root, { text: 'Use SQLite for local-first project storage. Keep migrations reversible and test them against a temporary database.', layer: 'L1', category: 'decision' });
  await remember(root, { text: 'The project is a local agent workspace. Keep the runtime independent of the desktop and editor interfaces.', layer: 'L2', category: 'summary' });
  await remember(root, { text: 'Explain the outcome first, then give concise test results and any remaining limitations.', layer: 'L3', category: 'preference', scope: 'agent', agent: 'coder' });
  // Synthetic cards for the Task board and Review captures.
  const person = { kind: 'human', id: 'local-user' }, coder = { kind: 'agent', id: 'coder' };
  const schemaCard = await createBoardTask(root, { title: 'Design the storage schema', description: 'Tables for projects, runs and notes.', agentEligible: true, priority: 'high', checklist: ['Migrations are reversible', 'Tested against a temporary database'] }, person);
  await createBoardTask(root, { title: 'Add the export command', description: 'Export runs as CSV.', agentEligible: true, dependsOn: [schemaCard.id] }, person);
  const signCard = await createBoardTask(root, { title: 'Sign the macOS build', description: '', agentEligible: true, priority: 'low' }, person);
  const signClaim = await updateBoardTask(root, signCard.id, { revision: 1, claim: true }, coder);
  await updateBoardTask(root, signCard.id, { revision: signClaim.revision, status: 'blocked', blocker: 'Needs a Developer ID certificate' }, coder);
  const guideCard = await createBoardTask(root, { title: 'Update the setup guide', description: 'Cover the new Review view.', agentEligible: true, checklist: ['Mentions Review', 'Screenshots updated'] }, person);
  const guideClaim = await updateBoardTask(root, guideCard.id, { revision: 1, claim: true }, coder);
  await updateBoardTask(root, guideCard.id, { revision: guideClaim.revision, comment: 'Draft is ready for review.', status: 'review' }, coder);
  server = await startServer({ root, port: 0 });
  const origin = new URL(server.url).origin;
  const port = await freePort();
  chrome = spawn(chromePath, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(temporary, 'chrome-profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-gpu', '--disable-features=MediaRouter', 'about:blank',
  ], { stdio: 'ignore' });
  let launchError;
  chrome.once('error', error => { launchError = error; });
  const targets = await devtoolsTargets(port);
  if (launchError) throw launchError;
  const page = targets.find(target => target.type === 'page' && target.url === 'about:blank');
  if (!page) throw new Error('Isolated Chrome did not expose its blank page.');
  connection = await connect(page.webSocketDebuggerUrl);
  const blocked = [], pageErrors = [];
  connection.onEvent(event => {
    if (event.method === 'Runtime.exceptionThrown') pageErrors.push(event.params.exceptionDetails.text);
    if (event.method !== 'Fetch.requestPaused') return;
    const { request, requestId } = event.params;
    // The guide has only a scripted offline profile, never a real model.
    // Also prevent accidental external assets from entering the browser capture.
    if (new URL(request.url).origin !== origin) {
      blocked.push(request.url);
      connection.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    } else connection.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  await connection.send('Runtime.enable');
  await connection.send('Page.enable');
  await connection.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await viewport(1280, 960);
  await connection.send('Page.navigate', { url: server.url });
  await until('document.querySelectorAll("#agent-select option").length === 3', 'synthetic agents');
  await until('Boolean(document.querySelector("[data-tab=about]"))', 'About navigation');
  await mkdir(images, { recursive: true });
  // A new project opens on Home; the Chat capture opens Conversations first:
  // an offline-demo reply, its handoff proposal and the run graph drawn from
  // recorded events. No model or network request.
  await selectTab('chat');
  await until('!document.getElementById("chat").hidden && !document.getElementById("chat-send").disabled', 'chat composer');
  await evaluate(`document.getElementById('chat-demo').checked = true; { const input = document.getElementById('chat-input'); input.value = ${JSON.stringify(chatMessage)}; input.dispatchEvent(new Event('input')); } document.getElementById('chat-send').click()`);
  await until(`[...document.querySelectorAll('#chat-log .chat-turn.assistant .chat-badge')].some(badge => badge.textContent === 'Completed')`, 'offline chat reply');
  await until(`[...document.querySelectorAll('#chat-evidence-body button')].some(button => button.textContent === 'Run graph')`, 'reply inspection controls');
  await evaluate(`[...document.querySelectorAll('#chat-evidence-body button')].find(button => button.textContent === 'Run graph').click()`);
  await until(`Boolean(document.querySelector('#chat-evidence-body svg.run-graph-svg'))`, 'run graph diagram');
  await viewport(1280, 1240);
  await evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)');
  await screenshot('chat.png');

  await viewport(1280, 1000);
  await selectTab('workspace');
  await evaluate(`document.getElementById('task').value = ${JSON.stringify(task)}; document.getElementById('task').dispatchEvent(new Event('input', { bubbles: true }))`);
  // Callout points for the annotated Tasks image, measured from this layout.
  const workspacePoints = JSON.parse(await evaluate("JSON.stringify([[\"#agent-select\",1],[\"#task\",2],[\".task-controls .checks\",3],[\"#run-form [type=submit]\",4],[\"#run-form > button.subtle\",5],[\".activity-section h2\",6]].map(([selector, n]) => { const e = typeof selector === 'string' ? document.querySelector(selector) : null; if (!e) return null; const r = e.getBoundingClientRect(); return [Math.max(14, Math.round(r.left - 18)), Math.round(r.top + Math.min(r.height, 44) / 2), n]; }))"));
  assert.ok(workspacePoints.every(Boolean), 'all Tasks callout targets are on screen');
  await writeFile(path.join(images, 'workspace.points.json'), JSON.stringify(workspacePoints) + '\n');
  await screenshot('workspace.png');

  await viewport(1280, 1080);
  await selectTab('agents');
  await evaluate('[...document.querySelectorAll("#agent-cards button")].find(button => button.querySelector("h3").textContent === "coder").click()');
  await until('!document.getElementById("memory-loadout").disabled && document.getElementById("agent-editor").value.includes("coder")', 'coder memory selection');
  await screenshot('agent-memory.png');

  await selectTab('memory');
  await until('document.querySelectorAll("#memories .memory-record").length === 2', 'project memories');
  await evaluate('document.getElementById("memory-query").value = "SQLite local storage"; document.getElementById("memory-search-agent").value = "coder"; document.getElementById("memory-search-form").requestSubmit()');
  await until('document.querySelectorAll("#memory-results .memory-record").length > 0', 'local keyword recall');
  await screenshot('memory.png');

  await selectTab('about');
  await until('[...document.querySelectorAll("#about img")].every(image => image.complete && image.naturalWidth > 0)', 'About illustrations');
  await screenshot('about.png');

  for (const size of [{ width: 1280, height: 960 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await viewport(size.width, size.height);
    for (const tab of ['chat', 'workspace', 'agents', 'history', 'memory', 'settings', 'terminal', 'files', 'about']) {
      await selectTab(tab);
      if (tab === 'files') await until('document.querySelector("#file-list").textContent.includes("README.md")', 'synthetic file list');
      const metrics = await evaluate(`({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, visible: !document.getElementById(${JSON.stringify(tab)}).hidden, brokenImages: [...document.querySelectorAll('img')].filter(image => image.getClientRects().length && (!image.complete || !image.naturalWidth)).map(image => image.getAttribute('src')), notice: document.getElementById('notice').textContent })`);
      assert.equal(metrics.width, size.width);
      assert.ok(metrics.visible, `${tab} is hidden`);
      assert.ok(metrics.scrollWidth <= size.width, `${tab} at ${size.width}px overflows horizontally (${metrics.scrollWidth}px)`);
      assert.deepEqual(metrics.brokenImages, [], `${tab} has broken images`);
      assert.equal(metrics.notice, '', `${tab} displays an error`);
      receipt.checks.push({ tab, width: size.width, horizontalOverflow: false, brokenImages: false });
    }
  }
  await selectTab('workspace');
  await screenshot('mobile.png');

  // Exercise the normal visible plan controls after the clean guide captures.
  // Run counts are relative: the Chat capture above already recorded one run.
  await viewport(1280, 960);
  const state = async () => {
    const response = await fetch(`${origin}/api/state`, { headers: { authorization: `Bearer ${server.token}` } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const chatRuns = (await state()).runs.map(run => run.id);
  const newRuns = snapshot => snapshot.runs.filter(run => !chatRuns.includes(run.id));
  await evaluate('[...document.querySelectorAll("#run-form button")].find(button => button.textContent.includes("Plan this task first")).click()');
  await until('document.getElementById("activity").textContent.includes("Plan saved.") && [...document.getElementById("agent-select").options].some(option => option.value.startsWith("team:plan-"))', 'offline plan proposal');
  const planned = await state();
  assert.equal(newRuns(planned).length, 0, 'Planning must not start agent runs');
  assert.equal(planned.workflows.length, 0, 'Planning must not execute the workflow');
  const proposal = planned.jobs.find(job => job.plan);
  assert.equal(proposal?.status, 'planned');
  assert.deepEqual(proposal.plan.steps.map(step => step.agent), ['architect', 'coder', 'reviewer']);
  assert.equal(proposal.plan.steps.find(step => step.agent === 'coder').approval, true);
  await evaluate('document.getElementById("agent-select").value = [...document.getElementById("agent-select").options].find(option => option.value.startsWith("team:plan-")).value; document.getElementById("run-form").requestSubmit()');
  await until('document.querySelector("#approvals .approval")?.textContent.includes("step-2")', 'implementation-step approval');
  const waiting = await state();
  assert.equal(newRuns(waiting).length, 1, 'Only the read-only architect should run before approval');
  assert.equal(newRuns(waiting)[0].agent, 'architect');
  assert.equal(waiting.approvals.length, 1);
  assert.equal(waiting.approvals[0].request.type, 'workflow');
  await evaluate('[...document.querySelectorAll("#approvals button")].find(button => button.textContent === "Approve").click()');
  await until('document.getElementById("activity").textContent.startsWith("Task status: completed") && !document.querySelector("#approvals .approval")', 'offline plan execution');
  const completed = await state();
  assert.equal(newRuns(completed).length, 3);
  assert.ok(newRuns(completed).every(run => run.status === 'completed'));
  assert.equal(completed.workflows.length, 1);
  assert.equal(completed.workflows[0].status, 'completed');
  receipt.checks.push({ flow: 'offline-task-planning', proposalDoesNotExecute: true, implementationRequiresApproval: true, completedAgentRuns: 3 });

  // Task board and Review, after the planning flow so its plan selection is unambiguous.
  await planTask({ root, task: 'Prepare the 1.0 release', demo: true });
  await viewport(1280, 900);
  await selectTab('board');
  await until('document.querySelectorAll(".board-card").length >= 4', 'task board cards');
  await evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)');
  await screenshot('task-board.png');
  await viewport(1280, 1040);
  await selectTab('review');
  await until('[...document.querySelectorAll("#review-list .review-item")].length >= 2', 'review inbox');
  await evaluate(`[...document.querySelectorAll('#review-list .review-item')].find(b => b.textContent.includes('1.0 release')).click()`);
  await until(`document.querySelector('#review-detail h2')?.textContent === 'Plan: Prepare the 1.0 release'`, 'plan review');
  await evaluate(`{ document.querySelectorAll('#review-detail .review-steps button')[1].click(); document.querySelector('#review-detail textarea').value = 'Ask the tester to check the export command too.'; document.querySelector('#review-detail .review-note-form').requestSubmit(); }`);
  await until(`[...document.querySelectorAll('#review-detail button')].some(b => b.textContent === 'Revise with my notes (1)')`, 'plan note');
  await evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)');
  await screenshot('review.png');
  receipt.checks.push({ flow: 'board-and-review-captures', cards: 4, planNote: true });
  // A BoxLite change set, made by a stand-in for the worker: no VM is started.
  const digestOf = text => createHash('sha256').update(text).digest('hex');
  await runBoxliteCommand({ root, command: 'python3', args: ['tools/format_readme.py'], agent: 'coder', image: 'python:3.12-slim@sha256:' + '0'.repeat(64), runWorker: async request => {
    await mkdir(request.exportTo, { recursive: true });
    await writeFile(path.join(request.exportTo, 'README.md'), '# Example project\n\nA synthetic project used only for NexusIDE guide screenshots.\n\n## Testing\n\nRun the tests before every commit.\n');
    return { ok: true, exitCode: 0, output: 'Formatted README.md\n', truncated: false, cancelled: false, receipt: {}, rejected: [{ path: '.env', reason: 'protected path' }],
      changes: [{ path: 'README.md', kind: 'modified', size: 120, sha256: digestOf('# Example project\n\nA synthetic project used only for NexusIDE guide screenshots.\n\n## Testing\n\nRun the tests before every commit.\n'), baseSha256: digestOf('# Example project\n\nA synthetic project used only for NexusIDE guide screenshots.\n') }] };
  } });
  await evaluate(`document.querySelector('[data-tab="home"]').click()`);
  await selectTab('review');
  await until(`[...document.querySelectorAll('#review-list .review-item .review-item-title')].some(t => t.textContent === 'python3 tools/format_readme.py')`, 'sandbox change set');
  await evaluate(`[...document.querySelectorAll('#review-list .review-item')].find(b => b.querySelector('.review-item-title').textContent === 'python3 tools/format_readme.py').click()`);
  await until(`!!document.querySelector('#review-detail .sandbox-file .review-diff')`, 'sandbox diff');
  await evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)');
  await screenshot('sandbox-review.png');
  receipt.checks.push({ flow: 'sandbox-review-capture' });

  for (const size of [{ width: 1280, height: 960 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await viewport(size.width, size.height);
    await connection.send('Page.navigate', { url: `${origin}/guide` });
    await until('Boolean(document.querySelector(".guide-page"))', 'visual guide');
    const count = await evaluate('document.images.length');
    assert.ok(count >= 5, 'Visual guide should contain its diagrams and screenshots');
    // Scrolling genuinely loads lazy images without replacing or mocking the DOM.
    for (let index = 0; index < count; index++) {
      await evaluate(`document.images[${index}].scrollIntoView({ block: 'center' })`);
      await until(`document.images[${index}].complete && document.images[${index}].naturalWidth > 0`, `guide image ${index + 1}`);
    }
    await evaluate('window.scrollTo(0, 0)');
    const metrics = await evaluate('({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, brokenImages: [...document.images].filter(image => !image.complete || !image.naturalWidth).map(image => image.getAttribute("src")) })');
    assert.equal(metrics.width, size.width);
    assert.ok(metrics.scrollWidth <= size.width, `Guide at ${size.width}px overflows horizontally (${metrics.scrollWidth}px)`);
    assert.deepEqual(metrics.brokenImages, [], 'Guide has broken illustrations');
    receipt.checks.push({ page: 'guide', width: size.width, horizontalOverflow: false, decodedImages: count });
  }
  assert.deepEqual(blocked, [], 'Dashboard attempted to fetch an external asset');
  assert.deepEqual(pageErrors, [], 'Dashboard threw a browser exception');
  receipt.verified = true;
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  connection?.close();
  if (chrome && chrome.exitCode === null && chrome.pid) {
    const exited = once(chrome, 'exit').catch(() => {});
    chrome.kill('SIGTERM');
    await Promise.race([exited, pause(3000)]);
    if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
  }
  await server?.close();
  if (temporary) await rm(temporary, { recursive: true, force: true });
}
console.log(JSON.stringify(receipt, null, 2));
