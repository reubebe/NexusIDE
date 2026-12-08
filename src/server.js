import { acquireWebSource, listWebSources, removeWebSource } from './web-sources.js';
import { createSkillDraft, generateSkillDraft, discoverSkills, planSkillSelection, listSkillDrafts, publishSkillDraft, revokeSkillDraft } from './skill-foundry.js';
import { renderAnimation, exportComparison, readMotionMedia } from './motion.js';
import { studioCapabilities, importStudioAsset, listStudioAssets, readStudioAsset, readStudioPreview, planStudioEdit, executeStudioPlan, studioHistory, removeStudioAsset, cleanupStudioScratch, recoverStudioJob } from './studio.js';
import { boardOverview, boardTaskPrompt, createBoardTask, getBoardTask, startBoardTask, updateBoardTask } from './task-board.js';
import { commitRequirements, previewRequirements, readRequirements } from './prd-intake.js';
import { applySandboxChanges, discardSandboxChanges, sandboxChangeDetail, sandboxStatus, saveSandboxSetting } from './sandbox-changes.js';
import { addReviewNote, beginPlanRevision, decidePlan, finishPlanRevision, markPlanRun, mergeDetail, mergeReviewed, removeReviewNote, requestTaskChanges, reviewInbox, reviewedPlanFor } from './review-center.js';
import { importSession, listImportedSessions, removeImportedSession, sessionHandoff } from './session-import.js';
import { accountOverview, updateAccountProfile } from './account-control.js';
import { auditRun } from './assurance.js';
import { inspectSubscriptionAccount, applySubscriptionSelection } from './subscription-provider.js';
import { initializeWorkspace } from './workspace-init.js';
import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { installAgent, listAgents, loadAgent, validateAgent } from './agents.js';
import { listState, readState, writeState, safeName, recentState } from './state.js';
import { loadConfig, saveConfig, routeProvider } from './config.js';
import { listSkills, auditSkill, loadSkill, readUploadedSkill, importUploadedSkill } from './skills.js';
import { parseAgentFile, importAgentFile } from './imports.js';
import { scanSkillFiles } from './skill-scan.js';
import { inspectMcpServer } from './mcp.js';
import { recall, remember, listMemories, updateMemory, memoryHistory } from './memory.js';
import { searchMemory } from './memory-search.js';
import { draftMemory, listMemoryDrafts, reviewMemoryDraft } from './memory-distillation.js';
import { runAgent } from './runtime.js';
import { loadWorkflow, runWorkflow } from './workflows.js';
import { resolveWorktree } from './worktrees.js';
import { executeTool } from './tools.js';
import { createHash } from 'node:crypto';
import { acquireWorkspace } from './locks.js';
import { planTask } from './planner.js';
import { composeTeam, pickedAgentNames, saveTeam } from './team-compose.js';
import { APPEARANCE_DEFAULTS, loadAppearance, saveAppearance, validateAppearance, loadUiState, updateUiState } from './ui-preferences.js';
// What the inspector needs to show a team run: its steps and their dependencies.
const teamSummary = workflow => ({ name: workflow.name, steps: workflow.steps.map(({ id, agent, dependsOn, approval }) => ({ id, agent, dependsOn: dependsOn || [], approval: approval === true })) });
import { rebuildMemoryIndex } from './semantic-memory.js';
import { commandEnvironment } from './process.js';
import { discoverProviders, discoverModels, applyProviderSelection } from './provider-catalog.js';
import { codeMapStatus, queryCodeMap, closeAllCodeMapSessions } from './code-map.js';
import { codeMapSetupOptions, inspectExecutable, configureCodeMap, buildCodeIndex, removeCodeIndex } from './code-map-setup.js';
import { previewExplanation, explainSymbol } from './code-explain.js';
import { keychain as defaultKeychain, keyBases } from './keychain.js';
import { createVisualArtifact, importArtifact, listArtifacts, readArtifact, removeArtifact } from './artifacts.js';
import { projectFiles, projectPins } from './project-files.js';
import { visualReviewProfiles, reviewVisualArtifact } from './visual-review.js';
import { deepScanSkillFiles } from './deep-skill-scan.js';
import { visualToolStatus, previewVisualToolConfig, configureVisualTool } from './visual-integrations.js';
import { listCliAccounts, saveCliAccount, removeCliAccount, cliAccountLaunch } from './cli-accounts.js';
import { createThreadApi } from './thread-api.js';
import { createThreadStreams } from './thread-stream.js';
import { projectIdentity } from './conversations.js';
import { verifyProvider } from './provider-verification.js';

// Public help contains bundled, non-project assets only. Never resolve a request
// path against the workspace or use a directory-wide static file fallback.
const publicAssets = new Map([
  ['/', ['ui/index.html', 'text/html']],
  ['/guide', ['ui/guide.html', 'text/html']],
  ['/user-guide.md', ['docs/user-guide.md', 'text/plain']],
  ...['app.js', 'chat.js', 'provider-keys.js', 'file-editor.js', 'agent-editor.js', 'render-cache.js', 'provider-picker.js', 'code-map.js', 'visualizations.js', 'spatial-view.js', 'terminal-view.js', 'cli-accounts.js', 'motion.js', 'studio.js', 'coordination.js', 'foundry.js', 'workbench.js', 'approvals.js', 'appearance.js', 'themes.js', 'shell.js', 'home.js', 'teams.js', 'board.js', 'review.js', 'sandbox-settings.js', 'meter.js'].map(name => ['/' + name, ['ui/' + name, 'text/javascript']]),
  ['/vendor/xterm.mjs', ['node_modules/@xterm/xterm/lib/xterm.mjs', 'text/javascript']],
  ['/vendor/addon-fit.mjs', ['node_modules/@xterm/addon-fit/lib/addon-fit.mjs', 'text/javascript']],
  ['/vendor/xterm.css', ['node_modules/@xterm/xterm/css/xterm.css', 'text/css']],
  ['/visual-spec.js', ['src/visual-spec.js', 'text/javascript']],
  ...['three.module.js', 'three.core.js'].map(name => ['/vendor/' + name, ['node_modules/three/build/' + name, 'text/javascript']]),
  ...['style.css', 'guide.css'].map(name => ['/' + name, ['ui/' + name, 'text/css']]),
  ...['brand/nexus-symbol.svg', 'brand/nexus-symbol-light.svg', 'brand/nexus-symbol-mono.svg', 'brand/nexus-lockup-dark.svg', 'brand/nexus-lockup-light.svg', 'illustrations/architecture.svg'].map(name => ['/' + name, ['ui/' + name, 'image/svg+xml']]),
  ...['task-flow.svg', 'research-flow.svg'].map(name => ['/guide-assets/' + name, ['docs/assets/guide/' + name, 'image/svg+xml']]),
  ...['workspace.png', 'agent-memory.png', 'memory.png', 'about.png', 'mobile.png'].map(name => ['/guide-assets/' + name, ['docs/assets/guide/' + name, 'image/png']]),
]);

export async function readJsonBody(req, limit = 200000) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected JSON.');
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error('Request too large.');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8') || '{}');
}

export async function startServer({ root, port = 4317, accountHome, preferencesHome, evidence, keychain: keys = defaultKeychain }) {
  // Appearance persists only when an entry point names the person's home
  // folder. Servers started by tests and scripts keep it in memory, so they
  // can never overwrite someone's saved theme.
  let memoryAppearance = { ...APPEARANCE_DEFAULTS };
  const getAppearance = () => preferencesHome ? loadAppearance(preferencesHome) : structuredClone(memoryAppearance);
  const putAppearance = async input => preferencesHome ? saveAppearance(preferencesHome, input) : (memoryAppearance = validateAppearance(input));
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port.');
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const token = randomBytes(32).toString('hex');
  const jobs = new Map(), approvals = new Map();
  let terminal;
  let origin, launching = false, terminalStarting = false, closing = false;
  const executions = new Set(), requestControllers = new Set();
  const instance = randomUUID(), hub = createThreadStreams();
  let terminalStart;
  const body = readJsonBody;
  const send = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  async function summary(folder) {
    return recentState(root, folder, 100, { summary: true });
  }
  async function writeConfiguration(callback) {
    // Configuration and grant journals share the writer lease. Otherwise an
    // editor save can interleave with integration grant setup/revocation and
    // silently restore a permission or profile that was just removed.
    const release = await acquireWorkspace(root, root, randomUUID());
    try { return await callback(); } finally { await release(); }
  }
  async function requestOperation(res, operation) {
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    requestControllers.add(controller); res.once('close', abort);
    if (closing || res.destroyed) controller.abort();
    const pending = Promise.resolve().then(() => { controller.signal.throwIfAborted(); return operation(controller.signal); });
    executions.add(pending);
    try { return await pending; }
    finally { executions.delete(pending); requestControllers.delete(controller); res.off('close', abort); }
  }
  const clip = value => typeof value === 'string' && value.length > 4000 ? value.slice(0, 4000) + '…' : value;
  // Per-step model, tokens and timing for team jobs. Kept apart from the event
  // list, which drops its oldest entries on long runs.
  function trackStep(job, event) {
    if (!job.team || typeof event?.step !== 'string' || !job.team.steps.some(step => step.id === event.step)) return;
    const details = (job.stepDetails ||= {}), step = (details[event.step] ||= { input: 0, output: 0, usageReported: true });
    step.lastAt = event.at || new Date().toISOString();
    if (event.type === 'step-start') step.startedAt = step.lastAt;
    if (event.type === 'model-request') { step.provider = event.provider; step.model = event.model; if (event.context) step.context = event.context; }
    if (event.type === 'model-response') { if (event.usage) { step.input += event.usage.input; step.output += event.usage.output; } else step.usageReported = false; if (event.cost !== undefined) step.cost = event.cost; }
    if (event.type === 'step-finish') {
      step.finishedAt = step.lastAt; step.status = event.status;
      // The run record's totals are exact; prefer them over the running sum.
      if (event.usage) { step.input = event.usage.input || 0; step.output = event.usage.output || 0; step.usageReported = event.usage.reported !== false; }
    }
  }
  // One approval path for tasks and conversations. The browser can only answer
  // a pending request by id; it never constructs or widens the request itself.
  function createApprove(id, controller, job) {
    return (request, { signal = controller.signal } = {}) => new Promise(resolve => {
      signal = AbortSignal.any([controller.signal, signal]);
      const approvalId = randomUUID();
      const finish = allow => {
        const a = approvals.get(approvalId); if (!a) return;
        clearTimeout(a.timer); approvals.delete(approvalId); signal.removeEventListener('abort', abort);
        if (job.threadId) hub.publish(job.threadId, { type: 'approval-resolved', turnId: job.turnId, approvalId, allowed: allow === true });
        resolve(allow);
      };
      const abort = () => finish(false);
      approvals.set(approvalId, { id: approvalId, job: id, request, resolve: finish, timer: setTimeout(() => finish(false), 300000) });
      if (job.threadId) hub.publish(job.threadId, { type: 'approval', turnId: job.turnId, approval: { id: approvalId, request: Object.fromEntries(Object.entries(request || {}).map(([k, v]) => [k, clip(v)])) } });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  async function launchJob(kind, prepare) {
    if (launching || [...jobs.values()].some(j => j.status === 'running')) throw Object.assign(new Error('Wait for or cancel the active dashboard task.'), { status: 409 });
    launching = true;
    try {
      if (jobs.size > 100) jobs.delete(jobs.keys().next().value);
      const id = randomUUID(), controller = new AbortController();
      const job = { id, kind, status: 'running', events: [], controller };
      const approve = createApprove(id, controller, job);
      const { execute, finalize } = await prepare({ id, job, controller, approve });
      if (closing) { controller.abort(); await finalize?.({ status: 'cancelled', error: 'Dashboard is shutting down.' }); throw new Error('Dashboard is shutting down.'); }
      jobs.set(id, job);
      const execution = execute()
        .then(result => { job.status = result.status; job.result = result.id; if (result.workflow) job.plan = result.workflow; return { status: job.status, result }; })
        .catch(error => { job.status = controller.signal.aborted ? 'cancelled' : 'failed'; job.error = error.message; return { status: job.status, error: error.message }; })
        .then(outcome => finalize?.(outcome)).catch(() => {});
      executions.add(execution);
      void execution.finally(() => executions.delete(execution));
      return job;
    } finally { launching = false; }
  }
  const threads = createThreadApi({ root, accountHome, body: readJsonBody, send, launchJob, requestOperation, hub, instance, jobs, evidence });
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (closing) return send(res, 503, { error: 'Dashboard is shutting down.' });
      if (req.headers.host !== new URL(origin).host) return send(res, 403, { error: 'Invalid host.' });
      if (req.headers.origin && req.headers.origin !== origin) return send(res, 403, { error: 'Invalid origin.' });
      const url = new URL(req.url, origin);
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/')) {
        const asset = publicAssets.get(pathname);
        if (req.method !== 'GET' || !asset) return send(res, 404, { error: 'Not found.' });
        const data = await readFile(fileURLToPath(new URL(`../${asset[0]}`, import.meta.url)));
        res.writeHead(200, { 'content-type': asset[1] + (asset[1] === 'image/png' ? '' : '; charset=utf-8') }); return res.end(data);
      }
      const supplied = Buffer.from(req.headers.authorization?.replace(/^Bearer /, '') || '');
      const expected = Buffer.from(token);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return send(res, 401, { error: 'Open the dashboard using the URL printed by nexus serve.' });
      if (await threads(req, res, url)) return;
      if (req.method === 'GET' && pathname === '/api/state') return send(res, 200, { root, projectId: await projectIdentity(root), version, agents: await listAgents(root), skills: await listSkills(root), runs: await summary('runs'), workflows: await summary('workflows'), teams: await listState(root, 'teams'), memories: await recall(root), jobs: [...jobs.values()].map(({ controller, ...j }) => j), approvals: [...approvals.values()].map(({ resolve, timer, ...a }) => a) });
      if (req.method === 'POST' && pathname === '/api/agent-library') {
        const result = await writeConfiguration(() => initializeWorkspace(root));
        return send(res, 200, result);
      }
      if(req.method==='POST'&&pathname==='/api/foundry/search')return send(res,200,await discoverSkills(root,(await body(req)).query));
      if(req.method==='POST'&&pathname==='/api/foundry/selection')return send(res,200,await planSkillSelection(root,await body(req)));
      if(req.method==='GET'&&pathname==='/api/foundry')return send(res,200,await listSkillDrafts(root));
      if(req.method==='POST'&&pathname==='/api/foundry')return send(res,201,await createSkillDraft(root,await body(req)));
      if(req.method==='POST'&&pathname==='/api/foundry/generate'){const input=await body(req);return send(res,201,await requestOperation(res,signal=>generateSkillDraft(root,input,{signal})));}
      if(req.method==='POST'&&['/api/foundry/publish','/api/foundry/revoke'].includes(pathname)){const input=await body(req);return send(res,200,await writeConfiguration(()=>(pathname.endsWith('/publish')?publishSkillDraft:revokeSkillDraft)(root,input)));}
      const webSourceRoute=pathname.match(/^\/api\/web-sources\/([a-f0-9-]{36})$/);
      if(req.method==='DELETE'&&webSourceRoute){await removeWebSource(root,webSourceRoute[1]);return send(res,200,{removed:true});}
      if(req.method==='GET'&&pathname==='/api/web-sources')return send(res,200,await listWebSources(root));
      if(req.method==='POST'&&pathname==='/api/web-sources'){const input=await body(req);return send(res,201,await requestOperation(res,signal=>acquireWebSource(root,input,{signal})));}
      if (req.method === 'GET' && pathname === '/api/accounts') return send(res,200,await accountOverview(root,{home:accountHome}));
      if (req.method === 'POST' && pathname === '/api/accounts/check') {
        // Bounded synthetic probe of one saved profile; remote checks may incur charges.
        const input = await body(req);
        if (!input || input.approved !== true || typeof input.profile !== 'string') throw new Error('Approve the synthetic connection test for one profile first.');
        return send(res, 200, await requestOperation(res, signal => verifyProvider(root, safeName(input.profile), { signal })));
      }
      if (req.method === 'PUT' && pathname === '/api/accounts') { const input=await body(req);return send(res,200,await writeConfiguration(()=>updateAccountProfile(root,input))); }
      const assuranceRoute=pathname.match(/^\/api\/assurance\/([a-f0-9-]{36})$/);
      if(req.method==='GET'&&assuranceRoute)return send(res,200,await auditRun(root,assuranceRoute[1]));
      if(req.method==='GET'&&pathname==='/api/board')return send(res,200,await boardOverview(root));
      if(req.method==='POST'&&pathname==='/api/board')return send(res,201,await createBoardTask(root,await body(req),{kind:'human',id:'local-user'}));
      // Where agent commands run, and BoxLite change sets waiting in Review.
      if(req.method==='GET'&&pathname==='/api/sandbox')return send(res,200,await sandboxStatus(root));
      if(req.method==='PUT'&&pathname==='/api/sandbox'){const input=await body(req);await writeConfiguration(()=>saveSandboxSetting(root,input));return send(res,200,await sandboxStatus(root));}
      const sandboxRoute=pathname.match(/^\/api\/review\/sandbox\/([a-f0-9-]{36})(?:\/(apply|discard))?$/);
      if(req.method==='GET'&&sandboxRoute&&!sandboxRoute[2])return send(res,200,await sandboxChangeDetail(root,sandboxRoute[1]));
      if(req.method==='POST'&&sandboxRoute?.[2]==='apply')return send(res,200,await applySandboxChanges(root,sandboxRoute[1],await body(req)));
      if(req.method==='POST'&&sandboxRoute?.[2]==='discard')return send(res,200,await discardSandboxChanges(root,sandboxRoute[1]));
      // Review Center: decisions on agent work. Approvals stay on /api/approval.
      if(req.method==='GET'&&pathname==='/api/review')return send(res,200,await reviewInbox(root));
      if(req.method==='POST'&&pathname==='/api/review/notes')return send(res,201,await addReviewNote(root,await body(req)));
      if(req.method==='POST'&&pathname==='/api/review/notes/remove')return send(res,200,await removeReviewNote(root,await body(req)));
      const mergeRoute=pathname.match(/^\/api\/review\/merges\/([a-z][a-z0-9-]{0,63})(\/merge)?$/);
      if(req.method==='GET'&&mergeRoute&&!mergeRoute[2])return send(res,200,await mergeDetail(root,mergeRoute[1]));
      if(req.method==='POST'&&mergeRoute&&mergeRoute[2])return send(res,200,await mergeReviewed(root,{name:mergeRoute[1],after:(await body(req)).after}));
      const taskReviewRoute=pathname.match(/^\/api\/review\/tasks\/([a-f0-9-]{36})\/request-changes$/);
      if(req.method==='POST'&&taskReviewRoute)return send(res,200,await requestTaskChanges(root,taskReviewRoute[1],await body(req)));
      const planRoute=pathname.match(/^\/api\/review\/plans\/([a-f0-9-]{36})\/(revise|dismiss)$/);
      if(req.method==='POST'&&planRoute&&planRoute[2]==='dismiss')return send(res,200,await decidePlan(root,planRoute[1],'dismissed'));
      if(req.method==='POST'&&planRoute){
        // Notes reach the planner only on this request; delivery is recorded either way.
        const started=await beginPlanRevision(root,planRoute[1]);
        try{
          const job=await launchJob('task',async({job,controller,approve})=>{
            const options={root,accountHome,task:started.task,signal:controller.signal,approve,onEvent:event=>{job.events.push(event);if(job.events.length>300)job.events.shift();}};
            return{execute:()=>planTask({...options,demo:started.plan.demo===true}).then(async plan=>{await finishPlanRevision(root,planRoute[1],started.delivery,{plan});return plan;}),
              finalize:async outcome=>{if(outcome.error)await finishPlanRevision(root,planRoute[1],started.delivery,{error:outcome.error});}};
          });
          return send(res,202,{id:job.id});
        }catch(error){await finishPlanRevision(root,planRoute[1],started.delivery,{error:error.message});throw error;}
      }
      // Requirements documents become board tasks only after a reviewed preview.
      if(req.method==='POST'&&pathname==='/api/requirements/preview'){const input=await readJsonBody(req,450000);return send(res,201,await requestOperation(res,signal=>previewRequirements(root,input,{signal,accountHome})));}
      if(req.method==='POST'&&pathname==='/api/requirements/commit')return send(res,201,await commitRequirements(root,await body(req)));
      const requirementsRoute=pathname.match(/^\/api\/requirements\/([a-f0-9-]{36})$/);
      if(req.method==='GET'&&requirementsRoute)return send(res,200,await readRequirements(root,requirementsRoute[1]));
      const boardRoute=pathname.match(/^\/api\/board\/([a-f0-9-]{36})$/);
      if(req.method==='PUT'&&boardRoute)return send(res,200,await updateBoardTask(root,boardRoute[1],await body(req),{kind:'human',id:'local-user'}));
      if(req.method==='GET'&&pathname==='/api/sessions')return send(res,200,await listImportedSessions(root));
      if(req.method==='POST'&&pathname==='/api/sessions')return send(res,201,await importSession(root,await body(req)));
      if(req.method==='POST'&&pathname==='/api/sessions/handoff')return send(res,200,await sessionHandoff(root,await body(req)));
      const sessionRoute=pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})$/);
      if(req.method==='DELETE'&&sessionRoute)return send(res,200,await removeImportedSession(root,sessionRoute[1]));
      if(req.method==='POST'&&['/api/studio/remove','/api/studio/cleanup','/api/studio/recover'].includes(pathname)){const input=await body(req);const operation=pathname.endsWith('/remove')?removeStudioAsset:pathname.endsWith('/cleanup')?cleanupStudioScratch:recoverStudioJob;return send(res,200,await writeConfiguration(()=>operation(root,input)));}
      if (req.method === 'GET' && pathname === '/api/studio') return send(res,200,{assets:await listStudioAssets(root),jobs:await studioHistory(root)});
      if (req.method === 'POST' && pathname === '/api/studio/capabilities') return send(res,200,await studioCapabilities());
      if (req.method === 'POST' && pathname === '/api/studio/import') { const input=await body(req);return send(res,201,await writeConfiguration(()=>importStudioAsset(root,input))); }
      if (req.method === 'POST' && pathname === '/api/studio/plan') return send(res,201,await planStudioEdit(root,await body(req)));
      const studioPreview=pathname.match(/^\/api\/studio\/preview\/([a-f0-9-]{36})$/);
      if(req.method==='GET'&&studioPreview){const bytes=await readStudioPreview(root,studioPreview[1]);res.writeHead(200,{'content-type':'image/png','content-length':bytes.length});return res.end(bytes);}
      const studioAsset = pathname.match(/^\/api\/studio\/asset\/([a-f0-9-]{36})$/);
      if (req.method === 'GET' && studioAsset) { const {asset,bytes}=await readStudioAsset(root,studioAsset[1]);res.writeHead(200,{'content-type':asset.mimeType,'content-length':bytes.length,'Content-Security-Policy':"default-src 'none'; sandbox"});return res.end(bytes); }
      if (req.method === 'POST' && pathname === '/api/studio/execute') {
        const data=await body(req);if(data.approved!==true)throw new Error('Review and approve the edit plan.');
        if(launching||[...jobs.values()].some(j=>j.status==='running'))throw new Error('Wait for or cancel the active task.');
        const id=randomUUID(),controller=new AbortController(),job={id,kind:'studio',status:'running',events:[],controller};
        const release=await acquireWorkspace(root,root,id);if(closing){await release();throw new Error('Dashboard is shutting down.');}jobs.set(id,job);
        const execution=executeStudioPlan(root,data,{signal:controller.signal,approve:async()=>true}).then(result=>{job.status='completed';job.output=result.output;}).catch(error=>{job.status=controller.signal.aborted?'cancelled':'failed';job.error=error.message;}).finally(async()=>{await release();executions.delete(execution);});executions.add(execution);return send(res,202,{id});
      }
      if (req.method === 'GET' && pathname === '/api/motion-media') {
        const media = await readMotionMedia(root, url.searchParams.get('path'));
        res.writeHead(200, {'content-type':media.type, 'content-length':media.bytes.length}); return res.end(media.bytes);
      }
      if (req.method === 'POST' && pathname === '/api/motion') {
        const data = await body(req);
        if (data.approved !== true || !['animation','comparison'].includes(data.kind)) throw new Error('Approve a supported motion operation.');
        if ([...jobs.values()].some(j=>j.status==='running')) throw new Error('Wait for the active task or render to finish.');
        const id=randomUUID(), controller=new AbortController(), job={id,kind:'motion',status:'running',events:[],controller};
        const release=await acquireWorkspace(root,root,id);jobs.set(id,job);
        const execution=(data.kind==='animation'?renderAnimation:exportComparison)(root,data.input,{signal:controller.signal,approve:async()=>true})
          .then(result=>{job.status='completed';job.output=result.output;})
          .catch(error=>{job.status=controller.signal.aborted?'cancelled':'failed';job.error=error.message;})
          .finally(async()=>{await release();executions.delete(execution);});
        executions.add(execution);return send(res,202,{id});
      }
      if (req.method === 'GET' && pathname === '/api/config') return send(res, 200, await loadConfig(root));
      if (req.method === 'GET' && pathname === '/api/artifacts') return send(res, 200, { artifacts: await listArtifacts(root) });
      if (req.method === 'GET' && pathname === '/api/visual-providers') return send(res, 200, { profiles: await visualReviewProfiles(root) });
      if (req.method === 'GET' && pathname === '/api/visual-tools') return send(res, 200, { tools: await visualToolStatus(root) });
      if (req.method === 'POST' && pathname === '/api/visual-tools') {
        const input = await body(req);
        if (input.action === 'configure' && input.approved !== true) throw new Error('Review and approve the displayed configuration first.');
        return send(res, 200, input.action === 'configure' ? await configureVisualTool(root, input.name, input.options) : await previewVisualToolConfig(root, input.name, input.options));
      }
      if (req.method === 'POST' && pathname === '/api/visual-review') {
        const input = await body(req);
        return send(res, 200, await requestOperation(res, signal => reviewVisualArtifact(root, input.id, input, { signal })));
      }
      if (req.method === 'POST' && pathname === '/api/artifacts') {
        const input = await body(req);
        return send(res, 201, await writeConfiguration(() => input.path ? importArtifact(root, input.path) : createVisualArtifact(root, input.spec)));
      }
      const artifactRoute = pathname.match(/^\/api\/artifacts\/([a-zA-Z0-9-]+)$/);
      if (req.method === 'GET' && artifactRoute) return send(res, 200, await readArtifact(root, artifactRoute[1]));
      if (req.method === 'DELETE' && artifactRoute) { await writeConfiguration(() => removeArtifact(root, artifactRoute[1])); return send(res, 200, { deleted: true }); }
      if (req.method === 'GET' && pathname === '/api/code-map') return send(res, 200, await codeMapStatus(root));
      // Provider keys in the macOS Keychain. Responses carry key names only.
      if (req.method === 'GET' && pathname === '/api/keys') return send(res, 200, { ...(await keys.status()), names: keyBases() });
      if (req.method === 'PUT' && pathname === '/api/keys') {
        const input = await body(req);
        if (!input || Object.keys(input).some(k => !['name', 'value'].includes(k))) throw new Error('Unsupported option.');
        return send(res, 200, await keys.save(input.name, input.value));
      }
      if (req.method === 'POST' && pathname === '/api/keys/import-shell') { const input = await body(req); return send(res, 200, await keys.importFromShell({ approved: input?.approved })); }
      const keyRoute = pathname.match(/^\/api\/keys\/([A-Z][A-Z0-9_]{0,63})$/);
      if (req.method === 'DELETE' && keyRoute) return send(res, 200, await keys.remove(keyRoute[1]));
      if (req.method === 'GET' && pathname === '/api/code-map/setup') return send(res, 200, await codeMapSetupOptions(root));
      if (req.method === 'POST' && pathname === '/api/code-map/setup/check') {
        const input = await body(req);
        if (!input || Object.keys(input).some(k => k !== 'executable')) throw new Error('Unsupported option.');
        return send(res, 200, await inspectExecutable(input.executable));
      }
      if (req.method === 'POST' && pathname === '/api/code-map/setup') return send(res, 200, await configureCodeMap(root, await body(req), { writeConfiguration }));
      if (req.method === 'POST' && pathname === '/api/code-map/index/remove') { const input = await body(req); return send(res, 200, await requestOperation(res, signal => removeCodeIndex(root, input, { signal }))); }
      if (req.method === 'POST' && pathname === '/api/code-map/index') { const input = await body(req); return send(res, 200, await requestOperation(res, signal => buildCodeIndex(root, input, { signal }))); }
      if (req.method === 'POST' && pathname === '/api/code-map/explain/preview') { const input = await body(req); return send(res, 200, await requestOperation(res, signal => previewExplanation(root, input, { signal }))); }
      if (req.method === 'POST' && pathname === '/api/code-map/explain') { const input = await body(req); return send(res, 200, await requestOperation(res, signal => explainSymbol(root, input, { signal, accountHome }))); }
      if (req.method === 'POST' && pathname === '/api/code-map') {
        const input = await body(req);
        return send(res, 200, await requestOperation(res, signal => queryCodeMap(root, input, { signal, reuse: true })));
      }
      if (req.method === 'GET' && pathname === '/api/providers') return send(res, 200, { providers: discoverProviders() });
      if (req.method === 'GET' && pathname === '/api/providers/models') return send(res, 200, await requestOperation(res, signal => discoverModels(url.searchParams.get('provider'), { signal })));
      if (req.method === 'POST' && pathname === '/api/providers/select') {
        const selection = await body(req);
        if (!selection || Object.keys(selection).some(k => !['provider', 'model', 'route'].includes(k))) throw new Error('Invalid provider selection.');
        await writeConfiguration(async () => {
          if (selection.route && selection.route !== 'default') {
            const agent = await loadAgent(root, selection.route);
            if (agent.provider) throw new Error('This agent pins a provider in its definition. Remove that override in Agents before assigning a route.');
          }
          await saveConfig(root, applyProviderSelection(await loadConfig(root), selection));
        });
        return send(res, 200, { saved: true });
      }
      if (req.method === 'GET' && pathname === '/api/skills/audit') return send(res, 200, await auditSkill(root, url.searchParams.get('name')));
      if (req.method === 'POST' && pathname === '/api/skills/deep-audit') {
        const input = await body(req);
        if (input.approved !== true) throw new Error('Approve the selected scanner and its network/model settings.');
        const skill = await loadSkill(root, input.name);
        return send(res, 200, await requestOperation(res, async signal => {
          const result = await deepScanSkillFiles(skill.files, { ...input.options, signal });
          signal.throwIfAborted();
          await writeState(root, 'skill-reviews', `${Date.now()}-${result.digest.slice(0,16)}.json`, result, { exclusive: true });
          return result;
        }));
      }
      const reader = { permissions: { read: true, write: false } };
      if (req.method === 'GET' && pathname === '/api/files') return send(res, 200, await projectFiles(root, url.searchParams.get('path') || '.'));
      if (req.method === 'GET' && pathname === '/api/file-pins') return send(res, 200, { pins: await projectPins(root) });
      if (req.method === 'PUT' && pathname === '/api/file-pins') { const input = await body(req); return send(res, 200, { pins: await writeConfiguration(() => projectPins(root, input.pins)) }); }
      if (req.method === 'GET' && pathname === '/api/file') {
        const content = await executeTool(root, reader, 'read_file', { path: url.searchParams.get('path') }, async () => false);
        return send(res, 200, { content, hash: createHash('sha256').update(content).digest('hex') });
      }
      if (req.method === 'PUT' && pathname === '/api/file') {
        const data = await body(req);
        const release = await acquireWorkspace(root, root, randomUUID());
        try {
        const result = await executeTool(root, { permissions: { read: true, write: true } }, 'write_file', { path: data.path, content: data.content }, async request => {
          const current = request.before === null ? null : createHash('sha256').update(request.before).digest('hex');
          if (current !== data.hash) throw new Error('File changed since opening; reload it before saving.');
          return true;
        });
        return send(res, 200, { result, hash: createHash('sha256').update(data.content).digest('hex') });
        } finally { await release(); }
      }
      if (req.method === 'PUT' && pathname === '/api/config') { const config = await body(req); await writeConfiguration(() => saveConfig(root, config)); return send(res, 200, { saved: true }); }
      if (req.method === 'GET' && pathname.startsWith('/api/runs/')) return send(res, 200, await readState(root, 'runs', `${safeName(pathname.split('/').at(-1))}.json`));
      if (req.method === 'POST' && (pathname === '/api/agents/import/preview' || pathname === '/api/agents/import')) {
        const data = await readJsonBody(req, 400000);
        if (pathname.endsWith('/preview')) {
          const parsed = parseAgentFile(data), installed = new Set((await listSkills(root)).map(skill => skill.name));
          return send(res, 200, { ...parsed, instructions: parsed.instructions.slice(0, 1200), exists: (await listAgents(root)).some(agent => agent.name === parsed.name), skills: parsed.skills.map(skill => ({ name: skill, installed: installed.has(skill) })) });
        }
        try { return send(res, 201, await writeConfiguration(() => importAgentFile(root, data))); }
        catch (error) { throw error.code === 'EEXIST' ? Object.assign(new Error(`An agent with that name already exists. Choose another name.`), { status: 409 }) : error; }
      }
      if (req.method === 'POST' && (pathname === '/api/skills/upload/preview' || pathname === '/api/skills/upload')) {
        const data = await readJsonBody(req, 14_500_000);
        const folder = typeof data.folderName === 'string' ? data.folderName.slice(0, 120) : 'skill folder';
        if (pathname.endsWith('/preview')) {
          const { files, meta } = readUploadedSkill(data.files), scan = scanSkillFiles(files);
          return send(res, 200, { name: meta.name, description: meta.description, fileCount: Object.keys(files).length, bytes: Object.values(files).reduce((sum, value) => sum + Buffer.byteLength(value, 'base64'), 0), exists: (await listSkills(root)).some(skill => skill.name === meta.name), scan: { verdict: scan.verdict, counts: scan.counts, findings: scan.findings.slice(0, 40) } });
        }
        try { const skill = await writeConfiguration(() => importUploadedSkill(root, data.files, { source: `uploaded folder: ${folder}` })); return send(res, 201, { name: skill.name, description: skill.description, files: skill.files, scan: { verdict: skill.scan.verdict, counts: skill.scan.counts } }); }
        catch (error) { throw error.code === 'EEXIST' ? Object.assign(new Error('A skill with that name is already installed.'), { status: 409 }) : error; }
      }
      if (pathname.startsWith('/api/mcp/') && ['PUT', 'DELETE', 'POST'].includes(req.method)) {
        const [encoded, action] = pathname.slice('/api/mcp/'.length).split('/');
        const name = decodeURIComponent(encoded || '');
        if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error('Use lowercase letters, numbers and hyphens for the server name.');
        if (req.method === 'POST' && action === 'check') return send(res, 200, await inspectMcpServer(root, name));
        if (action !== undefined) throw Object.assign(new Error('Not found.'), { status: 404 });
        const definition = req.method === 'PUT' ? (await body(req)).definition : undefined;
        await writeConfiguration(async () => {
          const config = await loadConfig(root);
          if (req.method === 'DELETE') { if (!Object.hasOwn(config.mcp, name)) throw Object.assign(new Error(`No MCP server named ${name}.`), { status: 404 }); delete config.mcp[name]; }
          else config.mcp = { ...config.mcp, [name]: definition };
          await saveConfig(root, config);
        });
        return send(res, 200, { name, saved: req.method === 'PUT', usedBy: (await listAgents(root)).filter(agent => agent.mcp?.includes(name)).map(agent => agent.name) });
      }
      if (req.method === 'POST' && pathname === '/api/agents') {
        const agent = validateAgent(await body(req));
        try { await writeConfiguration(() => installAgent(root, agent)); }
        catch (error) { throw error.code === 'EEXIST' ? Object.assign(new Error(`An agent named ${agent.name} already exists. Choose another name, or edit ${agent.name} in Agent definition.`), { status: 409 }) : error; }
        return send(res, 201, agent);
      }
      if (req.method === 'PUT' && pathname === '/api/agent') { const agent = validateAgent(await body(req)); await writeConfiguration(() => writeState(root, 'agents', `${agent.name}.json`, agent)); return send(res, 200, agent); }
      if (req.method === 'GET' && pathname === '/api/memory') return send(res, 200, await listMemories(root, {
        agent: url.searchParams.get('agent') || undefined, layer: url.searchParams.get('layer') || undefined,
        status: url.searchParams.get('status') || 'all', offset: Number(url.searchParams.get('offset') || 0), limit: Number(url.searchParams.get('limit') || 50)
      }));
      if (req.method === 'POST' && pathname === '/api/memory') {
        const data = await body(req);
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['text', 'layer', 'category', 'scope', 'agent', 'expiresAt'].includes(key))) throw new Error('Unsupported memory field.');
        return send(res, 201, await remember(root, data));
      }
      if (req.method === 'GET' && pathname === '/api/memory/drafts') return send(res, 200, await listMemoryDrafts(root, { offset: Number(url.searchParams.get('offset') || 0), limit: Number(url.searchParams.get('limit') || 50) }));
      const reviewRoute = pathname.match(/^\/api\/memory\/drafts\/([^/]+)\/review$/);
      if (req.method === 'POST' && reviewRoute) {
        const { candidateId, decision, expectedRevision } = await body(req);
        return send(res, 200, await reviewMemoryDraft({ root, draftId: reviewRoute[1], candidateId, decision, expectedRevision }));
      }
      const memoryRoute = pathname.match(/^\/api\/memory\/([^/]+)(\/history)?$/);
      if (req.method === 'GET' && memoryRoute?.[2]) return send(res, 200, await memoryHistory(root, memoryRoute[1], { offset: Number(url.searchParams.get('offset') || 0), limit: Number(url.searchParams.get('limit') || 50) }));
      if (req.method === 'PATCH' && memoryRoute && !memoryRoute[2]) return send(res, 200, await updateMemory(root, memoryRoute[1], await body(req)));
      if (req.method === 'POST' && pathname === '/api/memory/index') return send(res, 200, await requestOperation(res, signal => rebuildMemoryIndex(root, { signal })));
      if (req.method === 'POST' && pathname === '/api/memory/search') {
        const data = await body(req), agent = data.agent ? await loadAgent(root, data.agent) : undefined;
        if (agent && !agent.memory) throw new Error('Memory is disabled for this agent.');
        return send(res, 200, await requestOperation(res, signal => searchMemory(root, data.query, agent?.name, { signal, mode: data.mode || 'hybrid', loadout: agent ? agent.memoryLoadout || {} : undefined })));
      }
      if (req.method === 'POST' && pathname === '/api/subscription-route') {
        const input = await body(req);
        if (input.approved !== true || typeof input.model !== 'string' || !/^[a-zA-Z0-9._:-]{1,120}$/.test(input.model)) throw new Error('Select a model and approve using this subscription for Tasks.');
        const route = safeName(input.route || 'default');
        const { accountBinding } = await inspectSubscriptionAccount(input.accountId, { home: accountHome });
        await writeConfiguration(async () => {
          const agent = route === 'default' ? undefined : await loadAgent(root, route);
          await saveConfig(root, applySubscriptionSelection(await loadConfig(root), { ...input, route, accountBinding }, agent));
        });
        return send(res, 200, { connected: true, route, billingMode: 'subscription' });
      }
      if (req.method === 'GET' && pathname === '/api/cli-accounts') return send(res, 200, await listCliAccounts({ home: accountHome }));
      if (req.method === 'POST' && pathname === '/api/cli-accounts') return send(res, 201, await saveCliAccount(await body(req), { home: accountHome }));
      const cliAccountRoute = pathname.match(/^\/api\/cli-accounts\/([a-f0-9-]{36})$/);
      if (req.method === 'DELETE' && cliAccountRoute) {
        if (terminal?.exitCode === null && terminal.account?.id === cliAccountRoute[1]) throw new Error('Stop this CLI session before removing its profile.');
        return send(res, 200, await removeCliAccount(cliAccountRoute[1], { home: accountHome }));
      }
      if (req.method === 'POST' && pathname === '/api/terminal/start') {
        if (terminalStarting || terminal?.exitCode === null) return send(res, 409, { error: 'Terminal is already running.' });
        terminalStarting = true;
        let finishStart;
        terminalStart = new Promise(resolve => { finishStart = resolve; });
        try {
        const data = await body(req);
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !['accountId', 'approved'].includes(k))) throw new Error('Unsupported terminal launch option.');
        const launch = data.accountId ? await cliAccountLaunch(data.accountId, { approved: data.approved, home: accountHome }) : null;
        const pty = await import('node-pty');
        if (closing) throw new Error('Dashboard is shutting down.');
        const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
        const processPty = pty.spawn(launch?.command || shell, launch?.args || [], { name: 'xterm-256color', cwd: root, cols: 100, rows: 30, env: { ...(launch?.env || commandEnvironment()), TERM: 'xterm-256color', NEXUS_WORKSPACE: root } });
        const session = { process: processPty, output: '', cursor: 0, exitCode: null, account: launch?.account || null, id: randomUUID() };
        terminal = session;
        processPty.onData(data => { if (terminal !== session) return; session.output += data; if (session.output.length > 200000) { const cut = session.output.length - 150000; session.output = session.output.slice(cut); session.cursor += cut; } });
        processPty.onExit(({ exitCode }) => { session.exitCode = exitCode; });
        return send(res, 201, { running: true, account: session.account });
        } finally { terminalStarting = false; finishStart(); }
      }
      if (req.method === 'POST' && pathname === '/api/terminal/input') {
        if (!terminal || terminal.exitCode !== null) return send(res, 409, { error: 'Terminal is not running.' });
        const data = await body(req);
        if (data.sessionId !== undefined && data.sessionId !== terminal.id) return send(res, 409, { error: 'Terminal session changed. Input was not sent.' });
        if (typeof data.input !== 'string' || data.input.length > 10000) throw new Error('Terminal input must be under 10000 characters.');
        terminal.process.write(data.input); return send(res, 200, { accepted: data.input.length });
      }
      if (req.method === 'POST' && pathname === '/api/terminal/resize') {
        const { cols, rows } = await body(req);
        if (!Number.isInteger(cols) || cols < 20 || cols > 400 || !Number.isInteger(rows) || rows < 5 || rows > 150) throw new Error('Invalid terminal dimensions.');
        if (terminal?.exitCode === null) terminal.process.resize(cols, rows);
        return send(res, 200, { cols, rows });
      }
      if (req.method === 'GET' && pathname === '/api/terminal/output') {
        if (!terminal) return send(res, 200, { running: false, output: '', cursor: 0, exitCode: null });
        const requested = Number(url.searchParams.get('cursor') || 0), start = Math.max(terminal.cursor, Number.isSafeInteger(requested) ? requested : 0);
        return send(res, 200, { id: terminal.id, account: terminal.account, running: terminal.exitCode === null, output: terminal.output.slice(start - terminal.cursor), cursor: terminal.cursor + terminal.output.length, exitCode: terminal.exitCode });
      }
      if (req.method === 'POST' && pathname === '/api/terminal/stop') {
        await terminalStart;
        if (terminal?.exitCode === null) terminal.process.kill(); terminal = undefined; return send(res, 200, { stopped: true });
      }
      if (req.method === 'POST' && pathname === '/api/approval') {
        const data = await body(req), approval = approvals.get(data.id);
        if (!approval || typeof data.allow !== 'boolean') return send(res, 404, { error: 'Approval expired or invalid.' });
        approval.resolve(data.allow); return send(res, 200, { resolved: true });
      }
      if (req.method === 'POST' && pathname === '/api/cancel') {
        const data = await body(req); jobs.get(data.id)?.controller.abort(new Error('Cancelled from dashboard.')); return send(res, 200, { cancelled: true });
      }
      if (pathname === '/api/preferences' && req.method === 'GET') return send(res, 200, { appearance: await getAppearance(), persisted: Boolean(preferencesHome) });
      if (pathname === '/api/preferences' && req.method === 'PUT') { const data = await body(req); return send(res, 200, { appearance: await putAppearance(data.appearance), persisted: Boolean(preferencesHome) }); }
      if (pathname === '/api/ui-state' && req.method === 'GET') return send(res, 200, await loadUiState(root));
      if (pathname === '/api/ui-state' && req.method === 'PATCH') return send(res, 200, await updateUiState(root, await body(req)));
      if (pathname.startsWith('/api/teams/') && (req.method === 'GET' || req.method === 'PUT')) {
        const name = safeName(decodeURIComponent(pathname.slice('/api/teams/'.length)));
        if (req.method === 'GET') return send(res, 200, await loadWorkflow(root, name));
        const data = await body(req);
        return send(res, 200, await saveTeam({ root, workflow: { ...(data.workflow || {}), name }, overwrite: data.overwrite === true }));
      }
      if (req.method === 'POST' && (pathname === '/api/run' || pathname === '/api/memory/distill')) {
        const data = await body(req);
        const distill = pathname === '/api/memory/distill';
        // Running a board card: the agent's task comes from the card, never from the page.
        let boardCard = null;
        if (!distill && data.boardTask !== undefined) {
          if (typeof data.agent !== 'string' || data.team !== undefined || data.agents !== undefined) throw new Error('Run a card with one agent.');
          await loadAgent(root, data.agent);
          if ([...jobs.values()].some(j => j.status === 'running')) throw Object.assign(new Error('Wait for or cancel the active dashboard task.'), { status: 409 });
          boardCard = await startBoardTask(root, data.boardTask, data.agent);
          data.task = boardTaskPrompt(boardCard);
        }
        if (!distill && (typeof data.task !== 'string' || !data.task.trim() || data.task.length > 30000)) throw new Error('Provide a task under 30000 characters.');
        const reviewedPlan = data.reviewedPlan === undefined || distill ? null : await reviewedPlanFor(root, data.reviewedPlan, data.team);
        const job = await launchJob('task', async ({ id, job, controller, approve }) => {
          const options = { root, accountHome, task: data.task, signal: controller.signal, approve, commandMode: data.sandboxImage ? 'docker' : undefined, sandboxImage: data.sandboxImage, onEvent: event => { job.events.push(event); if (job.events.length > 300) job.events.shift(); trackStep(job, event); } };
          if (distill) {
            const run = await readState(root, 'runs', `${safeName(data.runId)}.json`);
            if (run.status !== 'completed') throw new Error('Memory distillation requires a completed run.');
            const agent = await loadAgent(root, run.agent);
            const provider = data.demo === true ? undefined : await routeProvider(root, agent, { providerName: data.provider, accountHome });
            return { execute: async () => {
              const draft = await draftMemory({ root, runId: data.runId, provider, demo: data.demo === true, approve, signal: controller.signal });
              job.events.push({ type: 'text', text: `Created ${draft.candidates.length} memory candidates. Review them in Memory.`, at: new Date().toISOString() });
              return { id: draft.id, status: 'completed' };
            } };
          }
          if (data.agents !== undefined && (data.agent !== undefined || data.team !== undefined)) throw new Error('Choose one agent, one team or several agents, not a mix.');
          if (data.mode === 'plan') {
            // Ticked agents limit which agents the planner may use.
            const agents = data.agents === undefined ? undefined : pickedAgentNames(data.agents, { min: 1, max: 12 });
            return { execute: () => planTask({ ...options, demo: data.demo === true, ...(agents ? { agents } : {}) }) };
          }
          if (data.agents !== undefined) {
            // Several ticked agents run as a saved team, so approvals and history work as for any team.
            const workflow = await composeTeam({ root, agents: data.agents, mode: data.teamMode ?? 'sequence' });
            job.team = teamSummary(workflow);
            return { execute: () => runWorkflow({ ...options, workflow, demo: data.demo === true, allowCommands: data.allowCommands === true }) };
          }
          if (data.team) {
            const workflow = await loadWorkflow(root, data.team);
            job.team = teamSummary(workflow);
            return { execute: () => runWorkflow({ ...options, workflow, demo: data.demo === true, allowCommands: data.allowCommands === true }) };
          }
          const agent = await loadAgent(root, data.agent);
          agent.permissions.execute = agent.permissions.execute === true && data.allowCommands === true;
          const provider = await routeProvider(root, agent, { demo: data.demo === true, accountHome });
          const config = await loadConfig(root);
          const workspace = data.worktree ? await resolveWorktree(root, data.worktree) : root;
          const execution = () => runAgent({ ...options, root: workspace, stateRoot: root, agent, provider, resume: data.resume, maxSteps: config.limits?.maxSteps || 20, maxContextChars: config.limits?.maxContextChars || 160000 });
          // A card's run is linked to the card when it finishes, so its report is one click away.
          if (boardCard) return { execute: () => execution().then(async run => {
            const human = { kind: 'human', id: 'local-user' };
            const fresh = await getBoardTask(root, boardCard.id, human).catch(() => null);
            if (fresh && fresh.runId !== run.id) await updateBoardTask(root, boardCard.id, { revision: fresh.revision, runId: run.id }, human).catch(() => {});
            return run;
          }) };
          return { execute: execution };
        });
        if (reviewedPlan) await decidePlan(root, reviewedPlan.id, 'accepted', { job: job.id });
        else if (!distill && typeof data.team === 'string') await markPlanRun(root, data.team, { job: job.id, via: 'tasks' }).catch(() => {});
        return send(res, 202, { id: job.id });
      }
      return send(res, 404, { error: 'Unknown endpoint.' });
    } catch (e) { if (!res.headersSent) send(res, Number.isInteger(e.status) && e.status >= 400 && e.status < 500 ? e.status : 400, { error: e.message, ...(e.consent ? { consent: e.consent } : {}) }); else res.destroy(); }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  let closePromise;
  return { server, token, url: `${origin}/#${token}`, close() {
    return closePromise ||= (async () => {
      closing = true;
      hub.close();
      // Cancellation must reach in-flight requests synchronously; anything
      // awaited comes after these aborts.
      for (const controller of requestControllers) controller.abort();
      for (const job of jobs.values()) job.controller.abort();
      for (const approval of approvals.values()) approval.resolve(false);
      const codeMapClosed = closeAllCodeMapSessions();
      await terminalStart;
      if (terminal?.exitCode === null) terminal.process.kill();
      terminal = undefined;
      await new Promise(resolve => server.close(resolve));
      // Drain requests that were preparing an execution when shutdown began.
      for (const job of jobs.values()) job.controller.abort();
      await Promise.allSettled([...executions, codeMapClosed]);
    })();
  } };
}
