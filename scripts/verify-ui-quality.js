// Curated Hallmark-inspired checks, against a disposable Nexus workspace.
// This is a repeatable engineering audit, not a substitute for VoiceOver/manual review.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { installAgent, defaults } from '../src/agents.js';
import { createVisualArtifact } from '../src/artifacts.js';
import { checkAccessibility } from './accessibility-checks.js';
import { createBoardTask, updateBoardTask } from '../src/task-board.js';
import { planTask } from '../src/planner.js';
import { createHash } from 'node:crypto';
import { runBoxliteCommand } from '../src/sandbox-changes.js';
import { THEMES } from '../ui/themes.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(repository, '.nexus/verification/ui-quality');
const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nexus-ui-quality-')));
const root = path.join(base, 'project'), profile = path.join(base, 'browser');
const chromePath = process.env.NEXUS_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const receipt = { version: 1, at: new Date().toISOString(), verified: false, syntheticWorkspace: true, widths: [360, 390, 768, 1024, 1280], themes: THEMES.map(theme => theme.id), checks: [], failures: [], browserErrors: [], screenshots: [], limitations: ['Rendered checks cover the synthetic empty/default states and a synthetic chart.', 'Accessible names use labels/ARIA/text; this is not a full accessibility-tree or VoiceOver audit.', 'Contrast samples cover visible text controls on solid computed backgrounds; images and gradients need manual review.', 'Screenshots do not establish model accuracy or external service behavior.'] };
let server, chrome, socket, sequence = 0;
const pending = new Map();
async function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser command timed out: ${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
  return value.result.value;
}
async function until(expression) {
  const end = Date.now() + 12000;
  while (Date.now() < end) { if (await evaluate(expression)) return; await pause(100); }
  const context = await evaluate(`({notice:document.getElementById('notice')?.textContent,status:document.getElementById('task-status')?.textContent,focus:document.activeElement?.id})`);
  throw new Error(`Dashboard did not reach: ${expression}. ${JSON.stringify(context)}`);
}

// Runs within the controlled synthetic browser page; never opens private user tabs.
const inspect = `(() => {
  const visible = e => !!(e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const name = e => e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim() || [...(e.labels || [])].map(l => l.textContent).join(' ').trim() || ((e.matches('button,a') || ['submit','button','reset'].includes(e.type)) ? e.textContent.trim() || e.value : '') || e.getAttribute('title') || '';
  const controls = [...document.querySelectorAll('button,input:not([type=hidden]),textarea,select,a[href]')].filter(visible);
  const unnamed = controls.filter(e => !name(e)).map(e => e.id || e.outerHTML.slice(0,160));
  const rgba = text => { const m = text.match(/^rgba?\\(([^)]+)\\)$/); return m ? m[1].split(/[, ]+/).filter(Boolean).map(Number) : null; };
  const composite = (top, bottom) => { const a = top[3] ?? 1; return [0,1,2].map(i => top[i] * a + bottom[i] * (1-a)).concat(1); };
  const background = e => { const chain=[]; for(let n=e;n;n=n.parentElement) chain.unshift(n); let color=[255,255,255,1]; for(const n of chain) { const s=getComputedStyle(n); if(s.backgroundImage !== 'none') return null; const c=rgba(s.backgroundColor); if(c) color=composite(c,color); } return color; };
  const luminance = c => c.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
  const contrast=[];
  for(const e of [...document.querySelectorAll('h1,h2,label,.primary,.secondary,p,small')].filter(visible).filter(e=>!e.disabled && e.textContent.trim()).slice(0,140)) {
    const style=getComputedStyle(e), bg=background(e), fg=rgba(style.color); if(!bg || !fg || +style.opacity<1) continue;
    const a=luminance(composite(fg,bg)), b=luminance(bg), ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05), large=parseFloat(style.fontSize)>=24 || (parseFloat(style.fontSize)>=18.66 && +style.fontWeight>=700), required=large?3:4.5;
    contrast.push({element:e.id || e.tagName.toLowerCase()+'.'+e.className,ratio:+ratio.toFixed(2),required,foreground:style.color,background:bg,text:e.textContent.trim().slice(0,90)});
  }
  const moving=[...document.querySelectorAll('*')].filter(visible).filter(e=>{const s=getComputedStyle(e);return [...s.animationDuration.split(','),...s.transitionDuration.split(',')].some(v=>parseFloat(v)>.001)}).map(e=>e.id||e.tagName);
  return {bodyColor:getComputedStyle(document.body).color,width:innerWidth,scrollWidth:document.documentElement.scrollWidth,mainOverflow:(m => m ? m.scrollWidth - m.clientWidth : 0)(document.getElementById('main-content')),unnamed,contrastFailures:contrast.filter(c=>c.ratio+.01<c.required),contrastSamples:contrast.length,controls:controls.length,controlIds:controls.map(e=>e.id).filter(Boolean),moving,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches};
})()`;

try {
  await mkdir(root); await mkdir(output, { recursive: true });
  await writeFile(path.join(root, 'example.txt'), 'Synthetic UI audit file.\n');
  for (const agent of defaults) await installAgent(root, agent);
  await createVisualArtifact(root, { version: 1, kind: 'bar', title: 'Synthetic UI check', xLabel: 'Group', yLabel: 'Count', xUnit: 'category', yUnit: 'items', sources: [{ label: 'Synthetic test fixture' }], data: [{ label: 'A', y: 2 }, { label: 'B', y: 4 }] });
  // Synthetic board and plan, so the board and Review views are measured with content.
  const person = { kind: 'human', id: 'local-user' }, coder = { kind: 'agent', id: 'coder' };
  const schema = await createBoardTask(root, { title: 'Design the order schema', description: 'Synthetic card for the UI audit.', agentEligible: true, priority: 'high', checklist: ['Tables reviewed', 'Totals use integer cents'] }, person);
  await createBoardTask(root, { title: 'Build the payments API', description: 'Waits on the schema card.', agentEligible: true, dependsOn: [schema.id] }, person);
  const blockedCard = await createBoardTask(root, { title: 'Wire receipts', description: '', agentEligible: true, priority: 'low' }, person);
  const claimedCard = await updateBoardTask(root, blockedCard.id, { revision: 1, claim: true }, coder);
  await updateBoardTask(root, blockedCard.id, { revision: claimedCard.revision, status: 'blocked', blocker: 'Needs a sandbox payment key' }, coder);
  const notesCard = await createBoardTask(root, { title: 'Write the release notes', description: 'Mention the new board.', agentEligible: true, checklist: ['Mentions the board'] }, person);
  const notesClaimed = await updateBoardTask(root, notesCard.id, { revision: 1, claim: true }, coder);
  await updateBoardTask(root, notesCard.id, { revision: notesClaimed.revision, status: 'review' }, coder);
  await planTask({ root, task: 'Plan the synthetic release', demo: true });
  // A BoxLite change set, made by a stand-in for the worker: no VM is started.
  const digestOf = text => createHash('sha256').update(text).digest('hex');
  await runBoxliteCommand({ root, command: 'python3', args: ['format.py'], agent: 'coder', image: 'python:3.12-slim@sha256:' + '0'.repeat(64), runWorker: async request => {
    await mkdir(request.exportTo, { recursive: true });
    await writeFile(path.join(request.exportTo, 'example.txt'), 'Synthetic UI audit file, formatted.\n');
    await writeFile(path.join(request.exportTo, 'notes.md'), '# Notes\n\nWritten in the sandbox.\n');
    return { ok: true, exitCode: 0, output: 'formatted 1 file\n', truncated: false, cancelled: false, receipt: {}, rejected: [{ path: '.env', reason: 'protected path' }],
      changes: [{ path: 'example.txt', kind: 'modified', size: 36, sha256: digestOf('Synthetic UI audit file, formatted.\n'), baseSha256: digestOf('Synthetic UI audit file.\n') }, { path: 'notes.md', kind: 'added', size: 32, sha256: digestOf('# Notes\n\nWritten in the sandbox.\n'), baseSha256: null }] };
  } });
  server = await startServer({ root, port: 0 });
  chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  let startError; chrome.once('error', error => { startError = error; });
  let port;
  const started = Date.now();
  while (!port && Date.now() - started < 10000) { if (startError) throw startError; try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch { await pause(100); } }
  if (!port) throw new Error('Chrome did not start within ten seconds.');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') receipt.browserErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') receipt.browserErrors.push(message.params.args.map(a => a.value ?? a.description).join(' '));
    if (message.method === 'Fetch.requestPaused') {
      const allowed = new URL(message.params.request.url).origin === new URL(server.url).origin;
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: message.params.requestId, ...(!allowed ? { errorReason: 'BlockedByClient' } : {}) }).catch(() => {});
    }
    const waiter = pending.get(message.id); if (!waiter) return;
    clearTimeout(waiter.timer); pending.delete(message.id);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Page.navigate', { url: server.url });
  await until('Boolean(document.querySelector("#stats .stat"))');
  const tabs = await evaluate('[...document.querySelectorAll("[data-tab]")].map(e=>e.dataset.tab)');
  if (!process.argv.includes('--accessibility-only')) {
  for (const theme of receipt.themes) {
    await evaluate(`document.getElementById('theme-choice').value = '${theme}'; document.getElementById('theme-choice').dispatchEvent(new Event('change'))`);
    await until(`document.documentElement.dataset.theme === '${theme}'`);
  for (const width of receipt.widths) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    for (const tab of tabs) {
      await evaluate(`document.querySelector('[data-tab="${tab}"]').click()`);
      await until(`!document.getElementById(${JSON.stringify(tab)}).hidden`); await pause(75);
      // The New agent form starts hidden; open it so its fields are measured too.
      if (tab === 'agents') await evaluate(`{ const form = document.getElementById('agent-builder'); if (form.hidden) document.getElementById('new-agent').click(); }`);
      if (tab === 'settings') await evaluate(`{ const form = document.getElementById('mcp-form'); if (form.hidden) document.getElementById('mcp-add').click(); }`);
      if (tab === 'board') { await until(`document.querySelectorAll('.board-card').length > 0`); await evaluate(`{ if (document.getElementById('board-create').hidden) document.getElementById('board-new').click(); if (document.getElementById('board-intake').hidden) document.getElementById('board-import').click(); }`); }
      if (tab === 'review') { await until(`!!document.querySelector('#review-list .review-item')`); await evaluate(`document.querySelector('#review-list .review-item').click()`); await until(`!!document.querySelector('#review-detail h2')`); }
      // Sample after two rendered frames so asynchronously rendered views are settled.
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      let metrics = await evaluate(inspect);
      if (metrics.contrastFailures.length) {
        // A failing computed-style read can precede the theme's style update
        // (the failure screenshot showed correct paint). Measure again once;
        // only a repeated failure counts, and both readings stay in the receipt.
        await pause(250);
        const again = await evaluate(inspect);
        receipt.transientContrast ||= [];
        if (!again.contrastFailures.length) receipt.transientContrast.push({ theme, width, tab, first: metrics.contrastFailures, resample: 'passed', bodyColor: again.bodyColor });
        metrics = again;
      }
      const issues = [];
      if (metrics.scrollWidth > width) issues.push(`horizontal overflow ${metrics.scrollWidth}px`);
      if (metrics.mainOverflow > 1) issues.push(`horizontal overflow of ${metrics.mainOverflow}px inside the main view`);
      if (metrics.unnamed.length) issues.push(`${metrics.unnamed.length} unnamed visible controls`);
      if (!metrics.reducedMotion || metrics.moving.length) issues.push('reduced motion not respected');
      if (metrics.contrastFailures.length) issues.push(`${metrics.contrastFailures.length} sampled contrast failures`);
      const check = { theme, width, tab, ...metrics, issues }; receipt.checks.push(check);
      if (issues.length) {
        receipt.failures.push({ theme, width, tab, issues });
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const filename = `failure-${theme}-${tab}-${width}.png`; await writeFile(path.join(output, filename), Buffer.from(shot.data, 'base64')); receipt.screenshots.push(filename);
      }
    }
    // The task sheet is a dialog; measure it on top of the board.
    await evaluate(`document.querySelector('[data-tab="board"]').click()`);
    await until(`!!document.querySelector('.board-card-open')`);
    await evaluate(`document.querySelector('.board-card-open').click()`);
    await until(`document.getElementById('board-task').open && !!document.querySelector('#board-task .board-moves')`);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const sheetMetrics = await evaluate(inspect), sheetIssues = [];
    if (sheetMetrics.scrollWidth > width) sheetIssues.push(`horizontal overflow ${sheetMetrics.scrollWidth}px`);
    if (sheetMetrics.unnamed.length) sheetIssues.push(`${sheetMetrics.unnamed.length} unnamed visible controls`);
    if (sheetMetrics.contrastFailures.length) sheetIssues.push(`${sheetMetrics.contrastFailures.length} sampled contrast failures`);
    receipt.checks.push({ theme, width, tab: 'board-task-sheet', ...sheetMetrics, issues: sheetIssues });
    if (sheetIssues.length) {
      receipt.failures.push({ theme, width, tab: 'board-task-sheet', issues: sheetIssues });
      const sheetShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const sheetFile = `failure-${theme}-board-task-sheet-${width}.png`; await writeFile(path.join(output, sheetFile), Buffer.from(sheetShot.data, 'base64')); receipt.screenshots.push(sheetFile);
    }
    await evaluate(`document.getElementById('board-task').close()`);
    // A BoxLite change set in Review, with its diffs.
    await evaluate(`document.querySelector('[data-tab="review"]').click()`);
    await until(`[...document.querySelectorAll('#review-list .review-item .review-item-title')].some(t => t.textContent === 'python3 format.py')`);
    await evaluate(`[...document.querySelectorAll('#review-list .review-item')].find(b => b.querySelector('.review-item-title').textContent === 'python3 format.py').click()`);
    await until(`!!document.querySelector('#review-detail .sandbox-file .review-diff')`);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const sandboxMetrics = await evaluate(inspect), sandboxIssues = [];
    if (sandboxMetrics.scrollWidth > width) sandboxIssues.push(`horizontal overflow ${sandboxMetrics.scrollWidth}px`);
    if (sandboxMetrics.mainOverflow > 1) sandboxIssues.push(`horizontal overflow of ${sandboxMetrics.mainOverflow}px inside the main view`);
    if (sandboxMetrics.unnamed.length) sandboxIssues.push(`${sandboxMetrics.unnamed.length} unnamed visible controls`);
    if (sandboxMetrics.contrastFailures.length) sandboxIssues.push(`${sandboxMetrics.contrastFailures.length} sampled contrast failures`);
    receipt.checks.push({ theme, width, tab: 'review-sandbox', ...sandboxMetrics, issues: sandboxIssues });
    if (sandboxIssues.length) {
      receipt.failures.push({ theme, width, tab: 'review-sandbox', issues: sandboxIssues });
      const sandboxShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const sandboxFile = `failure-${theme}-review-sandbox-${width}.png`; await writeFile(path.join(output, sandboxFile), Buffer.from(sandboxShot.data, 'base64')); receipt.screenshots.push(sandboxFile);
    }
    await evaluate('document.querySelector("[data-tab=visualizations]").click()');
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const filename = `visualizations-${theme}-${width}.png`; await writeFile(path.join(output, filename), Buffer.from(shot.data, 'base64')); receipt.screenshots.push(filename);
  }
  }
  // Real offline runtime output in a synthetic workspace, not a model-quality claim.
  await evaluate(`document.querySelector('[data-tab="workspace"]').click(); document.getElementById('task').value = 'Inspect the synthetic project'; document.getElementById('demo').checked = true; document.getElementById('run-form').requestSubmit()`);
  await until(`document.getElementById('task-status').textContent.startsWith('Execution finished')`);
  receipt.taskTimeline = await evaluate(`({ status: document.getElementById('task-status').textContent, count: document.getElementById('activity-timeline').children.length, evidence: document.getElementById('task-evidence').textContent, progress: document.querySelector('.run-path [aria-current="step"]')?.textContent.trim() })`);
  if (!receipt.taskTimeline.count || !receipt.taskTimeline.evidence.includes('not independent validation') || !receipt.taskTimeline.progress?.startsWith('3')) receipt.failures.push({ issues: ['Offline task timeline/status failed'] });
  for (const theme of receipt.themes) {
    await evaluate(`document.getElementById('theme-choice').value = '${theme}'; document.getElementById('theme-choice').dispatchEvent(new Event('change')); document.querySelector('.activity-section').scrollIntoView({block:'center'})`);
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const filename = `task-timeline-${theme}.png`; await writeFile(path.join(output, filename), Buffer.from(shot.data, 'base64')); receipt.screenshots.push(filename);
  }
  await evaluate('window.__uiBeforeReload = true'); await send('Page.reload'); await until('!window.__uiBeforeReload && Boolean(document.querySelector("#stats .stat")) && Boolean(document.getElementById("theme-choice"))');
  const lastTheme = receipt.themes.at(-1);
  receipt.themePersistence = await evaluate(`document.getElementById('theme-choice').value === '${lastTheme}' && document.documentElement.dataset.theme === '${lastTheme}'`);
  if (!receipt.themePersistence) receipt.failures.push({ issues: ['Explicit theme choice did not survive reload'] });
  await evaluate(`document.getElementById('theme-choice').value = 'system'; document.getElementById('theme-choice').dispatchEvent(new Event('change'))`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }] });
  await until(`document.documentElement.dataset.theme === 'midnight'`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  await until(`document.documentElement.dataset.theme === 'nordic'`);
  receipt.systemThemeChanges = true;
  await evaluate('document.querySelector("[data-tab]").focus()');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  receipt.keyboardFocus = await evaluate('({tab:document.activeElement.dataset.tab,outline:getComputedStyle(document.activeElement).outlineStyle,width:parseFloat(getComputedStyle(document.activeElement).outlineWidth)})');
  if (receipt.keyboardFocus.tab !== tabs[1] || receipt.keyboardFocus.outline === 'none' || receipt.keyboardFocus.width < 1) receipt.failures.push({ issues: ['Keyboard tab movement or visible focus failed'] });
  const finalTabs = await evaluate('[...document.querySelectorAll("[data-tab]")].map(e=>e.dataset.tab)');
  if (JSON.stringify(finalTabs) !== JSON.stringify(tabs)) receipt.failures.push({ issues: ['Navigation controls changed during audit'] });
  }
  receipt.accessibilityChecks = [];
  await checkAccessibility({ evaluate, send, until, root, checks: receipt.accessibilityChecks });
  receipt.verified = receipt.failures.length === 0 && receipt.browserErrors.length === 0;
  if (!receipt.verified) process.exitCode = 1;
} catch (error) { receipt.error = error.message; process.exitCode = 1; }
finally {
  socket?.close(); for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('UI audit closed.')); } pending.clear();
  if (chrome?.pid && chrome.exitCode === null) { const exit = once(chrome, 'exit'); chrome.kill('SIGTERM'); await Promise.race([exit, pause(3000)]); if (chrome.exitCode === null) chrome.kill('SIGKILL'); }
  await server?.close(); await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n'); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(JSON.stringify({ verified: receipt.verified, layoutChecks: receipt.checks.length, accessibilityChecks: receipt.accessibilityChecks, failures: receipt.failures, browserErrors: receipt.browserErrors, error: receipt.error, receipt: path.join(output, 'receipt.json') }, null, 2));
