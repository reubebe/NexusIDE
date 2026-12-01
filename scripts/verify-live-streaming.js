// Live streaming check against a real local model through the full dashboard
// path: thread API, runAgent, opt-in Chat Completions streaming and the
// authenticated event stream. Uses a local Ollama endpoint only; no prompt
// leaves this machine. Usage:
//   node scripts/verify-live-streaming.js [--model qwen3:8b] [--endpoint http://127.0.0.1:11434] [--output receipt.json]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { installAgent, defaults } from '../src/agents.js';
import { saveConfig, defaultConfig } from '../src/config.js';
import { parseFrames } from '../ui/chat.js';

const option = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const model = option('--model', 'qwen3:8b'), endpoint = new URL(option('--endpoint', 'http://127.0.0.1:11434')), output = option('--output');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) throw new Error('This check only uses a local model endpoint.');
const version = await (await fetch(new URL('/api/version', endpoint))).json();
const tags = await (await fetch(new URL('/api/tags', endpoint))).json();
const installed = tags.models?.find(m => m.name === model);
if (!installed) throw new Error(`${model} is not installed in the local endpoint; nothing will be downloaded.`);

const receipt = { check: 'live-streaming', at: new Date().toISOString(), node: process.version, endpoint: endpoint.origin, server: `Ollama ${version.version}`, model, modelDigest: installed.digest, external: 'none', runs: [], verified: false };
const temporary = await mkdtemp(path.join(os.tmpdir(), 'nexus-live-stream-'));
const root = path.join(temporary, 'project');
let app;
try {
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# Streaming check\n');
  for (const agent of defaults) await installAgent(root, agent);
  await saveConfig(root, { ...structuredClone(defaultConfig), providers: { local: { kind: 'compatible', model, baseUrl: `${endpoint.origin}/v1`, stream: true, maxOutputTokens: 900, timeoutMs: 120000 } }, routes: { default: 'local' } });
  app = await startServer({ root, port: 0 });
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const api = async (route, method = 'GET', data) => { const res = await fetch(`${origin}/api/${route}`, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) }); const body = await res.json(); if (!res.ok) throw new Error(body.error); return body; };
  const { projectId } = await api('threads');

  async function turn(text, { cancelAfterFirstDelta = false } = {}) {
    const thread = await api('threads', 'POST', { projectId, agent: 'architect' });
    const controller = new AbortController();
    const stream = await fetch(`${origin}/api/threads/${thread.id}/stream`, { headers, signal: controller.signal });
    const reader = stream.body.getReader(), decoder = new TextDecoder();
    const sent = Date.now();
    await api(`threads/${thread.id}/messages`, 'POST', { projectId, text });
    let buffer = '', firstDelta = null, deltas = '', deltaEvents = 0, cancelAt = null, doneAt = null, status = null, turnId = null;
    while (!doneAt) {
      const { value, done } = await reader.read();
      if (done) break;
      const parsed = parseFrames(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        if (!frame.data) continue;
        const event = JSON.parse(frame.data);
        if (event.type === 'delta') {
          deltaEvents++; deltas += event.text; turnId = event.turnId;
          if (firstDelta === null) {
            firstDelta = Date.now() - sent;
            if (cancelAfterFirstDelta) { cancelAt = Date.now(); await api(`threads/${thread.id}/cancel`, 'POST', { projectId, turnId: event.turnId }); }
          }
        }
        if (event.type === 'done') { doneAt = Date.now(); status = event.status; turnId = event.turnId; }
      }
    }
    controller.abort();
    const final = (await api(`threads/${thread.id}`)).turns.find(t => t.id === turnId);
    const finalText = final.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');
    const partial = final.parts.find(p => p.type === 'partial')?.text || '';
    return { status, firstDeltaMs: firstDelta, totalMs: doneAt - sent, deltaEvents, streamedChars: deltas.length,
      finalChars: finalText.length, streamedMatchesFinal: deltas.replace(/\s+/g, '') === finalText.replace(/\s+/g, ''),
      ...(cancelAt ? { cancelToSettledMs: doneAt - cancelAt, partialChars: partial.length, partialMatchesStream: deltas.replace(/\s+/g, '').startsWith(partial.replace(/\s+/g, '').slice(0, 20)) } : {}),
      usage: final.usage || null, tools: final.execution || null };
  }

  const answer = await turn('Without using any tools, answer in two sentences: what is a server-sent event?');
  receipt.runs.push({ name: 'complete reply', ...answer });
  assert.equal(answer.status, 'completed');
  assert.ok(answer.deltaEvents >= 2, 'expected several streamed delta events');
  assert.ok(answer.streamedMatchesFinal, 'streamed text should equal the validated final text');
  const stopped = await turn('Without using any tools, write a detailed 250-word explanation of HTTP caching headers.', { cancelAfterFirstDelta: true });
  receipt.runs.push({ name: 'stop after first streamed text', ...stopped });
  assert.equal(stopped.status, 'cancelled');
  receipt.verified = true;
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  await app?.close();
  await rm(temporary, { recursive: true, force: true });
}
const text = JSON.stringify(receipt, null, 2) + '\n';
if (output) await writeFile(output, text, { flag: 'wx' }); else process.stdout.write(text);
