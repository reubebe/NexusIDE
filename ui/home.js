// Home: start work in one step and pick up recent work. Every item reflects
// stored project state; the setup checklist checks real configuration.
const STARTERS = {
  development: ['Review this project and suggest one small, testable improvement.', 'Explain how the main module is organised, citing files.', 'Find code that has no tests and propose tests for it.'],
  research: ['Summarise the documents in this project and list open questions.', 'Compare two approaches to a problem I describe, with sources.', 'Draft a research plan with the evidence each step needs.'],
  creative: ['Outline a short piece using the assets in this folder.', 'Draft three distinct concepts for a project I describe.', 'Write a shot list from the script in this project.'],
  general: ['What can the agents in this project do?', 'Help me plan the next week of work on this project.', 'Explain this project to someone new to it.'],
};
const ENVIRONMENTS = [['development', 'Development'], ['research', 'Research'], ['creative', 'Creative'], ['general', 'General']];

export function createHome({ api, chat, showTab, runTeam, openRun, notice, saveUiState, appearance, desktop }) {
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };
  let ui = {}, config = { providers: {} }, threads = [], draftTimer, targetsKey = '';

  $('home-input').addEventListener('input', () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveUiState({ homeDraft: $('home-input').value.slice(0, 20000) }), 600);
  });
  $('home-input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('home-composer').requestSubmit(); }
  });
  $('home-target').addEventListener('change', describeTarget);
  function describeTarget() {
    const value = $('home-target').value;
    $('home-target-note').textContent = value.startsWith('team:') ? 'Runs the saved team as a task. Steps that can change files ask for approval first.'
      : 'Starts a conversation. Tool requests still need your approval.';
  }
  $('home-composer').addEventListener('submit', async event => {
    event.preventDefault();
    const text = $('home-input').value.trim(), target = $('home-target').value, demo = $('home-demo').checked;
    if (!text) { $('home-input').focus(); return; }
    $('home-start').disabled = true;
    try {
      if (target.startsWith('team:')) await runTeam(target.slice(5), text, demo);
      else await chat.compose({ text, agent: target.slice(6), demo });
      $('home-input').value = ''; saveUiState({ homeDraft: '' });
    } catch (error) { notice(error.message); }
    finally { $('home-start').disabled = false; }
  });

  function renderTargets(state) {
    const key = JSON.stringify([state.agents.map(a => a.name), state.teams]);
    if (key === targetsKey) return;
    targetsKey = key;
    const select = $('home-target'), previous = select.value;
    const agents = node('optgroup'); agents.label = 'Conversation with an agent';
    for (const agent of state.agents) { const option = node('option', agent.name); option.value = `agent:${agent.name}`; agents.append(option); }
    const teams = node('optgroup'); teams.label = 'Run a team as a task';
    for (const file of state.teams.filter(f => f.endsWith('.json'))) { const name = file.slice(0, -5), option = node('option', `Team · ${name}`); option.value = `team:${name}`; teams.append(option); }
    select.replaceChildren(agents, ...(teams.children.length ? [teams] : []));
    if ([...select.options].some(o => o.value === previous)) select.value = previous;
    describeTarget();
  }
  function renderStarters() {
    const prompts = STARTERS[ui.environment || 'development'];
    $('home-starters').replaceChildren(...prompts.map(prompt => {
      const button = node('button', prompt, 'starter'); button.type = 'button';
      button.onclick = () => { $('home-input').value = prompt; $('home-input').focus(); };
      return button;
    }));
  }
  function renderRecent(state) {
    const recent = threads.filter(t => t.status !== 'archived').slice(0, 6);
    $('home-threads').replaceChildren(...(recent.length ? recent.map(thread => {
      const item = node('li'), button = node('button', undefined, 'home-item'); button.type = 'button';
      button.append(node('strong', thread.title || 'Untitled conversation'), node('small', `${thread.activeAgent || 'no agent'} · ${thread.turnCount || 0} turns`));
      button.onclick = () => chat.openThread(thread.id).catch(error => notice(error.message));
      item.append(button); return item;
    }) : [node('li', 'No conversations yet. Start one above.', 'helper')]));
    const runs = state.runs.slice(0, 6);
    $('home-runs').replaceChildren(...(runs.length ? runs.map(run => {
      const item = node('li'), button = node('button', undefined, 'home-item'); button.type = 'button';
      button.append(node('strong', `${run.agent} · ${run.status}`), node('small', run.started ? new Date(run.started).toLocaleString() : run.id));
      button.onclick = () => openRun(run.id).catch(error => notice(error.message));
      item.append(button); return item;
    }) : [node('li', 'No runs recorded yet.', 'helper')]));
    // Projects: the open one, recent ones the desktop app opened, and a way to pick another.
    const current = node('li'), here = node('div', undefined, 'home-item');
    here.append(node('strong', state.root.split('/').filter(Boolean).at(-1) || state.root), node('small', `Open now · ${state.root}`));
    current.append(here);
    const items = [current];
    if (desktop?.canSwitch) {
      for (const path of (desktop.recentProjects || []).filter(p => p !== state.root).slice(0, 5)) {
        const item = node('li'), button = node('button', undefined, 'home-item'); button.type = 'button'; button.title = path;
        button.append(node('strong', path.split('/').filter(Boolean).at(-1) || path), node('small', path));
        button.onclick = () => desktop.openRecentProject(path);
        item.append(button); items.push(item);
      }
      const more = node('li'), open = node('button', 'Open another project…', 'text-button'); open.type = 'button'; open.onclick = () => desktop.openProject();
      more.append(open); items.push(more);
    } else items.push(node('li', 'To work in another folder, use File › Open Project in the desktop app, or start nexus in that folder.', 'helper'));
    $('home-projects').replaceChildren(...items);
  }
  function renderSetup(state) {
    const providers = Object.keys(config.providers || {});
    const themeChosen = appearance.current().prefs.theme !== 'system';
    const steps = [
      { done: Boolean(ui.environment), title: 'Choose how you will work', body: () => {
        const group = node('div', undefined, 'environment-choice'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Working environment');
        for (const [value, name] of ENVIRONMENTS) {
          const label = node('label'), input = node('input'); input.type = 'radio'; input.name = 'environment'; input.value = value; input.checked = ui.environment === value;
          input.onchange = () => { ui.environment = value; saveUiState({ environment: value }); render(state); };
          label.append(input, ` ${name}`); group.append(label);
        }
        const extra = node('div');
        if (['research', 'creative'].includes(ui.environment)) {
          const add = node('button', 'Add bundled research and creative teams', 'secondary'); add.type = 'button';
          add.onclick = async () => { try { const result = await api('agent-library', 'POST', {}); notice(`Added ${result.created.length} agents and ${result.teams.created.length + Number(result.teamCreated)} teams. Existing definitions were kept.`); } catch (error) { notice(error.message); } };
          extra.append(add, node('small', 'Adds seven advanced roles and the research, trading-research and movie-studio teams. Existing agents and teams are kept. Their external applications are not installed.'));
        }
        return [group, extra];
      } },
      { done: providers.length > 0, title: 'Connect a model', body: () => {
        const button = node('button', 'Open Connections', 'secondary'); button.type = 'button'; button.onclick = () => showTab('settings');
        return [node('p', providers.length ? `Connected: ${providers.join(', ')}.` : 'No model connected yet. Offline demo replies are scripted, not live AI.'), button];
      } },
      { done: true, title: 'Project folder', body: () => {
        const parts = [node('p', `Working in ${state.root}`)];
        if (desktop?.canSwitch) {
          const button = node('button', 'Open another project…', 'secondary'); button.type = 'button'; button.onclick = () => desktop.openProject(); parts.push(button);
        } else parts.push(node('small', 'To work in another folder, use File › Open Project in the desktop app, or start nexus in that folder.'));
        return parts;
      } },
      { done: themeChosen, title: 'Choose an appearance', body: () => { const button = node('button', 'Open Appearance', 'secondary'); button.type = 'button'; button.onclick = () => showTab('appearance'); return [button]; } },
      { done: threads.length > 0, title: 'Start a conversation', body: () => { const button = node('button', 'Write your first message', 'secondary'); button.type = 'button'; button.onclick = () => $('home-input').focus(); return [button]; } },
    ];
    const open = ui.onboarding !== 'skipped';
    $('home-setup').hidden = !open; $('home-setup-reopen').hidden = open;
    if (!open) return;
    const remaining = steps.filter(s => !s.done).length;
    $('home-setup-progress').textContent = remaining ? `${steps.length - remaining} of ${steps.length} done` : 'All set';
    $('home-setup-steps').replaceChildren(...steps.map(step => {
      const item = node('li', undefined, step.done ? 'done' : '');
      item.append(node('strong', step.title), node('span', step.done ? 'Done' : 'To do', 'setup-state'), ...step.body());
      return item;
    }));
  }
  $('home-setup-skip').onclick = () => { ui.onboarding = 'skipped'; saveUiState({ onboarding: 'skipped' }); $('home-setup-show').focus(); render(lastState); };
  $('home-setup-show').onclick = () => { ui.onboarding = 'open'; saveUiState({ onboarding: 'open' }); render(lastState); $('home-setup-title').focus(); };

  let lastState;
  function render(state) {
    if (!state) return;
    lastState = state;
    $('home-project-line').textContent = `Project: ${state.root}`;
    renderTargets(state); renderStarters(); renderRecent(state); renderSetup(state);
  }
  return {
    load(saved) {
      ui = { ...saved };
      if (saved.homeDraft && !$('home-input').value) $('home-input').value = saved.homeDraft;
      $('home-demo').checked = $('chat-demo').checked;
    },
    async refreshConfig() { try { config = await api('config'); } catch { /* setup shows no connections */ } },
    setThreads(list) { threads = list; if (lastState) renderRecent(lastState); },
    update(state) { if (!$('home').hidden || !lastState) render(state); else lastState = state; },
    show() { render(lastState); },
  };
}
