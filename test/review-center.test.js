import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addReviewNote, beginPlanRevision, decidePlan, finishPlanRevision, mergeDetail, mergeReviewed, removeReviewNote, requestTaskChanges, reviewInbox, reviewedPlanFor, taskVersion } from '../src/review-center.js';
import { createBoardTask, getBoardTask, updateBoardTask } from '../src/task-board.js';
import { planTask } from '../src/planner.js';
import { createWorktree } from '../src/worktrees.js';
import { runProcess } from '../src/process.js';
import { readState } from '../src/state.js';
import { defaults, installAgent } from '../src/agents.js';
import { startServer } from '../src/server.js';

const human = { kind: 'human', id: 'local-user' };
async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  return root;
}
async function inReview(root, title, checks = ['Tests pass']) {
  const task = await createBoardTask(root, { title, description: 'Do it.', agentEligible: true, checklist: checks }, human);
  const claimed = await updateBoardTask(root, task.id, { revision: 1, claim: true }, { kind: 'agent', id: 'coder' });
  return updateBoardTask(root, task.id, { revision: claimed.revision, status: 'review' }, { kind: 'agent', id: 'coder' });
}

test('the inbox collects tasks awaiting review and undecided plans; a project without Git has no merges', async t => {
  const root = await project(t);
  const task = await inReview(root, 'Add login');
  await createBoardTask(root, { title: 'Still to do', description: '', agentEligible: false }, human);
  const plan = await planTask({ root, task: 'Write the release notes', demo: true });
  const inbox = await reviewInbox(root);
  assert.deepEqual(inbox.tasks.map(x => x.id), [task.id]);
  assert.equal(inbox.tasks[0].version, taskVersion(task));
  assert.deepEqual(inbox.plans.map(p => [p.id, p.name, p.steps.length]), [[plan.id, plan.name, 3]]);
  assert.deepEqual(inbox.merges, []);
  await decidePlan(root, plan.id, 'dismissed');
  assert.deepEqual((await reviewInbox(root)).plans, []);
  await assert.rejects(decidePlan(root, plan.id, 'accepted'), /already decided/);
});

test('notes attach to a real plan step or acceptance check and record the version they were written on', async t => {
  const root = await project(t);
  const task = await inReview(root, 'Add login');
  const plan = await planTask({ root, task: 'Write the release notes', demo: true });
  const stepNote = await addReviewNote(root, { item: { kind: 'plan', id: plan.id }, anchor: { step: 'step-2' }, text: 'Add a tester step after this.' });
  assert.deepEqual([stepNote.anchor, stepNote.version], [{ type: 'step', step: 'step-2' }, plan.id]);
  await assert.rejects(addReviewNote(root, { item: { kind: 'plan', id: plan.id }, anchor: { step: 'step-9' }, text: 'x' }), /not in the current version/);
  const checkNote = await addReviewNote(root, { item: { kind: 'task', id: task.id }, anchor: { check: task.checklist[0].id }, text: 'The login test still fails.' });
  assert.equal(checkNote.anchor.text, 'Tests pass');
  const edited = await updateBoardTask(root, task.id, { revision: task.revision, description: 'Do it properly.' }, human);
  assert.notEqual(taskVersion(edited), checkNote.version, 'editing the task makes earlier notes stale');
  await assert.rejects(addReviewNote(root, { item: { kind: 'task', id: 'not-a-task' }, text: 'x' }), /Unknown review item/);
  await assert.rejects(addReviewNote(root, { item: { kind: 'task', id: task.id }, text: ' ' }), /up to 2,000 characters/);
  const general = await addReviewNote(root, { item: { kind: 'task', id: task.id }, text: 'Remove me' });
  assert.deepEqual(await removeReviewNote(root, { item: { kind: 'task', id: task.id }, note: general.id }), { removed: true });
});

test('requesting changes sends unsent notes to the card once and returns it to In progress', async t => {
  const root = await project(t);
  const task = await inReview(root, 'Add login');
  await assert.rejects(requestTaskChanges(root, task.id, { revision: task.revision }), /Add a note/);
  const note = await addReviewNote(root, { item: { kind: 'task', id: task.id }, anchor: { check: task.checklist[0].id }, text: 'The login test still fails.' });
  const sent = await requestTaskChanges(root, task.id, { revision: task.revision });
  assert.equal(sent.status, 'doing');
  assert.equal(sent.comments.at(-1).text, 'Changes requested in review:\n- On "Tests pass": The login test still fails.');
  const record = await readState(root, 'reviews', `task-${task.id}.json`);
  assert.equal(record.notes[0].delivered.to, 'task-comment');
  await assert.rejects(removeReviewNote(root, { item: { kind: 'task', id: task.id }, note: note.id }), /already sent/);
  await assert.rejects(requestTaskChanges(root, task.id, { revision: sent.revision }), /Only a task awaiting review/);
  assert.equal((await getBoardTask(root, task.id, human)).comments.length, 1);
});

test('plan notes reach the planner only when asked, once; a failed attempt can be retried and success retires the plan', async t => {
  const root = await project(t);
  const plan = await planTask({ root, task: 'Write the release notes', demo: true });
  await assert.rejects(beginPlanRevision(root, plan.id), /Add at least one note/);
  await addReviewNote(root, { item: { kind: 'plan', id: plan.id }, anchor: { step: 'step-1' }, text: 'Plan the changelog format first.' });
  const first = await beginPlanRevision(root, plan.id);
  assert.match(first.task, /^Write the release notes\n\nReview notes on the previous plan/);
  assert.match(first.task, /On step "step-1" \(architect\): Plan the changelog format first\./);
  await assert.rejects(beginPlanRevision(root, plan.id), /already sent/);
  await finishPlanRevision(root, plan.id, first.delivery, { error: 'Model unavailable' });
  const retry = await beginPlanRevision(root, plan.id);
  const revised = await planTask({ root, task: retry.task, demo: true });
  await finishPlanRevision(root, plan.id, retry.delivery, { plan: revised });
  const old = await readState(root, 'plans', `${plan.id}.json`);
  assert.deepEqual([old.status, old.supersededBy], ['superseded', revised.id]);
  const notes = await readState(root, 'reviews', `plan-${plan.id}.json`);
  assert.deepEqual(notes.deliveries.map(d => d.status), ['failed', 'delivered']);
  assert.equal(notes.notes[0].delivered.result, revised.id);
  assert.deepEqual((await reviewInbox(root)).plans.map(p => p.id), [revised.id]);
  await assert.rejects(reviewedPlanFor(root, revised.id, 'some-other-team'), /does not match/);
  assert.equal((await reviewedPlanFor(root, revised.id, revised.name)).id, revised.id);
});

test('worktree commits are reviewed by diff and merge only at the exact commit reviewed', async t => {
  const root = await project(t);
  const git = async (cwd, ...args) => { const result = await runProcess('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd }); assert.equal(result.code, 0, result.output); return result.output.trim(); };
  await writeFile(path.join(root, '.gitignore'), '.nexus/\n');
  await writeFile(path.join(root, 'README.md'), 'hello\n');
  await git(root, 'init', '-q', '-b', 'main'); await git(root, 'add', '.'); await git(root, 'commit', '-q', '-m', 'start');
  const worktree = await createWorktree(root, 'docs-update');
  assert.deepEqual((await reviewInbox(root)).merges, [{ name: 'docs-update', ready: false, reason: 'No new commits to merge.' }]);
  await writeFile(path.join(worktree, 'README.md'), 'hello\nmore docs\n');
  await git(worktree, 'commit', '-q', '-am', 'docs');
  const after = await git(worktree, 'rev-parse', 'HEAD');
  const [merge] = (await reviewInbox(root)).merges;
  assert.deepEqual([merge.ready, merge.after, merge.files], [true, after, ['README.md']]);
  const detail = await mergeDetail(root, 'docs-update');
  assert.match(detail.diff, /\+more docs/);
  const hunk = detail.diff.split('\n').find(line => line.startsWith('@@ '));
  const note = await addReviewNote(root, { item: { kind: 'merge', id: 'docs-update' }, anchor: { file: 'README.md', hunk }, text: 'Good.' });
  assert.equal(note.version, after);
  await assert.rejects(addReviewNote(root, { item: { kind: 'merge', id: 'docs-update' }, anchor: { file: 'other.md', hunk }, text: 'x' }), /not in the current version/);
  await assert.rejects(mergeReviewed(root, { name: 'docs-update', after: 'a'.repeat(40) }), /moved on after you reviewed them/);
  const merged = await mergeReviewed(root, { name: 'docs-update', after });
  assert.equal(merged.after, after);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), after);
  assert.deepEqual((await reviewInbox(root)).merges.map(m => m.ready), [false]);
});

test('the dashboard serves the inbox and the requirements import over its API', async t => {
  const root = await project(t);
  const app = await startServer({ root, port: 0 });
  t.after(() => app.close());
  const origin = new URL(app.url).origin;
  const api = async (endpoint, method = 'GET', data) => { const response = await fetch(origin + '/api/' + endpoint, { method, headers: { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: response.status, body: await response.json() }; };
  const preview = await api('requirements/preview', 'POST', { name: 'plan.md', text: '## Write docs\nExplain setup.\n- [ ] Covers install\n', method: 'headings' });
  assert.equal(preview.status, 201);
  assert.equal((await api('requirements/' + preview.body.id)).body.tasks[0].title, 'Write docs');
  const committed = await api('requirements/commit', 'POST', { id: preview.body.id, keys: [preview.body.tasks[0].key], agentEligible: false });
  assert.equal(committed.status, 201);
  const board = await api('board');
  assert.deepEqual(board.body.tasks.map(t => [t.title, t.checklist.length, t.source.document]), [['Write docs', 1, 'plan.md']]);
  const inbox = await api('review');
  assert.deepEqual([inbox.status, inbox.body.tasks, inbox.body.plans, inbox.body.merges], [200, [], [], []]);
  assert.equal((await api('review/notes', 'POST', { item: { kind: 'plan', id: '00000000-0000-4000-8000-000000000000' }, text: 'x' })).status, 400);
  for (const file of ['board.js', 'review.js']) assert.equal((await fetch(origin + '/' + file)).status, 200);
});

test('running a plan from the Tasks form also takes it out of Review', async t => {
  const root = await project(t);
  const plan = await planTask({ root, task: 'Write the release notes', demo: true });
  const app = await startServer({ root, port: 0 });
  t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const started = await (await fetch(origin + '/api/run', { method: 'POST', headers, body: JSON.stringify({ team: plan.name, task: plan.task, demo: true, allowCommands: false }) })).json();
  assert.ok(started.id);
  const stored = await readState(root, 'plans', `${plan.id}.json`);
  assert.deepEqual([stored.status, stored.via, stored.job], ['accepted', 'tasks', started.id]);
  assert.deepEqual((await reviewInbox(root)).plans, []);
  await fetch(origin + '/api/cancel', { method: 'POST', headers, body: JSON.stringify({ id: started.id }) }).catch(() => {});
});
