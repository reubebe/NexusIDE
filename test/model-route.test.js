import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { routeProvider } from '../src/config.js';

test('an agent without a model route explains how to choose one in the app', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-model-route-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(routeProvider(root, { name: 'architect' }, { env: {} }), /^Error: No model is set for the architect agent\. In Connections, choose a model and set "Use for"/);
  // The command line can still supply a model through environment variables.
  const provider = await routeProvider(root, { name: 'architect' }, { env: { NEXUS_MODEL: 'qwen3:8b', NEXUS_BASE_URL: 'http://127.0.0.1:11434/v1' } });
  assert.equal(provider.model, 'qwen3:8b');
});
