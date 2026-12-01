import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { previewExplanation, explainSymbol, checkCitations, EXPLAIN_SYSTEM } from '../src/code-explain.js';
import { saveConfig, defaultConfig } from '../src/config.js';

const SOURCE = ['// header', 'import x from "y";', '', 'export function alpha(input) {', '  const key = "live-secret-value-123456";', '  return beta(input) + 1;', '}', '', 'function beta(v) { return v * 2; }', ''].join('\n');

async function fixture(t, { lines = '4-7', profiles } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nexus-explain-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'a.js'), SOURCE);
  await saveConfig(root, { ...structuredClone(defaultConfig), providers: profiles || { local: { kind: 'compatible', model: 'qwen3:8b', baseUrl: 'http://127.0.0.1:11434/v1' }, cloud: { kind: 'anthropic', model: 'claude-model', keyEnv: 'ANTHROPIC_API_KEY' }, demo: { kind: 'demo', model: 'offline-demo' } }, routes: { default: 'local' } });
  const queries = [];
  const query = async (r, input) => { queries.push(input); return { selected: { name: 'alpha', qualifiedName: 'proj.src.a.alpha', path: 'src/a.js', lines },
    callers: [{ qualifiedName: 'proj.src.main.run', path: 'src/main.js', lines: '3-9', evidenceClass: 'inferred' }], callees: [{ qualifiedName: 'proj.src.a.beta', path: 'src/a.js', lines: '9-9', evidenceClass: 'matched' }], freshness: { indexedAt: '2026-11-27T10:00:00Z' } }; };
  const base = { digest: 'a'.repeat(64), approved: true, project: 'proj', symbol: 'proj.src.a.alpha' };
  return { root, query, queries, base, env: { FIXTURE_API_KEY: 'live-secret-value-123456' } };
}

test('the preview is the exact message: numbered excerpt, graph facts, destination and redactions', async t => {
  const f = await fixture(t);
  const preview = await previewExplanation(f.root, { ...f.base, profile: 'local' }, { query: f.query, env: f.env });
  assert.equal(f.queries[0].operation, 'neighbors');
  assert.deepEqual([preview.destination.transmission, preview.destination.endpoint, preview.destination.model], ['local', 'http://127.0.0.1:11434', 'qwen3:8b']);
  assert.deepEqual([preview.context.excerptFrom, preview.context.excerptTo, preview.context.drift, preview.context.cut], [1, 10, false, false]);
  assert.match(preview.message, /^Function: proj\.src\.a\.alpha/);
  assert.match(preview.message, /    4  export function alpha\(input\) \{/);
  assert.match(preview.message, /- proj\.src\.main\.run \(src\/main\.js:3-9\), inferred/);
  assert.ok(!preview.message.includes('live-secret-value-123456'), 'configured secrets are redacted before anything is sent');
  assert.ok(preview.redactions >= 1);
  assert.equal(preview.characters, preview.message.length);
  const again = await previewExplanation(f.root, { ...f.base, profile: 'local' }, { query: f.query, env: f.env });
  assert.equal(again.digest, preview.digest);
  const cloud = await previewExplanation(f.root, { ...f.base, profile: 'cloud' }, { query: f.query, env: f.env });
  assert.deepEqual([cloud.destination.transmission, cloud.destination.billing], ['remote', 'api-per-token']);
  assert.notEqual(cloud.digest, preview.digest);
  await assert.rejects(previewExplanation(f.root, { ...f.base, profile: 'demo' }, { query: f.query }), /offline demo cannot explain/);
  await assert.rejects(previewExplanation(f.root, { ...f.base, profile: 'nope' }, { query: f.query }), /saved model profile/);
  await assert.rejects(previewExplanation(f.root, { ...f.base, extra: true }, { query: f.query }), /Unsupported/);
});

test('a stale index is flagged when the function name is not in the indexed lines', async t => {
  const f = await fixture(t, { lines: '1-2' });
  const preview = await previewExplanation(f.root, { ...f.base }, { query: f.query, env: f.env });
  assert.equal(preview.context.drift, true);
  assert.match(preview.message, /index may be stale/);
});

test('sending is bound to the previewed digest, and citations are checked against the excerpt', async t => {
  const f = await fixture(t);
  const preview = await previewExplanation(f.root, { ...f.base, profile: 'local' }, { query: f.query, env: f.env });
  const sent = [];
  const route = async (root, agent, options) => ({ complete: async (messages, tools) => { sent.push({ options, messages, tools }); return { text: 'Purpose: adds one to beta (L4-L7).\n\nHow it works: calls beta at L6; see also L40.', calls: [], usage: { input: 120, output: 30 }, usageReported: true }; } });
  await assert.rejects(explainSymbol(f.root, { ...f.base, profile: 'local', previewDigest: preview.digest }, { query: f.query, route, env: f.env }), /approve sending/);
  await assert.rejects(explainSymbol(f.root, { ...f.base, profile: 'local', previewDigest: 'b'.repeat(64), send: true }, { query: f.query, route, env: f.env }), error => error.status === 409);
  assert.equal(sent.length, 0);
  // A different profile than the one previewed is a different message: refused.
  await assert.rejects(explainSymbol(f.root, { ...f.base, profile: 'cloud', previewDigest: preview.digest, send: true }, { query: f.query, route, env: f.env }), error => error.status === 409);
  const result = await explainSymbol(f.root, { ...f.base, profile: 'local', previewDigest: preview.digest, send: true }, { query: f.query, route, env: f.env });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.providerName, 'local');
  assert.deepEqual(sent[0].tools, []);
  assert.equal(sent[0].messages[0].content, EXPLAIN_SYSTEM);
  assert.equal(sent[0].messages[1].content, preview.message);
  assert.deepEqual(result.citationList.map(c => [c.text, c.valid]), [['L4-L7', true], ['L6', true], ['L40', false]]);
  assert.deepEqual(result.citations, { total: 3, outside: 1 });
  assert.deepEqual(result.usage, { input: 120, output: 30 });
  const saved = await readdir(path.join(f.root, '.nexus', 'code-explanations'));
  assert.equal(saved.length, 1);
  const receipt = JSON.parse(await readFile(path.join(f.root, '.nexus', 'code-explanations', saved[0]), 'utf8'));
  assert.equal(receipt.label, 'model interpretation of the indexed excerpt; not verified');
  assert.match(receipt.messageSha256, /^[a-f0-9]{64}$/);
});

test('citations are parsed once each and bounded', () => {
  assert.deepEqual(checkCitations('L3, L3 and L5–L9 then L9-12', 1, 10).map(c => [c.start, c.end, c.valid]), [[3, 3, true], [5, 9, true], [9, 12, false]]);
  assert.equal(checkCitations(Array.from({ length: 100 }, (_, i) => `L${i + 1}`).join(' '), 1, 200).length, 60);
});

test('citation slips such as L<12>-L<18> are still read, and the preview facts are reused when sending', async t => {
  assert.deepEqual(checkCitations('(L<76>-L<109>) and L80', 70, 112).map(c => [c.start, c.end, c.valid]), [[76, 109, true], [80, 80, true]]);
  const f = await fixture(t);
  const preview = await previewExplanation(f.root, { ...f.base, profile: 'local' }, { query: f.query, env: f.env });
  const route = async () => ({ complete: async () => ({ text: 'Purpose (L4).', calls: [], usageReported: false }) });
  await explainSymbol(f.root, { ...f.base, profile: 'local', previewDigest: preview.digest, send: true }, { query: f.query, route, env: f.env });
  assert.equal(f.queries.length, 1, 'sending reuses the graph facts of the preview');
});
