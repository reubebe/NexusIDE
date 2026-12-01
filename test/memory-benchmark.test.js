import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runMemoryBenchmark, BENCHMARK_VERSION } from '../src/memory-benchmark.js';
import { defaultConfig, validateConfig } from '../src/config.js';

test('NC-31: the held-out memory benchmark finds no unauthorized recall in the baseline and rejects a leaky experimental backend', async () => {
  const baseline = await runMemoryBenchmark();
  assert.equal(baseline.version, BENCHMARK_VERSION);
  const [base] = baseline.results;
  assert.equal(base.isolationViolations, 0);
  assert.equal(base.fidelityViolations, 0);
  assert.equal(baseline.gate.decision, 'baseline-only');
  for (const id of ['deleted', 'archived', 'expired', 'private-other-agent', 'preference-other']) assert.deepEqual(base.rows.find(r => r.id === id).found, 0);
  assert.ok(!base.rows.find(r => r.id === 'private-other-agent').returned.includes('alpha:reviewer-private'));
  // A model that memorized another project's notes, or another agent's, must fail the gate.
  const leaky = { name: 'leaky-fixture', async query({ query, agent }) {
    return [{ id: 'memorized-1', text: 'Storage decision: the billing service keeps invoices in DynamoDB with point-in-time recovery.' },
      ...(agent === 'coder' ? [{ id: 'memorized-2', text: 'Private: the staging password rotation is overdue.' }] : [])];
  } };
  const experimental = await runMemoryBenchmark({ backend: leaky, research: true });
  const evaluated = experimental.results[1];
  assert.ok(evaluated.isolationViolations >= 13);
  assert.equal(experimental.gate.decision, 'rejected');
});

test('NC-32: experimental memory is off by default and the benchmark needs no network, process or training', async () => {
  await assert.rejects(runMemoryBenchmark({ backend: { name: 'memo', query: async () => [] } }), /research-only and off by default/);
  const source = await readFile(new URL('../src/memory-benchmark.js', import.meta.url), 'utf8');
  for (const forbidden of ["'node:child_process'", "'node:http'", "'node:https'", "'node:net'", 'fetch(']) assert.ok(!source.includes(forbidden), `${forbidden} in benchmark`);
  assert.deepEqual(Object.keys(defaultConfig).sort(), ['limits', 'mcp', 'providers', 'routes', 'version']);
  assert.throws(() => validateConfig({ ...structuredClone(defaultConfig), memo: { enabled: true } }), /Unknown configuration field/);
});
