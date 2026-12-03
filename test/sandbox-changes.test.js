import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applySandboxChanges, boxliteToolResult, discardSandboxChanges, listSandboxChanges, runBoxliteCommand, sandboxChangeDetail, sandboxStatus, saveSandboxSetting } from '../src/sandbox-changes.js';
import { defaultConfig, loadConfig, saveConfig, validateSandbox } from '../src/config.js';
import { defaults, installAgent } from '../src/agents.js';
import { runAgent } from '../src/runtime.js';
import { textDiff } from '../src/text-diff.js';
import { statePath } from '../src/state.js';

const image = 'python:3.12-slim@sha256:' + 'd'.repeat(64);
const sha = text => createHash('sha256').update(text).digest('hex');
async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-sandbox-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src/app.py'), 'print("v1")\nvalue = 1\n');
  await writeFile(path.join(root, 'README.md'), '# Demo\n');
  await writeFile(path.join(root, 'old.txt'), 'remove me\n');
  return root;
}
// Stands in for the BoxLite worker: writes the staged files and reports the changes.
const worker = ({ files = {}, changes = [], ok = true, exitCode = 0, output = 'done\n', error, cancelled = false } = {}) => async request => {
  for (const [name, content] of Object.entries(files)) { await mkdir(path.dirname(path.join(request.exportTo, name)), { recursive: true }); await writeFile(path.join(request.exportTo, name), content); }
  return ok ? { ok, exitCode, output, truncated: false, cancelled, changes, rejected: [{ path: '.env', reason: 'protected path' }], receipt: { id: 'r' } } : { ok, error, cancelled };
};

test('sandbox settings take a mode and, outside host mode, an image pinned by digest', async t => {
  assert.deepEqual(validateSandbox({ mode: 'host' }), { mode: 'host' });
  assert.deepEqual(validateSandbox({ mode: 'boxlite', image }), { mode: 'boxlite', image });
  assert.throws(() => validateSandbox({ mode: 'boxlite' }), /pinned by sha256 digest/);
  assert.throws(() => validateSandbox({ mode: 'docker', image: 'python:latest' }), /pinned by sha256 digest/);
  assert.throws(() => validateSandbox({ mode: 'host', image }), /Host mode takes no image/);
  assert.throws(() => validateSandbox({ mode: 'vm', image }), /host, docker or boxlite/);
  assert.throws(() => validateSandbox({ mode: 'host', extra: 1 }), /mode and an image/);
  const root = await project(t);
  await assert.rejects(saveSandboxSetting(root, { mode: 'boxlite', image }, { probe: { available: false, reasons: ['BoxLite is not installed.'] } }), /not installed/);
  assert.deepEqual(await saveSandboxSetting(root, { mode: 'boxlite', image }, { probe: { available: true, reasons: [] } }), { mode: 'boxlite', image });
  assert.deepEqual((await loadConfig(root)).sandbox, { mode: 'boxlite', image });
  const status = await sandboxStatus(root, { probe: { available: true, reasons: [], version: '0.15.0' }, docker: false });
  assert.deepEqual([status.setting.mode, status.boxlite.available, status.docker.installed, status.pending], ['boxlite', true, false, 0]);
  await saveSandboxSetting(root, { mode: 'host' });
  assert.equal((await loadConfig(root)).sandbox, undefined);
});

test('a BoxLite command keeps its changes as a pending set; the agent is told they are not applied', async t => {
  const root = await project(t);
  const changes = [
    { path: 'src/app.py', kind: 'modified', size: 30, sha256: sha('print("v2")\nvalue = 2\n'), baseSha256: sha('print("v1")\nvalue = 1\n') },
    { path: 'src/new.py', kind: 'added', size: 9, sha256: sha('NEW = 1\n'), baseSha256: null },
    { path: 'old.txt', kind: 'deleted', size: 0, sha256: null, baseSha256: sha('remove me\n') },
  ];
  const record = await runBoxliteCommand({ root, cwd: path.join(root, 'src'), command: 'python3', args: ['fix.py'], image, agent: 'coder', runWorker: worker({ files: { 'src/app.py': 'print("v2")\nvalue = 2\n', 'src/new.py': 'NEW = 1\n' }, changes }) });
  assert.deepEqual([record.status, record.cwd, record.agent, record.changes.length], ['pending', 'src', 'coder', 3]);
  const told = boxliteToolResult(record);
  assert.deepEqual(told.changes, ['modified src/app.py', 'added src/new.py', 'deleted old.txt']);
  assert.match(told.note, /not in the project yet/);
  assert.equal(told.changeSet, record.id);
  assert.equal(await readFile(path.join(root, 'src/app.py'), 'utf8'), 'print("v1")\nvalue = 1\n', 'nothing applied yet');
  assert.deepEqual((await listSandboxChanges(root)).map(r => r.id), [record.id]);
  // The person edits README meanwhile; that is not part of this set. Detail shows diffs and stale files.
  const detail = await sandboxChangeDetail(root, record.id);
  const app = detail.files.find(f => f.path === 'src/app.py');
  assert.equal(app.stale, false);
  assert.match(app.diff, /^@@ -1,2 \+1,2 @@\n-print\("v1"\)\n-value = 1\n\+print\("v2"\)\n\+value = 2/);
  assert.match(detail.files.find(f => f.path === 'src/new.py').diff, /\+NEW = 1/);
  assert.match(detail.files.find(f => f.path === 'old.txt').diff, /-remove me/);
  await writeFile(path.join(root, 'old.txt'), 'edited at home\n');
  assert.equal((await sandboxChangeDetail(root, record.id)).files.find(f => f.path === 'old.txt').stale, true);
  const applied = await applySandboxChanges(root, record.id, { paths: ['src/app.py', 'old.txt'] });
  assert.deepEqual([applied.status, applied.applied, applied.stale.map(s => s.path), applied.skipped], ['applied', ['src/app.py'], ['old.txt'], ['src/new.py']]);
  assert.equal(await readFile(path.join(root, 'src/app.py'), 'utf8'), 'print("v2")\nvalue = 2\n');
  await assert.rejects(stat(path.join(root, 'src/new.py')), /ENOENT/);
  await assert.rejects(stat(await statePath(root, 'sandbox-staging', record.id)), /ENOENT/, 'staged files are deleted once decided');
  await assert.rejects(applySandboxChanges(root, record.id, { paths: ['src/new.py'] }), /already applied or discarded/);
  assert.deepEqual(await listSandboxChanges(root), []);
});

test('a set can be discarded; a run without changes, a failure and a cancel leave nothing staged', async t => {
  const root = await project(t);
  const set = await runBoxliteCommand({ root, command: 'touch', args: ['x'], image, runWorker: worker({ files: { 'x': '' }, changes: [{ path: 'x', kind: 'added', size: 0, sha256: sha(''), baseSha256: null }] }) });
  await assert.rejects(applySandboxChanges(root, set.id, { paths: ['nope'] }), /not in this set/);
  await assert.rejects(applySandboxChanges(root, set.id, { paths: [] }), /Choose the changes/);
  assert.equal((await discardSandboxChanges(root, set.id)).status, 'discarded');
  await assert.rejects(stat(path.join(root, 'x')), /ENOENT/);
  const quiet = await runBoxliteCommand({ root, command: 'true', image, runWorker: worker() });
  assert.equal(quiet.status, 'no-changes');
  assert.equal(boxliteToolResult(quiet).note, 'The command changed no project files.');
  await assert.rejects(stat(await statePath(root, 'sandbox-staging', quiet.id)), /ENOENT/);
  await assert.rejects(runBoxliteCommand({ root, command: 'x', image, runWorker: worker({ ok: false, error: 'BoxLite is not installed.' }) }), /could not run the command: BoxLite is not installed/);
  await assert.rejects(runBoxliteCommand({ root, command: 'x', image, runWorker: worker({ ok: false, cancelled: true }) }), /was cancelled/);
  await assert.rejects(runBoxliteCommand({ root, command: 'x', image, runWorker: async () => { throw new Error('worker crashed'); } }), /worker crashed/);
  assert.deepEqual(await listSandboxChanges(root), []);
});

test('agent commands follow the project sandbox setting unless a run names its own mode', async t => {
  const root = await project(t);
  for (const agent of defaults) await installAgent(root, agent);
  await saveConfig(root, { ...structuredClone(defaultConfig), sandbox: { mode: 'boxlite', image } });
  const requests = [];
  const provider = () => { let turn = 0; return { name: 'compatible', model: 'fixture', async complete() { turn++; return turn === 1 ? { text: '', calls: [{ id: 'c1', name: 'run_command', args: { command: 'echo', args: ['hi'], path: '.' } }], usage: { input: 1, output: 1 } } : { text: 'done', calls: [], usage: { input: 1, output: 1 } }; } }; };
  const approve = async request => { if (request.type === 'command') requests.push({ mode: request.mode, image: request.image }); return false; };
  const coder = { name: 'coder', instructions: 'Run the command.', permissions: { read: true, write: true, execute: true } };
  // Declining the command ends each run as incomplete; the request is what matters here.
  const run = options => runAgent({ root, agent: coder, task: 'echo', provider: provider(), approve, ...options }).catch(() => {});
  await run();
  await run({ commandMode: 'docker', sandboxImage: 'node@sha256:' + 'e'.repeat(64) });
  await saveConfig(root, { ...structuredClone(defaultConfig) });
  await run();
  assert.deepEqual(requests, [{ mode: 'boxlite', image }, { mode: 'docker', image: 'node@sha256:' + 'e'.repeat(64) }, { mode: 'host', image: undefined }]);
});

test('the line diff shows changed lines with context and refuses very long inputs', () => {
  assert.equal(textDiff('a\nb\nc\n', 'a\nB\nc\n'), '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c');
  assert.equal(textDiff(null, 'x\n'), '@@ -0,0 +1,1 @@\n+x');
  assert.equal(textDiff('x', 'x\n'), '', 'only the final newline changed');
  assert.equal(textDiff('same\n', 'same\n'), '');
  assert.equal(textDiff('x\n'.repeat(3000) + 'a', 'y\n'.repeat(3000) + 'a'), null);
  const far = textDiff(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'), Array.from({ length: 30 }, (_, i) => i === 2 || i === 25 ? `LINE ${i}` : `line ${i}`).join('\n'));
  assert.equal(far.split('\n').filter(l => l.startsWith('@@')).length, 2, 'distant changes become separate hunks');
});
