// Live end-to-end check of Code map setup, indexing and "Explain with a model"
// through the dashboard API, using a real codebase-memory-mcp executable and a
// local Ollama model. Nothing is downloaded and no prompt leaves this machine.
//   node scripts/verify-code-explain.js --binary /abs/path/codebase-memory-mcp [--model qwen3:8b] [--output receipt.json]
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { saveConfig, defaultConfig } from '../src/config.js';

const option = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const binary = option('--binary'), model = option('--model', 'qwen3:8b'), output = option('--output');
if (!binary) throw new Error('Pass --binary with the absolute path of a reviewed codebase-memory-mcp executable.');
const tags = await (await fetch('http://127.0.0.1:11434/api/tags')).json();
const installed = tags.models?.find(m => m.name === model);
if (!installed) throw new Error(`${model} is not installed in the local Ollama; nothing will be downloaded.`);

const repository = fileURLToPath(new URL('../', import.meta.url));
const receipt = { check: 'code-map-explain', at: new Date().toISOString(), node: process.version, model, modelDigest: installed.digest, external: 'none', steps: [], verified: false };
const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nexus-code-explain-')));
const root = path.join(temporary, 'sample-project');
const step = (name, data) => receipt.steps.push({ name, ...data });
let app;
try {
  await mkdir(path.join(root, 'src'), { recursive: true });
  // The shared index folder for this check lives in the temporary directory, so
  // nothing is left in ~/.cache. Setup reads CBM_CACHE_DIR like the real tool.
  process.env.CBM_CACHE_DIR = path.join(temporary, 'shared-index-folder');
  // A small, real code sample: copies of four NexusIDE modules.
  for (const file of ['web-search.js', 'video-sources.js', 'web-sources.js', 'provider-catalog.js']) await copyFile(path.join(repository, 'src', file), path.join(root, 'src', file));
  await writeFile(path.join(root, 'README.md'), '# Sample project for the Code map check\n');
  await saveConfig(root, { ...structuredClone(defaultConfig), providers: { local: { kind: 'compatible', model, baseUrl: 'http://127.0.0.1:11434/v1', maxOutputTokens: 1200, timeoutMs: 120000 } }, routes: { default: 'local' } });
  app = await startServer({ root, port: 0 });
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const api = async (route, method = 'GET', data) => { const res = await fetch(`${origin}/api/${route}`, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) }); const body = await res.json(); if (!res.ok) throw new Error(`${route}: ${body.error}`); return body; };

  let started = Date.now();
  const options = await api('code-map/setup');
  assert.equal(options.status.available, false);
  assert.equal(options.suggestedScope, 'src');
  const checked = await api('code-map/setup/check', 'POST', { executable: binary });
  step('check executable (not run)', { ms: Date.now() - started, size: checked.size, sha256: checked.sha256 });

  started = Date.now();
  const status = await api('code-map/setup', 'POST', { executable: checked.path, sha256: checked.sha256, scope: 'src', approved: true });
  assert.equal(status.available, true);
  step('set up for src', { ms: Date.now() - started, scope: status.scope, digestBindsExecutable: status.executableSha256 === checked.sha256 });

  started = Date.now();
  const built = await api('code-map/index', 'POST', { digest: status.digest, approved: true });
  step('build index', { ms: Date.now() - started, index: built.name, scope: built.scope });

  const query = data => api('code-map', 'POST', { ...data, digest: status.digest, approved: true });
  started = Date.now();
  const listed = await query({ operation: 'projects' });
  const firstQueryMs = Date.now() - started;
  assert.ok(listed.projects.some(p => p.name === built.name));
  started = Date.now();
  const found = await query({ operation: 'search', project: built.name, query: 'createWebSearch' });
  step('first and second query (session reuse)', { firstQueryMs, secondQueryMs: Date.now() - started });
  const target = found.symbols.find(s => s.name === 'createWebSearch');
  assert.ok(target, 'createWebSearch should be indexed');
  started = Date.now();
  const map = await query({ operation: 'neighbors', project: built.name, symbol: target.qualifiedName });
  step('search and trace', { neighborsQueryMs: Date.now() - started, symbol: target.qualifiedName, path: map.selected.path, lines: map.selected.lines, callers: map.callers.length, callees: map.callees.length });

  started = Date.now();
  const request = { digest: status.digest, approved: true, project: built.name, symbol: target.qualifiedName, profile: 'local' };
  const preview = await api('code-map/explain/preview', 'POST', request);
  assert.equal(preview.destination.transmission, 'local');
  step('explain preview', { ms: Date.now() - started, characters: preview.characters, excerpt: `${preview.context.excerptFrom}-${preview.context.excerptTo}`, drift: preview.context.drift, cut: preview.context.cut, redactions: preview.redactions });

  started = Date.now();
  const refused = await fetch(`${origin}/api/code-map/explain`, { method: 'POST', headers, body: JSON.stringify({ ...request, previewDigest: '0'.repeat(64), send: true }) });
  assert.equal(refused.status, 409);
  const explained = await api('code-map/explain', 'POST', { ...request, previewDigest: preview.digest, send: true });
  step('explain with local model', { ms: Date.now() - started, words: explained.text.split(/\s+/).length, citations: explained.citations, usage: explained.usage, transmission: explained.transmission, excerpt: `${explained.excerptFrom}-${explained.excerptTo}`, sample: explained.text.slice(0, 400) });
  started = Date.now();
  const removed = await api('code-map/index/remove', 'POST', { digest: status.digest, approved: true, remove: true });
  assert.deepEqual(removed.removed, [built.name]);
  const after = await query({ operation: 'projects' });
  assert.equal(after.projects.length, 0);
  step('remove this project index', { ms: Date.now() - started, removed: removed.removed, remaining: after.projects.length });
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
