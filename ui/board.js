// Task board: lanes by status; cards with priority, dependencies, blockers and
// acceptance checks; and a requirements import with a checked preview.
export const LANES = [['todo', 'To do'], ['doing', 'In progress'], ['blocked', 'Blocked'], ['review', 'Awaiting review'], ['done', 'Accepted'], ['archived', 'Archived']];
const LABEL = Object.fromEntries(LANES);
const RANK = { high: 0, normal: 1, low: 2 };

/** Who holds a card, in plain words. */
export function ownerText(task) {
  if (!task.owner) return 'Unassigned';
  if (task.ownerKind === 'human') return 'Yours';
  return `Assigned to ${task.owner}`;
}
/** The status moves offered from each lane, as [label, status]. */
export function statusMoves(status) {
  return {
    todo: [['Start', 'doing']],
    doing: [['Send for review', 'review'], ['Back to To do', 'todo']],
    blocked: [['Unblock', 'doing']],
    review: [['Accept', 'done'], ['Back to In progress', 'doing']],
    done: [['Reopen', 'doing'], ['Archive', 'archived']],
    archived: [['Restore', 'todo']],
  }[status] || [];
}

export function createBoard({ api, notice, openRun, agents, followJob = () => {} }) {
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = text; if (className) n.className = className; return n; };
  const button = (text, onclick, { className = 'secondary', focus } = {}) => { const b = node('button', text, className); b.type = 'button'; b.onclick = onclick; if (focus) b.dataset.focusKey = focus; return b; };
  const say = message => { $('board-status').textContent = message; if ($('board-task').open) $('board-task-status').textContent = message; };
  let tasks = [], preview = null, busy = false;
  const act = fn => async event => {
    event?.preventDefault?.();
    if (busy) return;
    busy = true;
    try { await fn(); } catch (error) { say(error.message); notice(error.message); } finally { busy = false; }
  };

  async function load() {
    const focused = document.activeElement?.dataset?.focusKey;
    const data = await api('board');
    tasks = data.tasks;
    render();
    if ($('board-task').open) renderSheet();
    $('board-runs').textContent = [...data.runs, ...data.workflows].map(r => `${r.name || r.agent} · ${r.status} · ${r.id}`).join('\n') || 'No runs yet.';
    if (focused) document.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`)?.focus();
  }
  async function update(task, changes, message) {
    await api('board/' + task.id, 'PUT', { revision: task.revision, ...changes });
    await load();
    if (message) say(message);
  }

  function render() {
    const showArchived = $('board-show-archived').checked;
    $('board-cards').replaceChildren(...LANES.filter(([status]) => status !== 'archived' || showArchived).map(([status, label]) => {
      const lane = node('section', undefined, 'board-lane'); lane.dataset.status = status;
      const cards = tasks.filter(t => t.status === status).sort((a, b) => RANK[a.priority] - RANK[b.priority] || String(b.updated || b.created).localeCompare(String(a.updated || a.created)));
      const heading = node('h2', label); heading.id = `lane-${status}`; lane.setAttribute('aria-labelledby', heading.id);
      heading.append(node('span', String(cards.length), 'lane-count'));
      lane.append(heading);
      if (!cards.length) lane.append(node('p', 'Nothing here.', 'lane-empty'));
      lane.append(...cards.map(card));
      return lane;
    }));
    renderWaitOptions($('board-wait-options'), []);
  }

  function card(task) {
    const article = node('article', undefined, 'board-card'); article.dataset.priority = task.priority;
    const head = node('div', undefined, 'board-card-head'), title = node('h3');
    const open = button(task.title, () => openTask(task.id, open), { className: 'board-card-open', focus: `${task.id}:open` });
    open.setAttribute('aria-haspopup', 'dialog');
    title.append(open); head.append(title);
    if (task.priority !== 'normal') head.append(node('span', task.priority === 'high' ? 'High priority' : 'Low priority', `board-chip priority-${task.priority}`));
    article.append(head, meta(task));
    return article;
  }
  function meta(task) {
    const list = node('ul', undefined, 'board-meta');
    list.append(node('li', ownerText(task)));
    const ticked = task.checklist.filter(c => c.done).length;
    if (task.checklist.length) list.append(node('li', `${ticked} of ${task.checklist.length} checks ticked`));
    if (task.waitingOn?.length) list.append(node('li', `Waits on ${task.waitingOn.map(w => `“${w.title}”`).join(', ')}`, 'board-waiting'));
    if (task.status === 'blocked' && task.blocker) list.append(node('li', `Blocked: ${task.blocker}`, 'board-blocker'));
    if (task.source?.kind === 'requirements') list.append(node('li', `From ${task.source.document}${task.source.lines ? `, lines ${task.source.lines[0]}–${task.source.lines[1]}` : ''}`));
    return list;
  }

  // One task at a time in a dialog, with room for every control.
  let sheetTask = null, sheetOpener = null;
  const sheet = () => $('board-task');
  function openTask(id, opener) {
    sheetTask = id; sheetOpener = opener?.dataset.focusKey || null;
    renderSheet();
    if (!sheet().open) sheet().showModal();
    $('board-task-title').focus();
  }
  function renderSheet() {
    const task = tasks.find(t => t.id === sheetTask);
    if (!task) { if (sheet().open) sheet().close(); return; }
    $('board-task-title').textContent = task.title;
    $('board-task-meta').textContent = [LABEL[task.status], task.priority !== 'normal' ? `${task.priority === 'high' ? 'High' : 'Low'} priority` : ''].filter(Boolean).join(' · ');
    const body = $('board-task-body');
    body.replaceChildren();
    fill(body, task);
  }

  function fill(sheetBody, task) {
    const main = node('div', undefined, 'task-sheet-main'), side = node('div', undefined, 'task-sheet-side');
    let body = main;
    body.append(meta(task), node('p', task.description || 'No description.', task.description ? 'board-description' : 'helper'));
    // Status moves for this lane.
    const moves = node('div', undefined, 'board-moves');
    const open = task.checklist.filter(c => !c.done).length;
    for (const [label, status] of statusMoves(task.status)) {
      if (status === 'done' && open) { moves.append(node('p', `Tick every check to accept (${open} open).`, 'helper')); continue; }
      moves.append(button(label, act(() => update(task, { status }, `${label}: “${task.title}”.`)), { className: status === 'done' ? 'primary' : 'secondary', focus: `${task.id}:${status}` }));
    }
    if (!['blocked', 'done', 'archived'].includes(task.status)) {
      const blockForm = node('form', undefined, 'board-inline-form'); blockForm.hidden = true;
      const reason = node('input'); reason.maxLength = 500; reason.required = true; reason.setAttribute('aria-label', `What is blocking ${task.title}`); reason.placeholder = 'What is blocking it?';
      blockForm.append(reason, button('Save', act(() => update(task, { status: 'blocked', blocker: reason.value }, `Marked “${task.title}” blocked.`)), { className: 'primary' }));
      blockForm.onsubmit = act(() => update(task, { status: 'blocked', blocker: reason.value }, `Marked “${task.title}” blocked.`));
      moves.append(button('Mark blocked…', () => { blockForm.hidden = false; reason.focus(); }, { focus: `${task.id}:block` }), blockForm);
    }
    if (task.status !== 'archived' && task.status !== 'done') moves.append(button('Archive', act(() => update(task, { status: 'archived' }, `Archived “${task.title}”.`)), { focus: `${task.id}:archive` }));
    body.append(moves);

    // Acceptance checks: only the person ticks them.
    const checks = node('div', undefined, 'board-checks');
    checks.append(node('h4', 'Acceptance checks'));
    const list = node('ul', undefined, 'board-checklist');
    for (const item of task.checklist) {
      const li = node('li'), label = node('label', undefined, 'check'), box = node('input');
      box.type = 'checkbox'; box.checked = item.done; box.dataset.focusKey = `${task.id}:check:${item.id}`;
      box.onchange = act(() => update(task, { check: { id: item.id, done: box.checked } }));
      label.append(box, node('span', item.text));
      const remove = button('Remove', act(() => update(task, { removeCheck: item.id })), { className: 'link-button', focus: `${task.id}:remove:${item.id}` });
      remove.setAttribute('aria-label', `Remove check: ${item.text}`);
      li.append(label, remove); list.append(li);
    }
    if (!task.checklist.length) list.append(node('li', 'No checks yet.', 'helper'));
    const addForm = node('form', undefined, 'board-inline-form'), addInput = node('input');
    addInput.maxLength = 300; addInput.setAttribute('aria-label', `New acceptance check for ${task.title}`); addInput.placeholder = 'Add a check';
    addForm.append(addInput, button('Add', act(() => update(task, { addCheck: addInput.value })), { focus: `${task.id}:add-check` }));
    addForm.onsubmit = act(() => update(task, { addCheck: addInput.value }));
    checks.append(list, addForm);
    body.append(checks);

    // Who, how urgent, and what it waits on.
    body = side;
    const settings = node('div', undefined, 'board-settings');
    const ownerSelect = node('select'); ownerSelect.setAttribute('aria-label', `Assign ${task.title}`); ownerSelect.dataset.focusKey = `${task.id}:owner`;
    ownerSelect.append(new Option('Unassigned', ''), new Option('Me', 'local-user'), ...agents().map(a => new Option(a.name, a.name)));
    ownerSelect.value = task.owner || '';
    ownerSelect.onchange = act(() => update(task, { owner: ownerSelect.value || null }, ownerSelect.value ? `Assigned “${task.title}”.` : `Unassigned “${task.title}”.`));
    const priority = node('select'); priority.setAttribute('aria-label', `Priority of ${task.title}`); priority.dataset.focusKey = `${task.id}:priority`;
    priority.append(new Option('Normal priority', 'normal'), new Option('High priority', 'high'), new Option('Low priority', 'low'));
    priority.value = task.priority;
    priority.onchange = act(() => update(task, { priority: priority.value }));
    const ownerLabel = node('label', 'Assigned to'); ownerLabel.append(ownerSelect);
    const priorityLabel = node('label', 'Priority'); priorityLabel.append(priority);
    const access = node('label', undefined, 'check'), accessBox = node('input');
    accessBox.type = 'checkbox'; accessBox.checked = task.agentEligible; accessBox.dataset.focusKey = `${task.id}:access`;
    accessBox.onchange = act(() => update(task, { agentEligible: accessBox.checked }));
    access.append(accessBox, node('span', 'Agents may see it'));
    settings.append(ownerLabel, priorityLabel, access);
    body.append(settings);
    const waits = node('fieldset', undefined, 'board-waits'); waits.append(node('legend', 'Waits on'));
    const options = node('div', undefined, 'board-wait-options');
    renderWaitOptions(options, task.dependsOn, task.id);
    waits.append(options, button('Save what it waits on', act(() => update(task, { dependsOn: [...options.querySelectorAll('input:checked')].map(i => i.value) }, `Saved what “${task.title}” waits on.`)), { focus: `${task.id}:waits` }));
    body.append(waits);

    // Hand the card to an agent: it gets the card's text and checks, and the run is linked when it ends.
    if (['todo', 'doing', 'blocked'].includes(task.status) && agents().length) {
      const runWith = node('div', undefined, 'board-run');
      runWith.append(node('h4', 'Run with an agent'));
      const pick = node('select'); pick.setAttribute('aria-label', `Agent to run ${task.title}`); pick.dataset.focusKey = `${task.id}:run-agent`;
      pick.append(...agents().map(a => new Option(a.name, a.name)));
      if (task.ownerKind === 'agent' && agents().some(a => a.name === task.owner)) pick.value = task.owner;
      const demo = node('label', undefined, 'check'), demoBox = node('input'); demoBox.type = 'checkbox';
      demo.append(demoBox, node('span', 'Offline demo (scripted, not live AI)'));
      runWith.append(pick, button('Run', act(async () => {
        const started = await api('run', 'POST', { agent: pick.value, boardTask: task.id, demo: demoBox.checked, task: '' });
        sheet().close(); await load(); say(`${pick.value} is working on “${task.title}”. Follow it in Tasks.`); followJob(started.id);
      }), { className: 'primary', focus: `${task.id}:run` }), demo);
      body.append(runWith);
    }
    // Linked run and comments.
    const run = node('div', undefined, 'board-run');
    run.append(node('h4', 'Linked run'));
    const runInput = node('input'); runInput.placeholder = 'Run ID'; runInput.value = task.runId || ''; runInput.setAttribute('aria-label', `Run linked to ${task.title}`);
    run.append(runInput, button('Link run', act(() => update(task, { runId: runInput.value.trim() }, 'Linked the run.')), { focus: `${task.id}:link-run` }));
    if (task.runId) run.append(button('Open linked run', () => { sheet().close(); openRun(task.runId); }));
    body.append(run);
    const comments = node('section', undefined, 'board-comments');
    comments.append(node('h4', 'Comments'));
    comments.append(...task.comments.map(c => node('p', `${c.kind === 'human' ? 'You' : c.actor}: ${c.text}`)));
    const commentForm = node('form', undefined, 'board-inline-form'), comment = node('input');
    comment.maxLength = 4000; comment.placeholder = 'Add a comment'; comment.setAttribute('aria-label', `Comment on ${task.title}`);
    commentForm.append(comment, button('Comment', act(() => update(task, { comment: comment.value })), { focus: `${task.id}:comment` }));
    commentForm.onsubmit = act(() => update(task, { comment: comment.value }));
    comments.append(commentForm);
    main.append(comments);
    sheetBody.append(main, side);
  }

  function renderWaitOptions(container, selected, self) {
    const others = tasks.filter(t => t.id !== self && t.status !== 'archived');
    container.replaceChildren(...(others.length ? others.map(t => {
      const label = node('label', undefined, 'check'), box = node('input');
      box.type = 'checkbox'; box.value = t.id; box.checked = selected.includes(t.id);
      label.append(box, node('span', `${t.title} (${LABEL[t.status]})`));
      return label;
    }) : [node('p', 'No other tasks yet.', 'helper')]));
  }

  // New task.
  const showCreate = show => { $('board-create').hidden = !show; $('board-new').setAttribute('aria-expanded', String(show)); if (show) { renderWaitOptions($('board-wait-options'), []); $('board-title').focus(); } };
  $('board-new').onclick = () => showCreate($('board-create').hidden);
  $('board-create-cancel').onclick = () => { showCreate(false); $('board-new').focus(); };
  $('board-create').onsubmit = act(async () => {
    const checklist = $('board-checks').value.split('\n').map(line => line.trim()).filter(Boolean);
    const title = $('board-title').value;
    await api('board', 'POST', { title, description: $('board-description').value, agentEligible: $('board-agent').checked, priority: $('board-priority').value, dependsOn: [...$('board-wait-options').querySelectorAll('input:checked')].map(i => i.value), ...(checklist.length ? { checklist } : {}) });
    $('board-create').reset(); showCreate(false); await load(); say(`Created “${title.trim()}”.`); $('board-new').focus();
  });
  $('board-show-archived').onchange = () => render();
  $('board-task-close').onclick = () => sheet().close();
  sheet().addEventListener('close', () => {
    sheetTask = null; $('board-task-status').textContent = '';
    if (sheetOpener) document.querySelector(`[data-focus-key="${CSS.escape(sheetOpener)}"]`)?.focus();
  });

  // Requirements import.
  const showIntake = show => { $('board-intake').hidden = !show; $('board-import').setAttribute('aria-expanded', String(show)); if (show) $('intake-file').focus(); };
  $('board-import').onclick = () => showIntake($('board-intake').hidden);
  $('intake-close').onclick = () => { showIntake(false); $('board-import').focus(); };
  $('intake-file').onchange = act(async () => {
    const file = $('intake-file').files[0]; if (!file) return;
    if (file.size > 800000) throw new Error('That file is too large to import. Split it into parts.');
    $('intake-text').value = await file.text();
    if (!$('intake-name').value) $('intake-name').value = file.name;
    say(`Loaded ${file.name}.`);
  });
  $('intake-preview').onclick = act(async () => {
    const method = document.querySelector('input[name="intake-method"]:checked').value;
    const trigger = $('intake-preview'); trigger.setAttribute('aria-disabled', 'true');
    $('intake-result').replaceChildren(node('p', method === 'model' ? 'Reading the document with your default model. This can take a minute.' : 'Reading the headings…', 'helper'));
    try { preview = await api('requirements/preview', 'POST', { name: $('intake-name').value.trim() || 'requirements.md', text: $('intake-text').value, method }); }
    catch (error) { $('intake-result').replaceChildren(node('p', error.message, 'form-error')); throw error; }
    finally { trigger.removeAttribute('aria-disabled'); }
    renderPreview();
    $('intake-result').querySelector('h3')?.focus();
  });

  function renderPreview() {
    const box = $('intake-result');
    if (!preview) { box.replaceChildren(); return; }
    const addable = preview.tasks.filter(t => t.selectable);
    const heading = node('h3', `${preview.tasks.length} task${preview.tasks.length === 1 ? '' : 's'} found in ${preview.document.name}`); heading.tabIndex = -1;
    const facts = [`${addable.length} can be added.`];
    if (preview.model) facts.push(`Read by ${preview.model.model || preview.model.provider}${preview.model.usage ? ` using ${((preview.model.usage.input || 0) + (preview.model.usage.output || 0)).toLocaleString('en')} tokens` : ''}.`);
    else facts.push('Read from headings; no model was used.');
    box.replaceChildren(heading, node('p', facts.join(' '), 'helper'));
    if (preview.model) box.append(node('p', 'A model wrote these titles, priorities and checks. Compare each task with its source lines: models sometimes add checks or priorities the document does not state.', 'intake-caution'));
    for (const problem of preview.problems) box.append(node('p', problem, 'form-error'));
    if (preview.questions.length) {
      const questions = node('div', undefined, 'intake-questions');
      questions.append(node('h4', 'Questions the document leaves open'));
      const list = node('ul'); list.append(...preview.questions.map(q => node('li', q))); questions.append(list);
      box.append(questions);
    }
    const byKey = new Map(preview.tasks.map(t => [t.key, t])), boxes = new Map();
    const list = node('ul', undefined, 'intake-tasks');
    for (const task of preview.tasks) {
      const li = node('li', undefined, 'intake-task'); li.dataset.selectable = String(task.selectable);
      const label = node('label', undefined, 'check'), tick = node('input');
      tick.type = 'checkbox'; tick.value = task.key; tick.checked = task.selectable; tick.disabled = !task.selectable;
      boxes.set(task.key, tick);
      label.append(tick, node('strong', task.title));
      li.append(label);
      const meta = [];
      if (task.priority !== 'normal') meta.push(task.priority === 'high' ? 'High priority' : 'Low priority');
      if (task.estimate) meta.push(`Estimate: ${task.estimate}`);
      if (task.dependsOn.length) meta.push(`Waits on ${task.dependsOn.map(k => `“${byKey.get(k).title}”`).join(', ')}`);
      if (task.anchor.lines) meta.push(`Lines ${task.anchor.lines[0]}–${task.anchor.lines[1]}`);
      if (meta.length) li.append(node('p', meta.join(' · '), 'helper'));
      if (task.description) li.append(node('p', task.description));
      if (task.acceptance.length) {
        const checks = node('ul', undefined, 'intake-checks'), uncited = new Set(task.uncitedChecks || []);
        for (const check of task.acceptance) { const item = node('li', check); if (uncited.has(check)) item.append(node('span', ' Not in the document', 'check-uncited')); checks.append(item); }
        li.append(node('h4', 'Acceptance checks'), checks);
        if (uncited.size) li.append(node('p', `${uncited.size === task.acceptance.length ? 'None of these checks appear' : `${uncited.size} of ${task.acceptance.length} checks do not appear`} word for word in the document. Keep them only if you agree; you can remove them from the card later.`, 'helper'));
      }
      if (task.duplicateOf) li.append(node('p', `Already on the board as “${task.duplicateOf.title}” (${LABEL[task.duplicateOf.status] || task.duplicateOf.status}).`, 'form-error'));
      for (const problem of task.problems) li.append(node('p', problem, 'form-error'));
      if (task.excerpt) { const source = node('details'); source.append(node('summary', 'Source lines'), node('pre', task.excerpt, 'intake-excerpt')); li.append(source); }
      list.append(li);
    }
    // Ticking a task ticks what it waits on; unticking one unticks what waits on it.
    const waitsOn = key => byKey.get(key).dependsOn, waitedBy = key => preview.tasks.filter(t => t.dependsOn.includes(key)).map(t => t.key);
    const cascade = (key, on, seen = new Set()) => { if (seen.has(key)) return; seen.add(key); const tick = boxes.get(key); if (!tick || tick.disabled) return; tick.checked = on; (on ? waitsOn(key) : waitedBy(key)).forEach(next => cascade(next, on, seen)); };
    for (const [key, tick] of boxes) tick.onchange = () => { cascade(key, tick.checked); count(); };
    box.append(list);
    const agentsLabel = node('label', undefined, 'check'), agentsBox = node('input');
    agentsBox.type = 'checkbox'; agentsLabel.append(agentsBox, node('span', 'Agents may see these tasks'));
    const commit = node('button', '', 'primary'); commit.type = 'button';
    const count = () => { const n = [...boxes.values()].filter(t => t.checked).length; commit.textContent = `Add ${n} task${n === 1 ? '' : 's'} to the board`; commit.disabled = !n; };
    count();
    commit.onclick = act(async () => {
      const keys = [...boxes.values()].filter(t => t.checked).map(t => t.value);
      const result = await api('requirements/commit', 'POST', { id: preview.id, keys, agentEligible: agentsBox.checked });
      preview = null; renderPreview(); $('intake-text').value = ''; $('intake-name').value = ''; $('intake-file').value = '';
      showIntake(false); await load(); say(`Added ${result.created.length} task${result.created.length === 1 ? '' : 's'} from the document.`); $('board-import').focus();
    });
    box.append(node('div', undefined, 'form-actions'));
    box.lastChild.append(agentsLabel, commit);
  }

  return { load, render, openTask };
}
