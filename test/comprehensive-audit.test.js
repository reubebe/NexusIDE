import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable, Writable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import { startAcp } from '../src/acp.js';
import { defaults, installAgent } from '../src/agents.js';
import { dockerArguments } from '../src/sandbox.js';
import { parseExternalTranscript } from '../src/session-import.js';
import { auditRunRecord } from '../src/assurance.js';

test('Docker containment accepts dot-prefixed children and still rejects parent escapes', () => {
  const root = path.resolve(os.tmpdir(), 'workspace');
  const image = 'fixture@sha256:' + 'a'.repeat(64);
  const args = dockerArguments(root, path.join(root, '..cache'), 'node', ['--version'], image, 'fixture', []);
  assert.equal(args[args.indexOf('--workdir') + 1], '/workspace/..cache');
  assert.ok(args.includes('--network=none'));
  assert.ok(args.includes('--pull=never'));
  for (const cwd of [path.dirname(root), root + '-sibling']) {
    assert.throws(() => dockerArguments(root, cwd, 'node', [], image, 'fixture', []), /Invalid sandbox workspace/);
  }
});

test('ACP concurrent session creation enforces the connection limit', { timeout: 10000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-acp-limit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await installAgent(root, defaults[0]);
  const toAgent = new PassThrough(), fromAgent = new PassThrough();
  const running = startAcp({ demo: true, input: toAgent, output: fromAgent });
  const client = new ClientSideConnection(() => ({ sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }), ndJsonStream(Writable.toWeb(toAgent), Readable.toWeb(fromAgent)));
  try {
    await client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    await assert.rejects(client.newSession({ cwd: path.join(root, 'missing'), mcpServers: [] }));
    const results = await Promise.allSettled(Array.from({ length: 55 }, () => client.newSession({ cwd: root, mcpServers: [] })));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 50);
    assert.equal(results.filter(r => r.status === 'rejected').length, 5);
    for (const r of results.filter(r => r.status === 'rejected')) assert.match(r.reason.data?.details, /Session limit/);
  } finally { toAgent.end(); fromAgent.end(); await running; }
});

test('imported session source locations retain physical JSONL line numbers', () => {
  const row = type => JSON.stringify({ type, message: { content: 'Fixture prose' } });
  const parsed = parseExternalTranscript('\n' + row('metadata') + '\n\n' + row('user') + '\n\n' + row('assistant') + '\n');
  assert.deepEqual(parsed.messages.map(m => m.sourceLine), [4, 6]);
  assert.equal(parsed.coverage.records, 3);
  assert.equal(parsed.coverage.skipped, 1);
});

test('assurance does not clear orphaned or duplicate tool completions', () => {
  const dispatch = { type: 'tool-dispatch', callId: 'one', argumentsDigest: 'a', granted: true, requiresApproval: false };
  const finish = { type: 'tool-finish', callId: 'one', outcome: 'completed' };
  for (const events of [
    [{ type: 'model-response' }, { ...finish, callId: 'unobserved' }, { type: 'finish' }],
    [dispatch, finish, finish, { type: 'finish' }],
    [dispatch, finish, { type: 'approval', callId: 'unknown', allowed: true, argumentsDigest: 'a' }, { type: 'finish' }],
  ]) assert.notEqual(auditRunRecord({ events }).verdict, 'CLEAR');
});

test('session import redacts the credential after an HTTP authorization scheme', () => {
  const parsed = parseExternalTranscript(JSON.stringify({ type: 'assistant', message: { content: 'Authorization: Bearer fixture-secret-token\nProxy-Authorization: Basic Zml4dHVyZTpzZWNyZXQ=\nKeep this prose.' } }));
  const text = parsed.messages[0].content;
  assert.doesNotMatch(text, /fixture-secret-token|Zml4dHVyZTpzZWNyZXQ/);
  assert.match(text, /Keep this prose/);
});
