import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspectExecutable, codeMapSetupOptions, configureCodeMap, buildCodeIndex, removeCodeIndex, indexName, sharedCacheDir } from '../src/code-map-setup.js';
import { codeMapStatus } from '../src/code-map.js';
import { saveConfig, loadConfig, defaultConfig } from '../src/config.js';

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nexus-cm-setup-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'My Project'), tools = path.join(base, 'tools'), home = path.join(base, 'home');
  for (const dir of [root, path.join(root, 'src'), path.join(root, 'docs'), path.join(root, 'node_modules'), path.join(root, '.hidden'), tools, home]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(root, 'src', 'a.js'), 'export function alpha() { return 1; }\n');
  // Stand-in executable: records its arguments and CBM_* environment, then exits.
  const exe = path.join(tools, 'codebase-memory-mcp');
  await writeFile(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > "${base}/args.txt"\nenv | grep '^CBM_' | sort > "${base}/env.txt"\nif [ "$FAIL" = 1 ]; then echo boom >&2; exit 3; fi\nexit 0\n`, { mode: 0o755 });
  await saveConfig(root, { ...structuredClone(defaultConfig), providers: { kept: { kind: 'demo', model: 'offline-demo' } }, routes: { default: 'kept' } });
  return { base, root, tools, home, exe };
}

test('executables are checked and fingerprinted without being run', async t => {
  const f = await fixture(t);
  await assert.rejects(inspectExecutable('codebase-memory-mcp'), /absolute path/);
  await assert.rejects(inspectExecutable(path.join(f.tools, 'other-tool')), /must be named codebase-memory-mcp/);
  await assert.rejects(inspectExecutable(path.join(f.base, 'missing', 'codebase-memory-mcp')), /No file exists/);
  const plain = path.join(f.base, 'plain', 'codebase-memory-mcp');
  await mkdir(path.dirname(plain)); await writeFile(plain, 'not executable', { mode: 0o644 });
  await assert.rejects(inspectExecutable(plain), /not executable/);
  const disguised = path.join(f.base, 'link', 'codebase-memory-mcp');
  await mkdir(path.dirname(disguised)); await writeFile(path.join(f.base, 'link', 'evil'), '#!/bin/sh\n', { mode: 0o755 }); await symlink(path.join(f.base, 'link', 'evil'), disguised);
  await assert.rejects(inspectExecutable(disguised), /links to a file that is not named/);
  const checked = await inspectExecutable(f.exe);
  assert.match(checked.sha256, /^[a-f0-9]{64}$/);
  assert.equal(checked.path, f.exe);
  await assert.rejects(readFile(path.join(f.base, 'args.txt')), { code: 'ENOENT' }, 'checking must not execute the file');
});

test('setup options list candidates and indexable folders, and suggest the source folder', async t => {
  const f = await fixture(t);
  const options = await codeMapSetupOptions(f.root, { env: { PATH: f.tools }, home: f.home });
  assert.equal(options.status.available, false);
  assert.deepEqual(options.candidates.map(c => [c.path, c.source]), [[f.exe, 'on PATH']]);
  assert.deepEqual(options.folders, ['.', 'docs', 'src']);
  assert.equal(options.suggestedScope, 'src');
  assert.match(options.note, /does not download/);
});

test('setup writes the codegraph connection only after approval of the exact digest, preserving other settings', async t => {
  const f = await fixture(t);
  const { sha256 } = await inspectExecutable(f.exe);
  await assert.rejects(configureCodeMap(f.root, { executable: f.exe, sha256, scope: 'src', approved: false }, { home: f.home }), /Approve/);
  await assert.rejects(configureCodeMap(f.root, { executable: f.exe, sha256: '0'.repeat(64), scope: 'src', approved: true }, { home: f.home }), error => error.status === 409);
  await assert.rejects(configureCodeMap(f.root, { executable: f.exe, sha256, scope: '../', approved: true }, { home: f.home }), /inside this project/);
  await assert.rejects(configureCodeMap(f.root, { executable: f.exe, sha256, scope: 'src', approved: true, extra: 1 }, { home: f.home }), /Unsupported/);
  assert.equal((await loadConfig(f.root)).mcp.codegraph, undefined);
  const status = await configureCodeMap(f.root, { executable: f.exe, sha256, scope: 'src', approved: true }, { home: f.home });
  assert.equal(status.available, true);
  assert.equal(status.scope, 'src');
  assert.equal(status.executableSha256, sha256);
  assert.equal(status.cacheLocation, 'shared');
  const config = await loadConfig(f.root);
  assert.equal(config.mcp.codegraph.args[0], `CBM_CACHE_DIR=${sharedCacheDir()}`);
  assert.equal(config.routes.default, 'kept');
  assert.deepEqual(config.mcp.codegraph.args.slice(2), [f.exe, '--ui=false', '--tool-profile=analysis']);
  assert.ok(config.mcp.codegraph.args[1].endsWith(path.join('My Project', 'src')));
  assert.ok(!config.mcp.codegraph.tools.includes('index_repository'));
  // The approved executable is offered again in other projects (each needs its own approval).
  const other = path.join(f.base, 'Other'); await mkdir(other);
  const offered = await codeMapSetupOptions(other, { env: { PATH: '' }, home: f.home });
  assert.equal(offered.candidates[0].path, f.exe);
  assert.match(offered.candidates[0].source, /approved in NexusIDE/);
});

test('building the index runs the exact indexing command, reuses names, and reports failure and cancellation', async t => {
  const f = await fixture(t);
  const { sha256 } = await inspectExecutable(f.exe);
  const status = await configureCodeMap(f.root, { executable: f.exe, sha256, scope: 'src', approved: true }, { home: f.home });
  const list = async () => { throw new Error('no index yet'); };
  await assert.rejects(buildCodeIndex(f.root, { digest: status.digest, approved: false }, { list }), /approve/);
  await assert.rejects(buildCodeIndex(f.root, { digest: '1'.repeat(64), approved: true }, { list }), error => error.status === 409);
  const built = await buildCodeIndex(f.root, { digest: status.digest, approved: true }, { list });
  assert.equal(built.name, indexName(f.root, 'src'));
  assert.match(built.name, /^my-project-src-[a-f0-9]{8}$/);
  assert.notEqual(indexName('/a/My Project', 'src'), indexName('/b/My Project', 'src'), 'same folder names in different places get different index names');
  const args = (await readFile(path.join(f.base, 'args.txt'), 'utf8')).trim().split('\n');
  assert.deepEqual(args, ['cli', '--quiet', 'index_repository', '--repo-path', path.join(f.root, 'src'), '--name', built.name, '--mode', 'fast', '--persistence', 'false']);
  assert.equal(await readFile(path.join(f.base, 'env.txt'), 'utf8'), `CBM_ALLOWED_ROOT=${path.join(f.root, 'src')}\nCBM_CACHE_DIR=${sharedCacheDir()}\n`);
  const receipt = JSON.parse(await readFile(path.join(f.root, '.nexus', 'integrations', 'codegraph-index.json'), 'utf8'));
  assert.equal(receipt.executableSha256, sha256);
  // An existing index for the same folder keeps its name.
  await buildCodeIndex(f.root, { digest: status.digest, approved: true }, { list: async () => ({ projects: [{ name: 'nexuside-source', scope: 'src' }] }) });
  assert.match(await readFile(path.join(f.base, 'args.txt'), 'utf8'), /nexuside-source/);
  // Failure is reported with the tool's own message.
  const failing = async (command, argv, options) => (await import('../src/process.js')).runProcess(command, argv, { ...options, env: { ...options.env, FAIL: '1' } });
  await assert.rejects(buildCodeIndex(f.root, { digest: status.digest, approved: true }, { list, run: failing }), /exit code 3\. boom/);
  // Cancellation stops the process promptly.
  const controller = new AbortController();
  const slow = async (command, argv, options) => (await import('../src/process.js')).runProcess('/bin/sh', ['-c', 'sleep 30'], options);
  const started = Date.now();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(buildCodeIndex(f.root, { digest: status.digest, approved: true }, { list, run: slow, signal: controller.signal }), /cancelled/);
  assert.ok(Date.now() - started < 5000);
  assert.equal((await codeMapStatus(f.root)).available, true);
});

test("removing the index deletes only this project's indexes from the shared folder", async t => {
  const f = await fixture(t);
  const { sha256 } = await inspectExecutable(f.exe);
  const status = await configureCodeMap(f.root, { executable: f.exe, sha256, scope: 'src', approved: true }, { home: f.home });
  const ran = [];
  const run = async (command, argv) => { ran.push(argv.slice(argv.indexOf('cli'))); return { code: 0, output: '{"status":"deleted"}' }; };
  // The query path has already filtered the listing to indexes inside this project.
  const list = async () => ({ projects: [{ name: 'my-project-src-1a2b3c4d', scope: 'src' }] });
  await assert.rejects(removeCodeIndex(f.root, { digest: status.digest, approved: true }, { run, list }), /Confirm/);
  await assert.rejects(removeCodeIndex(f.root, { digest: status.digest, approved: false, remove: true }, { run, list }), /approve/);
  assert.equal(ran.length, 0);
  assert.deepEqual(await removeCodeIndex(f.root, { digest: status.digest, approved: true, remove: true }, { run, list }), { removed: ['my-project-src-1a2b3c4d'] });
  assert.deepEqual(ran, [['cli', '--quiet', 'delete_project', '--project', 'my-project-src-1a2b3c4d']]);
  const failing = async () => ({ code: 2, output: 'locked' });
  await assert.rejects(removeCodeIndex(f.root, { digest: status.digest, approved: true, remove: true }, { run: failing, list }), /Could not remove index my-project-src-1a2b3c4d \(exit code 2\)\. locked/);
});
