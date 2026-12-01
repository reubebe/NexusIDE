// Live check of source retrieval, video metadata and search discovery against
// real public services, through the production code paths (no injected
// transports). It makes network requests, so it runs only with explicit consent:
//   node scripts/verify-live-evidence.js --approve-network [--output receipt.json]
// Every request target is listed in the receipt. No user data is sent; the
// project is a disposable temporary folder.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquireWebSource } from '../src/web-sources.js';
import { verifyVideo } from '../src/video-sources.js';
import { searchWeb } from '../src/web-search.js';
import { startServer } from '../src/server.js';
import { installAgent, defaults } from '../src/agents.js';
import { saveConfig, defaultConfig } from '../src/config.js';

if (!process.argv.includes('--approve-network')) {
  console.error('This check contacts example.com, en.wikipedia.org, youtube.com and vimeo.com. Re-run with --approve-network to consent.');
  process.exit(2);
}
const outputIndex = process.argv.indexOf('--output'), output = outputIndex > 0 ? process.argv[outputIndex + 1] : null;
const receipt = { check: 'live-evidence', at: new Date().toISOString(), node: process.version, consent: '--approve-network', requests: [], checks: [], verified: false };
const temporary = await mkdtemp(path.join(os.tmpdir(), 'nexus-live-evidence-'));
const root = path.join(temporary, 'project');
const timed = async (name, fn) => { const started = Date.now(); try { const value = await fn(); receipt.checks.push({ name, ok: true, ms: Date.now() - started, ...value }); } catch (error) { receipt.checks.push({ name, ok: false, ms: Date.now() - started, error: error.message }); } };
let app;
try {
  await mkdir(root);

  // Refusals happen before any network request.
  for (const [url, label] of [['http://example.com/', 'plain HTTP'], ['https://127.0.0.1/', 'loopback IP'], ['https://localhost/', 'localhost'], ['https://example.com/?q=1', 'query string']]) {
    await timed(`refuse ${label}`, async () => { await assert.rejects(acquireWebSource(root, { url, approved: true, rights: 'unknown' })); return { refused: url }; });
  }
  await timed('refuse unapproved request', async () => { await assert.rejects(acquireWebSource(root, { url: 'https://example.com/', approved: false, rights: 'unknown' }), /Approve/); return {}; });

  await timed('retrieve example.com', async () => {
    receipt.requests.push('GET https://example.com/robots.txt', 'GET https://example.com/');
    const r = await acquireWebSource(root, { url: 'https://example.com/', approved: true, rights: 'IANA example domain; documentation use' });
    assert.ok(r.text.length > 50 && r.sourceSha256.length === 64);
    return { title: r.title, publisher: r.publisher, robots: r.robots, sha256: r.sourceSha256, chars: r.text.length };
  });

  let candidate;
  await timed('search Wikipedia', async () => {
    receipt.requests.push('GET https://en.wikipedia.org/w/api.php (list=search, srsearch="Server-sent events")');
    const found = await searchWeb({ provider: 'wikipedia', query: 'Server-sent events', approved: true });
    assert.ok(found.results.length > 0);
    candidate = found.results.find(r => r.retrievable && r.kind === 'web');
    return { results: found.results.length, first: found.results.slice(0, 3).map(r => ({ title: r.title, url: r.url })), verification: found.verification };
  });
  if (candidate) await timed('retrieve the first search result', async () => {
    receipt.requests.push(`GET https://en.wikipedia.org/robots.txt`, `GET ${candidate.url}`);
    // NexusIDE honors every robots.txt group, not only "*". Wikipedia fully
    // disallows several named bots, so its articles are refused by design.
    try {
      const r = await acquireWebSource(root, { url: candidate.url, approved: true, rights: candidate.rightsHint || 'unknown' });
      return { outcome: 'retrieved', url: r.url, title: r.title, publisher: r.publisher, robots: r.robots, sha256: r.sourceSha256, chars: r.text.length, truncated: r.truncated };
    } catch (error) {
      if (!/Robots policy denies/.test(error.message)) throw error;
      return { outcome: 'refused by the conservative robots policy (expected for en.wikipedia.org)', url: candidate.url, error: error.message };
    }
  });

  for (const [url, label] of [['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'YouTube video'], ['https://vimeo.com/76979871', 'Vimeo video'], ['https://www.youtube.com/watch?v=zzzzzzzzzz0', 'nonexistent YouTube id']]) {
    await timed(`video metadata: ${label}`, async () => {
      receipt.requests.push(`GET oEmbed for ${url}`);
      const v = await verifyVideo(root, { url, approved: true });
      return { url: v.url, verification: v.verification, title: v.title || null, channel: v.channel || null, durationSeconds: v.durationSeconds || null, httpStatus: v.httpStatus || 200 };
    });
  }

  // The full server path: a user-attached source on a real reply, no injection.
  await timed('server: attach a live source to a reply', async () => {
    for (const agent of defaults) await installAgent(root, agent);
    await saveConfig(root, { ...structuredClone(defaultConfig), providers: { demo: { kind: 'demo', model: 'offline-demo' } }, routes: { default: 'demo' } });
    app = await startServer({ root, port: 0 });
    const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
    const api = async (route, method = 'GET', data) => { const res = await fetch(`${origin}/api/${route}`, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) }); const body = await res.json(); if (!res.ok) throw new Error(body.error); return body; };
    const { projectId } = await api('threads');
    const thread = await api('threads', 'POST', { projectId, agent: 'architect' });
    await api(`threads/${thread.id}/messages`, 'POST', { projectId, text: 'Say hello. https://example.com/', demo: true });
    let reply;
    for (let i = 0; i < 200 && !reply; i++) { const t = await api(`threads/${thread.id}`); reply = t.turns.find(x => x.role === 'assistant' && x.status !== 'running'); if (!reply) await new Promise(r => setTimeout(r, 25)); }
    receipt.requests.push('GET https://example.com/robots.txt', 'GET https://example.com/ (server route)');
    const updated = await api(`threads/${thread.id}/evidence`, 'POST', { projectId, turnId: reply.id, kind: 'web', url: 'https://example.com/', approved: true, rights: 'unknown' });
    const evidence = updated.turns.find(x => x.id === reply.id).evidence.at(-1);
    assert.equal(evidence.verification, 'retrieved');
    return { replyStatus: reply.status, evidenceTitle: evidence.title, verification: evidence.verification };
  });
  receipt.verified = receipt.checks.every(c => c.ok);
} finally {
  await app?.close();
  await rm(temporary, { recursive: true, force: true });
}
const text = JSON.stringify(receipt, null, 2) + '\n';
if (output) await writeFile(output, text, { flag: 'wx' }); else process.stdout.write(text);
process.exitCode = receipt.verified ? 0 : 1;
