import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaults, installAgent } from '../src/agents.js';
import { readState, writeState } from '../src/state.js';
import { validateWorkflow, runWorkflow } from '../src/workflows.js';
import { composeTeam, pickedAgentNames } from '../src/team-compose.js';
import { planTask } from '../src/planner.js';
import { startServer } from '../src/server.js';

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-team-compose-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  return root;
}

test('ticked agents become a relay team that hands reports along and asks before writing', async t => {
  const root = await project(t);
  const team = await composeTeam({ root, agents: ['architect', 'coder', 'reviewer'], mode: 'sequence' });
  assert.match(team.name, /^relay-architect-coder-reviewer-[0-9a-f]{8}$/);
  assert.deepEqual(team.steps.map(s => [s.id, s.agent, s.dependsOn, s.approval]), [
    ['step-1', 'architect', undefined, undefined],
    ['step-2', 'coder', ['step-1'], true],
    ['step-3', 'reviewer', ['step-2'], undefined],
  ]);
  assert.deepEqual(await readState(root, 'teams', `${team.name}.json`), team);
  assert.equal(validateWorkflow(team), team);
  const again = await composeTeam({ root, agents: ['architect', 'coder', 'reviewer'] });
  assert.equal(again.name, team.name, 'the same picks reuse the saved team');
});

test('side-by-side teams have no dependencies and differ from the relay of the same agents', async t => {
  const root = await project(t);
  const panel = await composeTeam({ root, agents: ['reviewer', 'architect'], mode: 'parallel' });
  assert.match(panel.name, /^panel-reviewer-architect-[0-9a-f]{8}$/);
  assert.ok(panel.steps.every(step => step.dependsOn === undefined));
  const relay = await composeTeam({ root, agents: ['reviewer', 'architect'], mode: 'sequence' });
  assert.notEqual(relay.name, panel.name);
});

test('picks are bounded, distinct and must name existing agents', async t => {
  const root = await project(t);
  await assert.rejects(composeTeam({ root, agents: ['architect'] }), /Pick 2 to 8 agents/);
  await assert.rejects(composeTeam({ root, agents: Array.from({ length: 9 }, (_, i) => `agent-${i}`) }), /Pick 2 to 8 agents/);
  await assert.rejects(composeTeam({ root, agents: 'coder,reviewer' }), /Pick 2 to 8 agents/);
  await assert.rejects(composeTeam({ root, agents: ['coder', 'coder'] }), /only once/);
  await assert.rejects(composeTeam({ root, agents: ['coder', 'ghost'] }), /Unknown agent: ghost/);
  await assert.rejects(composeTeam({ root, agents: ['coder', 'reviewer'], mode: 'swarm' }), /Choose how the agents work/);
  assert.deepEqual(pickedAgentNames(['coder'], { min: 1, max: 12 }), ['coder']);
});

test('a different team saved under the same name is never overwritten', async t => {
  const root = await project(t);
  const team = await composeTeam({ root, agents: ['architect', 'reviewer'] });
  const edited = { ...team, steps: team.steps.map(step => ({ ...step, task: 'Edited by hand' })) };
  await writeState(root, 'teams', `${team.name}.json`, edited);
  await assert.rejects(composeTeam({ root, agents: ['architect', 'reviewer'] }), /different team is already saved/);
  assert.equal((await readState(root, 'teams', `${team.name}.json`)).steps[0].task, 'Edited by hand');
});

test('a relay team runs end to end in demo mode', async t => {
  const root = await project(t);
  const workflow = await composeTeam({ root, agents: ['architect', 'reviewer'] });
  const result = await runWorkflow({ root, workflow, task: 'Summarise the project', demo: true });
  assert.equal(result.status, 'completed');
  assert.deepEqual(Object.keys(result.steps).sort(), ['step-1', 'step-2']);
});

test('the planner uses only the ticked agents', async t => {
  const root = await project(t);
  const demo = await planTask({ root, task: 'Check the docs', demo: true, agents: ['reviewer', 'architect'] });
  assert.deepEqual(demo.workflow.steps.map(step => step.agent), ['reviewer', 'architect']);
  const provider = { name: 'fixture', model: 'test', complete: async () => ({ text: JSON.stringify({ version: 1, name: 'ignored', steps: [{ id: 'build', agent: 'coder', task: 'Implement it' }] }), calls: [] }) };
  await assert.rejects(planTask({ root, task: 'Build it', provider, agents: ['architect', 'reviewer'] }), /Planner selected unknown agent: coder/);
  await assert.rejects(planTask({ root, task: 'Build it', demo: true, agents: ['ghost'] }), /Unknown agent: ghost/);
});

test('the dashboard runs ticked agents as a team and rejects a single or mixed pick', async t => {
  const root = await project(t);
  const app = await startServer({ root, port: 0 }); t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const post = body => fetch(origin + '/api/run', { method: 'POST', headers, body: JSON.stringify(body) });
  const single = await post({ agents: ['architect'], task: 'demo', demo: true });
  assert.equal(single.status, 400);
  assert.match((await single.json()).error, /Pick 2 to 8 agents/);
  const mixed = await post({ agents: ['architect', 'reviewer'], agent: 'coder', task: 'demo', demo: true });
  assert.equal(mixed.status, 400);
  const response = await post({ agents: ['architect', 'reviewer'], teamMode: 'parallel', task: 'demo', demo: true });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  for (let tries = 0; tries < 300; tries++) {
    const state = await (await fetch(origin + '/api/state', { headers })).json();
    const job = state.jobs.find(j => j.id === id);
    if (job.status !== 'running') {
      assert.equal(job.status, 'completed');
      assert.ok(state.teams.some(name => /^panel-architect-reviewer-[0-9a-f]{8}\.json$/.test(name)));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('The team did not finish');
});
