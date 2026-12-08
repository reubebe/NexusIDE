// Agent teams: dependency graphs drawn from the saved team definitions, live
// step states taken from recorded run events, and a builder that saves through
// the same validated team format the runtime executes. Nothing here runs work
// or decides approvals; it only shows and edits definitions.
const SVG = 'http://www.w3.org/2000/svg';
export const STEP_STATES = Object.freeze(['queued', 'waiting', 'running', 'completed', 'failed', 'cancelled', 'blocked']);
const LABEL = { queued: 'Queued', waiting: 'Waiting for approval', running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', blocked: 'Not started' };

// Columns by longest dependency path, so every edge points to the right.
export function layoutTeam(steps, { width = 156, height = 54, gapX = 44, gapY = 16 } = {}) {
  const byId = new Map(steps.map(step => [step.id, step])), depth = new Map();
  const level = (id, seen = new Set()) => {
    if (depth.has(id)) return depth.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const deps = (byId.get(id)?.dependsOn || []).filter(d => byId.has(d));
    const value = deps.length ? 1 + Math.max(...deps.map(d => level(d, seen))) : 0;
    depth.set(id, value); return value;
  };
  steps.forEach(step => level(step.id));
  const columns = [];
  for (const step of steps) (columns[depth.get(step.id)] ||= []).push(step);
  const nodes = [];
  columns.forEach((column, x) => column.forEach((step, y) => nodes.push({ ...step, x: x * (width + gapX), y: y * (height + gapY), width, height })));
  const at = new Map(nodes.map(node => [node.id, node]));
  const edges = nodes.flatMap(node => (node.dependsOn || []).filter(d => at.has(d)).map(d => ({ from: at.get(d), to: node })));
  const rows = Math.max(1, ...columns.map(c => c.length));
  return { nodes, edges, width: columns.length * (width + gapX) - gapX, height: rows * (height + gapY) - gapY };
}

// Step states for one team job, from its own events and pending approvals only.
export function teamStepStates(job, approvals = []) {
  const steps = job?.team?.steps || [], states = Object.fromEntries(steps.map(step => [step.id, 'queued']));
  for (const event of job?.events || []) {
    if (!event.step || !Object.hasOwn(states, event.step)) continue;
    if (event.type === 'step-start') states[event.step] = 'running';
    if (event.type === 'step-finish' && STEP_STATES.includes(event.status)) states[event.step] = event.status;
  }
  for (const approval of approvals) if (approval.job === job?.id && approval.request?.type === 'workflow' && Object.hasOwn(states, approval.request.step) && states[approval.request.step] === 'queued') states[approval.request.step] = 'waiting';
  if (job && job.status !== 'running') for (const id of Object.keys(states)) if (['queued', 'waiting', 'running'].includes(states[id])) states[id] = job.status === 'cancelled' ? 'cancelled' : 'blocked';
  return states;
}

const duration = ms => { const total = Math.max(0, Math.round(ms / 1000)); return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`; };
/** One line of model, tokens and time for a team step, from what the run recorded. Unknown parts are left out. */
export function stepDetailText(detail, state, now = Date.now()) {
  if (!detail) return '';
  const parts = [], tokens = (detail.input || 0) + (detail.output || 0);
  if (detail.model) parts.push(detail.model);
  if (detail.context?.limit && state === 'running') parts.push(`context ${Math.min(100, Math.round(detail.context.chars / detail.context.limit * 100))}%`);
  if (tokens) parts.push(`${tokens.toLocaleString('en')} tokens${state === 'running' ? ' so far' : ''}`);
  else if (detail.usageReported === false) parts.push('usage not reported');
  if (Number.isFinite(detail.cost)) parts.push(`about $${detail.cost < 0.01 ? detail.cost.toFixed(4) : detail.cost.toFixed(2)}`);
  if (detail.startedAt) {
    const started = Date.parse(detail.startedAt), ended = detail.finishedAt ? Date.parse(detail.finishedAt) : now;
    if (Number.isFinite(started) && Number.isFinite(ended)) parts.push(state === 'running' ? `running ${duration(ended - started)}` : duration(ended - started));
  }
  const idle = state === 'running' && detail.lastAt ? now - Date.parse(detail.lastAt) : 0;
  if (idle > 15000) parts.push(`last activity ${duration(idle)} ago`);
  return parts.join(' · ');
}

export function renderTeamGraph(container, team, states = {}, { compact = false } = {}) {
  const layout = layoutTeam(team.steps, compact ? { width: 132, height: 46, gapX: 30, gapY: 12 } : undefined);
  const svg = document.createElementNS(SVG, 'svg');
  const pad = 6, w = Math.max(layout.width, 120) + pad * 2, h = layout.height + pad * 2;
  svg.setAttribute('viewBox', `${-pad} ${-pad} ${w} ${h}`); svg.setAttribute('width', String(w)); svg.setAttribute('height', String(h));
  svg.setAttribute('class', 'team-graph'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${team.name}: ${team.steps.length} steps. ` + team.steps.map(s => `${s.id} by ${s.agent}${s.dependsOn?.length ? ` after ${s.dependsOn.join(', ')}` : ''}${states[s.id] ? `, ${LABEL[states[s.id]]}` : ''}`).join('; '));
  const defs = document.createElementNS(SVG, 'defs'), marker = document.createElementNS(SVG, 'marker');
  marker.setAttribute('id', 'team-arrow'); marker.setAttribute('viewBox', '0 0 8 8'); marker.setAttribute('refX', '7'); marker.setAttribute('refY', '4');
  marker.setAttribute('markerWidth', '7'); marker.setAttribute('markerHeight', '7'); marker.setAttribute('orient', 'auto');
  const tip = document.createElementNS(SVG, 'path'); tip.setAttribute('d', 'M0 0L8 4L0 8Z'); tip.setAttribute('class', 'team-arrow'); marker.append(tip); defs.append(marker); svg.append(defs);
  for (const { from, to } of layout.edges) {
    const path = document.createElementNS(SVG, 'path'), x1 = from.x + from.width, y1 = from.y + from.height / 2, x2 = to.x - 2, y2 = to.y + to.height / 2, mid = (x1 + x2) / 2;
    path.setAttribute('d', `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`); path.setAttribute('class', 'team-edge'); path.setAttribute('marker-end', 'url(#team-arrow)');
    svg.append(path);
  }
  for (const node of layout.nodes) {
    const group = document.createElementNS(SVG, 'g'), state = states[node.id];
    group.setAttribute('class', `team-node${state ? ` state-${state}` : ''}`); group.setAttribute('transform', `translate(${node.x} ${node.y})`);
    const rect = document.createElementNS(SVG, 'rect'); rect.setAttribute('width', String(node.width)); rect.setAttribute('height', String(node.height)); rect.setAttribute('rx', '8');
    const agent = document.createElementNS(SVG, 'text'); agent.setAttribute('x', '10'); agent.setAttribute('y', compact ? '19' : '22'); agent.setAttribute('class', 'team-node-agent'); agent.textContent = node.agent;
    const detail = document.createElementNS(SVG, 'text'); detail.setAttribute('x', '10'); detail.setAttribute('y', compact ? '36' : '41'); detail.setAttribute('class', 'team-node-detail');
    detail.textContent = state ? LABEL[state] : `${node.id}${node.approval ? ' · approval' : ''}`;
    group.append(rect, agent, detail); svg.append(group);
  }
  const frame = document.createElement('div'); frame.className = 'team-graph-frame'; frame.append(svg);
  container.replaceChildren(frame);
}

export function createTeams({ api, notice, runTeam }) {
  const $ = id => document.getElementById(id);
  let agents = [], teams = [], selected = null, editing = null, loadToken = 0;
  const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };

  function renderList() {
    const list = $('team-list');
    if (!teams.length) { list.replaceChildren(node('li', 'No teams saved in this project yet.', 'helper')); return; }
    list.replaceChildren(...teams.map(name => {
      const item = node('li'), button = node('button', name, 'team-list-item'); button.type = 'button';
      if (name === selected?.name) button.setAttribute('aria-current', 'true');
      button.onclick = () => open(name).catch(error => notice(error.message));
      item.append(button); return item;
    }));
  }
  async function open(name) {
    const token = ++loadToken;
    const team = await api('teams/' + encodeURIComponent(name));
    if (token !== loadToken) return;
    selected = team; editing = null; renderList(); renderDetail();
  }
  function renderDetail() {
    const detail = $('team-detail'), builder = $('team-builder');
    builder.hidden = !editing; detail.hidden = Boolean(editing) || !selected;
    $('team-empty').hidden = Boolean(editing || selected);
    if (editing) return renderBuilder();
    if (!selected) return;
    $('team-detail-title').textContent = selected.name;
    renderTeamGraph($('team-graph'), selected);
    $('team-steps').replaceChildren(...selected.steps.map(step => {
      const row = node('li');
      row.append(node('strong', `${step.id} · ${step.agent}`), node('p', step.task),
        node('small', [step.dependsOn?.length ? `After ${step.dependsOn.join(', ')}` : 'Starts first', step.approval ? 'Asks for approval before it starts' : 'No step approval (tool approvals still apply)'].join(' · ')));
      return row;
    }));
  }
  function blankStep(index) { return { id: `step-${index + 1}`, agent: agents[0]?.name || '', task: '', dependsOn: [], approval: false }; }
  function startEditing(team, { copy = false } = {}) {
    editing = team ? { name: copy ? `${team.name}-copy`.slice(0, 120) : team.name, original: copy ? null : team.name, steps: structuredClone(team.steps).map(s => ({ dependsOn: [], approval: false, ...s })) }
      : { name: '', original: null, steps: [blankStep(0)] };
    renderDetail(); $('team-name').focus();
  }
  const writeCapable = name => { const a = agents.find(x => x.name === name); return Boolean(a && (a.permissions?.write || a.permissions?.execute || a.mcp?.length || a.applications?.length)); };
  function renderBuilder() {
    $('team-name').value = editing.name;
    $('team-replace-row').hidden = !editing.original;
    const rows = editing.steps.map((step, index) => {
      const row = node('fieldset', undefined, 'team-step-editor');
      row.append(node('legend', `Step ${index + 1}`));
      const id = node('label', 'Step id'), idInput = node('input'); idInput.value = step.id; idInput.maxLength = 64; idInput.required = true;
      idInput.oninput = () => { const old = step.id; step.id = idInput.value.trim(); for (const other of editing.steps) other.dependsOn = other.dependsOn.map(d => d === old ? step.id : d); };
      id.append(idInput);
      const agent = node('label', 'Agent'), select = node('select');
      for (const a of agents) { const option = node('option', a.name); option.value = a.name; select.append(option); }
      select.value = step.agent; select.onchange = () => { step.agent = select.value; renderBuilder(); };
      agent.append(select);
      const task = node('label', 'What this step does'), text = node('textarea'); text.rows = 2; text.maxLength = 4000; text.value = step.task; text.required = true;
      text.oninput = () => { step.task = text.value; }; task.append(text);
      const deps = node('fieldset', undefined, 'team-deps'); deps.append(node('legend', 'Runs after'));
      const earlier = editing.steps.slice(0, index);
      if (!earlier.length) deps.append(node('small', 'Nothing. This step can start first.'));
      for (const other of earlier) {
        const label = node('label'), box = node('input'); box.type = 'checkbox'; box.checked = step.dependsOn.includes(other.id);
        box.onchange = () => { step.dependsOn = box.checked ? [...new Set([...step.dependsOn, other.id])] : step.dependsOn.filter(d => d !== other.id); };
        label.append(box, ` ${other.id} (${other.agent})`); deps.append(label);
      }
      const gate = node('label', undefined, 'team-approval'), gateBox = node('input'); gateBox.type = 'checkbox';
      const forced = writeCapable(step.agent);
      gateBox.checked = forced || step.approval; gateBox.disabled = forced; gateBox.onchange = () => { step.approval = gateBox.checked; };
      gate.append(gateBox, forced ? ' Ask for approval before this step (required: this agent can change files, run commands or use tools)' : ' Ask for approval before this step');
      const actions = node('div', undefined, 'team-step-actions');
      const up = node('button', 'Move up'), down = node('button', 'Move down'), remove = node('button', 'Remove step');
      for (const b of [up, down, remove]) { b.type = 'button'; b.className = 'text-button'; }
      up.disabled = index === 0; down.disabled = index === editing.steps.length - 1; remove.disabled = editing.steps.length === 1;
      up.onclick = () => { [editing.steps[index - 1], editing.steps[index]] = [editing.steps[index], editing.steps[index - 1]]; tidy(); renderBuilder(); };
      down.onclick = () => { [editing.steps[index + 1], editing.steps[index]] = [editing.steps[index], editing.steps[index + 1]]; tidy(); renderBuilder(); };
      remove.onclick = () => { const gone = editing.steps.splice(index, 1)[0]; for (const other of editing.steps) other.dependsOn = other.dependsOn.filter(d => d !== gone.id); renderBuilder(); };
      actions.append(up, down, remove);
      row.append(id, agent, task, deps, gate, actions);
      return row;
    });
    $('team-step-list').replaceChildren(...rows);
    $('team-add-step').disabled = editing.steps.length >= 30;
    if (editing.steps.every(s => s.task.trim())) renderTeamGraph($('team-builder-preview'), { name: editing.name || 'New team', steps: editing.steps.map(s => ({ ...s, approval: s.approval || writeCapable(s.agent) })) }, {}, { compact: true });
  }
  // A step may only depend on steps above it; reordering drops dependencies that would point down.
  function tidy() { editing.steps.forEach((step, index) => { const earlier = new Set(editing.steps.slice(0, index).map(s => s.id)); step.dependsOn = step.dependsOn.filter(d => earlier.has(d)); }); }
  async function save() {
    editing.name = $('team-name').value.trim();
    const replace = $('team-replace').checked && editing.original === editing.name;
    const workflow = { name: editing.name, steps: editing.steps.map(s => ({ id: s.id, agent: s.agent, task: s.task, ...(s.dependsOn.length ? { dependsOn: s.dependsOn } : {}), ...(s.approval ? { approval: true } : {}) })) };
    const team = await api('teams/' + encodeURIComponent(editing.name), 'PUT', { workflow, overwrite: replace });
    $('team-builder-status').textContent = `Saved ${team.name}.`;
    selected = team; editing = null;
    if (!teams.includes(`${team.name}.json`.slice(0, -5))) teams = [...teams, team.name].sort();
    renderList(); renderDetail();
  }
  renderList();
  $('team-new').onclick = () => startEditing(null);
  $('team-edit').onclick = () => selected && startEditing(selected);
  $('team-copy').onclick = () => selected && startEditing(selected, { copy: true });
  $('team-run').onclick = () => selected && runTeam(selected.name);
  $('team-add-step').onclick = () => { editing.steps.push(blankStep(editing.steps.length)); renderBuilder(); $('team-step-list').lastElementChild?.querySelector('input')?.focus(); };
  $('team-cancel').onclick = () => { editing = null; renderDetail(); };
  $('team-builder').onsubmit = event => { event.preventDefault(); $('team-builder-status').textContent = 'Saving…'; save().catch(error => { $('team-builder-status').textContent = error.message; }); };
  $('team-name').oninput = () => { editing.name = $('team-name').value; };

  return {
    update(state) {
      agents = state.agents;
      const names = state.teams.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
      if (JSON.stringify(names) !== JSON.stringify(teams)) { teams = names; renderList(); }
    },
    open,
    isEditing: () => Boolean(editing),
    // Inspector view of the active team job, or the project's agents when no team is running.
    renderInspector(container, job, approvals, allAgents) {
      if (job?.team) {
        const states = teamStepStates(job, approvals);
        const heading = node('p', `${job.team.name} · ${job.status === 'running' ? 'running' : job.status}`, 'inspector-meta');
        const graph = node('div');
        renderTeamGraph(graph, job.team, states, { compact: true });
        const list = node('ul', undefined, 'inspector-team-list');
        list.append(...job.team.steps.map(step => { const li = node('li'); li.dataset.state = states[step.id]; li.append(node('strong', step.agent), node('span', LABEL[states[step.id]])); const detail = stepDetailText(job.stepDetails?.[step.id], states[step.id]); if (detail) li.append(node('small', detail, 'step-detail')); return li; }));
        container.replaceChildren(heading, graph, list);
        return;
      }
      const list = node('ul', undefined, 'inspector-team-list');
      list.append(...allAgents.map(agent => { const li = node('li'); li.append(node('strong', agent.name), node('span', Object.entries(agent.permissions || {}).filter(([, v]) => v).map(([k]) => k).join(' · ') || 'read only')); return li; }));
      container.replaceChildren(node('p', 'No team is running. Run a team from Tasks or Agents & teams to follow each step here.', 'helper'), list);
    },
  };
}
