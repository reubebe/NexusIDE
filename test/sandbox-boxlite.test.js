import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { boxliteProbe, exportChanges, importChanges, loadBoxlite, runInBoxlite, sha256File, snapshotProject } from '../src/sandbox-boxlite.js';
import { runProcess } from '../src/process.js';

const image = 'python:3.12-slim@sha256:' + 'c'.repeat(64);
async function dir(t, prefix) { const value = await mkdtemp(path.join(os.tmpdir(), prefix)); t.after(() => rm(value, { recursive: true, force: true })); return value; }
async function project(t) {
  const root = await dir(t, 'nexus-boxlite-project-');
  const files = { 'src/app.py': 'print("v1")\n', 'src/util.py': 'X = 1\n', 'README.md': '# Demo\n', '.git/config': '[core]', '.nexus/config/project.json': '{}', '.env': 'SECRET=1', 'id_ed25519': 'key', 'node_modules/pkg/index.js': 'module.exports = 1;\n' };
  for (const [name, content] of Object.entries(files)) { await mkdir(path.dirname(path.join(root, name)), { recursive: true }); await writeFile(path.join(root, name), content); }
  await symlink('/etc/hosts', path.join(root, 'hosts-link'));
  await runProcess('/usr/bin/mkfifo', [path.join(root, 'pipe')]);
  return root;
}

test('the snapshot leaves protected paths, links and special files at home, hashes what it copies and fails closed at its caps', async t => {
  const root = await project(t);
  const snapshot = await snapshotProject(root);
  t.after(() => rm(snapshot.staging, { recursive: true, force: true }));
  assert.deepEqual([...snapshot.manifest.keys()].sort(), ['README.md', 'node_modules/pkg/index.js', 'src/app.py', 'src/util.py']);
  assert.deepEqual(snapshot.skipped.map(s => `${s.path}:${s.reason}`).sort(), ['.env:protected', '.git:protected', '.nexus:protected', 'hosts-link:link', 'id_ed25519:protected', 'pipe:special file']);
  assert.equal(snapshot.manifest.get('src/app.py').sha256, await sha256File(path.join(root, 'src/app.py')));
  const staging = async () => (await readdir(os.tmpdir())).filter(n => n.startsWith('nexus-boxlite-in-')).length;
  const before = await staging();
  await assert.rejects(snapshotProject(root, { maxFiles: 2 }), /more than 2 files/);
  await assert.rejects(snapshotProject(root, { maxBytes: 10 }), /larger than 0 MB/);
  assert.equal(await staging(), before, 'failed snapshots remove their staging copy');
});

test('the export check accepts ordinary changes and rejects links, special files, protected paths and oversized files', async t => {
  const root = await project(t);
  const snapshot = await snapshotProject(root);
  t.after(() => rm(snapshot.staging, { recursive: true, force: true }));
  const out = await dir(t, 'nexus-boxlite-export-');
  await cp(snapshot.staging, out, { recursive: true });
  await writeFile(path.join(out, 'src/app.py'), 'print("v2")\n');
  await writeFile(path.join(out, 'src/new.py'), 'NEW = True\n');
  await rm(path.join(out, 'src/util.py'));
  await symlink('/etc/passwd', path.join(out, 'src/passwd-link'));
  await runProcess('/usr/bin/mkfifo', [path.join(out, 'src/fifo')]);
  await mkdir(path.join(out, '.git/hooks'), { recursive: true }); await writeFile(path.join(out, '.git/hooks/pre-commit'), 'curl evil');
  await writeFile(path.join(out, '.env.local'), 'TOKEN=x');
  await writeFile(path.join(out, 'big.bin'), Buffer.alloc(6 * 1024 * 1024));
  await writeFile(path.join(out, 'bad\nname.txt'), 'x');
  const checked = await exportChanges(out, snapshot.manifest);
  assert.deepEqual(checked.changes.map(c => `${c.kind}:${c.path}`), ['modified:src/app.py', 'added:src/new.py', 'deleted:src/util.py']);
  assert.equal(checked.changes[0].baseSha256, snapshot.manifest.get('src/app.py').sha256);
  assert.deepEqual(checked.rejected.map(r => `${r.path}:${r.reason}`).sort(), ['.env.local:protected path', '.git:protected path', 'bad\nname.txt:name contains control characters', 'big.bin:larger than 5 MB', 'src/fifo:special file', 'src/passwd-link:link']);
  const capped = await exportChanges(out, snapshot.manifest, { changedBytes: 5 });
  assert.ok(capped.rejected.some(r => /in total/.test(r.reason)));
});

test('only approved changes are imported, and files changed at home since the snapshot are refused as stale', async t => {
  const root = await project(t);
  const snapshot = await snapshotProject(root);
  t.after(() => rm(snapshot.staging, { recursive: true, force: true }));
  const out = await dir(t, 'nexus-boxlite-export-');
  await cp(snapshot.staging, out, { recursive: true });
  await writeFile(path.join(out, 'src/app.py'), 'print("v2")\n');
  await writeFile(path.join(out, 'README.md'), '# Demo, edited in the box\n');
  await writeFile(path.join(out, 'src/new.py'), 'NEW = True\n');
  await rm(path.join(out, 'src/util.py'));
  const { changes } = await exportChanges(out, snapshot.manifest);
  // The person edits README.md at home while the box runs.
  await writeFile(path.join(root, 'README.md'), '# Demo, edited at home\n');
  const result = await importChanges(root, out, changes, ['src/app.py', 'README.md', 'src/new.py', 'src/util.py']);
  assert.deepEqual(result.applied.sort(), ['src/app.py', 'src/new.py', 'src/util.py']);
  assert.deepEqual(result.stale.map(s => s.path), ['README.md']);
  assert.equal(await readFile(path.join(root, 'src/app.py'), 'utf8'), 'print("v2")\n');
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), '# Demo, edited at home\n');
  await assert.rejects(stat(path.join(root, 'src/util.py')), /ENOENT/);
  // A staged copy altered after review is refused, and protected paths never import.
  const fresh = await snapshotProject(root);
  t.after(() => rm(fresh.staging, { recursive: true, force: true }));
  const second = await exportChanges(out, fresh.manifest);
  await writeFile(path.join(out, 'README.md'), 'tampered');
  const again = await importChanges(root, out, [...second.changes, { path: '.git/config', kind: 'modified', sha256: 'x', baseSha256: 'y' }], ['README.md', '.git/config']);
  assert.deepEqual(again.applied, []);
  assert.deepEqual(again.refused.map(r => r.path).sort(), ['.git/config', 'README.md']);
});

test('the probe and loader refuse other platforms and unreviewed builds', async t => {
  const other = await boxliteProbe({ platform: 'linux', arch: 'x64' });
  assert.deepEqual([other.available, other.reasons], [false, ['BoxLite needs a Mac with Apple silicon.']]);
  const fake = await dir(t, 'nexus-boxlite-sdk-');
  const sdk = path.join(fake, 'node_modules', '@boxlite-ai', 'boxlite');
  await mkdir(path.join(fake, 'node_modules', '@boxlite-ai', 'boxlite-darwin-arm64'), { recursive: true }); await mkdir(sdk, { recursive: true });
  await writeFile(path.join(sdk, 'package.json'), JSON.stringify({ name: '@boxlite-ai/boxlite', version: '0.14.0' }));
  await assert.rejects(loadBoxlite(sdk), /reviewed with BoxLite 0.15.0/);
  await writeFile(path.join(sdk, 'package.json'), JSON.stringify({ name: '@boxlite-ai/boxlite', version: '0.15.0' }));
  await writeFile(path.join(fake, 'node_modules', '@boxlite-ai', 'boxlite-darwin-arm64', 'boxlite.darwin-arm64.node'), 'not the reviewed module');
  await assert.rejects(loadBoxlite(sdk), /does not match the reviewed build/);
  await assert.rejects(loadBoxlite('relative/path'), /installed @boxlite-ai\/boxlite package/);
});

// A stand-in runtime: the "guest" is a folder, commands are JavaScript functions.
function fakeRuntime(t, programs) {
  const calls = [];
  return { calls, async create(options) {
    calls.push({ create: options });
    const guest = await dir(t, 'nexus-fake-guest-');
    let stopped = false;
    return { id: 'fake-box', async exec(command, args, env, tty, user, timeoutSecs, cwd) {
      calls.push({ exec: [command, ...(args || [])], cwd, timeoutSecs });
      let killed = false, out = [], done;
      const finished = new Promise(resolve => { done = resolve; });
      const run = (programs[command] || (async () => ({ exitCode: 0 })))({ guest: path.join(guest), cwd, args, write: text => out.push(text), killed: () => killed });
      void Promise.resolve(run).then(r => { out.push(null); done(r || { exitCode: 0 }); });
      const stream = { async next() { while (!out.length) await new Promise(r => setTimeout(r, 2)); return out.shift(); } };
      return { stdout: async () => stream, stderr: async () => ({ next: async () => null }), wait: () => finished, kill: async () => { killed = true; calls.push({ kill: command }); } };
    }, async copyIn(source, destination) { calls.push({ copyIn: destination }); await cp(source.replace(/\/\.$/, ''), path.join(guest, destination), { recursive: true }); },
    async copyOut(source, destination) { calls.push({ copyOut: source }); await cp(path.join(guest, source.replace(/\/\.$/, '')), destination, { recursive: true }); },
    async stop() { stopped = true; calls.push({ stop: true }); }, get stopped() { return stopped; } };
  } };
}

test('a run copies the snapshot in, streams capped output, returns checked changes and always stops the box', async t => {
  const root = await project(t);
  const runtime = fakeRuntime(t, {
    mkdir: async ({ guest }) => { await mkdir(path.join(guest, 'workspace'), { recursive: true }); return { exitCode: 0 }; },
    python3: async ({ guest, write }) => {
      await writeFile(path.join(guest, 'workspace/src/app.py'), 'print("from the box")\n');
      await symlink('/etc/passwd', path.join(guest, 'workspace/escape'));
      write('tests passed\n'); return { exitCode: 0 };
    },
    yes: async ({ write, killed }) => { for (let i = 0; i < 1000 && !killed(); i++) { write('y'.repeat(1000)); await new Promise(r => setImmediate(r)); } return { exitCode: 137 }; },
  });
  await assert.rejects(runInBoxlite({ runtime, root, command: 'python3', image: 'python:latest' }), /pinned by sha256/);
  await assert.rejects(runInBoxlite({ runtime, root, cwd: path.join(root, '.git'), command: 'python3', image }), /ordinary folder inside the project/);
  assert.equal(runtime.calls.length, 0, 'invalid requests never reach the runtime');
  const result = await runInBoxlite({ runtime, root, cwd: path.join(root, 'src'), command: 'python3', args: ['-m', 'unittest'], image });
  t.after(() => result.discard());
  assert.deepEqual([result.exitCode, result.output, result.truncated], [0, 'tests passed\n', false]);
  assert.deepEqual(result.changes.map(c => `${c.kind}:${c.path}`), ['modified:src/app.py']);
  assert.deepEqual(result.rejected.map(r => `${r.path}:${r.reason}`), ['escape:link']);
  const create = runtime.calls.find(c => c.create).create;
  assert.deepEqual(create.network, { outbound: { mode: 'disabled' }, inbound: { mode: 'disabled' } });
  assert.equal(runtime.calls.find(c => c.exec?.[0] === 'python3').cwd, '/workspace/src');
  assert.ok(runtime.calls.at(-1).stop, 'the box is stopped last');
  assert.equal(await readFile(path.join(root, 'src/app.py'), 'utf8'), 'print("v1")\n', 'nothing reaches the project before import');
  const flood = await runInBoxlite({ runtime, root, command: 'yes', image, limits: { ...(await import('../src/sandbox-boxlite.js')).BOXLITE_LIMITS, outputBytes: 5000 } });
  t.after(() => flood.discard());
  assert.equal(flood.truncated, true);
  assert.ok(Buffer.byteLength(flood.output) <= 5000);
  assert.ok(runtime.calls.some(c => c.kill === 'yes'), 'a command over the output cap is killed');
});

test('cancelling a run kills the command and still stops the box', async t => {
  const root = await project(t);
  const runtime = fakeRuntime(t, {
    mkdir: async ({ guest }) => { await mkdir(path.join(guest, 'workspace'), { recursive: true }); return { exitCode: 0 }; },
    sleep: async ({ killed }) => { while (!killed()) await new Promise(r => setTimeout(r, 5)); return { exitCode: 137 }; },
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  const result = await runInBoxlite({ runtime, root, command: 'sleep', args: ['300'], image, signal: controller.signal });
  t.after(() => result.discard());
  assert.deepEqual([result.cancelled, result.exitCode], [true, 137]);
  assert.ok(runtime.calls.some(c => c.kill === 'sleep'));
  assert.ok(runtime.calls.at(-1).stop);
});
