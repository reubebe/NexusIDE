import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaults, installAgent } from '../src/agents.js';
import { startServer } from '../src/server.js';

test('New agent creates a definition and never replaces an existing one', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-agent-create-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  const app = await startServer({ root, port: 0 }); t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const create = body => fetch(origin + '/api/agents', { method: 'POST', headers, body: JSON.stringify(body) });
  const definition = { version: 1, name: 'docs-writer', instructions: 'Keep the README in step with the code.', permissions: { read: true, write: true } };

  let response = await create(definition);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), definition);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, '.nexus', 'agents', 'docs-writer.json'), 'utf8')), definition);
  assert.ok((await (await fetch(origin + '/api/state', { headers })).json()).agents.some(agent => agent.name === 'docs-writer'));

  response = await create({ ...definition, instructions: 'Something else.' });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /already exists/);
  assert.equal(JSON.parse(await readFile(path.join(root, '.nexus', 'agents', 'docs-writer.json'), 'utf8')).instructions, definition.instructions);
  const architect = await readFile(path.join(root, '.nexus', 'agents', 'architect.json'), 'utf8');
  assert.equal((await create({ ...definition, name: 'architect' })).status, 409);
  assert.equal(await readFile(path.join(root, '.nexus', 'agents', 'architect.json'), 'utf8'), architect);

  assert.equal((await create({ ...definition, name: 'Docs Writer' })).status, 400);
  assert.equal((await create({ ...definition, name: 'x', instructions: '  ' })).status, 400);
  assert.equal((await create({ ...definition, name: 'y', hooks: ['run'] })).status, 400);
  assert.equal((await fetch(origin + '/api/agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(definition) })).status, 401);
});
