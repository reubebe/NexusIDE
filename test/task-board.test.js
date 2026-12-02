import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { boardOverview, createBoardTask, getBoardTask, listBoardTasks, removeNewBoardTasks, updateBoardTask } from '../src/task-board.js';
import { writeState } from '../src/state.js';
import { defaults, installAgent } from '../src/agents.js';

const human = { kind: 'human', id: 'local-user' }, coder = { kind: 'agent', id: 'coder' }, tester = { kind: 'agent', id: 'reviewer' };
async function board(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-board-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults.filter(a => ['coder', 'reviewer'].includes(a.name))) await installAgent(root, agent);
  return root;
}
const card = (root, title, extra = {}) => createBoardTask(root, { title, description: '', agentEligible: true, ...extra }, human);

test('cards saved before priorities, dependencies and checks read with defaults and stay editable', async t => {
  const root = await board(t), id = '11111111-2222-4333-8444-555555555555';
  await writeState(root, 'board-tasks', id + '.json', { version: 1, id, revision: 1, created: '2026-11-01T00:00:00.000Z', status: 'review', owner: null, ownerKind: null, comments: [], events: [], title: 'Old card', description: 'From v0.4.0', agentEligible: false }, { exclusive: true });
  const [old] = await listBoardTasks(root, human);
  assert.deepEqual([old.status, old.priority, old.dependsOn, old.blocker, old.checklist], ['review', 'normal', [], null, []]);
  const accepted = await updateBoardTask(root, id, { revision: 1, status: 'done' }, human);
  assert.equal(accepted.status, 'done');
});

test('a task cannot start until the tasks it waits on are accepted', async t => {
  const root = await board(t);
  const schema = await card(root, 'Design schema', { checklist: ['Tables reviewed'] });
  const api = await card(root, 'Build API', { dependsOn: [schema.id], priority: 'high' });
  assert.equal(api.priority, 'high');
  await assert.rejects(updateBoardTask(root, api.id, { revision: 1, status: 'doing' }, human), /Waiting on "Design schema"/);
  await assert.rejects(updateBoardTask(root, api.id, { revision: 1, claim: true }, coder), /waits on another task that is not accepted yet/);
  let overview = await boardOverview(root);
  assert.deepEqual(overview.tasks.find(x => x.id === api.id).waitingOn, [{ id: schema.id, title: 'Design schema', status: 'todo' }]);
  // Accepting needs every check ticked; agents cannot tick them.
  await assert.rejects(updateBoardTask(root, schema.id, { revision: 1, status: 'done' }, human), /Tick every acceptance check/);
  const claimed = await updateBoardTask(root, schema.id, { revision: 1, claim: true }, coder);
  await assert.rejects(updateBoardTask(root, schema.id, { revision: claimed.revision, check: { id: claimed.checklist[0].id, done: true } }, coder), /Only the human can change check/);
  const ticked = await updateBoardTask(root, schema.id, { revision: claimed.revision, check: { id: claimed.checklist[0].id, done: true } }, human);
  assert.equal(ticked.checklist[0].by, 'local-user');
  await updateBoardTask(root, schema.id, { revision: ticked.revision, status: 'done' }, human);
  const started = await updateBoardTask(root, api.id, { revision: 1, claim: true }, coder);
  assert.deepEqual([started.status, started.owner], ['doing', 'coder']);
  overview = await boardOverview(root);
  assert.deepEqual(overview.tasks.find(x => x.id === api.id).waitingOn, []);
});

test('dependencies that would form a loop, name a missing task or the task itself are refused', async t => {
  const root = await board(t);
  const a = await card(root, 'A'), b = await card(root, 'B', { dependsOn: [a.id] }), c = await card(root, 'C', { dependsOn: [b.id] });
  await assert.rejects(updateBoardTask(root, a.id, { revision: 1, dependsOn: [c.id] }, human), /make a loop/);
  await assert.rejects(updateBoardTask(root, a.id, { revision: 1, dependsOn: [a.id] }, human), /cannot wait on itself/);
  await assert.rejects(card(root, 'D', { dependsOn: ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'] }), /does not exist/);
  await assert.rejects(card(root, 'E', { priority: 'urgent' }), /low, normal or high/);
  const fine = await updateBoardTask(root, a.id, { revision: 1, dependsOn: [] }, human);
  assert.deepEqual(fine.dependsOn, []);
});

test('blocked needs a reason, which clears when work resumes; agents can report their own blockers', async t => {
  const root = await board(t), task = await card(root, 'Wire payments');
  await assert.rejects(updateBoardTask(root, task.id, { revision: 1, status: 'blocked' }, human), /what is blocking/);
  const claimed = await updateBoardTask(root, task.id, { revision: 1, claim: true }, coder);
  const blocked = await updateBoardTask(root, task.id, { revision: claimed.revision, status: 'blocked', blocker: 'Needs a sandbox API key' }, coder);
  assert.deepEqual([blocked.status, blocked.blocker], ['blocked', 'Needs a sandbox API key']);
  const resumed = await updateBoardTask(root, task.id, { revision: blocked.revision, status: 'doing' }, coder);
  assert.equal(resumed.blocker, null);
  await assert.rejects(updateBoardTask(root, task.id, { revision: resumed.revision, priority: 'low' }, coder), /Only the human can change priority/);
  assert.deepEqual(resumed.events.at(-1).change, ['status']);
});

test('assigning a card to an agent shares it with that agent only', async t => {
  const root = await board(t), task = await createBoardTask(root, { title: 'Private until assigned', description: '', agentEligible: false }, human);
  assert.equal((await listBoardTasks(root, tester)).length, 0);
  await assert.rejects(updateBoardTask(root, task.id, { revision: 1, owner: 'nobody' }, human), /no agent named nobody/);
  const assigned = await updateBoardTask(root, task.id, { revision: 1, owner: 'reviewer' }, human);
  assert.deepEqual([assigned.owner, assigned.ownerKind, assigned.agentEligible, assigned.status], ['reviewer', 'agent', true, 'todo']);
  assert.equal((await getBoardTask(root, task.id, tester)).id, task.id);
  await assert.rejects(getBoardTask(root, task.id, coder), /unavailable/);
  const mine = await updateBoardTask(root, task.id, { revision: 2, owner: 'local-user' }, human);
  assert.deepEqual([mine.owner, mine.ownerKind], ['local-user', 'human']);
  await assert.rejects(getBoardTask(root, task.id, tester), /unavailable/);
});

test('humans can edit titles and checks; imported cards can be removed after a failed import', async t => {
  const root = await board(t), task = await card(root, 'Draft', { checklist: ['One'] });
  const edited = await updateBoardTask(root, task.id, { revision: 1, title: 'Final title', addCheck: 'Two' }, human);
  assert.deepEqual([edited.title, edited.checklist.map(c => c.text)], ['Final title', ['One', 'Two']]);
  const removed = await updateBoardTask(root, task.id, { revision: 2, removeCheck: edited.checklist[0].id }, human);
  assert.deepEqual(removed.checklist.map(c => c.text), ['Two']);
  await removeNewBoardTasks(root, [task.id]);
  assert.equal((await listBoardTasks(root, human)).length, 0);
});
