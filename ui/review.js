import { approvalSummary, commandScopeText } from './approvals.js';

// Review Center: one inbox for approvals, tasks awaiting acceptance, plans
// awaiting a go-ahead and worktree commits awaiting a merge. Notes stay on the
// item until the person sends them, and show when they were written on an
// earlier version.

/** Splits a unified diff into files and hunks for display and notes. */
export function parseDiff(diff) {
  const files = [];
  let file, hunk;
  for (const line of String(diff || '').split('\n')) {
    const start = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (start) { file = { path: start[2], hunks: [] }; files.push(file); hunk = null; continue; }
    if (!file) continue;
    if (line.startsWith('@@ ')) { hunk = { header: line, lines: [] }; file.hunks.push(hunk); continue; }
    if (hunk && /^[ +\-\\]/.test(line)) hunk.lines.push(line);
  }
  return files;
}

/** Where a note belongs, in plain words. */
export function anchorText(anchor) {
  if (anchor?.type === 'step') return `On step ${anchor.step}`;
  if (anchor?.type === 'check') return `On check “${anchor.text}”`;
  if (anchor?.type === 'hunk') return `On ${anchor.file} ${anchor.hunk.split('@@')[1]?.trim() || ''}`.trim();
  return 'General note';
}

export function createReview({ api, notice, decideApproval, openRun, runPlan, followJob, onCount }) {
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = text; if (className) n.className = className; return n; };
  const button = (text, onclick, className = 'secondary') => { const b = node('button', text, className); b.type = 'button'; b.onclick = onclick; return b; };
  let inbox = { tasks: [], plans: [], merges: [], sandbox: [], notes: {} }, approvals = [], selected = null, busy = false, listKey = '';
  const act = fn => async event => {
    event?.preventDefault?.();
    if (busy) return;
    busy = true;
    try { await fn(); } catch (error) { notice(error.message); status(error.message); } finally { busy = false; }
  };
  const status = message => { const line = $('review-detail').querySelector('.review-status'); if (line) line.textContent = message; };
  const key = item => `${item.kind}:${item.id}`;
  const items = () => [
    ...approvals.map(a => ({ kind: 'approval', id: a.id, title: approvalSummary(a.request), detail: 'Waiting for your decision' })),
    ...inbox.tasks.map(t => ({ kind: 'task', id: t.id, title: t.title, detail: `${t.owner ? `From ${t.owner}` : 'Unassigned'} · ${t.checklist.filter(c => c.done).length} of ${t.checklist.length} checks` })),
    ...inbox.plans.map(p => ({ kind: 'plan', id: p.id, title: p.task.split('\n')[0].slice(0, 120), detail: `${p.steps.length} steps${p.demo ? ' · scripted demo' : ''}` })),
    ...inbox.merges.filter(m => m.ready).map(m => ({ kind: 'merge', id: m.name, title: m.name, detail: `${m.files.length} file${m.files.length === 1 ? '' : 's'} into ${m.targetBranch}` })),
    ...(inbox.sandbox || []).map(c => ({ kind: 'sandbox', id: c.id, title: [c.command, ...c.args].join(' ').slice(0, 120), detail: `${c.agent ? `${c.agent} · ` : ''}${c.changes} file change${c.changes === 1 ? '' : 's'} in BoxLite` })),
  ];
  const count = () => onCount(items().length);

  async function load() {
    inbox = await api('review');
    renderList(true);
    if (selected && !items().some(i => key(i) === key(selected))) selected = null;
    await renderDetail();
    count();
  }
  /** Called with each state refresh; never steals focus or redraws an open item. */
  function setApprovals(list) {
    approvals = list;
    count();
    if ($('review').hidden) return;
    renderList();
    if (selected?.kind === 'approval' && !approvals.some(a => a.id === selected.id)) { selected = null; void renderDetail(); }
  }

  function renderList(force = false) {
    const all = items(), next = JSON.stringify([all.map(key), selected && key(selected), inbox.merges.map(m => [m.name, m.ready, m.reason])]);
    if (!force && next === listKey) return;
    listKey = next;
    const focused = document.activeElement?.dataset?.reviewKey;
    const groups = [['approval', 'Approvals waiting'], ['task', 'Tasks awaiting review'], ['plan', 'Plans to review'], ['sandbox', 'Sandbox changes'], ['merge', 'Changes to merge']];
    const container = $('review-list');
    container.replaceChildren();
    if (!all.length) container.append(node('p', 'Nothing needs your review right now. Approvals, finished tasks, new plans and worktree changes appear here.', 'helper'));
    for (const [kind, title] of groups) {
      const members = all.filter(i => i.kind === kind);
      if (!members.length) continue;
      const group = node('section', undefined, 'review-group');
      group.append(node('h2', `${title} (${members.length})`));
      const list = node('ul');
      for (const item of members) {
        const li = node('li'), b = button('', () => select(item), 'review-item');
        b.dataset.reviewKey = key(item);
        b.append(node('span', item.title, 'review-item-title'), node('span', item.detail, 'review-item-detail'));
        if (selected && key(selected) === key(item)) b.setAttribute('aria-current', 'true');
        li.append(b); list.append(li);
      }
      group.append(list); container.append(group);
    }
    const blocked = inbox.merges.filter(m => !m.ready && m.reason !== 'No new commits to merge.');
    if (blocked.length) {
      const more = node('details', undefined, 'review-group');
      more.append(node('summary', `Worktrees not ready to merge (${blocked.length})`));
      const list = node('ul'); list.append(...blocked.map(m => node('li', `${m.name}: ${m.reason}`))); more.append(list);
      container.append(more);
    }
    if (focused) container.querySelector(`[data-review-key="${CSS.escape(focused)}"]`)?.focus();
  }

  async function select(item) {
    selected = { kind: item.kind, id: item.id };
    renderList(true);
    await renderDetail();
    $('review-detail').querySelector('h2')?.focus();
  }

  async function renderDetail() {
    const detail = $('review-detail');
    if (!selected) { detail.replaceChildren(node('p', items().length ? 'Choose an item to review it.' : '', 'helper')); return; }
    const heading = node('h2'); heading.tabIndex = -1;
    const line = node('p', '', 'review-status'); line.setAttribute('role', 'status');
    if (selected.kind === 'approval') return renderApproval(detail, heading, line);
    if (selected.kind === 'task') return renderTask(detail, heading, line);
    if (selected.kind === 'plan') return renderPlan(detail, heading, line);
    if (selected.kind === 'sandbox') return renderSandbox(detail, heading, line);
    return renderMerge(detail, heading, line);
  }

  function renderApproval(detail, heading, line) {
    const approval = approvals.find(a => a.id === selected.id);
    if (!approval) { selected = null; return renderDetail(); }
    heading.textContent = `Approve: ${approvalSummary(approval.request)}`;
    detail.replaceChildren(heading);
    const scope = commandScopeText(approval.request);
    if (scope) detail.append(node('p', scope, 'approval-scope'));
    detail.append(node('h3', 'Exact request'), node('pre', JSON.stringify(approval.request, null, 2), 'review-pre'));
    const actions = node('div', undefined, 'form-actions');
    actions.append(button('Approve', act(async () => { await decideApproval(approval.id, true); status('Approved.'); }), 'primary'), button('Decline', act(async () => { await decideApproval(approval.id, false); status('Declined.'); })));
    detail.append(actions, line);
  }

  function notesSection(item, version, anchors, { sendLabel } = {}) {
    const record = inbox.notes[key(item)] || { notes: [], deliveries: [] };
    const section = node('section', undefined, 'review-notes');
    section.append(node('h3', 'Your notes'));
    const list = node('ul');
    for (const note of record.notes) {
      const li = node('li', undefined, 'review-note');
      li.append(node('p', anchorText(note.anchor), 'review-note-anchor'), node('p', note.text));
      const facts = [note.delivered ? (note.delivered.to === 'planner' ? 'Sent to the planner' : 'Added to the task as a comment') : 'Not sent yet'];
      if (note.version !== version) facts.push('written on an earlier version');
      li.append(node('p', facts.join(' · '), 'helper'));
      if (!note.delivered) li.append(button('Remove note', act(async () => { await api('review/notes/remove', 'POST', { item, note: note.id }); await load(); }), 'link-button'));
      list.append(li);
    }
    if (!record.notes.length) list.append(node('li', 'No notes yet.', 'helper'));
    const failed = record.deliveries.filter(d => d.status === 'failed').at(-1);
    if (failed) section.append(node('p', `The last attempt to send notes failed: ${failed.error}`, 'form-error'));
    const form = node('form', undefined, 'review-note-form');
    const about = node('select'); about.setAttribute('aria-label', 'What the note is about');
    for (const [label, anchor] of anchors) { const option = new Option(label, JSON.stringify(anchor)); about.append(option); }
    const text = node('textarea'); text.rows = 3; text.maxLength = 2000; text.setAttribute('aria-label', 'Note'); text.placeholder = sendLabel ? `Say what to change. ${sendLabel}` : 'Add a note for the record.';
    const aboutLabel = node('label', 'About'); aboutLabel.append(about);
    form.append(aboutLabel, text, button('Add note', null));
    form.lastChild.type = 'submit';
    form.onsubmit = act(async () => { await api('review/notes', 'POST', { item, anchor: JSON.parse(about.value), text: text.value }); await load(); status('Note added.'); });
    section.append(list, form);
    section.focusNote = anchor => { about.value = JSON.stringify(anchor); text.focus(); };
    return { section, unsent: record.notes.filter(n => !n.delivered).length };
  }

  async function renderTask(detail, heading, line) {
    const task = inbox.tasks.find(t => t.id === selected.id);
    if (!task) { selected = null; return renderDetail(); }
    const item = { kind: 'task', id: task.id };
    heading.textContent = task.title;
    detail.replaceChildren(heading, node('p', [task.owner ? `Finished by ${task.owner}` : 'Unassigned', task.priority !== 'normal' ? `${task.priority} priority` : '', task.source?.document ? `from ${task.source.document}` : ''].filter(Boolean).join(' · '), 'helper'));
    detail.append(node('p', task.description || 'No description.', task.description ? 'review-text' : 'helper'));
    const notes = notesSection(item, task.version, [['General note', null], ...task.checklist.map(c => [`Check: ${c.text}`, { check: c.id }])], { sendLabel: 'Notes go to the task when you request changes.' });
    const checks = node('section'); checks.append(node('h3', 'Acceptance checks'));
    const list = node('ul', undefined, 'board-checklist');
    for (const check of task.checklist) {
      const li = node('li'), label = node('label', undefined, 'check'), box = node('input');
      box.type = 'checkbox'; box.checked = check.done;
      box.onchange = act(async () => { await api('board/' + task.id, 'PUT', { revision: task.revision, check: { id: check.id, done: box.checked } }); await load(); });
      label.append(box, node('span', check.text));
      li.append(label, button('Note', () => notes.section.focusNote({ check: check.id }), 'link-button'));
      li.lastChild.setAttribute('aria-label', `Add a note on: ${check.text}`);
      list.append(li);
    }
    if (!task.checklist.length) list.append(node('li', 'This task has no acceptance checks.', 'helper'));
    checks.append(list); detail.append(checks);
    if (task.runId) {
      const report = node('section'); report.append(node('h3', 'Agent’s report'));
      try {
        const run = await api('runs/' + encodeURIComponent(task.runId));
        const text = run.messages?.filter(m => m.role === 'assistant' && m.content).at(-1)?.content || 'The linked run has no written report.';
        report.append(node('p', text.length > 4000 ? text.slice(0, 4000) + '…' : text, 'review-text'));
      } catch (error) { report.append(node('p', `The linked run could not be read: ${error.message}`, 'form-error')); }
      report.append(button('Open the run', () => openRun(task.runId)));
      detail.append(report);
    }
    if (task.comments.length) { const comments = node('section'); comments.append(node('h3', 'Comments'), ...task.comments.map(c => node('p', `${c.kind === 'human' ? 'You' : c.actor}: ${c.text}`))); detail.append(comments); }
    detail.append(notes.section);
    const open = task.checklist.filter(c => !c.done).length, actions = node('div', undefined, 'form-actions');
    if (open) actions.append(node('p', `Tick every check to accept (${open} open).`, 'helper'));
    else actions.append(button('Accept task', act(async () => { await api('board/' + task.id, 'PUT', { revision: task.revision, status: 'done' }); selected = null; await load(); $('review-list').querySelector('button')?.focus(); notice(`Accepted “${task.title}”.`); }), 'primary'));
    const send = button(notes.unsent ? `Request changes (${notes.unsent} note${notes.unsent === 1 ? '' : 's'})` : 'Request changes', act(async () => { await api(`review/tasks/${task.id}/request-changes`, 'POST', { revision: task.revision }); selected = null; await load(); notice(`Sent “${task.title}” back with your notes.`); }));
    if (!notes.unsent) send.setAttribute('aria-describedby', 'review-request-hint');
    actions.append(send);
    detail.append(actions);
    if (!notes.unsent) { const hint = node('p', 'Add a note saying what to change, then request changes.', 'helper'); hint.id = 'review-request-hint'; detail.append(hint); }
    detail.append(line);
  }

  function renderPlan(detail, heading, line) {
    const plan = inbox.plans.find(p => p.id === selected.id);
    if (!plan) { selected = null; return renderDetail(); }
    const item = { kind: 'plan', id: plan.id };
    heading.textContent = `Plan: ${plan.task.split('\n')[0].slice(0, 160)}`;
    detail.replaceChildren(heading, node('p', `Made ${new Date(plan.created).toLocaleString()}${plan.demo ? ' by the scripted demo, not a model' : ''} · saved as team ${plan.name}`, 'helper'));
    const notes = notesSection(item, plan.id, [['General note', null], ...plan.steps.map(s => [`Step ${s.id} (${s.agent})`, { step: s.id }])], { sendLabel: 'Notes go to the planner when you ask for a revised plan.' });
    const steps = node('ol', undefined, 'review-steps');
    for (const step of plan.steps) {
      const li = node('li', undefined, 'review-step'), head = node('div', undefined, 'review-step-head');
      const note = button('Note', () => notes.section.focusNote({ step: step.id }), 'link-button');
      note.setAttribute('aria-label', `Add a note on step ${step.id}`);
      head.append(node('strong', `${step.id} · ${step.agent}`), note);
      const after = (step.dependsOn || []).length ? `After ${step.dependsOn.join(', ')}` : 'Starts first';
      li.append(head, node('p', step.task), node('p', `${after}${step.approval ? ' · asks for your approval before it runs' : ''}`, 'helper'));
      steps.append(li);
    }
    detail.append(node('h3', 'Steps'), steps, notes.section);
    const actions = node('div', undefined, 'form-actions');
    actions.append(button('Run this plan', act(async () => { await runPlan(plan); selected = null; await load(); }), 'primary'));
    const revise = button(notes.unsent ? `Revise with my notes (${notes.unsent})` : 'Revise with my notes', act(async () => { const job = await api(`review/plans/${plan.id}/revise`, 'POST', {}); selected = null; await load(); followJob(job.id); }));
    if (!notes.unsent) revise.setAttribute('aria-describedby', 'review-revise-hint');
    actions.append(revise, button('Dismiss', act(async () => { await api(`review/plans/${plan.id}/dismiss`, 'POST', {}); selected = null; await load(); notice('Plan dismissed.'); })));
    detail.append(actions);
    if (!notes.unsent) { const hint = node('p', 'Add notes on the steps you want changed, then ask for a revised plan. Nothing is sent until you do.', 'helper'); hint.id = 'review-revise-hint'; detail.append(hint); }
    detail.append(line);
  }

  const diffBlock = text => {
    const pre = node('pre', undefined, 'review-diff');
    for (const lineText of text.split('\n')) pre.append(node('span', lineText + '\n', lineText.startsWith('@@') ? 'diff-hunk' : lineText.startsWith('+') ? 'diff-add' : lineText.startsWith('-') ? 'diff-del' : 'diff-context'));
    return pre;
  };
  async function renderSandbox(detail, heading, line) {
    heading.textContent = 'Loading the changes…';
    detail.replaceChildren(heading);
    let set;
    try { set = await api('review/sandbox/' + encodeURIComponent(selected.id)); }
    catch (error) { detail.replaceChildren(heading, node('p', error.message, 'form-error')); return; }
    heading.textContent = `Changes from ${[set.command, ...set.args].join(' ')}`.slice(0, 200);
    detail.replaceChildren(heading, node('p', [set.agent ? `Run by ${set.agent}` : '', `exit code ${set.exitCode}`, `in BoxLite with ${set.image.split('@')[0]}`, new Date(set.created).toLocaleString()].filter(Boolean).join(' · '), 'helper'));
    detail.append(node('p', 'These changes were made on a copy of the project in a virtual machine with no network. Nothing has changed in your project yet. Choose what to apply.', 'review-text'));
    if (set.output) { const output = node('details'); output.append(node('summary', set.truncated ? 'Command output (cut at 100 KB)' : 'Command output'), node('pre', set.output, 'review-pre')); detail.append(output); }
    const boxes = [];
    const list = node('div', undefined, 'sandbox-files');
    const word = { added: 'Added', modified: 'Changed', deleted: 'Deleted' };
    for (const file of set.files) {
      const item = node('section', undefined, 'review-diff-file sandbox-file');
      const label = node('label', undefined, 'check'), box = node('input');
      box.type = 'checkbox'; box.value = file.path; box.checked = !file.stale; box.disabled = file.stale;
      boxes.push(box);
      label.append(box, node('span', `${word[file.kind]}: ${file.path}`));
      item.append(label);
      if (file.stale) item.append(node('p', 'You changed this file after the command ran, so it will not be applied. Run the command again to get a fresh change.', 'form-error'));
      if (file.note) item.append(node('p', file.note, 'form-error'));
      if (file.binary) item.append(node('p', 'Binary file; its contents are not shown.', 'helper'));
      else if (file.tooLarge) item.append(node('p', 'Too large to show here.', 'helper'));
      else if (file.diff) item.append(diffBlock(file.diff));
      else if (file.diff === '' && file.kind === 'modified') item.append(node('p', 'No line changes to show: only the end of the file or its line endings changed.', 'helper'));
      else if (file.kind === 'added') item.append(node('p', 'Empty file.', 'helper'));
      list.append(item);
    }
    detail.append(node('h3', 'Files'), list);
    if (set.rejected.length) {
      const rejected = node('section');
      rejected.append(node('h3', 'Not offered'), node('p', 'These came back from the box but cannot be applied:', 'helper'));
      const items = node('ul'); items.append(...set.rejected.map(entry => node('li', `${entry.path}: ${entry.reason}`))); rejected.append(items);
      detail.append(rejected);
    }
    const actions = node('div', undefined, 'form-actions');
    const apply = button('', act(async () => {
      const paths = boxes.filter(box => box.checked).map(box => box.value);
      const result = await api(`review/sandbox/${set.id}/apply`, 'POST', { paths });
      selected = null; await load();
      notice([`Applied ${result.applied.length} file${result.applied.length === 1 ? '' : 's'}.`, result.stale.length ? `${result.stale.length} changed here since the run and were left alone.` : '', result.refused.length ? `${result.refused.length} refused.` : ''].filter(Boolean).join(' '));
    }), 'primary');
    const count = () => { const n = boxes.filter(box => box.checked).length; apply.textContent = `Apply ${n} selected change${n === 1 ? '' : 's'}`; apply.disabled = !n; };
    boxes.forEach(box => { box.onchange = count; }); count();
    actions.append(apply, button('Discard all', act(async () => { await api(`review/sandbox/${set.id}/discard`, 'POST', {}); selected = null; await load(); notice('Discarded the sandbox changes.'); })));
    detail.append(actions, line);
  }

  async function renderMerge(detail, heading, line) {
    const summary = inbox.merges.find(m => m.name === selected.id && m.ready);
    if (!summary) { selected = null; return renderDetail(); }
    heading.textContent = `Merge ${summary.name}`;
    detail.replaceChildren(heading, node('p', 'Loading the changes…', 'helper'));
    let merge;
    try { merge = await api('review/merges/' + encodeURIComponent(summary.name)); }
    catch (error) { detail.replaceChildren(heading, node('p', error.message, 'form-error')); return; }
    const item = { kind: 'merge', id: merge.name }, files = parseDiff(merge.diff);
    const anchors = [['General note', null], ...files.flatMap(f => f.hunks.map(h => [`${f.path} ${h.header.split('@@')[1]?.trim() || ''}`, { file: f.path, hunk: h.header }]))];
    const notes = notesSection(item, merge.after, anchors);
    detail.replaceChildren(heading, node('p', `${merge.files.length} file${merge.files.length === 1 ? '' : 's'} from ${merge.sourceBranch} into ${merge.targetBranch} · commit ${merge.after.slice(0, 12)}`, 'helper'));
    if (merge.clipped) detail.append(node('p', 'The diff is too long to show in full here. Review the rest with Git before merging.', 'form-error'));
    for (const file of files) {
      const section = node('section', undefined, 'review-diff-file');
      section.append(node('h3', file.path));
      for (const hunk of file.hunks) {
        const head = node('div', undefined, 'review-hunk-head');
        const note = button('Note', () => notes.section.focusNote({ file: file.path, hunk: hunk.header }), 'link-button');
        note.setAttribute('aria-label', `Add a note on ${file.path} ${hunk.header}`);
        head.append(node('code', hunk.header), note);
        const pre = node('pre', undefined, 'review-diff');
        for (const text of hunk.lines) pre.append(node('span', text + '\n', text.startsWith('+') ? 'diff-add' : text.startsWith('-') ? 'diff-del' : 'diff-context'));
        section.append(head, pre);
      }
      detail.append(section);
    }
    detail.append(notes.section);
    const actions = node('div', undefined, 'form-actions');
    actions.append(button(`Merge into ${merge.targetBranch}`, act(async () => { const result = await api(`review/merges/${encodeURIComponent(merge.name)}/merge`, 'POST', { after: merge.after }); selected = null; await load(); notice(`Merged ${result.files.length} file${result.files.length === 1 ? '' : 's'} into ${result.branch}.`); }), 'primary'));
    detail.append(actions, node('p', 'Merging moves your branch forward to exactly the commit shown here. If the worktree changes in the meantime, the merge stops and asks you to review again.', 'helper'), line);
  }

  /** Refreshes the inbox count without redrawing an item being reviewed. */
  async function poll() { inbox = await api('review'); count(); if (!$('review').hidden) renderList(); }

  return { load, poll, setApprovals, count: () => items().length };
}
