import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dockerArguments, protectedMounts, runSandbox } from '../src/sandbox.js';

const image = 'fixture@sha256:' + 'b'.repeat(64);

async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-sandbox-protect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    '.git/hooks/README': 'hooks', '.nexus/config/project.json': '{}', '.env': 'SECRET=1', '.ENV.local': 'SECRET=2', 'id_rsa': 'key',
    'packages/api/.env.production': 'SECRET=3', 'vendor/lib/.git/config': '[core]', 'node_modules/pkg/.env': 'ignored',
    'src/app.js': 'export {}', 'real.txt': 'not a secret by name',
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  await mkdir(path.join(root, 'config'), { recursive: true });
  await symlink('../real.txt', path.join(root, 'config', '.env'));
  return root;
}

test('Docker mode finds every protected path the file tools refuse, without following links or node_modules', async t => {
  const root = await project(t);
  const found = (await protectedMounts(root)).sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(found, [
    { path: '.env', directory: false, access: 'hidden' },
    { path: '.ENV.local', directory: false, access: 'hidden' },
    { path: '.git', directory: true, access: 'read-only' },
    { path: '.nexus', directory: true, access: 'hidden' },
    { path: 'id_rsa', directory: false, access: 'hidden' },
    { path: path.join('packages', 'api', '.env.production'), directory: false, access: 'hidden' },
    { path: path.join('vendor', 'lib', '.git'), directory: true, access: 'read-only' },
  ]);
});

test('Docker mode fails closed when it cannot check or hide everything', async t => {
  const root = await project(t);
  await assert.rejects(protectedMounts(root, { maxEntries: 5 }), /stopped after 5 entries/);
  await assert.rejects(protectedMounts(root, { maxMounts: 3 }), /hides at most 3/);
});

test('protected paths become read-only or hidden mounts, and unsafe names are refused', () => {
  const root = '/Users/me/project', placeholder = '/Users/me/project/.nexus/sandbox/hidden-file';
  const args = dockerArguments(root, root, 'npm', ['test'], image, 'fixture', [
    { path: '.git', directory: true, access: 'read-only' },
    { path: '.nexus', directory: true, access: 'hidden' },
    { path: path.join('app', '.env'), directory: false, access: 'hidden' },
  ], placeholder);
  const mounts = args.flatMap((arg, i) => arg === '--mount' ? [args[i + 1]] : []);
  assert.deepEqual(mounts, [
    `type=bind,src=${root},dst=/workspace`,
    `type=bind,src=${root}/.git,dst=/workspace/.git,readonly`,
    'type=tmpfs,dst=/workspace/.nexus,tmpfs-size=4096,tmpfs-mode=0555',
    `type=bind,src=${placeholder},dst=/workspace/app/.env,readonly`,
  ]);
  for (const flag of ['--network=none', '--read-only', '--cap-drop=ALL', '--pull=never']) assert.ok(args.includes(flag));
  assert.throws(() => dockerArguments(root, root, 'npm', [], image, 'fixture'), /list of protected paths/);
  assert.throws(() => dockerArguments(root, root, 'npm', [], image, 'fixture', [{ path: 'a,b/.env', directory: false, access: 'hidden' }], placeholder), /comma, quote or line break/);
  assert.throws(() => dockerArguments(root, root, 'npm', [], image, 'fixture', [{ path: '.env', directory: false, access: 'hidden' }]), /placeholder/);
  assert.throws(() => dockerArguments(root, root, 'npm', [], image, 'fixture', [{ path: '../.env', directory: false, access: 'hidden' }], placeholder), /Invalid protected path/);
  assert.throws(() => dockerArguments(root, root, 'npm', [], image, 'fixture', [{ path: '.env', directory: false, access: 'writable' }], placeholder), /Invalid protected path access/);
});

test('runSandbox passes the masks to Docker and hides files with an empty read-only placeholder', async t => {
  const root = await project(t);
  const bin = await mkdtemp(path.join(os.tmpdir(), 'nexus-fake-docker-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const log = path.join(bin, 'calls.log');
  await writeFile(path.join(bin, 'docker'), `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg" >> "${log}"; done\nprintf -- '--end--\\n' >> "${log}"\n`);
  await chmod(path.join(bin, 'docker'), 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previous}`;
  t.after(() => { process.env.PATH = previous; });
  const result = await runSandbox(root, path.join(root, 'src'), 'node', ['--version'], image);
  const real = await realpath(root);
  assert.equal(result.code, 0);
  const [run] = (await readFile(log, 'utf8')).split('--end--\n');
  const args = run.trim().split('\n');
  const mounts = args.flatMap((arg, i) => arg === '--mount' ? [args[i + 1]] : []);
  assert.ok(mounts.includes(`type=bind,src=${path.join(real, '.git')},dst=/workspace/.git,readonly`));
  assert.ok(mounts.includes('type=tmpfs,dst=/workspace/.nexus,tmpfs-size=4096,tmpfs-mode=0555'));
  assert.ok(mounts.includes(`type=bind,src=${path.join(real, 'vendor', 'lib', '.git')},dst=/workspace/vendor/lib/.git,readonly`));
  const hiddenFiles = mounts.filter(m => m.includes('hidden-file'));
  assert.equal(hiddenFiles.length, 4, 'four protected files are hidden');
  const placeholder = hiddenFiles[0].match(/src=([^,]+)/)[1];
  assert.equal((await stat(placeholder)).size, 0);
  assert.ok(!mounts.some(m => m.includes('node_modules')), 'node_modules is neither scanned nor hidden');
  assert.ok(!mounts.some(m => m.includes('config/.env')), 'links are never mounted over');
  assert.equal(args[args.indexOf('--workdir') + 1], '/workspace/src');
  // A changed placeholder is replaced with an empty one before the next run.
  await chmod(placeholder, 0o600); await writeFile(placeholder, 'leaked');
  await runSandbox(root, root, 'node', ['--version'], image);
  assert.equal((await stat(placeholder)).size, 0);
});
