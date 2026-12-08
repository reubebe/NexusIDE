import { createWorkbench, taskActivity } from './workbench.js';
import { createApprovalView } from './approvals.js';
import { createFoundry } from './foundry.js';
import { createCoordination } from './coordination.js';
import { createStudio } from './studio.js';
import { createMotionStudio } from './motion.js';
import { createFileEditor, createFileBrowser } from './file-editor.js';
import { createAgentEditor } from './agent-editor.js';
import { renderWhenChanged } from './render-cache.js';
import { createProviderPicker } from './provider-picker.js';
import { createProviderKeys } from './provider-keys.js';
import { createCodeMap } from './code-map.js';
import { createVisualizations } from './visualizations.js';
import { createTerminalView } from './terminal-view.js';
import { createCliAccounts } from './cli-accounts.js';
import { createChat } from './chat.js';
import { createAppearance } from './appearance.js';
import { THEMES } from './themes.js';
import { createShell } from './shell.js';
import { createHome } from './home.js';
import { createTeams } from './teams.js';
import { createBoard } from './board.js';
import { createReview } from './review.js';
import { createSandboxSettings } from './sandbox-settings.js';
import { meterFrom, meterText } from './meter.js';
const $ = id => document.getElementById(id);
const initialToken = location.hash.slice(1);
if (/^[a-f0-9]{64}$/.test(initialToken)) { sessionStorage.setItem('nexus-token', initialToken); history.replaceState(null, '', '/'); }
const token = sessionStorage.getItem('nexus-token') || '';
let state, activeJob, pickedAgents = [];
// Shell parts are created once their dependencies exist; showTab may run first.
let shell, home, teams, projectConfig = null, usageFor = null;
const appearance = createAppearance({ api, notice: message => { $('notice').textContent = message; } });
// Project UI state (last view, open conversation, drafts) saved through the
// local runtime: the desktop web view keeps no browser storage between launches.
const saveUiState = (() => {
  let pending = {}, timer;
  return patch => {
    pending = { ...pending, ...patch, ...(patch.drafts || pending.drafts ? { drafts: { ...pending.drafts, ...patch.drafts } } : {}) };
    clearTimeout(timer);
    timer = setTimeout(() => { const body = pending; pending = {}; api('ui-state', 'PATCH', body).catch(error => { $('notice').textContent = `Workspace state was not saved: ${error.message}`; }); }, 500);
  };
})();
const skillAudits = new Map(), deepSkillAudits = new Map(), deepSkillBusy = new Set();
let selectedRun, memoryOffset = 0, memoryRequest = 0, editingMemory, projectMemories = [];
let memoryLoaded = false, lastMemoryJobKey = '';
let memoryEditDirty = false, memoryBusy = false, memoryTotal = 0, memoryPageCount = 0;
let draftRequest = 0, draftReviewBusy = false, distillBusy = false, runRequest = 0;
let draftOffset = 0, draftTotal = 0, draftPageCount = 0;
let projectMemoryRequest = 0, projectMemoryOffset = 0, projectMemoryTotal = 0, projectMemoryLoading = false;
let projectMemoryError = '';
const MEMORY_PAGE_SIZE = 20;
const fileBrowser = createFileBrowser(api);
const fileEditor = createFileEditor(api);
const agentEditor = createAgentEditor(api);
window.nexusHasUnsavedChanges = () => fileEditor.dirty || agentEditor.dirty || memoryEditDirty || providerPicker.dirty || Boolean(teams?.isEditing());
function renderAgentEditor() {
  if ($('agent-editor').value !== agentEditor.draft) $('agent-editor').value = agentEditor.draft;
  $('agent-editor').disabled = agentEditor.loading;
  $('memory-loadout').disabled = agentEditor.loading || !agentEditor.name;
  $('save-agent').disabled = agentEditor.busy || !agentEditor.dirty;
  $('reload-agent').disabled = agentEditor.busy || !agentEditor.name;
  $('agent-status').textContent = agentEditor.loading ? 'Reloading agent…' : agentEditor.busy ? 'Saving agent…' : agentEditor.dirty ? 'Unsaved agent edits' : agentEditor.name ? 'No unsaved agent edits' : 'Select an agent to edit its definition.';
  // Deferred: the first call happens while this module is still loading.
  queueMicrotask(renderAgentConnections);
}
$('agent-editor').addEventListener('input', () => { agentEditor.draft = $('agent-editor').value; renderAgentEditor(); });
renderAgentEditor();
const fileStatus = document.createElement('p');
fileStatus.setAttribute('role', 'status');
$('save-file').after(fileStatus);
const reloadFile = document.createElement('button');
reloadFile.type = 'button'; reloadFile.textContent = 'Reload file';
fileStatus.after(reloadFile);
function renderFileEditor() {
  $('file-title').textContent = fileEditor.path || 'Select a file';
  $('file-content').value = fileEditor.draft;
  $('file-content').disabled = !fileEditor.path || fileEditor.loading;
  $('save-file').disabled = fileEditor.busy || !fileEditor.dirty;
  reloadFile.disabled = fileEditor.busy || !fileEditor.path;
  fileStatus.textContent = fileEditor.busy ? 'File request in progress…' : fileEditor.dirty ? 'Unsaved changes' : fileEditor.path ? 'No unsaved changes' : '';
}
$('file-content').addEventListener('input', () => { fileEditor.draft = $('file-content').value; renderFileEditor(); });
window.addEventListener('beforeunload', event => { if (window.nexusHasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; } });
renderFileEditor();
async function api(path, method = 'GET', data, { signal } = {}) {
  const response = await fetch('/api/' + path, { method, signal, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };
const action = fn => async event => { event?.preventDefault(); try { $('notice').textContent = ''; await fn(); } catch (e) { $('notice').textContent = e.message; } };
const codeMap = createCodeMap({ api, openTab: tab => showTab(tab), openSource: async (file, lines) => {
  const opening = fileEditor.open(file); renderFileEditor();
  try { await opening; showTab('files'); renderFileEditor();
    const line = Number.parseInt(lines, 10);
    if (line > 0) { const editor = $('file-content'), start = editor.value.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0); editor.focus(); editor.setSelectionRange(start, start); editor.scrollTop = Math.max(0, (line - 4) * 20); }
  } finally { renderFileEditor(); }
} });
const visualizations = createVisualizations({ api });
const titles = { home: 'Home', chat: 'Conversations', files: 'Files', 'code-map': 'Code map', terminal: 'Terminal', agents: 'Agents & teams', workspace: 'Tasks', review: 'Review', board: 'Task board', history: 'Run library', memory: 'Memory', sessions: 'Imported sessions', foundry: 'Skill Foundry', studio: 'Studio', visualizations: 'Visualizations', settings: 'Connections', appearance: 'Appearance', about: 'About NexusIDE' };
// Counts view changes so the launch restore never overrides a view the person
// chose while the app was still loading.
let viewChanges = 0;
function showTab(tab) {
  if (!Object.hasOwn(titles, tab)) return;
  viewChanges++;
  if (tab !== 'visualizations') visualizations.suspend();
  if (tab === 'chat') action(() => chat.show())(); else chat.hide();
  for (const section of document.querySelectorAll('.tab')) section.hidden = section.id !== tab;
  for (const b of document.querySelectorAll('[data-tab]')) {
    b.classList.toggle('active', b.dataset.tab === tab);
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  $('page-title').textContent = titles[tab];
  $('app-shell').dataset.view = tab;
  shell?.viewChanged(tab);
  // Whether replies are live depends on the view, so the status bar follows it.
  if (state) shell?.updateStatus({ state, config: projectConfig, demo: currentDemo() });
  saveUiState({ lastView: tab });
  if (tab === 'home') { home?.show(); loadProjectConfig(); }
  if (tab === 'settings') { loadProjectConfig(); action(() => sandboxSettings.load())(); }
  if (tab === 'foundry') action(() => foundry.load())();
  if (tab === 'settings') action(() => providerKeys.load())();
  if (tab === 'board') action(() => board.load())();
  if (tab === 'review') action(() => review.load())();
  if (tab === 'sessions') action(() => coordination.sessionList())();
  if (tab === 'studio') action(() => studio.load())();
  if (tab === 'terminal') requestAnimationFrame(() => terminalView.resize());
  if (tab === 'files') action(() => loadFiles())();
  if (tab === 'memory') action(() => refreshMemories())();
  if (tab === 'code-map') codeMap.load();
  if (tab === 'visualizations') { visualizations.load(); visualizations.resume(); }
}
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => showTab(button.dataset.tab);
createWorkbench({ showTab, titles, themeControl: appearance.themeSelect(), actions: [
  { id: 'new-conversation', label: 'New conversation', run: () => chat.compose().catch(error => { $('notice').textContent = error.message; }) },
  { id: 'toggle-sidebar', label: 'Toggle sidebar (⌘B)', run: () => shell.toggleSidebar() },
  { id: 'toggle-inspector', label: 'Toggle inspector (⌘⇧I)', run: () => shell.toggleInspector() },
  { id: 'toggle-terminal', label: 'Toggle terminal dock (⌘J)', run: () => shell.toggleDock() },
  { id: 'focus-mode', label: 'Toggle focus mode', run: () => shell.toggleFocus() },
  ...(window.nexusDesktop?.canSwitch ? [{ id: 'open-project', label: 'Open another project…', run: () => window.nexusDesktop.openProject() }] : []),
  { id: 'theme-system', label: 'Theme: System', run: () => appearance.set({ theme: 'system' }) },
  ...THEMES.map(theme => ({ id: `theme-${theme.id}`, label: `Theme: ${theme.name}`, run: () => appearance.set({ theme: theme.id }) })),
] });
const decideApproval = async (id, allow) => { await api('approval', 'POST', { id, allow }); await refresh(); };
// The inspector repeats pending approvals with their exact request, so they
// stay reachable from any view. Decisions use the same endpoint as Tasks.
const renderInspectorApprovals = createApprovalView({
  container: $('inspector-approvals'), summary: $('inspector-approval-status'), review: $('inspector-review'),
  showWorkspace: () => shell?.showInspector('activity'), fallback: $('inspector-job-status'), decide: decideApproval,
  notice: message => { $('notice').textContent = message; },
});
const renderApprovals = createApprovalView({
  container: $('approvals'), summary: $('approval-status'), review: $('review-approvals'),
  showWorkspace: () => showTab('workspace'), fallback: $('task-status'),
  decide: async (id, allow) => { await api('approval', 'POST', { id, allow }); await refresh(); },
  notice: message => { $('notice').textContent = message; },
});
const terminalView = createTerminalView({ api, notice: message => { $('notice').textContent = message; } });
const foundry = createFoundry({api,notice:message=>{$('notice').textContent=message;}});
async function openRunRecord(id){const run=await api('runs/'+encodeURIComponent(id));selectedRun=run;$('transcript').textContent=JSON.stringify(run,null,2);renderDistillButton();showTab('history');}
const chat = createChat({ api, token, notice: message => { $('notice').textContent = message; }, openRun: openRunRecord, openTab: tab => showTab(tab),
  onThreads: threads => { shell?.renderRecent(threads); home?.setThreads(threads); },
  onOpenThread: id => { saveUiState({ lastThread: id }); document.querySelector('#chat .chat-layout').classList.remove('show-side'); $('chat-side-toggle').setAttribute('aria-expanded', 'false'); },
  onDraftChange: (id, text) => saveUiState({ drafts: { [id]: text.slice(0, 20000) } }) });
shell = createShell({ api, terminal: terminalView, notice: message => { $('notice').textContent = message; },
  onNewConversation: () => chat.compose().catch(error => { $('notice').textContent = error.message; }),
  onOpenThread: id => chat.openThread(id) });
teams = createTeams({ api, notice: message => { $('notice').textContent = message; }, runTeam: name => {
  $('use-team').checked = false; updateTeamPicker();
  $('agent-select').value = 'team:' + name; showTab('workspace'); $('task').focus();
} });
home = createHome({ api, chat, showTab, openRun: openRunRecord, saveUiState, appearance, desktop: window.nexusDesktop,
  notice: message => { $('notice').textContent = message; },
  runTeam: async (name, task, demo) => { const result = await api('run', 'POST', { team: name, task, demo, allowCommands: false }); activeJob = result.id; showTab('workspace'); await refresh(); } });
appearance.onChange(({ terminal }) => terminalView.setTheme(terminal));
appearance.mountSettings($('appearance'));
$('chat-side-toggle').onclick = () => {
  const layout = document.querySelector('#chat .chat-layout'), open = !layout.classList.contains('show-side');
  layout.classList.toggle('show-side', open); $('chat-side-toggle').setAttribute('aria-expanded', String(open));
  if (open) $('chat-search').focus();
};
async function loadProjectConfig() {
  try { projectConfig = await api('config'); await home?.refreshConfig(); } catch { /* keep the last known configuration */ }
  // The status bar may have been drawn before the configuration arrived.
  if (state) shell?.updateStatus({ state, config: projectConfig, demo: currentDemo() });
}
// Which demo switch applies depends on the view; the status bar shows it.
function currentDemo() {
  const view = $('app-shell').dataset.view;
  return view === 'chat' ? $('chat-demo').checked : view === 'workspace' ? $('demo').checked : view === 'home' ? $('home-demo').checked : undefined;
}
// The status bar says whether replies are live, so it follows the demo switches at once.
for (const id of ['chat-demo', 'demo', 'home-demo']) document.getElementById(id)?.addEventListener('change', () => { if (state) shell?.updateStatus({ state, config: projectConfig, demo: currentDemo() }); });
function renderInspector(job, activity) {
  $('inspector-job-status').textContent = job ? `${activity.status}${job.team ? ` · ${job.team.name}` : ''}` : 'No task has run in this session.';
  renderWhenChanged($('inspector-events'), JSON.stringify(activity.actions), () => $('inspector-events').replaceChildren(...activity.actions.slice(-8).map(item => {
    const row = node('li'); row.dataset.outcome = item.outcome; row.append(node('span', item.label));
    if (item.at) { const time = node('time', new Date(item.at).toLocaleTimeString()); time.dateTime = item.at; row.append(time); }
    return row;
  })));
  $('inspector-evidence').textContent = job ? activity.evidence : '';
  const teamKey = JSON.stringify([job?.team ? [job.id, job.status, job.events.length, job.stepDetails, job.status === 'running' ? Math.floor(Date.now() / 5000) : 0] : null, state.approvals.map(a => a.id), state.agents.map(a => [a.name, a.permissions])]);
  renderWhenChanged($('inspector-team-body'), teamKey, () => teams.renderInspector($('inspector-team-body'), job?.team ? job : null, state.approvals, state.agents));
  const route = projectConfig?.routes?.default, provider = route && projectConfig.providers?.[route];
  const context = [['Folder', state.root], ['Agents', String(state.agents.length)], ['Teams', String(state.teams.filter(f => f.endsWith('.json')).length)], ['Skills', String(state.skills.length)],
    ['Memories', String(Array.isArray(state.memories) ? state.memories.length : 0)], ['Default route', provider ? `${route}${provider.model ? ` · ${provider.model}` : ''}` : 'None set'], ['Tasks demo', $('demo').checked ? 'On (scripted)' : 'Off (live model)']];
  renderWhenChanged($('inspector-context-list'), JSON.stringify(context), () => $('inspector-context-list').replaceChildren(...context.flatMap(([term, value]) => [node('dt', term), node('dd', value)])));
  // Usage comes from the run record itself; nothing is estimated here.
  if (job && job.status !== 'running' && job.result && usageFor !== job.result) {
    usageFor = job.result;
    if (job.team) $('inspector-usage').textContent = 'Team runs record usage for each step. Open the steps in the Run library.';
    else api('runs/' + encodeURIComponent(job.result)).then(run => {
      const usage = run.usage;
      $('inspector-usage').textContent = !usage ? 'This run did not record usage.'
        : usage.reported === false ? `${run.provider} did not report complete usage. Recorded so far: ${usage.input} input and ${usage.output} output tokens.`
        : `${usage.input.toLocaleString()} input and ${usage.output.toLocaleString()} output tokens, reported by ${run.provider}.${Number.isFinite(usage.estimatedCost) ? ` Estimated cost $${usage.estimatedCost.toFixed(4)} from your configured rates.` : ''}`;
    }).catch(() => { $('inspector-usage').textContent = 'Usage for the last run could not be read.'; });
  }
}
const coordination = createCoordination({api,openRun:openRunRecord,notice:message=>{$('notice').textContent=message;},handoff:task=>{$('task').value=task;showTab('workspace');$('task').focus();}});
const sandboxSettings = createSandboxSettings({ api });
// Task board and Review Center.
const board = createBoard({ api, notice: message => { $('notice').textContent = message; }, openRun: openRunRecord, agents: () => state?.agents || [], followJob: id => { activeJob = id; showTab('workspace'); refresh().catch(error => { $('notice').textContent = error.message; }); } });
const review = createReview({ api, notice: message => { $('notice').textContent = message; }, decideApproval, openRun: openRunRecord,
  runPlan: async plan => { const result = await api('run', 'POST', { team: plan.name, task: plan.task, demo: plan.demo, allowCommands: false, reviewedPlan: plan.id }); activeJob = result.id; showTab('workspace'); await refresh(); },
  followJob: id => { activeJob = id; showTab('workspace'); refresh().catch(error => { $('notice').textContent = error.message; }); },
  onCount: n => { const badge = $('review-count'); badge.hidden = !n; badge.replaceChildren(String(n)); if (n) { const hidden = document.createElement('span'); hidden.className = 'visually-hidden'; hidden.textContent = ' waiting'; badge.append(hidden); } } });
const studio = createStudio({api,token,notice:message=>{$('notice').textContent=message;}});
if (initialToken === 'about') showTab('about');
const motionStudio = createMotionStudio({api,token,notice:message=>{$('notice').textContent=message;}});
createCliAccounts({ api, onConnected: () => providerPicker.loadConfig(), terminal: terminalView, showTerminal: () => showTab('terminal'), notice: message => { $('notice').textContent = message; } });
function render() {
  $('app-version').textContent = `NexusIDE v${state.version}`;
  $('about-version').textContent = `Version ${state.version} · Development build`;
  $('stats').replaceChildren(...[[state.agents.length, 'AVAILABLE AGENTS'], [state.runs.length, 'RUN RECORDS'], [state.skills.length, 'INSTALLED SKILLS']].map(([count, label]) => { const n = node('div', undefined, 'stat'); n.append(node('strong', count), node('span', label)); return n; }));
  const selected = $('agent-select').value;
  const nextOptionsKey = JSON.stringify([state.agents.map(a => a.name), state.teams]);
  renderWhenChanged($('agent-select'), nextOptionsKey, () => {
    $('agent-select').replaceChildren(...state.agents.map(a => { const o = node('option', a.name); o.value = a.name; return o; }), ...state.teams.map(t => { const name = t.slice(0, -5), o = node('option', 'Team · ' + name); o.value = 'team:' + name; return o; }));
    if ([...$('agent-select').options].some(o => o.value === selected)) $('agent-select').value = selected;
  });
  renderTeamPicker();
  renderMemoryAgentOptions();
  providerPicker.setAgents(state.agents);
  renderWhenChanged($('agent-cards'), JSON.stringify(state.agents), () => $('agent-cards').replaceChildren(...state.agents.map(a => { const card = node('button', undefined, 'agent-card'); card.append(node('h3', a.name), node('p', a.instructions.slice(0, 125)), node('small', Object.entries(a.permissions).filter(([,v]) => v).map(([k]) => k).join(' · '))); card.onclick = action(async () => { agentEditor.select(a); renderAgentEditor(); renderLoadout(a); await loadProjectMemories(true); }); return card; })));
  renderWhenChanged($('history-list'), JSON.stringify(state.runs), () => $('history-list').replaceChildren(...state.runs.map(r => { const row = node('div', undefined, 'row'), b = node('button', r.agent + ' · ' + r.status); b.onclick = action(async () => { const request = ++runRequest; selectedRun = undefined; renderDistillButton(); const run = await api('runs/' + r.id); if (request !== runRequest) return; selectedRun = run; $('transcript').textContent = JSON.stringify(run, null, 2); renderDistillButton(); }); row.append(b, node('small', new Date(r.started).toLocaleString())); return row; })));
  renderDistillButton();
  renderWhenChanged($('skills'), JSON.stringify([state.skills, [...skillAudits], [...deepSkillAudits], [...deepSkillBusy]]), () => $('skills').replaceChildren(...state.skills.map(s => {
    const n = node('div', undefined, 'row'), audit = node('button', 'Audit skill');
    audit.type = 'button';
    audit.setAttribute('aria-label', `Audit ${s.name}`);
    audit.onclick = action(async () => {
      skillAudits.set(s.name, await api('skills/audit?name=' + encodeURIComponent(s.name)));
      render();
    });
    n.append(node('strong', s.name), node('p', s.description), audit);
    const deep = node('button', 'Deeper review', 'text-button');
    deep.onclick = action(async () => {
      const options = { ...JSON.parse($('deep-scan-options').value), command: $('deep-scan-command').value, network: $('deep-scan-network').checked };
      if (!window.confirm('Run this scanner on a saved copy of ' + s.name + '?\n' + JSON.stringify(options, null, 2))) return;
      deepSkillBusy.add(s.name); render();
      try {
        const report = await api('skills/deep-audit', 'POST', { name: s.name, options, approved: true });
        deepSkillAudits.set(s.name, report);
        $('notice').textContent = `Deeper review: ${report.deeper.status} · ${report.deeper.verdict}. Review coverage and findings; this is not safety certification.`;
      } finally { deepSkillBusy.delete(s.name); render(); }
    });
    deep.disabled = deepSkillBusy.has(s.name); if (deep.disabled) deep.textContent = 'Reviewing…';
    n.append(deep);
    if (deepSkillAudits.has(s.name)) { const details = node('details'); details.append(node('summary', 'Deeper review report'), node('pre', JSON.stringify(deepSkillAudits.get(s.name), null, 2))); n.append(details); }

    if (skillAudits.has(s.name)) {
      const report = skillAudits.get(s.name);
      if (!report.scan) n.append(node('p', 'Could not verify stored skill: ' + report.error));
      else {
        const { scan } = report, coverage = scan.coverage;
        n.append(node('p', 'Stored contents match the saved record. This does not authenticate the publisher.'),
          node('p', `Checked ${coverage.inspectedFiles} of ${coverage.totalFiles} files as text. ${scan.counts.high} high and ${scan.counts.medium} medium indicators.`),
          node('small', scan.note));
        if (coverage.truncated) n.append(node('p', 'Finding limit reached. The report is incomplete.'));
        if (coverage.skipped.length) n.append(node('p', 'Skipped resources: ' + coverage.skipped.map(f => `${f.file} (${f.reason})`).join(', ')));
        if (scan.findings.length) {
          const detail = node('details'), list = node('ul');
          detail.append(node('summary', 'Review indicators'));
          list.append(...scan.findings.map(f => node('li', `${f.severity} · ${f.file}:${f.line} — ${f.title}`)));
          detail.append(list); n.append(detail);
        }
      }
    }
    return n;
  })));
  const taskJobs = state.jobs.filter(j => !j.kind || j.kind === 'task');
  const job = taskJobs.find(j => j.id === activeJob) || taskJobs.at(-1);
  if (job) { activeJob = job.id; $('activity').textContent = `Task status: ${job.status}\n\n` + job.events.map(e => e.type === 'text' ? e.text : e.type === 'tool-result' ? `${e.name}: ${e.content}` : `[${e.step || ''} ${e.type}] ${e.name || e.status || ''}`).join('\n\n') + (job.error ? '\nError: ' + job.error : '') + (job.plan ? '\nPlan saved. Open Review to read it, add notes, run it or ask for a revised plan.\n' + JSON.stringify(job.plan, null, 2) : ''); }
  const activity = taskActivity(job, state.approvals.length);
  if ($('task-status').textContent !== activity.status) $('task-status').textContent = activity.status;
  $('task-status').dataset.status = job?.status || 'ready';
  $('task-evidence').textContent = activity.evidence;
  // The meter for the current task: context, tokens, cost and time.
  const meterState = job ? meterFrom(job.events) : null;
  const meterLine = meterState ? meterText(job.status === 'running' ? meterState : { ...meterState, finishedAt: meterState.lastAt }, { running: job.status === 'running' }) : '';
  if ($('task-meter').textContent !== meterLine) $('task-meter').textContent = meterLine;
  $('task-meter').hidden = !meterLine;
  if ($('inspector-meter').textContent !== meterLine) $('inspector-meter').textContent = meterLine;
  $('inspector-meter').hidden = !meterLine;
  renderWhenChanged($('activity-timeline'), JSON.stringify(activity.actions), () => {
    $('activity-timeline').replaceChildren(...activity.actions.map(item => {
      const row = node('li'); row.dataset.outcome = item.outcome;
      const label = node('span', item.label); row.append(label);
      if (item.at) { const time = node('time', new Date(item.at).toLocaleTimeString()); time.dateTime = item.at; row.append(time); }
      return row;
    }));
  });
  document.querySelector('.activity-details summary').textContent = activity.omitted ? `Full activity and model responses (${activity.omitted} earlier events)` : 'Full activity and model responses';
  [...document.querySelectorAll('.run-path li')].forEach((step, index) => {
    step.classList.toggle('active', index === activity.progress);
    if (index === activity.progress) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current');
  });
  $('cancel').disabled = !job || job.status !== 'running';
  const lastEvent = job?.events.at(-1);
  if (job?.status === 'running' && lastEvent?.type === 'model-request') {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(lastEvent.at)) / 1000));
    $('activity').textContent += `\n\nWaiting for ${lastEvent.model} · ${seconds}s elapsed. You can cancel this task.`;
  }
  $('run-form').querySelector('[type="submit"]').disabled = state.jobs.some(j => j.status === 'running');
  planButton.disabled = state.jobs.some(j => j.status === 'running');
  renderApprovals(state.approvals);
  review.setApprovals(state.approvals);
  renderInspectorApprovals(state.approvals); $('inspector-approvals-empty').hidden = state.approvals.length > 0;
  shell.updateStatus({ state, config: projectConfig, demo: currentDemo() });
  teams.update(state); home.update(state);
  renderInspector(job, activity);
  const memoryJobKey = JSON.stringify(state.jobs.map(j => [j.id, j.status]));
  if (memoryLoaded && lastMemoryJobKey && memoryJobKey !== lastMemoryJobKey && !$('memory').hidden) action(() => refreshDrafts())();
  lastMemoryJobKey = memoryJobKey;
}
async function refresh() { state = await api('state'); render(); renderAgentConnections(); chat.update(state); motionStudio.update(state.jobs); await studio.update(state.jobs); }
const layerLabels = { L1: 'Facts & decisions', L2: 'Summary', L3: 'Preference' };
function memoryOption(value, text) { const option = node('option', text); option.value = value; return option; }
function memoryLabel(text, input) { const label = node('label', text); label.append(input); return label; }
function memoryDate(value) { return value ? new Date(value).toLocaleString() : 'Never'; }
function localDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function expiryValue(value) { return value ? new Date(value).toISOString() : null; }
function populateCategories(select, layer, selected) {
  const categories = layer === 'L2' ? ['summary'] : layer === 'L3' ? ['preference'] : ['fact', 'decision', 'constraint', 'procedure'];
  select.replaceChildren(...categories.map(category => memoryOption(category, category[0].toUpperCase() + category.slice(1))));
  if (categories.includes(selected)) select.value = selected;
}
function renderMemoryAgentOptions() {
  for (const id of ['memory-owner', 'memory-search-agent', 'memory-filter-agent']) {
    const select = $(id), selected = select.value;
    renderWhenChanged(select, JSON.stringify(state.agents.map(a => a.name)), () => {
      select.replaceChildren(...(id === 'memory-owner' ? [] : [memoryOption('', 'Project only')]), ...state.agents.map(a => memoryOption(a.name, a.name)));
      if ([...select.options].some(o => o.value === selected)) select.value = selected;
    });
  }
}
function memorySource(memory) {
  const provenance = memory.provenance;
  const source = provenance?.runId ? `Run ${provenance.runId}` : memory.source || 'User';
  return `${source} · Revision ${memory.revision || 1} · ${memory.status || 'active'}`;
}
function updateMemoryControls() {
  const locked = Boolean(editingMemory) || memoryBusy;
  for (const id of ['memory-filter-agent', 'memory-filter-layer', 'memory-filter-status', 'memory-refresh']) $(id).disabled = locked;
  for (const button of $('memories').querySelectorAll('[data-memory-record-action]')) button.disabled = locked;
  $('memory-previous').disabled = locked || memoryOffset === 0;
  $('memory-next').disabled = locked || memoryOffset + memoryPageCount >= memoryTotal;
}
function closeMemoryEditor(form) {
  editingMemory = undefined; memoryEditDirty = false; form.remove(); updateMemoryControls();
}
function appendEvidence(parent, evidence) {
  for (const item of evidence || []) {
    const quote = node('blockquote', item.quote, 'memory-evidence');
    quote.append(node('cite', `Message ${item.messageIndex + 1}`));
    parent.append(quote);
  }
}
function memoryRecord(memory, { editable = false } = {}) {
  const article = node('article', undefined, 'memory-record');
  const meta = node('div', undefined, 'memory-meta');
  meta.append(node('span', `${memory.layer || 'L1'} · ${memory.category || 'fact'}`, 'soft-pill'), node('span', memory.scope === 'agent' ? `Private to ${memory.agent}` : 'Project'));
  article.append(meta, node('p', memory.text, 'memory-text'), node('p', memorySource(memory), 'helper'));
  if (memory.textTruncated) article.append(node('p', 'Text shortened to fit the recall budget. Open Saved memories to read the full record.', 'helper'));
  const details = node('details'), summary = node('summary', 'Source & history');
  details.append(summary, node('p', `Created ${memoryDate(memory.created)}${memory.updated ? ' · Updated ' + memoryDate(memory.updated) : ''}`, 'helper'), node('p', `Expires: ${memoryDate(memory.expiresAt)}${memory.lastUsed ? ' · Last recalled ' + memoryDate(memory.lastUsed) : ''}`, 'helper'));
  if (memory.expiresAt && Date.parse(memory.expiresAt) <= Date.now()) details.append(node('p', 'Expired memories are excluded from recall.', 'helper'));
  appendEvidence(details, memory.provenance?.evidence);
  if (editable) {
    const historyButton = node('button', 'View revisions', 'text-button'), history = node('div');
    let historyOffset = 0;
    historyButton.type = 'button'; historyButton.onclick = action(async () => {
      if (historyButton.disabled) return;
      historyButton.disabled = true;
      try {
        const { versions } = await api(`memory/${encodeURIComponent(memory.id)}/history?offset=${historyOffset}&limit=50`);
        history.append(...versions.map(v => { const row = node('div', undefined, 'memory-version'); row.append(node('small', `Revision ${v.revision || 1} · ${v.status || 'active'} · ${memoryDate(v.updated || v.created)}`), node('p', v.text)); return row; }));
        historyOffset += versions.length;
        historyButton.hidden = versions.length < 50; historyButton.textContent = 'Load older revisions';
      } finally { historyButton.disabled = false; }
    });
    details.append(historyButton, history);
  }
  article.append(details);
  if (editable) {
    const controls = node('div', undefined, 'editor-actions'), edit = node('button', 'Edit', 'text-button'), archive = node('button', memory.status === 'archived' ? 'Restore' : 'Archive', 'text-button');
    edit.type = archive.type = 'button'; edit.dataset.memoryRecordAction = archive.dataset.memoryRecordAction = '';
    edit.onclick = action(async () => { if (editingMemory || memoryBusy) throw new Error('Save or cancel the open memory edit first.'); editingMemory = memory.id; openMemoryEditor(article, memory); updateMemoryControls(); });
    archive.onclick = action(async () => {
      if (editingMemory || memoryBusy) throw new Error('Finish the current memory change first.');
      memoryBusy = true; updateMemoryControls();
      try { await api(`memory/${encodeURIComponent(memory.id)}`, 'PATCH', { expectedRevision: memory.revision || 1, status: memory.status === 'archived' ? 'active' : 'archived' }); await refreshMemories(); }
      catch (e) { throw new Error(`${e.message} Refresh saved memories to load the latest revision.`); }
      finally { memoryBusy = false; updateMemoryControls(); }
    });
    controls.append(edit, archive); article.append(controls);
  }
  return article;
}
function openMemoryEditor(article, memory) {
  article.querySelector('.memory-inline-editor')?.remove();
  const form = node('form', undefined, 'memory-inline-editor'), text = node('textarea'), fields = node('div', undefined, 'memory-fields');
  text.rows = 4; text.required = true; text.maxLength = 16000; text.value = memory.text;
  text.setAttribute('aria-label', 'Memory text');
  const layer = node('select'), category = node('select'), expiry = node('input');
  layer.append(...Object.entries(layerLabels).map(([value, label]) => memoryOption(value, `${value} · ${label}`))); layer.value = memory.layer || 'L1';
  populateCategories(category, layer.value, memory.category); layer.onchange = () => populateCategories(category, layer.value);
  expiry.type = 'datetime-local'; expiry.value = localDateTime(memory.expiresAt);
  fields.append(memoryLabel('Layer', layer), memoryLabel('Category', category), memoryLabel('Expires (optional)', expiry));
  const buttons = node('div', undefined, 'editor-actions'), save = node('button', 'Save changes', 'secondary'), cancel = node('button', 'Cancel edit', 'text-button'), error = node('p', undefined, 'helper');
  save.type = 'submit'; cancel.type = 'button'; error.setAttribute('role', 'status');
  const values = () => JSON.stringify([text.value, layer.value, category.value, expiry.value]);
  const original = values();
  form.addEventListener('input', () => { memoryEditDirty = values() !== original; });
  form.addEventListener('change', () => { memoryEditDirty = values() !== original; });
  cancel.onclick = action(async () => { closeMemoryEditor(form); await refreshMemoryList(); });
  buttons.append(save, cancel); form.append(memoryLabel('Memory', text), fields, buttons, error); article.append(form); text.focus();
  form.onsubmit = action(async () => {
    if (save.disabled) return;
    const controls = [...form.querySelectorAll('input,select,textarea,button')];
    controls.forEach(control => { control.disabled = true; }); error.textContent = '';
    try {
      await api(`memory/${encodeURIComponent(memory.id)}`, 'PATCH', { expectedRevision: memory.revision || 1, text: text.value, layer: layer.value, category: category.value, expiresAt: expiry.value === localDateTime(memory.expiresAt) ? memory.expiresAt ?? null : expiryValue(expiry.value) });
    } catch (e) { error.textContent = `${e.message} Your changes are still here. Cancel edit to reload the saved version.`; return; }
    finally { controls.forEach(control => { control.disabled = false; }); }
    closeMemoryEditor(form); await refreshMemories(); $('notice').textContent = 'Memory updated.';
  });
}
async function refreshMemoryList() {
  if (editingMemory) return;
  const request = ++memoryRequest;
  const params = new URLSearchParams({ status: $('memory-filter-status').value, offset: String(memoryOffset), limit: String(MEMORY_PAGE_SIZE) });
  if ($('memory-filter-agent').value) params.set('agent', $('memory-filter-agent').value);
  if ($('memory-filter-layer').value) params.set('layer', $('memory-filter-layer').value);
  const { memories, total } = await api('memory?' + params);
  if (request !== memoryRequest || editingMemory) return;
  if (!memories.length && memoryOffset > 0) { memoryOffset = Math.max(0, memoryOffset - MEMORY_PAGE_SIZE); return refreshMemoryList(); }
  $('memories').replaceChildren(...memories.map(m => memoryRecord(m, { editable: true })));
  $('memory-list-status').textContent = total ? `${total} saved ${total === 1 ? 'memory' : 'memories'}` : 'No saved memories match these filters.';
  $('memory-page').textContent = total ? `${memoryOffset + 1}–${memoryOffset + memories.length} of ${total}` : '';
  memoryTotal = total; memoryPageCount = memories.length; updateMemoryControls();
}
async function refreshDrafts() {
  const request = ++draftRequest;
  const { drafts, total } = await api(`memory/drafts?offset=${draftOffset}&limit=${MEMORY_PAGE_SIZE}`);
  if (request !== draftRequest) return;
  if (!drafts.length && draftOffset > 0) { draftOffset = Math.max(0, draftOffset - MEMORY_PAGE_SIZE); return refreshDrafts(); }
  draftTotal = total; draftPageCount = drafts.length;
  $('memory-draft-page').textContent = total ? `Extraction batches ${draftOffset + 1}–${draftOffset + drafts.length} of ${total}` : '';
  renderWhenChanged($('memory-drafts'), JSON.stringify([draftOffset, drafts]), () => {
    const records = drafts.flatMap(draft => (draft.candidates || []).filter(c => c.status === 'pending').map(candidate => {
      const article = node('article', undefined, 'memory-record');
      article.append(node('div', `${candidate.layer} · ${candidate.category} · Private to ${candidate.agent}`, 'memory-meta'), node('p', candidate.text, 'memory-text'), node('p', `Run ${draft.runId || draft.provenance?.runId || 'unknown'} · Proposal revision ${draft.revision}`, 'helper'));
      if (draft.provider) article.append(node('p', `Proposed by ${draft.provider.name} · ${draft.provider.model}`, 'helper'));
      appendEvidence(article, candidate.evidence);
      const controls = node('div', undefined, 'editor-actions');
      for (const [label, decision] of [['Approve memory', 'approve'], ['Reject', 'reject']]) {
        const button = node('button', label, decision === 'approve' ? 'secondary' : 'text-button'); button.type = 'button';
        button.onclick = action(async () => {
          if (draftReviewBusy) return;
          draftReviewBusy = true; updateDraftControls();
          try { await api(`memory/drafts/${encodeURIComponent(draft.id)}/review`, 'POST', { candidateId: candidate.id, decision, expectedRevision: draft.revision }); await refreshMemories(); $('notice').textContent = decision === 'approve' ? `Memory approved for ${candidate.agent}. Select that agent under Saved memories to view it.` : 'Proposal rejected.'; }
          catch (e) { await refreshDrafts(); throw e; }
          finally { draftReviewBusy = false; updateDraftControls(); }
        }); controls.append(button);
      }
      article.append(controls); return article;
    }));
    $('memory-drafts').replaceChildren(...(records.length ? records : [node('p', total > drafts.length ? 'No memories awaiting review on this page. Check other extraction batches for more proposals.' : 'No memories awaiting review.', 'helper')]));
  });
  updateDraftControls();
}
function updateDraftControls() {
  for (const button of $('memory-drafts').querySelectorAll('button')) button.disabled = draftReviewBusy;
  $('memory-refresh-drafts').disabled = draftReviewBusy;
  $('memory-draft-previous').disabled = draftReviewBusy || draftOffset === 0;
  $('memory-draft-next').disabled = draftReviewBusy || draftOffset + draftPageCount >= draftTotal;
}
function invalidateRecallPreview() {
  if ($('memory-results').childElementCount) {
    $('memory-results').replaceChildren();
    $('memory-search-status').textContent = 'Preview recall again to use the current memories and agent selection.';
  }
}
async function refreshMemories() { invalidateRecallPreview(); await Promise.all([refreshMemoryList(), refreshDrafts()]); memoryLoaded = true; }
async function loadProjectMemories(reset = false) {
  if (projectMemoryLoading && !reset) return;
  const agent = JSON.parse($('agent-editor').value);
  const request = ++projectMemoryRequest;
  if (reset) { projectMemories = []; projectMemoryOffset = 0; projectMemoryTotal = 0; }
  projectMemoryLoading = true; projectMemoryError = ''; renderLoadout(agent);
  try {
    const { memories, total } = await api(`memory?status=active&limit=100&offset=${projectMemoryOffset}`);
    if (request !== projectMemoryRequest) return;
    projectMemoryOffset += memories.length; projectMemoryTotal = total;
    projectMemories = [...new Map([...projectMemories, ...memories.filter(m => m.scope === 'project')].map(m => [m.id, m])).values()];
  } catch (error) {
    if (request === projectMemoryRequest) projectMemoryError = 'Could not load project memories. Try again.';
    throw error;
  } finally {
    if (request === projectMemoryRequest) { projectMemoryLoading = false; renderLoadout(JSON.parse($('agent-editor').value)); }
  }
}
function renderLoadout(agent) {
  const loadout = agent.memoryLoadout || {}, ids = loadout.ids || [];
  $('memory-loadout').disabled = agentEditor.loading;
  $('loadout-project').value = loadout.project || 'all'; $('loadout-items').value = loadout.maxItems ?? 8; $('loadout-chars').value = loadout.maxChars ?? 12000;
  $('loadout-selection').hidden = $('loadout-project').value !== 'selected';
  $('loadout-more').hidden = !projectMemoryLoading && !projectMemoryError && projectMemoryOffset >= projectMemoryTotal;
  $('loadout-more').disabled = projectMemoryLoading;
  $('loadout-more').textContent = projectMemoryError ? 'Retry loading memories' : 'Load more memories';
  $('loadout-status').textContent = projectMemoryLoading ? 'Loading project memories…' : projectMemoryError || `${projectMemories.length} of ${projectMemoryTotal} active project memories loaded.`;
  const options = projectMemories.map(m => memoryOption(m.id, m.text.slice(0, 150)));
  for (const id of ids) if (!projectMemories.some(m => m.id === id)) options.push(memoryOption(id, `Saved selection · ${id}`));
  $('loadout-ids').replaceChildren(...options); for (const option of $('loadout-ids').options) option.selected = ids.includes(option.value);
  for (const input of document.querySelectorAll('[data-loadout-layer]')) input.checked = (loadout.layers || ['L1', 'L2', 'L3']).includes(input.value);
}
function updateLoadout(report = true) {
  for (const input of [$('loadout-items'), $('loadout-chars')]) if (!input.validity.valid) { if (report) input.reportValidity(); return; }
  const definition = JSON.parse($('agent-editor').value);
  definition.memoryLoadout = { project: $('loadout-project').value, ids: [...$('loadout-ids').selectedOptions].map(o => o.value), layers: [...document.querySelectorAll('[data-loadout-layer]:checked')].map(input => input.value), maxItems: Number($('loadout-items').value), maxChars: Number($('loadout-chars').value) };
  $('loadout-selection').hidden = definition.memoryLoadout.project !== 'selected';
  agentEditor.draft = JSON.stringify(definition, null, 2); renderAgentEditor();
}
for (const input of $('memory-loadout').querySelectorAll('input,select')) input.onchange = action(async () => updateLoadout());
for (const input of [$('loadout-items'), $('loadout-chars')]) input.oninput = () => { try { updateLoadout(false); } catch {} };
$('loadout-more').onclick = action(async () => loadProjectMemories());
$('agent-editor').addEventListener('change', action(async () => renderLoadout(JSON.parse($('agent-editor').value))));
function renderDistillButton() { $('distill-run').disabled = distillBusy || selectedRun?.status !== 'completed' || state.jobs.some(j => j.status === 'running'); }
$('distill-run').onclick = action(async () => {
  if (distillBusy) return;
  if (selectedRun?.status !== 'completed') throw new Error('Choose a completed run first.');
  distillBusy = true; renderDistillButton();
  try {
    const result = await api('memory/distill', 'POST', { runId: selectedRun.id, demo: false });
    activeJob = result.id; showTab('workspace'); await refresh(); $('notice').textContent = 'Review the extraction request below. Proposed memories will appear in Memory after the task completes.';
  } finally { distillBusy = false; renderDistillButton(); }
});
$('memory-layer').onchange = () => populateCategories($('memory-category'), $('memory-layer').value);
$('memory-scope').onchange = () => { const privateMemory = $('memory-scope').value === 'agent'; $('memory-owner-field').hidden = !privateMemory; $('memory-owner').required = privateMemory; };
for (const id of ['memory-filter-agent', 'memory-filter-layer', 'memory-filter-status']) $(id).onchange = action(async () => {
  if (editingMemory) throw new Error('Save or cancel the open memory edit before changing filters.');
  memoryOffset = 0; await refreshMemoryList();
});
$('memory-previous').onclick = action(async () => { if (editingMemory) throw new Error('Save or cancel the open memory edit first.'); memoryOffset = Math.max(0, memoryOffset - MEMORY_PAGE_SIZE); await refreshMemoryList(); });
$('memory-next').onclick = action(async () => { if (editingMemory) throw new Error('Save or cancel the open memory edit first.'); memoryOffset += MEMORY_PAGE_SIZE; await refreshMemoryList(); });
$('memory-refresh').onclick = action(refreshMemoryList);
$('memory-refresh-drafts').onclick = action(refreshDrafts);
$('memory-draft-previous').onclick = action(async () => { if (draftReviewBusy) return; draftOffset = Math.max(0, draftOffset - MEMORY_PAGE_SIZE); await refreshDrafts(); });
$('memory-draft-next').onclick = action(async () => { if (draftReviewBusy) return; draftOffset += MEMORY_PAGE_SIZE; await refreshDrafts(); });
$('memory-search-form').onsubmit = action(async () => {
  const button = $('memory-search-form').querySelector('[type="submit"]'); if (button.disabled) return; button.disabled = true;
  try {
    const result = await api('memory/search', 'POST', { query: $('memory-query').value, agent: $('memory-search-agent').value || undefined, mode: $('memory-search-mode').value });
    $('memory-results').replaceChildren(...result.matches.map(m => memoryRecord(m)));
    $('memory-search-status').textContent = [`${result.matches.length} ${result.matches.length === 1 ? 'memory' : 'memories'} recalled · ${result.mode || $('memory-search-mode').value}`, result.warning, result.truncated ? 'Results were limited to the agent’s context budget.' : '', result.stale ? `${result.stale} memories need reindexing.` : ''].filter(Boolean).join(' ');
  } finally { button.disabled = false; }
});
$('memory-index').onclick = action(async () => {
  $('memory-index').disabled = true;
  try { const result = await api('memory/index', 'POST', {}); $('memory-search-status').textContent = `Indexed ${result.indexed} memories: ${result.embedded} updated, ${result.reused} reused.`; }
  finally { $('memory-index').disabled = false; }
});
let filePins = [];
function renderFiles() {
  const path = fileBrowser.path, query = $('file-filter').value.toLowerCase(), mode = $('file-sort').value;
  $('folder-path').textContent = path;
  $('pin-folder').textContent = filePins.includes(path) ? 'Unpin folder' : 'Pin folder';
  const files = fileBrowser.entries.map(entry => ({ entry, ...(fileBrowser.metadata || []).find(m => m.name === entry.replace(/\/$/, '')) }));
  files.sort((a, b) => Number(b.entry.endsWith('/')) - Number(a.entry.endsWith('/')) || (mode === 'size' ? (b.size || 0) - (a.size || 0) : mode === 'modified' ? (b.modified || '').localeCompare(a.modified || '') : mode === 'type' ? a.entry.split('.').at(-1).localeCompare(b.entry.split('.').at(-1)) : 0) || a.entry.localeCompare(b.entry));
  const filtered = files.filter(f => f.entry.toLowerCase().includes(query));
  $('file-list-status').textContent = `${filtered.length} of ${files.length} entries${fileBrowser.truncated ? ' · Limited to the first 500 entries; open a narrower folder.' : ''}`;
  $('file-list').replaceChildren(...filtered.map(file => {
    const entry = file.entry, b = node('button', entry, 'file-entry');
    if (file.modified) b.append(node('small', `${entry.endsWith('/') ? 'Folder' : file.size.toLocaleString() + ' bytes'} · ${new Date(file.modified).toLocaleDateString()}`));
    b.onclick = action(async () => {
      const relative = (path === '.' ? '' : path + '/') + entry.replace(/\/$/, '');
      if (entry.endsWith('/')) await loadFiles(relative);
      else {
        if (fileEditor.dirty) throw new Error('Save your changes, or use Reload file to discard them, before opening another file.');
        if (/\.(png|jpe?g|webp)$/i.test(entry)) {
          const saved = await api('artifacts', 'POST', { path: relative });
          showTab('visualizations'); await visualizations.open(saved.id); return;
        }
        const opening = fileEditor.open(relative); renderFileEditor();
        try { await opening; } finally { renderFileEditor(); }
      }
    }); return b;
  }));
  $('file-pins').replaceChildren(...filePins.map(pin => { const b = node('button', pin, 'text-button'); b.onclick = action(() => loadFiles(pin)); return b; }));
}
async function loadFiles(path = fileBrowser.path) {
  $('file-list-status').textContent = 'Loading folder…';
  if (!await fileBrowser.open(path)) return;
  filePins = (await api('file-pins')).pins;
  renderFiles();
}
$('file-filter').oninput = renderFiles;
$('file-sort').onchange = renderFiles;
$('pin-folder').onclick = action(async () => { const path = fileBrowser.path; filePins = (await api('file-pins', 'PUT', { pins: filePins.includes(path) ? filePins.filter(p => p !== path) : [...filePins, path] })).pins; renderFiles(); });
$('file-list').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...$('file-list').querySelectorAll('button')], current = buttons.indexOf(document.activeElement);
  if (!buttons.length) return;
  event.preventDefault(); const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))); buttons[index].focus();
});
$('parent-folder').onclick = action(async () => { const path = fileBrowser.path; await loadFiles(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'); });
$('save-file').onclick = action(async () => {
  const saving = fileEditor.save(); renderFileEditor();
  try { await saving; $('notice').textContent = fileEditor.dirty ? 'File saved. Newer edits are still unsaved.' : 'File saved.'; }
  finally { renderFileEditor(); }
});
reloadFile.onclick = action(async () => {
  if (fileEditor.dirty && !window.confirm('Discard unsaved changes and reload this file from disk?')) return;
  const opening = fileEditor.open(fileEditor.path, true); renderFileEditor();
  try { await opening; } finally { renderFileEditor(); }
});
$('run-form').onsubmit = action(async () => {
  const choice = $('agent-select').value, several = $('use-team').checked;
  if (several && pickedAgents.length < 2) throw new Error('Tick at least two agents, or turn off "Use several agents".');
  const target = several ? { agents: [...pickedAgents], teamMode: teamModeValue() } : choice.startsWith('team:') ? { team: choice.slice(5) } : { agent: choice };
  const result = await api('run', 'POST', { ...target, task: $('task').value, demo: $('demo').checked, allowCommands: $('commands').checked }); activeJob = result.id; await refresh();
});
const planButton = node('button', 'Plan this task first →', 'subtle'); planButton.type = 'button'; $('run-form').append(planButton);
planButton.onclick = action(async () => {
  // With agents ticked, the planner may only use those agents.
  const limited = $('use-team').checked && pickedAgents.length > 0;
  const result = await api('run', 'POST', { mode: 'plan', task: $('task').value, demo: $('demo').checked, ...(limited ? { agents: [...pickedAgents] } : {}) }); activeJob = result.id; await refresh();
});
// Several agents: the ticked agents run as one team, in the order they were ticked.
function teamModeValue() { return document.querySelector('input[name="team-mode"]:checked')?.value || 'sequence'; }
function asksFirst(agent) { return Boolean(agent && (agent.permissions?.write || agent.permissions?.execute || agent.mcp?.length || agent.applications?.length)); }
function spokenList(names) { return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`; }
function updateTeamPicker() {
  const on = $('use-team').checked, agents = state?.agents || [], count = pickedAgents.length;
  $('team-picker').hidden = !on;
  $('agent-select').disabled = on;
  for (const label of $('team-agents').children) {
    const box = label.querySelector('input'), place = pickedAgents.indexOf(box.value);
    label.querySelector('.team-order').textContent = place < 0 ? '' : String(place + 1);
    box.disabled = place < 0 && count >= 8;
  }
  const writers = pickedAgents.some(name => asksFirst(agents.find(a => a.name === name)));
  $('team-hint').textContent = count === 0 ? 'Tick two or more agents. They run in the order you tick them.'
    : count === 1 ? 'Tick at least one more agent.'
    : (teamModeValue() === 'sequence' ? `${pickedAgents.join(' → ')}: each builds on the previous report.` : `${spokenList(pickedAgents)} work separately. Steps that change files take turns.`)
      + (writers ? ' Agents that can change files ask before their step.' : '') + ' Plan this task first uses only these agents.' + (count >= 8 ? ' Eight is the most a team can take here.' : '');
}
function renderTeamPicker() {
  const names = state.agents.map(a => a.name);
  pickedAgents = pickedAgents.filter(name => names.includes(name));
  renderWhenChanged($('team-agents'), JSON.stringify(names), () => $('team-agents').replaceChildren(...names.map(name => {
    const label = node('label', undefined, 'team-agent'), box = node('input');
    box.type = 'checkbox'; box.value = name; box.checked = pickedAgents.includes(name);
    box.onchange = () => { pickedAgents = box.checked ? [...pickedAgents, name] : pickedAgents.filter(n => n !== name); updateTeamPicker(); };
    label.append(box, node('span', name), node('span', '', 'team-order'));
    return label;
  })));
  updateTeamPicker();
}
$('use-team').onchange = updateTeamPicker;
document.querySelectorAll('input[name="team-mode"]').forEach(radio => { radio.onchange = updateTeamPicker; });
$('cancel').onclick = action(async () => { await api('cancel', 'POST', { id: activeJob }); await refresh(); });
$('save-agent').onclick = action(async () => {
  if ($('save-agent').disabled) return;
  if (!$('memory-loadout').disabled) for (const input of [$('loadout-items'), $('loadout-chars')]) if (!input.reportValidity()) return;
  const saving = agentEditor.save(); renderAgentEditor();
  try { await saving; invalidateRecallPreview(); await refresh(); $('notice').textContent = agentEditor.dirty ? 'Agent saved. Newer edits are still unsaved.' : 'Agent saved.'; }
  finally { renderAgentEditor(); }
});
$('reload-agent').onclick = action(async () => {
  if ($('reload-agent').disabled) return;
  if (agentEditor.dirty && !window.confirm('Discard unsaved agent edits and reload the saved definition?')) return;
  const loading = agentEditor.reload(); renderAgentEditor();
  try { const agent = await loading; renderAgentEditor(); renderLoadout(agent); await loadProjectMemories(true); }
  finally { renderAgentEditor(); }
});
$('memory-form').onsubmit = action(async () => {
  const button = $('memory-form').querySelector('button'); if (button.disabled) return; button.disabled = true;
  try {
    const scope = $('memory-scope').value;
    await api('memory', 'POST', { text: $('memory-text').value, layer: $('memory-layer').value, category: $('memory-category').value, scope, ...(scope === 'agent' ? { agent: $('memory-owner').value } : {}), expiresAt: expiryValue($('memory-expiry').value) });
    $('memory-text').value = ''; $('memory-expiry').value = ''; await refreshMemories(); $('notice').textContent = 'Memory saved.';
  } finally { button.disabled = false; }
});
const option = (value, label) => { const o = node('option', label); o.value = value; return o; };
const providerPicker = createProviderPicker(api, renderProviders);
const providerKeys = createProviderKeys({ api, changed: () => providerPicker.refreshProviders() });
function renderProviders() {
  const picker = providerPicker, p = picker.catalog.find(p => p.id === picker.provider);
  renderWhenChanged($('provider-picker'), JSON.stringify(picker.catalog), () => {
    $('provider-picker').replaceChildren(option('', 'Choose a provider / account'), ...picker.catalog.map(p => option(p.id, `${p.label} · ${p.local ? 'local · no API key' : p.credential === 'available' ? 'key detected' : p.credential === 'placeholder' ? 'example key' : 'key needed'}`)));
  });
  $('provider-picker').value = picker.provider;
  $('provider-picker').disabled = picker.busy;
  renderWhenChanged($('model-picker'), JSON.stringify([picker.provider, p?.credential, picker.loading, picker.localService, picker.models]), () => {
    let placeholder = 'Choose a provider / account first';
    if (picker.loading) placeholder = p?.local ? 'Loading local models…' : 'Loading account models…';
    else if (p?.local) placeholder = picker.localService !== 'ready' ? 'Start Ollama, then refresh models'
      : picker.models.length ? 'Choose an installed local model' : 'No local text models installed';
    else if (p) placeholder = p.credential !== 'available' ? 'API key needed' : 'Choose a model';
    $('model-picker').replaceChildren(option('', placeholder), ...picker.models.map(id => option(id, id)), ...(!picker.loading && !p?.local && p?.credential === 'available' ? [option('__custom__', 'Enter a model ID…')] : []));
  });
  $('model-picker').value = picker.model;
  $('model-picker').disabled = picker.busy || picker.loading || (p?.local ? picker.localService !== 'ready' || !picker.models.length : p?.credential !== 'available');
  $('custom-model-label').hidden = picker.model !== '__custom__';
  if ($('custom-model').value !== picker.customModel) $('custom-model').value = picker.customModel;
  $('custom-model').disabled = picker.busy;
  renderWhenChanged($('provider-route'), JSON.stringify(picker.agents.map(a => a.name)), () => {
    $('provider-route').replaceChildren(option('default', 'Workspace default'), ...picker.agents.map(a => option(a.name, a.name)));
  });
  $('provider-route').value = picker.route;
  $('provider-route').disabled = picker.busy;
  $('provider-status').textContent = [picker.note, p?.note].filter(Boolean).join(' ');
  $('local-model-guidance').textContent = picker.localGuidance;
  $('local-model-guidance').hidden = !picker.localGuidance;
  $('provider-credential-summary').textContent = picker.credentialSummary;
  $('provider-selection-status').textContent = picker.selectionStatus;
  $('connect-provider').disabled = !picker.canConnect;
  $('refresh-providers').disabled = picker.busy || picker.refreshing || picker.loading;
  $('save-config').disabled = picker.busy || !picker.config || !picker.dirty;
  if ($('config-editor').value !== picker.draft) $('config-editor').value = picker.draft;
  $('config-status').textContent = picker.busy ? 'Saving connections…' : picker.dirty ? 'Unsaved advanced edits. Save these before choosing a model.' : picker.config ? 'Connections saved.' : 'Loading connections…';
}
$('config-editor').addEventListener('input', () => providerPicker.setDraft($('config-editor').value));
$('provider-picker').onchange = action(() => providerPicker.selectProvider($('provider-picker').value));
$('model-picker').onchange = () => { providerPicker.model = $('model-picker').value; renderProviders(); };
$('custom-model').oninput = () => { providerPicker.customModel = $('custom-model').value; renderProviders(); };
$('provider-route').onchange = () => { providerPicker.route = $('provider-route').value; renderProviders(); };
$('refresh-providers').onclick = action(async () => {
  if ($('refresh-providers').disabled) return;
  const provider = providerPicker.provider, model = providerPicker.modelId;
  await providerPicker.refreshProviders();
  if (provider && provider === providerPicker.provider) await providerPicker.selectProvider(provider, model);
});
$('provider-form').onsubmit = action(async () => { if (!$('connect-provider').disabled) await providerPicker.connect(); });
$('save-config').onclick = action(async () => {
  if ($('save-config').disabled) return;
  await providerPicker.saveConfig();
  $('notice').textContent = providerPicker.dirty ? 'Connections saved. Newer edits are still unsaved.' : 'Connections saved.';
});
(async () => { try {
  // Restore appearance, layout, drafts and the last view, then show it.
  const changesAtLaunch = viewChanges;
  const [saved] = await Promise.all([shell.load(), appearance.load()]);
  chat.restore({ drafts: saved.drafts, lastThread: saved.lastThread });
  home.load(saved);
  await refresh(); await loadProjectConfig();
  await chat.loadThreads().catch(error => { $('notice').textContent = error.message; });
  // Someone who picked a view during loading keeps it.
  if (viewChanges === changesAtLaunch) showTab(initialToken === 'about' ? 'about' : Object.hasOwn(titles, saved.lastView) ? saved.lastView : 'home');
  await providerPicker.loadConfig(); await providerPicker.refreshProviders(); } catch (e) { $('notice').textContent = e.message; } setInterval(() => refresh().catch(e => { $('notice').textContent = e.message; }), 2000);
  // The review count also covers plans and worktree commits, which change less often.
  review.poll().catch(() => {}); setInterval(() => { if ($('review').hidden) review.poll().catch(() => {}); }, 20000); })();

// New agent: a short form that creates a definition, then opens it in the editor
// so skills, a model profile and memory can be added there.
function showAgentBuilder(open) {
  $('agent-builder').hidden = !open;
  $('new-agent').setAttribute('aria-expanded', String(open));
  if (open) { $('agent-import').hidden = true; $('agent-builder-status').textContent = ''; $('new-agent-name').focus(); }
}
$('new-agent').onclick = () => showAgentBuilder($('agent-builder').hidden);
$('new-agent-cancel').onclick = () => { $('agent-builder').reset(); showAgentBuilder(false); $('new-agent').focus(); };
$('agent-builder').onsubmit = action(async () => {
  const status = $('agent-builder-status');
  const definition = { version: 1, name: $('new-agent-name').value.trim(), instructions: $('new-agent-instructions').value.trim(), permissions: { read: true, write: $('new-agent-write').checked } };
  status.textContent = 'Creating the agent…';
  let agent;
  try { agent = await api('agents', 'POST', definition); }
  catch (error) { status.textContent = error.message; return; }
  await refresh();
  $('agent-builder').reset(); showAgentBuilder(false); $('new-agent').focus();
  if (agentEditor.busy || agentEditor.dirty) { $('agent-library-status').textContent = `Created ${agent.name}. Save or reload the agent you are editing, then select ${agent.name} to add skills, a model profile or memory.`; return; }
  agentEditor.select(agent); renderAgentEditor(); renderLoadout(agent); await loadProjectMemories(true);
  $('agent-library-status').textContent = `Created ${agent.name}. Its definition is open in Agent definition: add skills, a model profile or memory, then save.`;
});
// ---- Downloaded agents, skill folders and MCP tools ----------------------
// Each is previewed first; nothing is added until the person confirms.
let agentImport = null, skillUpload = null, mcpServers = {};
const commaList = value => value.split(',').map(item => item.trim()).filter(Boolean);
$('import-agent').onclick = () => $('import-agent-file').click();
$('import-agent-file').onchange = action(async () => {
  const file = $('import-agent-file').files[0];
  $('import-agent-file').value = '';
  if (!file) return;
  if (file.size > 200000) throw new Error('Agent files must be under 200 KB.');
  const content = await file.text();
  const preview = await api('agents/import/preview', 'POST', { fileName: file.name, content });
  agentImport = { fileName: file.name, content };
  showAgentBuilder(false);
  $('agent-import').hidden = false;
  $('agent-import-source').textContent = `From ${file.name}: ${preview.format === 'nexuside-json' ? 'a NexusIDE agent file' : 'Markdown instructions from another tool'}.`;
  $('agent-import-name').value = preview.name;
  $('agent-import-instructions').textContent = preview.instructions.length >= 1200 ? `${preview.instructions}…` : preview.instructions;
  const asked = [preview.requested.write && 'propose file changes', preview.requested.execute && 'run commands'].filter(Boolean);
  const labels = { mcp: 'MCP tool connections', applications: 'application access', provider: 'its model choice', memory: 'memory settings', memoryLoadout: 'memory settings' };
  const removed = [...new Set(preview.removed.map(key => labels[key]))];
  const missing = preview.skills.filter(skill => !skill.installed).map(skill => skill.name);
  const notes = [
    asked.length && `The file asks to ${asked.join(' and ')}. Tick below only what you want to allow.`,
    preview.mentionedTools.length && `It names tools from another app (${preview.mentionedTools.join(', ')}). Those do not carry over; tick below what it may do here.`,
    removed.length && `Left out for safety: ${removed.join(', ')}. Connect these yourself after adding it.`,
    missing.length && `It uses skills you do not have yet: ${missing.join(', ')}. Import them in Skill Foundry.`,
    preview.exists && `You already have an agent called ${preview.name}. Choose another name above.`,
  ].filter(Boolean);
  $('agent-import-notes').replaceChildren(...notes.map(text => node('li', text)));
  $('agent-import-write').checked = false; $('agent-import-execute').checked = false;
  $('agent-import-status').textContent = '';
  $('agent-import-name').focus();
});
$('agent-import-cancel').onclick = () => { agentImport = null; $('agent-import').hidden = true; $('import-agent').focus(); };
$('agent-import').onsubmit = action(async () => {
  if (!agentImport) return;
  const status = $('agent-import-status');
  status.textContent = 'Adding the agent…';
  let result;
  try { result = await api('agents/import', 'POST', { ...agentImport, name: $('agent-import-name').value.trim(), allow: { write: $('agent-import-write').checked, execute: $('agent-import-execute').checked } }); }
  catch (error) { status.textContent = error.message; return; }
  agentImport = null; $('agent-import').hidden = true;
  await refresh(); $('import-agent').focus();
  if (agentEditor.busy || agentEditor.dirty) { $('agent-library-status').textContent = `Added ${result.agent.name}. Save or reload the agent you are editing, then select ${result.agent.name}.`; return; }
  agentEditor.select(result.agent); renderAgentEditor(); renderLoadout(result.agent); await loadProjectMemories(true);
  $('agent-library-status').textContent = `Added ${result.agent.name}. It is open in Agent definition, where you can connect skills and MCP tools.`;
});

// Skills and MCP servers for the agent in the editor: checkboxes that edit the draft.
function renderAgentConnections() {
  let definition = null;
  try { definition = JSON.parse($('agent-editor').value); } catch {}
  $('agent-connections').disabled = agentEditor.loading || agentEditor.busy || !agentEditor.name || !definition;
  const group = (container, available, chosen, key, empty) => container.replaceChildren(...(available.length ? available.map(name => {
    const label = node('label', undefined, 'check'), box = node('input');
    box.type = 'checkbox'; box.value = name; box.checked = chosen.includes(name); box.dataset.connection = key;
    label.append(box, ` ${name}`);
    return label;
  }) : [node('p', empty, 'helper')]));
  const chosenSkills = definition?.skills || [], chosenMcp = definition?.mcp || [];
  group($('agent-skill-options'), [...new Set([...(state?.skills || []).map(skill => skill.name), ...chosenSkills])], chosenSkills, 'skills', 'No skills yet. Import one in Skill Foundry.');
  group($('agent-mcp-options'), [...new Set([...Object.keys(mcpServers), ...chosenMcp])], chosenMcp, 'mcp', 'No MCP servers yet. Add one in Connections.');
}
$('agent-connections').addEventListener('change', event => {
  const box = event.target;
  if (!box.dataset?.connection) return;
  const definition = JSON.parse($('agent-editor').value), key = box.dataset.connection, chosen = new Set(definition[key] || []);
  if (box.checked) chosen.add(box.value); else chosen.delete(box.value);
  if (chosen.size) definition[key] = [...chosen]; else delete definition[key];
  agentEditor.draft = JSON.stringify(definition, null, 2);
  renderAgentEditor();
});

$('import-skill').onclick = () => $('import-skill-folder').click();
async function asBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
$('import-skill-folder').onchange = action(async () => {
  const chosen = [...$('import-skill-folder').files];
  $('import-skill-folder').value = '';
  if (!chosen.length) return;
  if (chosen.length > 500) throw new Error('A skill folder can have at most 500 files.');
  if (chosen.reduce((sum, file) => sum + file.size, 0) > 10_000_000) throw new Error('A skill folder must be under 10 MB.');
  // Paths inside the chosen folder, without the folder's own name.
  const folderName = (chosen[0].webkitRelativePath || '').split('/')[0] || 'skill folder', files = {};
  for (const file of chosen) files[file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name] = await asBase64(file);
  $('skill-library-status').textContent = 'Scanning the skill…';
  const preview = await api('skills/upload/preview', 'POST', { folderName, files });
  skillUpload = { folderName, files };
  const verdicts = { 'no-known-indicators': 'The scan found nothing known to be risky.', 'review-recommended': 'The scan found things worth reviewing before you import it.', 'high-risk-indicators': 'The scan found high-risk patterns. Read them before importing.', 'incomplete-review': 'The scan could not check everything. Review the files yourself.' };
  const counts = preview.scan.counts;
  $('skill-library-status').textContent = '';
  $('skill-import').hidden = false;
  $('skill-import-summary').textContent = `${preview.name}: ${preview.description} (${preview.fileCount} ${preview.fileCount === 1 ? 'file' : 'files'}, ${Math.max(1, Math.round(preview.bytes / 1024))} KB)`;
  $('skill-import-verdict').textContent = `${verdicts[preview.scan.verdict] || preview.scan.verdict} Findings: ${counts.high} high, ${counts.medium} medium, ${counts.low} low. A scan is a guide, not a guarantee.`;
  $('skill-import-findings').replaceChildren(...preview.scan.findings.slice(0, 12).map(finding => node('li', `${finding.severity}: ${finding.title} (${finding.file}${finding.line ? `:${finding.line}` : ''})`)));
  const risky = preview.scan.verdict === 'high-risk-indicators';
  $('skill-import-confirm-row').hidden = !risky; $('skill-import-confirm').checked = false;
  $('skill-import-submit').disabled = risky || preview.exists;
  $('skill-import-status').textContent = preview.exists ? `A skill called ${preview.name} is already installed.` : '';
  (preview.exists ? $('skill-import-cancel') : risky ? $('skill-import-confirm') : $('skill-import-submit')).focus();
});
$('skill-import-confirm').onchange = () => { $('skill-import-submit').disabled = !$('skill-import-confirm').checked; };
$('skill-import-cancel').onclick = () => { skillUpload = null; $('skill-import').hidden = true; $('import-skill').focus(); };
$('skill-import').onsubmit = action(async () => {
  if (!skillUpload || $('skill-import-submit').disabled) return;
  $('skill-import-status').textContent = 'Importing the skill…';
  let skill;
  try { skill = await api('skills/upload', 'POST', skillUpload); }
  catch (error) { $('skill-import-status').textContent = error.message; return; }
  skillUpload = null; $('skill-import').hidden = true;
  await refresh(); $('import-skill').focus();
  $('skill-library-status').textContent = `Imported ${skill.name}. Connect it to an agent in Agents & teams.`;
});

async function loadMcp() { mcpServers = (await api('config')).mcp || {}; renderMcp(); renderAgentConnections(); }
function renderMcp() {
  const names = Object.keys(mcpServers);
  $('mcp-empty').hidden = names.length > 0;
  $('mcp-list').replaceChildren(...names.map(name => {
    const definition = mcpServers[name], item = node('li', undefined, 'mcp-item'), head = node('div', undefined, 'mcp-head');
    item.dataset.server = name;
    head.append(node('strong', name), node('small', definition.transport === 'http' ? definition.url : [definition.command, ...(definition.args || [])].join(' ')));
    const allowed = node('p', definition.tools.length ? `Agents may use: ${definition.tools.join(', ')}.` : 'No tools allowed yet. Check the connection to choose them.', 'helper');
    const status = node('p', '', 'helper'), tools = node('div', undefined, 'mcp-tools'), actions = node('div', undefined, 'editor-actions');
    status.setAttribute('role', 'status'); tools.hidden = true;
    const check = node('button', 'Check connection'), remove = node('button', 'Remove', 'text-button');
    check.type = remove.type = 'button'; check.dataset.mcpCheck = name;
    check.onclick = action(async () => {
      status.textContent = 'Connecting…'; check.disabled = true;
      try {
        const result = await api(`mcp/${encodeURIComponent(name)}/check`, 'POST', {});
        const set = node('fieldset');
        set.append(node('legend', 'Tools agents may use'));
        for (const tool of result.tools) {
          const label = node('label', undefined, 'check'), box = node('input');
          box.type = 'checkbox'; box.value = tool.name; box.checked = definition.tools.includes(tool.name);
          label.append(box, ` ${tool.name}`);
          if (tool.description) label.append(node('small', ` ${tool.description}`));
          set.append(label);
        }
        const save = node('button', 'Save allowed tools', 'primary');
        save.type = 'button';
        save.onclick = action(async () => {
          const chosen = [...set.querySelectorAll('input:checked')].map(box => box.value);
          await api(`mcp/${encodeURIComponent(name)}`, 'PUT', { definition: { ...definition, tools: chosen } });
          await loadMcp();
          $('mcp-list-status').textContent = chosen.length ? `Saved. Agents connected to ${name} may use ${chosen.join(', ')}.` : `Saved. Agents connected to ${name} may use none of its tools.`;
        });
        tools.replaceChildren(set, save); tools.hidden = false;
        status.textContent = `Connected. It offers ${result.tools.length} ${result.tools.length === 1 ? 'tool' : 'tools'}; tick the ones agents may use.`;
        if ($('mcp-list-status').textContent.endsWith('Checking the connection…')) $('mcp-list-status').textContent = `Saved ${name}. Tick the tools agents may use, then select Save allowed tools.`;
      } catch (error) {
        status.textContent = `Could not connect: ${error.message}`;
        if ($('mcp-list-status').textContent.endsWith('Checking the connection…')) $('mcp-list-status').textContent = `Saved ${name}, but the connection check failed. The reason is under the server.`;
      }
      finally { check.disabled = false; }
    });
    let confirming = false;
    remove.onclick = action(async () => {
      if (!confirming) { confirming = true; remove.textContent = 'Confirm remove'; setTimeout(() => { confirming = false; remove.textContent = 'Remove'; }, 5000); return; }
      const result = await api(`mcp/${encodeURIComponent(name)}`, 'DELETE');
      await loadMcp();
      $('mcp-list-status').textContent = result.usedBy.length ? `Removed ${name}. These agents listed it and can no longer use it: ${result.usedBy.join(', ')}.` : `Removed ${name}.`;
      $('mcp-add').focus();
    });
    actions.append(check, remove);
    item.append(head, allowed, actions, tools, status);
    return item;
  }));
}
function showMcpForm(open) {
  $('mcp-form').hidden = !open;
  $('mcp-add').setAttribute('aria-expanded', String(open));
  if (open) { $('mcp-status').textContent = ''; $('mcp-name').focus(); }
}
function syncMcpTransport() {
  const http = document.querySelector('input[name="mcp-transport"]:checked').value === 'http';
  $('mcp-http-fields').hidden = !http; $('mcp-stdio-fields').hidden = http;
  $('mcp-command').required = !http; $('mcp-url').required = http;
}
for (const radio of document.querySelectorAll('input[name="mcp-transport"]')) radio.onchange = syncMcpTransport;
$('mcp-add').onclick = () => showMcpForm($('mcp-form').hidden);
$('mcp-cancel').onclick = () => { $('mcp-form').reset(); syncMcpTransport(); showMcpForm(false); $('mcp-add').focus(); };
$('mcp-form').onsubmit = action(async () => {
  const name = $('mcp-name').value.trim(), http = document.querySelector('input[name="mcp-transport"]:checked').value === 'http';
  if (Object.hasOwn(mcpServers, name)) { $('mcp-status').textContent = `There is already a server called ${name}. Choose another name.`; return; }
  const envKeys = commaList($('mcp-env').value), keyEnv = $('mcp-key').value.trim();
  const definition = http
    ? { transport: 'http', url: $('mcp-url').value.trim(), tools: [], ...(keyEnv ? { keyEnv } : {}) }
    : { command: $('mcp-command').value.trim(), args: $('mcp-args').value.split('\n').map(arg => arg.trim()).filter(Boolean), tools: [], ...(envKeys.length ? { envKeys } : {}) };
  $('mcp-status').textContent = 'Saving…';
  try { await api(`mcp/${encodeURIComponent(name)}`, 'PUT', { definition }); }
  catch (error) { $('mcp-status').textContent = error.message; return; }
  $('mcp-form').reset(); syncMcpTransport(); showMcpForm(false);
  await loadMcp();
  $('mcp-list-status').textContent = `Saved ${name}. Checking the connection…`;
  [...$('mcp-list').querySelectorAll('[data-mcp-check]')].find(button => button.dataset.mcpCheck === name)?.click();
});
loadMcp().catch(() => {});

$('install-agent-library').onclick = action(async () => {
  const result = await api('agent-library', 'POST', {});
  $('agent-library-status').textContent = `Added ${result.created.length} agents and ${result.teams.created.length + Number(result.teamCreated)} teams. Existing definitions were kept.`;
  await refresh();
});

$('budget-form').onsubmit = action(async () => {
  if (providerPicker.dirty || providerPicker.busy) throw new Error('Save advanced connection edits and wait for the current save before changing budgets.');
  const config=await api('config');
  config.limits={...config.limits,maxRequests:Number($('budget-requests').value),maxTokens:Number($('budget-tokens').value),maxDurationMs:Number($('budget-minutes').value)*60000};
  await api('config','PUT',config);await providerPicker.loadConfig();$('budget-status').textContent='Budgets saved for new tasks and teams.';
});
api('config').then(config=>{const l=config.limits||{};$('budget-requests').value=l.maxRequests||40;$('budget-tokens').value=l.maxTokens||200000;$('budget-minutes').value=(l.maxDurationMs||900000)/60000;$('budget-status').textContent=l.maxRequests?'Saved budgets loaded.':'These defaults take effect when saved.';}).catch(()=>{});
