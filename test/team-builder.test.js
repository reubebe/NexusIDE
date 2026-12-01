import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaults, installAgent } from '../src/agents.js';
import { readState } from '../src/state.js';
import { saveTeam } from '../src/team-compose.js';
import { runWorkflow } from '../src/workflows.js';
import { startServer } from '../src/server.js';

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-team-builder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  return root;
}
const steps = [{ id: 'plan', agent: 'architect', task: 'Plan the change' }, { id: 'build', agent: 'coder', task: 'Make the change', dependsOn: ['plan'] }, { id: 'check', agent: 'reviewer', task: 'Review it', dependsOn: ['build'], approval: true }];

test('the team builder saves the runtime format and keeps approval on agents that can write', async t => {
  const root = await project(t);
  const team = await saveTeam({ root, workflow: { name: 'parser-fix', steps: steps.map(s => ({ ...s, approval: s.approval ?? false, extra: 'ignored' })) } });
  assert.deepEqual(team.steps.map(s => [s.id, s.dependsOn, s.approval]), [['plan', undefined, undefined], ['build', ['plan'], true], ['check', ['build'], true]]);
  assert.deepEqual(await readState(root, 'teams', 'parser-fix.json'), team);
  await assert.rejects(saveTeam({ root, workflow: { name: 'parser-fix', steps } }), error => error.status === 409);
  const replaced = await saveTeam({ root, workflow: { name: 'parser-fix', steps: steps.slice(0, 1) }, overwrite: true });
  assert.equal(replaced.steps.length, 1);
  await assert.rejects(saveTeam({ root, workflow: { name: 'ghost-team', steps: [{ id: 'a', agent: 'ghost', task: 'x' }] } }), /Unknown agent: ghost/);
  await assert.rejects(saveTeam({ root, workflow: { name: 'loop', steps: [{ id: 'a', agent: 'coder', task: 'x', dependsOn: ['a'] }] } }), /cycle/);
  await assert.rejects(saveTeam({ root, workflow: { name: '../escape', steps } }), /Invalid name/);
});

test('team runs report each step as it finishes', async t => {
  const root = await project(t);
  const workflow = { version: 1, name: 'read-only', steps: [{ id: 'plan', agent: 'architect', task: 'Plan' }, { id: 'check', agent: 'reviewer', task: 'Check', dependsOn: ['plan'] }] };
  const events = [];
  const result = await runWorkflow({ root, workflow, task: 'Look at the project', demo: true, onEvent: event => events.push(event) });
  assert.equal(result.status, 'completed');
  const lifecycle = events.filter(e => e.type === 'step-start' || e.type === 'step-finish').map(e => `${e.type}:${e.step}${e.status ? ':' + e.status : ''}`);
  assert.deepEqual(lifecycle, ['step-start:plan', 'step-finish:plan:completed', 'step-start:check', 'step-finish:check:completed']);
});

test('team routes read and save teams, and team jobs carry their steps for the inspector', async t => {
  const root = await project(t);
  const app = await startServer({ root, port: 0 }); t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const call = (route, method = 'GET', body) => fetch(origin + '/api/' + route, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  let response = await call('teams/review-pair', 'PUT', { workflow: { steps: [{ id: 'plan', agent: 'architect', task: 'Plan' }, { id: 'check', agent: 'reviewer', task: 'Check', dependsOn: ['plan'] }] } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, 'review-pair');
  assert.equal((await call('teams/review-pair', 'PUT', { workflow: { steps: [{ id: 'x', agent: 'architect', task: 'x' }] } })).status, 409);
  assert.deepEqual((await (await call('teams/review-pair')).json()).steps.map(s => s.id), ['plan', 'check']);
  assert.equal((await call('teams/missing-team')).status, 400);
  response = await call('run', 'POST', { team: 'review-pair', task: 'Check the project', demo: true });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  for (let tries = 0; tries < 300; tries++) {
    const state = await (await call('state')).json();
    const job = state.jobs.find(j => j.id === id);
    if (job.status !== 'running') {
      assert.equal(job.status, 'completed');
      assert.deepEqual(job.team, { name: 'review-pair', steps: [{ id: 'plan', agent: 'architect', dependsOn: [], approval: false }, { id: 'check', agent: 'reviewer', dependsOn: ['plan'], approval: false }] });
      assert.ok(job.events.some(e => e.type === 'step-finish' && e.step === 'check' && e.status === 'completed'));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('The team run did not finish');
});
