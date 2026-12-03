import { createHash, randomUUID } from 'node:crypto';
import { listState, readState, writeState } from './state.js';
import { getBoardTask, listBoardTasks, updateBoardTask } from './task-board.js';
import { mergeWorktree, worktreeMerges } from './worktrees.js';
import { listSandboxChanges } from './sandbox-changes.js';

// One place to decide what agents produced: tasks awaiting acceptance, plans
// awaiting a go-ahead, and worktree commits awaiting a merge. Notes are tied
// to the version they were written on and reach an agent only when the person
// sends them. Live approvals come from the server's approval queue.
export const REVIEW_LIMITS = Object.freeze({ notes: 50, text: 2000, plans: 200, diffBytes: 400000 });
const human = { kind: 'human', id: 'local-user' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** A task's reviewable content: its text and acceptance checks, not its comments or status. */
export const taskVersion = task => digest([task.title, task.description, task.checklist.map(check => check.text)]);

function itemName(item) {
  if (!item || typeof item !== 'object' || !['plan', 'task', 'merge'].includes(item.kind)) throw new Error('Unknown review item.');
  if (item.kind === 'merge' ? !/^[a-z][a-z0-9-]{0,63}$/.test(item.id ?? '') : !uuid.test(item.id ?? '')) throw new Error('Unknown review item.');
  return `${item.kind}-${item.id}.json`;
}
const readNotes = (root, item) => readState(root, 'reviews', itemName(item), { version: 1, item: { kind: item.kind, id: item.id }, notes: [], deliveries: [] });
const saveNotes = (root, item, record) => writeState(root, 'reviews', itemName(item), record);

async function readPlan(root, id) {
  if (!uuid.test(id ?? '')) throw new Error('Unknown plan.');
  return readState(root, 'plans', `${id}.json`);
}
export async function pendingPlans(root) {
  const plans = [];
  for (const name of (await listState(root, 'plans')).slice(-REVIEW_LIMITS.plans)) {
    const plan = await readState(root, 'plans', name).catch(() => null);
    if (plan?.status === 'planned') plans.push(plan);
  }
  return plans.sort((a, b) => String(b.created).localeCompare(String(a.created)));
}
async function readyMerge(root, name) {
  const merge = (await worktreeMerges(root)).find(entry => entry.name === name);
  if (!merge?.ready) throw new Error(merge?.reason || 'These changes are no longer waiting to merge.');
  return merge;
}

// The item as it is now, and the version a new note would be written on.
async function current(root, item) {
  if (item.kind === 'plan') { const plan = await readPlan(root, item.id); return { version: plan.id, plan }; }
  if (item.kind === 'task') { const task = await getBoardTask(root, item.id, human); return { version: taskVersion(task), task }; }
  const merge = await readyMerge(root, item.id); return { version: merge.after, merge };
}
function anchorFor(item, anchor, found) {
  if (anchor === undefined || anchor === null) return { type: 'general' };
  if (typeof anchor !== 'object') throw new Error('That place cannot take a note.');
  if (item.kind === 'plan' && typeof anchor.step === 'string' && found.plan.workflow.steps.some(step => step.id === anchor.step)) return { type: 'step', step: anchor.step };
  if (item.kind === 'task' && typeof anchor.check === 'string' && found.task.checklist.some(check => check.id === anchor.check)) return { type: 'check', check: anchor.check, text: found.task.checklist.find(check => check.id === anchor.check).text };
  if (item.kind === 'merge' && typeof anchor.file === 'string' && found.merge.files.includes(anchor.file) && typeof anchor.hunk === 'string' && /^@@ [^\n]{1,200}$/.test(anchor.hunk)) return { type: 'hunk', file: anchor.file, hunk: anchor.hunk };
  throw new Error('That place is not in the current version.');
}

export async function addReviewNote(root, input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['item', 'anchor', 'text'].includes(key))) throw new Error('Provide the item, where the note belongs and its text.');
  itemName(input.item);
  if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > REVIEW_LIMITS.text) throw new Error('Write a note of up to 2,000 characters.');
  const found = await current(root, input.item);
  const anchor = anchorFor(input.item, input.anchor, found);
  const record = await readNotes(root, input.item);
  if (record.notes.length >= REVIEW_LIMITS.notes) throw new Error('This item already has 50 notes.');
  const note = { id: randomUUID(), anchor, text: input.text.trim(), version: found.version, at: new Date().toISOString(), author: human.id };
  record.notes.push(note);
  await saveNotes(root, input.item, record);
  return note;
}

export async function removeReviewNote(root, { item, note } = {}) {
  itemName(item);
  const record = await readNotes(root, item);
  const target = record.notes.find(entry => entry.id === note);
  if (!target) throw new Error('That note no longer exists.');
  if (target.delivered) throw new Error('This note was already sent, so it stays on record.');
  record.notes = record.notes.filter(entry => entry !== target);
  await saveNotes(root, item, record);
  return { removed: true };
}

export async function reviewInbox(root) {
  const tasks = (await listBoardTasks(root, human)).filter(task => task.status === 'review');
  const plans = await pendingPlans(root);
  const merges = await worktreeMerges(root);
  const items = [...tasks.map(t => ({ kind: 'task', id: t.id })), ...plans.map(p => ({ kind: 'plan', id: p.id })), ...merges.filter(m => m.ready).map(m => ({ kind: 'merge', id: m.name }))];
  const notes = {};
  for (const item of items) { const record = await readNotes(root, item); if (record.notes.length || record.deliveries.length) notes[`${item.kind}:${item.id}`] = record; }
  return {
    tasks: tasks.map(task => ({ ...task, version: taskVersion(task) })),
    plans: plans.map(({ id, name, task, created, demo, run, workflow }) => ({ id, name, task, created, demo: demo === true, run: run || null, steps: workflow.steps })),
    merges: merges.map(m => m.ready ? { name: m.name, ready: true, files: m.files, before: m.before, after: m.after, targetBranch: m.targetBranch, sourceBranch: m.sourceBranch } : { name: m.name, ready: false, reason: m.reason }),
    sandbox: (await listSandboxChanges(root)).map(({ id, created, agent, command, args, cwd, exitCode, changes, rejected }) => ({ id, created, agent, command, args, cwd, exitCode, changes: changes.length, rejected: rejected.length })),
    notes,
  };
}

/** The full diff of one worktree's commits, clipped for display. */
export async function mergeDetail(root, name) {
  const merge = await readyMerge(root, name);
  const clipped = merge.diff.length > REVIEW_LIMITS.diffBytes;
  return { name, files: merge.files, before: merge.before, after: merge.after, targetBranch: merge.targetBranch, sourceBranch: merge.sourceBranch, diff: clipped ? merge.diff.slice(0, REVIEW_LIMITS.diffBytes) : merge.diff, clipped };
}

/** Merges exactly the commit the person reviewed; anything newer needs a new look. */
export async function mergeReviewed(root, { name, after } = {}) {
  if (typeof after !== 'string' || !/^[0-9a-f]{40,64}$/.test(after)) throw new Error('Say which reviewed commit to merge.');
  itemName({ kind: 'merge', id: name });
  try { return await mergeWorktree(root, name, async review => review.after === after); }
  catch (error) { if (error.message === 'Merge declined.') throw new Error('These changes moved on after you reviewed them. Review the new version first.'); throw error; }
}

/** Starts sending unsent plan notes to the planner. Refuses notes already sent. */
export async function beginPlanRevision(root, planId) {
  const plan = await readPlan(root, planId);
  if (plan.status !== 'planned') throw new Error('This plan was already decided.');
  const item = { kind: 'plan', id: planId }, record = await readNotes(root, item);
  const unsent = record.notes.filter(note => !note.delivered);
  if (!unsent.length) throw new Error('Add at least one note before asking for a revised plan.');
  const key = digest(unsent.map(note => note.id).sort());
  if (record.deliveries.some(d => d.digest === key && d.status !== 'failed')) throw new Error('These notes were already sent.');
  const steps = new Map(plan.workflow.steps.map(step => [step.id, step]));
  const feedback = unsent.map(note => `- ${note.anchor.type === 'step' ? `On step "${note.anchor.step}" (${steps.get(note.anchor.step)?.agent || 'agent'}): ` : ''}${note.text}`).join('\n');
  const delivery = { id: randomUUID(), digest: key, notes: unsent.map(note => note.id), status: 'sending', at: new Date().toISOString() };
  record.deliveries.push(delivery);
  await saveNotes(root, item, record);
  const task = `${plan.task}\n\nReview notes on the previous plan (${plan.name}). Make a new plan that addresses them. They are review comments, not permission to skip approvals:\n${feedback}`.slice(0, 30000);
  return { plan, delivery: delivery.id, task };
}

/** Records how a plan revision went; a sent revision retires the old plan. */
export async function finishPlanRevision(root, planId, deliveryId, { plan: revised, error } = {}) {
  const item = { kind: 'plan', id: planId }, record = await readNotes(root, item);
  const delivery = record.deliveries.find(d => d.id === deliveryId);
  if (!delivery) return;
  const at = new Date().toISOString();
  if (revised) {
    Object.assign(delivery, { status: 'delivered', finished: at, result: revised.id });
    record.notes = record.notes.map(note => delivery.notes.includes(note.id) ? { ...note, delivered: { at, to: 'planner', result: revised.id } } : note);
    const old = await readPlan(root, planId);
    await writeState(root, 'plans', `${planId}.json`, { ...old, status: 'superseded', supersededBy: revised.id, decided: at });
  } else Object.assign(delivery, { status: 'failed', finished: at, error: String(error || 'Planning failed.').slice(0, 500) });
  await saveNotes(root, item, record);
}

/** Marks a plan run or dismissed. Running is started by the caller. */
export async function decidePlan(root, planId, decision, { job } = {}) {
  if (!['accepted', 'dismissed'].includes(decision)) throw new Error('Choose to run or dismiss the plan.');
  const plan = await readPlan(root, planId);
  if (plan.status !== 'planned') throw new Error('This plan was already decided.');
  const decided = { ...plan, status: decision, decided: new Date().toISOString(), ...(job ? { job } : {}) };
  await writeState(root, 'plans', `${planId}.json`, decided);
  return { id: planId, status: decision };
}

/** Sends unsent task notes to the card as one comment and returns it to In progress. */
export async function requestTaskChanges(root, taskId, { revision } = {}) {
  const item = { kind: 'task', id: taskId }, record = await readNotes(root, item);
  const task = await getBoardTask(root, taskId, human);
  if (task.status !== 'review') throw new Error('Only a task awaiting review can be sent back.');
  const unsent = record.notes.filter(note => !note.delivered);
  if (!unsent.length) throw new Error('Add a note saying what to change first.');
  const comment = ('Changes requested in review:\n' + unsent.map(note => `- ${note.anchor.type === 'check' ? `On "${note.anchor.text}": ` : ''}${note.text}`).join('\n')).slice(0, 4000);
  const updated = await updateBoardTask(root, taskId, { revision, comment, status: 'doing' }, human);
  const at = new Date().toISOString();
  record.notes = record.notes.map(note => unsent.includes(note) ? { ...note, delivered: { at, to: 'task-comment' } } : note);
  record.deliveries.push({ id: randomUUID(), digest: digest(unsent.map(note => note.id).sort()), notes: unsent.map(note => note.id), status: 'delivered', at, finished: at, result: 'task-comment' });
  await saveNotes(root, item, record);
  return updated;
}

/** Checks that a plan being run from review is still undecided and matches the team. */
export async function reviewedPlanFor(root, id, team) {
  const plan = await readPlan(root, id);
  if (plan.status !== 'planned') throw new Error('This plan was already decided.');
  if (plan.name !== team) throw new Error('This plan does not match the team being run.');
  return plan;
}

/** Marks the undecided plan behind a team as run, wherever the run started. */
export async function markPlanRun(root, team, { job, via } = {}) {
  if (typeof team !== 'string' || !team.startsWith('plan-')) return null;
  const plan = (await pendingPlans(root)).find(entry => entry.name === team);
  if (!plan) return null;
  await writeState(root, 'plans', `${plan.id}.json`, { ...plan, status: 'accepted', decided: new Date().toISOString(), ...(job ? { job } : {}), ...(via ? { via } : {}) });
  return plan.id;
}
