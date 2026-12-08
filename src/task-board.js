import { randomUUID } from 'node:crypto';
import { readState, writeState, listState, updateBoardRecord, safeName, recentState, deleteState } from './state.js';
import { listAgents } from './agents.js';

// Stored status values never change meaning, so older records stay valid.
// The board shows them as To do, In progress, Blocked, Awaiting review,
// Accepted and Archived.
export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'review', 'done', 'archived'];
export const TASK_PRIORITIES = ['low', 'normal', 'high'];
export const BOARD_LIMITS = Object.freeze({ tasks: 500, dependencies: 20, checks: 20, checkText: 300, blocker: 500, title: 200, description: 20000, comment: 4000, comments: 100 });
const HUMAN_ONLY = ['agentEligible', 'priority', 'dependsOn', 'owner', 'addCheck', 'removeCheck', 'check', 'title', 'description'];
const UPDATE_KEYS = ['revision', 'status', 'comment', 'claim', 'runId', 'blocker', ...HUMAN_ONLY];
const taskId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const visible = (task, actor) => actor.kind === 'human' || (actor.kind === 'agent' && task.agentEligible && task.ownerKind !== 'human' && (!task.owner || task.owner === actor.id));
function actorCheck(actor) { if (!actor || !['human', 'agent'].includes(actor.kind)) throw new Error('Unknown task actor.'); safeName(actor.id); }
const bounded = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** Records written before priorities, dependencies and checks existed read with defaults. */
export function normalizeTask(task) {
  return { ...task, priority: TASK_PRIORITIES.includes(task.priority) ? task.priority : 'normal', dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn : [], blocker: typeof task.blocker === 'string' ? task.blocker : null, checklist: Array.isArray(task.checklist) ? task.checklist : [] };
}
async function readTask(root, id) {
  if (typeof id !== 'string' || !taskId.test(id)) throw new Error('Unknown task.');
  return normalizeTask(await readState(root, 'board-tasks', id + '.json'));
}
async function allTasks(root) {
  return Promise.all((await listState(root, 'board-tasks')).slice(-BOARD_LIMITS.tasks).map(async name => normalizeTask(await readState(root, 'board-tasks', name))));
}

export async function getBoardTask(root, id, actor) {
  actorCheck(actor);
  const task = await readTask(root, id).catch(() => { throw new Error('Task unavailable to this actor.'); });
  if (!visible(task, actor)) throw new Error('Task unavailable to this actor.');
  return task;
}
export async function listBoardTasks(root, actor) { actorCheck(actor); return (await allTasks(root)).filter(t => visible(t, actor)); }

function checklistItems(lines) {
  if (lines === undefined) return [];
  if (!Array.isArray(lines) || lines.length > BOARD_LIMITS.checks || lines.some(line => !bounded(line, BOARD_LIMITS.checkText))) throw new Error(`Acceptance checks are up to ${BOARD_LIMITS.checks} lines of at most ${BOARD_LIMITS.checkText} characters.`);
  return lines.map(line => ({ id: randomUUID(), text: line.trim(), done: false }));
}
async function dependencyIds(root, ids, self) {
  if (!Array.isArray(ids) || ids.length > BOARD_LIMITS.dependencies || new Set(ids).size !== ids.length) throw new Error(`A task can wait on up to ${BOARD_LIMITS.dependencies} other tasks, each listed once.`);
  for (const id of ids) {
    if (id === self) throw new Error('A task cannot wait on itself.');
    await readTask(root, id).catch(() => { throw new Error('A dependency names a task that does not exist.'); });
  }
  return ids;
}
// Follows dependencies from the edited task; reaching it again is a loop.
async function assertNoLoop(root, id, dependsOn) {
  const graph = new Map((await allTasks(root)).map(t => [t.id, t.dependsOn]));
  graph.set(id, dependsOn);
  const seen = new Set(), stack = [...dependsOn];
  while (stack.length) {
    const next = stack.pop();
    if (next === id) throw new Error('That dependency would make a loop, so the task would wait on itself.');
    if (seen.has(next)) continue;
    seen.add(next); stack.push(...(graph.get(next) || []));
  }
}
/** Tasks this one waits on that are not accepted yet. */
async function openDependencies(root, task) {
  const open = [];
  for (const id of task.dependsOn) {
    const dependency = await readTask(root, id).catch(() => null);
    if (dependency?.status !== 'done') open.push(dependency || { id, title: 'a removed task', status: 'missing' });
  }
  return open;
}

export async function createBoardTask(root, input, actor, { source } = {}) {
  actorCheck(actor);
  if (actor.kind !== 'human') throw new Error('Only the human can create tasks.');
  if (!input || Object.keys(input).some(k => !['title', 'description', 'agentEligible', 'priority', 'dependsOn', 'checklist'].includes(k)) || !bounded(input.title, BOARD_LIMITS.title) || typeof input.description !== 'string' || input.description.length > BOARD_LIMITS.description || typeof input.agentEligible !== 'boolean') throw new Error('Provide a bounded title, description and agent eligibility.');
  if (input.priority !== undefined && !TASK_PRIORITIES.includes(input.priority)) throw new Error('Priority must be low, normal or high.');
  if ((await listState(root, 'board-tasks')).length >= BOARD_LIMITS.tasks) throw new Error('Board card limit reached.');
  const id = randomUUID();
  const task = { version: 1, id, revision: 1, created: new Date().toISOString(), status: 'todo', owner: null, ownerKind: null, comments: [], events: [], title: input.title.trim(), description: input.description, agentEligible: input.agentEligible, priority: input.priority || 'normal', dependsOn: input.dependsOn === undefined ? [] : await dependencyIds(root, input.dependsOn, id), blocker: null, checklist: checklistItems(input.checklist), ...(source ? { source } : {}) };
  await writeState(root, 'board-tasks', id + '.json', task, { exclusive: true });
  return task;
}

/** Removes tasks created moments ago by an import that failed part way. */
export async function removeNewBoardTasks(root, ids) {
  for (const id of ids) { if (taskId.test(id)) await deleteState(root, 'board-tasks', id + '.json').catch(() => {}); }
}

export async function updateBoardTask(root, id, input, actor) {
  actorCheck(actor);
  if (!input || !Number.isSafeInteger(input.revision) || Object.keys(input).some(k => !UPDATE_KEYS.includes(k))) throw new Error('Provide the current task revision and supported changes.');
  const task = await getBoardTask(root, id, actor);
  if (task.revision !== input.revision) throw new Error('Task changed. Refresh before editing.');
  const changed = Object.keys(input).filter(k => k !== 'revision');
  if (actor.kind === 'agent') {
    const human = changed.find(k => HUMAN_ONLY.includes(k));
    if (human) throw new Error(`Only the human can change ${human}.`);
    if (['done', 'archived'].includes(task.status)) throw new Error('Completed or archived tasks require human reopening.');
    if (input.status === 'archived' || input.status === 'done') throw new Error('Human approval is required for this transition.');
  }
  const waitingMessage = async () => {
    const open = await openDependencies(root, task);
    if (!open.length) return null;
    return actor.kind === 'human' ? `Waiting on "${open[0].title}". Accept it first, or remove the dependency.` : 'This task waits on another task that is not accepted yet.';
  };
  if (input.title !== undefined) { if (!bounded(input.title, BOARD_LIMITS.title)) throw new Error('Title must be 1–200 characters.'); task.title = input.title.trim(); }
  if (input.description !== undefined) { if (typeof input.description !== 'string' || input.description.length > BOARD_LIMITS.description) throw new Error('Description is too long.'); task.description = input.description; }
  if (input.priority !== undefined) { if (!TASK_PRIORITIES.includes(input.priority)) throw new Error('Priority must be low, normal or high.'); task.priority = input.priority; }
  if (input.dependsOn !== undefined) { task.dependsOn = await dependencyIds(root, input.dependsOn, task.id); await assertNoLoop(root, task.id, task.dependsOn); }
  if (input.agentEligible !== undefined) { if (typeof input.agentEligible !== 'boolean') throw new Error('Invalid agent eligibility.'); task.agentEligible = input.agentEligible; }
  if (input.owner !== undefined) {
    if (input.owner === null) { task.owner = null; task.ownerKind = null; }
    else if (input.owner === actor.id) { task.owner = actor.id; task.ownerKind = 'human'; }
    else {
      safeName(input.owner);
      if (!(await listAgents(root)).some(agent => agent.name === input.owner)) throw new Error(`There is no agent named ${input.owner}.`);
      // Assigning a task to an agent is what lets that agent see it.
      task.owner = input.owner; task.ownerKind = 'agent'; task.agentEligible = true;
    }
  }
  if (input.claim !== undefined) {
    if (input.claim !== true) throw new Error('Invalid claim.');
    if (task.owner && task.owner !== actor.id) throw new Error('Task is already claimed.');
    const waiting = await waitingMessage(); if (waiting) throw new Error(waiting);
    task.owner = actor.id; task.ownerKind = actor.kind; task.status = 'doing';
  }
  if (input.addCheck !== undefined) {
    if (task.checklist.length >= BOARD_LIMITS.checks) throw new Error(`A task has at most ${BOARD_LIMITS.checks} acceptance checks.`);
    task.checklist = [...task.checklist, ...checklistItems([input.addCheck])];
  }
  if (input.removeCheck !== undefined) {
    if (!task.checklist.some(item => item.id === input.removeCheck)) throw new Error('That acceptance check no longer exists.');
    task.checklist = task.checklist.filter(item => item.id !== input.removeCheck);
  }
  if (input.check !== undefined) {
    const item = task.checklist.find(entry => entry.id === input.check?.id);
    if (!item || typeof input.check.done !== 'boolean') throw new Error('That acceptance check no longer exists.');
    task.checklist = task.checklist.map(entry => entry === item ? { ...entry, done: input.check.done, by: actor.id, at: new Date().toISOString() } : entry);
  }
  if (input.blocker !== undefined) { if (!bounded(input.blocker, BOARD_LIMITS.blocker)) throw new Error('Say briefly what is blocking the task (up to 500 characters).'); task.blocker = input.blocker.trim(); }
  if (input.status !== undefined) {
    if (!TASK_STATUSES.includes(input.status)) throw new Error('Invalid status.');
    if (actor.kind === 'agent' && task.owner !== actor.id) throw new Error('Claim this task before changing its status.');
    if (input.status === 'doing' && task.status !== 'doing') { const waiting = await waitingMessage(); if (waiting) throw new Error(waiting); }
    if (input.status === 'blocked' && !task.blocker) throw new Error('Say what is blocking the task.');
    if (input.status === 'done') {
      const open = task.checklist.filter(item => !item.done).length;
      if (open) throw new Error(`Tick every acceptance check before accepting (${open} still open), or remove the ones that no longer apply.`);
    }
    task.status = input.status;
  }
  if (task.status !== 'blocked') task.blocker = null;
  if (input.comment !== undefined) {
    if (!bounded(input.comment, BOARD_LIMITS.comment) || task.comments.length >= BOARD_LIMITS.comments) throw new Error('Comment must be bounded.');
    task.comments.push({ actor: actor.id, kind: actor.kind, text: input.comment, at: new Date().toISOString() });
  }
  if (input.runId !== undefined) {
    safeName(input.runId);
    const run = await readState(root, 'runs', input.runId + '.json');
    if (actor.kind === 'agent' && run.agent !== actor.id) throw new Error('Cannot attach another agent’s run.');
    task.runId = run.id;
  }
  task.revision++; task.updated = new Date().toISOString();
  task.events.push({ actor: actor.id, kind: actor.kind, at: task.updated, status: task.status, revision: task.revision, change: changed });
  task.events = task.events.slice(-100);
  await updateBoardRecord(root, id + '.json', input.revision, task);
  return task;
}

export async function boardOverview(root) {
  const tasks = await listBoardTasks(root, { kind: 'human', id: 'local-user' });
  const byId = new Map(tasks.map(task => [task.id, task]));
  // Names and states of the tasks each card waits on, for the board view.
  const withWaits = tasks.map(task => ({ ...task, waitingOn: task.dependsOn.map(id => byId.get(id)).filter(dep => dep && dep.status !== 'done').map(({ id, title, status }) => ({ id, title, status })) }));
  return { tasks: withWaits, runs: await recentState(root, 'runs', 30, { summary: true }), workflows: await recentState(root, 'workflows', 30, { summary: true }) };
}

/** What an agent is told when a card is run with it: the card's own words and what to do when done. */
export function boardTaskPrompt(task) {
  const checks = task.checklist.length ? `\nAcceptance checks (the person ticks these before accepting):\n${task.checklist.map(check => `- ${check.text}`).join('\n')}` : '';
  return `You are working on a card from the project's task board.\nCard: ${task.title} (id ${task.id})\n${task.description ? `\n${task.description}\n` : ''}${checks}\n\nDo the work. When you have finished, use update_board_task on this card to send it for review: status "review", with a comment saying what you did and how each check is met. If you are blocked, set status "blocked" with the reason. Do not mark it accepted; only the person does that.`.slice(0, 30000);
}

/** Assigns a card to an agent and starts it; refuses cards that are finished or still waiting on others. */
export async function startBoardTask(root, id, agentName) {
  const human = { kind: 'human', id: 'local-user' };
  const task = await getBoardTask(root, id, human);
  if (['done', 'archived'].includes(task.status)) throw new Error('This card is accepted or archived. Reopen it first.');
  if (task.status === 'review') throw new Error('This card is waiting for your review. Accept it or send it back first.');
  const changes = { revision: task.revision, owner: agentName, ...(task.status !== 'doing' ? { status: 'doing' } : {}) };
  return updateBoardTask(root, id, changes, human);
}
