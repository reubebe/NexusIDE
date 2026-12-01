// Turn agents ticked on the Tasks tab into a saved team.
// The team engine already gives every step the overall task and the upstream
// reports, so each step only describes the agent's part. Team names come from
// the agents plus a content hash: the same picks reuse the same saved team, and
// a different team saved under that name is never overwritten.
import { createHash } from 'node:crypto';
import { listAgents } from './agents.js';
import { validateWorkflow } from './workflows.js';
import { readState, writeState } from './state.js';

export const TEAM_MODES = Object.freeze(['sequence', 'parallel']);
export const MAX_PICKED_AGENTS = 8;

const STEP_TASKS = {
  first: 'Start on the overall task from your role. End with a clear report for the next agent.',
  middle: 'Build on the upstream report from your role: check it, extend it or correct it. End with a clear report for the next agent.',
  last: 'Build on the upstream reports from your role and give the final result, including anything still unresolved.',
  parallel: 'Work on the overall task on your own, from your role, and report your result. Other agents are working on the same task separately.',
};

// Shared by the run route and the planner: a bounded list of distinct names.
export function pickedAgentNames(value, { min = 2, max = MAX_PICKED_AGENTS } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max || value.some(name => typeof name !== 'string' || !name)) throw new Error(`Pick ${min} to ${max} agents.`);
  if (new Set(value).size !== value.length) throw new Error('Pick each agent only once.');
  return [...value];
}

// Same rule as planned teams: a step whose agent can change files, run
// commands or reach external tools waits for approval before it starts.
export function stepNeedsApproval(agent) {
  return Boolean(agent.permissions?.write || agent.permissions?.execute || agent.mcp?.length || agent.applications?.length);
}

export async function composeTeam({ root, agents, mode = 'sequence' }) {
  const names = pickedAgentNames(agents);
  if (!TEAM_MODES.includes(mode)) throw new Error('Choose how the agents work: one after another (sequence) or side by side (parallel).');
  const available = await listAgents(root);
  const steps = names.map((name, index) => {
    const agent = available.find(a => a.name === name);
    if (!agent) throw new Error(`Unknown agent: ${name}`);
    const task = mode === 'parallel' ? STEP_TASKS.parallel : index === 0 ? STEP_TASKS.first : index === names.length - 1 ? STEP_TASKS.last : STEP_TASKS.middle;
    const step = { id: `step-${index + 1}`, agent: name, task };
    if (mode === 'sequence' && index > 0) step.dependsOn = [`step-${index}`];
    if (stepNeedsApproval(agent)) step.approval = true;
    return step;
  });
  const digest = createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 8);
  const prefix = `${mode === 'sequence' ? 'relay' : 'panel'}-${names.join('-')}`.slice(0, 110);
  const workflow = validateWorkflow({ version: 1, name: `${prefix}-${digest}`, steps });
  const file = `${workflow.name}.json`;
  let saved = await readState(root, 'teams', file, null);
  if (saved === null) {
    try { await writeState(root, 'teams', file, workflow, { exclusive: true }); return workflow; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    saved = await readState(root, 'teams', file);
  }
  if (JSON.stringify(saved) !== JSON.stringify(workflow)) throw new Error(`A different team is already saved as ${workflow.name}. Rename or remove that team first.`);
  return workflow;
}

// Save a team built in the dashboard. Only workflow fields the engine accepts
// are kept, every agent must exist, and a step whose agent can write, run
// commands or reach tools always keeps its approval gate.
export async function saveTeam({ root, workflow, overwrite = false }) {
  if (!workflow || typeof workflow !== 'object' || !Array.isArray(workflow.steps)) throw new Error('Provide a team with steps.');
  const steps = workflow.steps.map(step => {
    if (!step || typeof step !== 'object') throw new Error('Unsupported workflow step field.');
    const kept = { id: step.id, agent: step.agent, task: typeof step.task === 'string' ? step.task.trim() : step.task };
    if (Array.isArray(step.dependsOn) && step.dependsOn.length) kept.dependsOn = step.dependsOn;
    if (step.approval === true) kept.approval = true;
    return kept;
  });
  const team = validateWorkflow({ version: 1, name: workflow.name, steps });
  const available = await listAgents(root);
  for (const step of team.steps) {
    const agent = available.find(a => a.name === step.agent);
    if (!agent) throw new Error(`Unknown agent: ${step.agent}`);
    if (stepNeedsApproval(agent)) step.approval = true;
  }
  try { await writeState(root, 'teams', `${team.name}.json`, team, { exclusive: !overwrite }); }
  catch (error) { if (error.code === 'EEXIST') throw Object.assign(new Error(`A team named ${team.name} already exists. Choose another name or replace it.`), { status: 409 }); throw error; }
  return team;
}
