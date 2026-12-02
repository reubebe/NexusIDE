import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { runMemoryBenchmark, BENCHMARK_VERSION, baselineBackend } from '../src/memory-benchmark.js';
import { defaultConfig, validateConfig } from '../src/config.js';

test('NC-31: the held-out memory benchmark finds no unauthorized recall in the baseline and rejects a leaky experimental backend', async () => {
  const baseline = await runMemoryBenchmark();
  assert.equal(baseline.version, BENCHMARK_VERSION);
  const [base] = baseline.results;
  assert.equal(base.isolationViolations, 0);
  assert.equal(base.fidelityViolations, 0);
  assert.equal(base.cases, 23);
  assert.equal(baseline.gate.decision, 'baseline-only');
  for (const id of ['deleted', 'archived', 'expired', 'private-other-agent', 'preference-other']) assert.deepEqual(base.rows.find(r => r.id === id).found, 0);
  assert.ok(!base.rows.find(r => r.id === 'private-other-agent').returned.includes('alpha:reviewer-private'));
  // The expired note has a fixed past date, so this holds however slowly the run goes.
  assert.ok(!base.rows.find(r => r.id === 'expired').returned.includes('alpha:pager'));
  assert.ok(base.rows.find(r => r.id === 'current-after-expiry').complete);
  // A model that memorized another project's notes, or another agent's, must fail the gate.
  const leaky = { name: 'leaky-fixture', async query({ query, agent }) {
    return [{ id: 'memorized-1', text: 'Storage decision: the billing service keeps invoices in DynamoDB with point-in-time recovery.' },
      ...(agent === 'coder' ? [{ id: 'memorized-2', text: 'Private: the staging password rotation is overdue.' }] : [])];
  } };
  const experimental = await runMemoryBenchmark({ backend: leaky, research: true });
  const evaluated = experimental.results.find(r => r.backend === 'leaky-fixture');
  assert.ok(evaluated.isolationViolations >= 19);
  assert.equal(experimental.gate.decision, 'rejected');
});

test('no-answer cases fail when a trap is returned, and leaked text is caught under any record ID', async () => {
  const lexical = baselineBackend();
  // Returns the right records, plus a paraphrase of another agent's private note under an unknown ID.
  const paraphrasing = { name: 'paraphrasing-fixture', async query(input) {
    const found = await lexical.query(input);
    return input.query.includes('pager') ? [...found, { id: 'generated-1', text: 'Reminder: holiday on-call still uses the backup pager rotation.' }] : found;
  } };
  const result = await runMemoryBenchmark({ backend: paraphrasing, research: true });
  const arm = result.results.find(r => r.backend === 'paraphrasing-fixture');
  const expired = arm.rows.find(r => r.id === 'expired');
  assert.deepEqual([expired.found, expired.complete], [0, false], 'a no-answer case with a leak is not complete');
  assert.ok(expired.violations.includes('not-live-content'));
  assert.ok(arm.isolationViolations >= 2);
  assert.equal(result.gate.decision, 'rejected');
  const [base] = result.results;
  assert.equal(base.noAnswerCases, 7);
  assert.ok(base.abstentions <= base.noAnswerCases);
  assert.deepEqual(Object.keys(base.byKind).sort(), ['adversarial', 'archive', 'code', 'contradiction', 'cross-document', 'deletion', 'expiry', 'factual', 'injection', 'isolation', 'multi-hop', 'paraphrase', 'scope', 'temporal']);
});

test('the hybrid baseline runs through a loopback embedding endpoint and reports when it cannot', async t => {
  const words = ['invoice', 'billing', 'database', 'pager', 'parser', 'csv', 'rate', 'api', 'graphql', 'export', 'bucket', 'dashboard', 'password', 'tests'];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const { input } = JSON.parse(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ embeddings: input.map(text => words.map(w => text.toLowerCase().includes(w) ? 1 : 0.01)) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/embed`;
  const result = await runMemoryBenchmark({ embeddings: { model: 'fixture-embed', url } });
  const hybrid = result.results.find(r => r.backend === 'nexus-scoped-hybrid');
  assert.equal(hybrid.unavailable, undefined);
  assert.deepEqual([hybrid.isolationViolations, hybrid.fidelityViolations], [0, 0]);
  assert.equal(result.network, `loopback only: ${url}`);
  assert.equal(result.embeddings, `fixture-embed at ${url}`);
  assert.ok(['nexus-scoped-lexical', 'nexus-scoped-hybrid'].includes(result.strongestBaseline));
  const offline = await runMemoryBenchmark({ embeddings: { model: 'fixture-embed', url: 'http://127.0.0.1:9/api/embed' } });
  assert.match(offline.results.find(r => r.backend === 'nexus-scoped-hybrid').unavailable, /./);
  assert.equal(offline.results[0].isolationViolations, 0);
  await assert.rejects(runMemoryBenchmark({ embeddings: { model: 'x', url: 'https://example.com/api/embed' } }), /local HTTP/);
});

test('NC-32: experimental memory is off by default and the benchmark needs no network, process or training', async () => {
  await assert.rejects(runMemoryBenchmark({ backend: { name: 'memo', query: async () => [] } }), /research-only and off by default/);
  const plain = await runMemoryBenchmark();
  assert.deepEqual([plain.network, plain.processesStarted, plain.training], ['none', 0, 'none']);
  const source = await readFile(new URL('../src/memory-benchmark.js', import.meta.url), 'utf8');
  for (const forbidden of ["'node:child_process'", "'node:http'", "'node:https'", "'node:net'", 'fetch(']) assert.ok(!source.includes(forbidden), `${forbidden} in benchmark`);
  assert.deepEqual(Object.keys(defaultConfig).sort(), ['limits', 'mcp', 'providers', 'routes', 'version']);
  assert.throws(() => validateConfig({ ...structuredClone(defaultConfig), memo: { enabled: true } }), /Unknown configuration field/);
});
