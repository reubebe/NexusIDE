import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { realpath, readdir, stat } from 'node:fs/promises';
import { loadConfig, saveConfig } from './config.js';
import { readState, writeState } from './state.js';
import { resolveProjectPath } from './file-policy.js';
import { runProcess } from './process.js';
import { acquireWorkspace } from './locks.js';
import { codeMapStatus, executableDigest, queryCodeMap, closeCodeMapSession } from './code-map.js';

// One-click Code map setup for a project that already has a codebase-memory-mcp
// executable on disk. NexusIDE never downloads or installs it. The user checks
// the exact file (path, size, SHA-256) and the folder to index, then approves;
// the approval is bound to that digest and written as the project's codegraph
// connection. Indexing is a separate, explicit and cancellable action.
const TOOLS = ['search_graph', 'trace_path', 'check_index_coverage', 'get_file_outline', 'get_architecture', 'list_projects'];
const NAMES = ['codebase-memory-mcp', 'codebase-memory-mcp.exe'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'vendor', 'target', 'out', 'coverage']);
const COMMON = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), 'bin')];
/**
 * codebase-memory-mcp admits one cache folder per account at a time, shared by
 * every client of the tool. NexusIDE uses that same folder (the tool's default,
 * or CBM_CACHE_DIR when set) so projects and other clients never compete for it.
 * Each project only ever sees indexes rooted inside itself.
 */
export function sharedCacheDir(env = process.env) {
  return env.CBM_CACHE_DIR && path.isAbsolute(env.CBM_CACHE_DIR) ? env.CBM_CACHE_DIR : path.join(os.homedir(), '.cache', 'codebase-memory-mcp');
}
const inside = (root, file) => { const rel = path.relative(root, file); return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
const plain = value => typeof value === 'string' && !/[\x00-\x1f]/.test(value);

/** Validate and fingerprint an executable without running it. */
export async function inspectExecutable(value) {
  if (!plain(value) || !path.isAbsolute(value) || value.length > 1024) throw new Error('Enter the absolute path of the codebase-memory-mcp executable.');
  if (!NAMES.includes(path.basename(value))) throw new Error('The executable must be named codebase-memory-mcp.');
  let file;
  try { file = await realpath(value); } catch { throw new Error('No file exists at that path.'); }
  if (!NAMES.includes(path.basename(file))) throw new Error('That path links to a file that is not named codebase-memory-mcp.');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('That path is not a file.');
  if (process.platform !== 'win32' && !(info.mode & 0o111)) throw new Error('That file is not executable.');
  return { path: file, ...(await executableDigest(file)) };
}

async function remembered(home) {
  const saved = await readState(home, 'connections', 'codegraph-executables.json', { version: 1, executables: [] }).catch(() => ({ executables: [] }));
  return Array.isArray(saved.executables) ? saved.executables.filter(e => plain(e?.path) && path.isAbsolute(e.path)).slice(0, 5) : [];
}

/** What the setup form needs: candidate executables (not run) and folders to index. */
export async function codeMapSetupOptions(root, { env = process.env, home = os.homedir() } = {}) {
  const canonical = await realpath(root);
  const status = await codeMapStatus(canonical);
  const candidates = [];
  const add = async (file, source) => {
    if (candidates.some(c => c.path === file)) return;
    try { const info = await stat(file); if (info.isFile()) candidates.push({ path: file, source, size: info.size }); } catch { /* not present */ }
  };
  if (status.available) await add(status.command, 'configured for this project');
  for (const item of await remembered(home)) await add(item.path, `approved in NexusIDE on ${String(item.approvedAt || '').slice(0, 10)}`);
  const dirs = [...new Set([...(env.PATH || '').split(path.delimiter), ...COMMON])].filter(d => path.isAbsolute(d)).slice(0, 60);
  const onPath = new Set((env.PATH || '').split(path.delimiter));
  for (const dir of dirs) await add(path.join(dir, 'codebase-memory-mcp'), onPath.has(dir) ? 'on PATH' : `found in ${dir}`);
  const folders = ['.'];
  for (const entry of (await readdir(canonical, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)).map(e => e.name).sort().slice(0, 40)) {
    try { await resolveProjectPath(canonical, entry); folders.push(entry); } catch { /* protected folders are not offered */ }
  }
  return { status, candidates, folders, suggestedScope: ['src', 'lib', 'app', 'source'].find(name => folders.includes(name)) || '.', cache: sharedCacheDir(env).replace(os.homedir(), '~'),
    note: 'NexusIDE does not download codebase-memory-mcp. Use a copy you have reviewed; its project page is https://github.com/DeusData/codebase-memory-mcp (MIT).' };
}

async function scopeFolder(canonical, value) {
  const scope = value === undefined ? '.' : value;
  if (!plain(scope) || scope.length > 300) throw new Error('Choose a folder inside this project.');
  const absolute = path.resolve(canonical, scope);
  if (!inside(canonical, absolute)) throw new Error('The folder must be inside this project.');
  let real;
  try { real = await realpath(absolute); } catch { throw new Error('That folder does not exist.'); }
  if (!inside(canonical, real) || !(await stat(real)).isDirectory()) throw new Error('Choose a folder inside this project.');
  await resolveProjectPath(canonical, path.relative(canonical, real) || '.');
  return real;
}

/**
 * Write the codegraph connection for this project after the user approved the
 * exact executable digest and folder. Other configuration is preserved.
 */
export async function configureCodeMap(root, input, { home = os.homedir(), writeConfiguration = fn => fn() } = {}) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['executable', 'sha256', 'scope', 'approved'].includes(k))) throw new Error('Unsupported setup option.');
  if (process.platform === 'win32') throw new Error('Code map setup currently supports macOS and Linux.');
  if (input.approved !== true) throw new Error('Approve running this executable for this project first.');
  const checked = await inspectExecutable(input.executable);
  if (checked.sha256 !== input.sha256) throw Object.assign(new Error('The executable changed after you checked it. Check it again before approving.'), { status: 409 });
  const canonical = await realpath(root), scope = await scopeFolder(canonical, input.scope);
  const profile = { transport: 'stdio', command: '/usr/bin/env', tools: TOOLS,
    args: [`CBM_CACHE_DIR=${sharedCacheDir()}`, `CBM_ALLOWED_ROOT=${scope}`, checked.path, '--ui=false', '--tool-profile=analysis'] };
  await writeConfiguration(async () => {
    const config = await loadConfig(canonical);
    await saveConfig(canonical, { ...config, mcp: { ...config.mcp, codegraph: profile } });
  });
  const approvedAt = new Date().toISOString();
  await closeCodeMapSession(canonical);
  await writeState(canonical, 'integrations', 'codegraph-setup.json', { version: 1, executable: checked.path, sha256: checked.sha256, size: checked.size, scope: path.relative(canonical, scope) || '.', approvedAt });
  // Remember the reviewed executable for the setup form in other projects. Each
  // project still needs its own approval.
  const previous = (await remembered(home)).filter(e => e.path !== checked.path);
  await writeState(home, 'connections', 'codegraph-executables.json', { version: 1, executables: [{ path: checked.path, sha256: checked.sha256, approvedAt }, ...previous].slice(0, 5) });
  return codeMapStatus(canonical);
}

/** Unique across projects in the shared folder: readable name plus a path fingerprint. */
export function indexName(root, scope) {
  const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const readable = (slug(path.basename(root)) + (scope && scope !== '.' ? '-' + slug(scope) : '')).slice(0, 70) || 'project';
  return `${readable}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`;
}

async function approvedLauncher(root, input, keys) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !keys.includes(k)) || input.approved !== true || !/^[a-f0-9]{64}$/.test(input.digest || '')) {
    throw new Error('Review and approve the configured code map connection first.');
  }
  const canonical = await realpath(root);
  const status = await codeMapStatus(canonical);
  if (!status.available) throw new Error(status.reason);
  if (status.digest !== input.digest) throw Object.assign(new Error('Graph configuration changed. Refresh and approve it again.'), { status: 409 });
  const settings = (await loadConfig(canonical)).mcp.codegraph.args.filter(arg => arg.startsWith('CBM_'));
  return { canonical, status, settings, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.homedir(), LANG: 'en_US.UTF-8' } };
}

/**
 * Remove this project's index from the shared folder. Only indexes the query
 * path already filtered to this project are named; nothing else can be deleted.
 */
export async function removeCodeIndex(root, input, { signal, run = runProcess, list = queryCodeMap } = {}) {
  const { canonical, status, settings, env } = await approvedLauncher(root, input, ['digest', 'approved', 'remove']);
  if (input.remove !== true) throw new Error('Confirm removing this project\'s index.');
  const names = (await list(canonical, { operation: 'projects', digest: input.digest, approved: true }, { signal, reuse: true })).projects.map(p => p.name).slice(0, 10);
  await closeCodeMapSession(canonical);
  const release = await acquireWorkspace(canonical, canonical, randomUUID());
  const removed = [];
  try {
    for (const name of names) {
      const result = await run('/usr/bin/env', [...settings, status.command, 'cli', '--quiet', 'delete_project', '--project', name], { cwd: canonical, signal, timeoutMs: 120_000, maxBytes: 100_000, env });
      if (result.stopped || result.code !== 0) throw new Error(`Could not remove index ${name}${result.stopped ? ` (${result.stopped})` : ` (exit code ${result.code})`}. ${String(result.output || '').trim().slice(-400)}`);
      removed.push(name);
    }
  } finally { await release(); }
  await writeState(canonical, 'integrations', 'codegraph-index.json', { version: 1, removed, removedAt: new Date().toISOString() });
  return { removed };
}

/** Build or refresh the index for the configured folder. Explicit, bounded and cancellable. */
export async function buildCodeIndex(root, input, { signal, run = runProcess, list = queryCodeMap, timeoutMs = 15 * 60_000 } = {}) {
  const { canonical, status, settings, env } = await approvedLauncher(root, input, ['digest', 'approved']);
  // Reuse the name of an existing index for the same folder, so a rebuild
  // refreshes it instead of adding a second copy.
  let name;
  try { name = (await list(canonical, { operation: 'projects', digest: input.digest, approved: true }, { signal, reuse: true })).projects.find(p => p.scope === status.scope)?.name; }
  catch { /* no index yet, or the listing failed: a new name is derived */ }
  name ||= indexName(canonical, status.scope);
  const allowed = path.resolve(canonical, status.scope);
  // The indexer and a live query session would share the cache; close it first.
  await closeCodeMapSession(canonical);
  const release = await acquireWorkspace(canonical, canonical, randomUUID());
  const started = Date.now();
  try {
    const result = await run('/usr/bin/env', [...settings, status.command, 'cli', '--quiet', 'index_repository', '--repo-path', allowed, '--name', name, '--mode', 'fast', '--persistence', 'false'],
      { cwd: canonical, signal, timeoutMs, maxBytes: 1_000_000, env });
    const tail = String(result.output || '').trim().slice(-1200);
    if (result.stopped === 'cancelled') throw new Error('Indexing was cancelled. The previous index, if any, is unchanged or partial; build again before relying on it.');
    if (result.stopped) throw new Error(`Indexing stopped (${result.stopped}).${tail ? ` ${tail}` : ''}`);
    if (result.code !== 0) throw new Error(`Indexing failed with exit code ${result.code}.${tail ? ` ${tail}` : ''}`);
    const receipt = { version: 1, name, scope: status.scope, builtAt: new Date().toISOString(), durationMs: Date.now() - started, executableSha256: status.executableSha256, mode: 'fast' };
    await writeState(canonical, 'integrations', 'codegraph-index.json', receipt);
    return { ...receipt, output: tail };
  } finally { await release(); }
}
