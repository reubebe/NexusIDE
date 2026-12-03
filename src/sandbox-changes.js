import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOXLITE_LIMITS, boxliteHome, boxliteSdkDir, importChanges, sha256File } from './sandbox-boxlite.js';
import { listState, readState, stateDir, statePath, writeState } from './state.js';
import { resolveProjectPath } from './file-policy.js';
import { textDiff } from './text-diff.js';

// Agent commands in BoxLite mode run in a worker process; their file changes
// are kept as a change set under .nexus until the person applies or discards
// them in Review.
const workerPath = fileURLToPath(new URL('./boxlite-worker.js', import.meta.url));
const changeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Runs the worker; cancelling asks it to stop cleanly, then forces it. */
export async function spawnBoxliteWorker(request, { signal, graceMs = 15000, timeoutMs = (BOXLITE_LIMITS.timeoutSecs + 240) * 1000 } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'nexus-boxlite-worker-'));
  const requestPath = path.join(directory, 'request.json'), resultPath = path.join(directory, 'result.json');
  try {
    await writeFile(requestPath, JSON.stringify(request), { mode: 0o600 });
    // The worker needs no provider keys or other secrets.
    const env = Object.fromEntries(['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'NEXUS_BOXLITE_SDK', 'NEXUS_BOXLITE_HOME'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const child = spawn(process.execPath, [workerPath, requestPath, resultPath], { stdio: ['ignore', 'ignore', 'pipe'], env });
    let stderr = '', forced;
    child.stderr.on('data', data => { if (stderr.length < 20000) stderr += data; });
    const stop = () => { if (child.exitCode === null) child.kill('SIGTERM'); forced ||= setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, graceMs); };
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    const timer = setTimeout(stop, timeoutMs);
    await new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
    clearTimeout(timer); clearTimeout(forced); signal?.removeEventListener('abort', stop);
    try { return JSON.parse(await readFile(resultPath, 'utf8')); }
    catch {
      const detail = stderr.split('\n').filter(line => line.trim() && !/ExperimentalWarning|trace-warnings/.test(line)).slice(-3).join(' ');
      throw new Error(`BoxLite stopped without a result${signal?.aborted ? ' after the command was cancelled' : ''}${detail ? `: ${detail}` : '.'}`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Runs one command in BoxLite and stores any file changes for review. */
export async function runBoxliteCommand({ root, stateRoot = root, cwd = root, command, args = [], image, signal, agent, runWorker = spawnBoxliteWorker }) {
  const id = randomUUID();
  const staging = await stateDir(stateRoot, 'sandbox-staging', id);
  let result;
  try { result = await runWorker({ sdkDir: boxliteSdkDir(), home: boxliteHome(), root, cwd, command, args, image, exportTo: path.join(staging, 'files') }, { signal }); }
  catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
  if (!result?.ok) { await rm(staging, { recursive: true, force: true }); throw new Error(result?.cancelled ? 'The command was cancelled.' : `BoxLite could not run the command: ${result?.error || 'unknown error'}`); }
  const pending = result.changes.length > 0;
  const realRoot = await realpath(root);
  const record = { version: 1, id, created: new Date().toISOString(), status: pending ? 'pending' : 'no-changes', backend: 'boxlite', agent: agent ?? null, root: realRoot, cwd: path.relative(realRoot, await realpath(cwd)) || '.', command, args, image,
    exitCode: result.exitCode, cancelled: result.cancelled === true, truncated: result.truncated === true, output: String(result.output ?? '').slice(0, 8000), changes: result.changes, rejected: result.rejected, receipt: result.receipt };
  if (!pending) await rm(staging, { recursive: true, force: true });
  await writeState(stateRoot, 'sandbox-changes', `${id}.json`, record, { exclusive: true });
  return { ...record, fullOutput: String(result.output ?? '') };
}

/** What the agent is told: where it ran, and that changes wait for the person. */
export function boxliteToolResult(record) {
  return {
    ran: 'in a BoxLite virtual machine with no network, on a copy of the project',
    code: record.exitCode, output: record.fullOutput ?? record.output, truncated: record.truncated, cancelled: record.cancelled,
    changes: record.changes.slice(0, 50).map(change => `${change.kind} ${change.path}`), ...(record.changes.length > 50 ? { moreChanges: record.changes.length - 50 } : {}),
    rejected: record.rejected.slice(0, 20).map(entry => `${entry.path}: ${entry.reason}`),
    ...(record.status === 'pending'
      ? { changeSet: record.id, note: 'These file changes are not in the project yet. The person reviews them in Review and may apply some, all or none. Do not assume they were applied: files you read now still show the project as it was.' }
      : { note: 'The command changed no project files.' }),
  };
}

export async function readSandboxChange(stateRoot, id) {
  if (typeof id !== 'string' || !changeId.test(id)) throw new Error('Unknown change set.');
  return readState(stateRoot, 'sandbox-changes', `${id}.json`);
}
export async function listSandboxChanges(stateRoot, { status = 'pending', limit = 100 } = {}) {
  const records = [];
  for (const name of (await listState(stateRoot, 'sandbox-changes')).slice(-500)) {
    const record = await readState(stateRoot, 'sandbox-changes', name).catch(() => null);
    if (record && (!status || record.status === status)) records.push(record);
  }
  return records.sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, limit);
}

async function readText(file) {
  let data;
  try { data = await readFile(file); } catch (error) { if (error.code === 'ENOENT') return { text: null, sha256: null }; throw error; }
  if (data.length > 1_000_000) return { tooLarge: true };
  const text = data.toString('utf8');
  if (data.includes(0) || !Buffer.from(text, 'utf8').equals(data)) return { binary: true };
  return { text };
}

/** The change set with a diff per file, and which files changed at home since the run. */
export async function sandboxChangeDetail(stateRoot, id) {
  const record = await readSandboxChange(stateRoot, id);
  if (record.status !== 'pending') return { ...record, files: [] };
  const staged = path.join(await statePath(stateRoot, 'sandbox-staging', id), 'files');
  const files = [];
  for (const change of record.changes) {
    let current, stale = false, note = null;
    try {
      const target = await resolveProjectPath(record.root, change.path);
      current = await readText(target);
      const sha = await sha256File(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      stale = change.kind === 'added' ? sha !== null : sha !== change.baseSha256;
    } catch (error) { current = {}; note = error.message; }
    const next = change.kind === 'deleted' ? { text: null } : await readText(path.join(staged, ...change.path.split('/')));
    const binary = Boolean(current.binary || next.binary), tooLarge = Boolean(current.tooLarge || next.tooLarge);
    const diff = binary || tooLarge || note ? null : textDiff(current.text, next.text);
    files.push({ ...change, stale, binary, tooLarge: tooLarge || (diff === null && !binary && !note), diff, note });
  }
  return { ...record, files };
}

/** Applies the chosen files (each rechecked), then deletes the staged copy. */
export async function applySandboxChanges(stateRoot, id, { paths } = {}) {
  if (!Array.isArray(paths) || !paths.length || paths.some(entry => typeof entry !== 'string')) throw new Error('Choose the changes to apply.');
  const record = await readSandboxChange(stateRoot, id);
  if (record.status !== 'pending') throw new Error('These changes were already applied or discarded.');
  const known = new Set(record.changes.map(change => change.path));
  if (paths.some(entry => !known.has(entry))) throw new Error('A chosen change is not in this set.');
  const staging = await statePath(stateRoot, 'sandbox-staging', id);
  const result = await importChanges(record.root, path.join(staging, 'files'), record.changes, paths);
  const decided = { ...record, status: 'applied', decided: new Date().toISOString(), applied: result.applied, stale: result.stale, refused: result.refused, skipped: [...known].filter(entry => !paths.includes(entry)) };
  await writeState(stateRoot, 'sandbox-changes', `${id}.json`, decided);
  await rm(staging, { recursive: true, force: true });
  return decided;
}

export async function discardSandboxChanges(stateRoot, id) {
  const record = await readSandboxChange(stateRoot, id);
  if (record.status !== 'pending') throw new Error('These changes were already applied or discarded.');
  const decided = { ...record, status: 'discarded', decided: new Date().toISOString() };
  await writeState(stateRoot, 'sandbox-changes', `${id}.json`, decided);
  await rm(await statePath(stateRoot, 'sandbox-staging', id), { recursive: true, force: true });
  return decided;
}

/** The project's command sandbox and what this computer can offer. Verifies BoxLite without loading it. */
export async function sandboxStatus(root, { probe, docker } = {}) {
  const { loadConfig } = await import('./config.js');
  const { boxliteProbe } = await import('./sandbox-boxlite.js');
  const { runProcess } = await import('./process.js');
  const config = await loadConfig(root);
  const boxlite = probe || await boxliteProbe({ load: false });
  const dockerInstalled = docker ?? await runProcess('docker', ['--version'], { timeoutMs: 5000 }).then(result => result.code === 0, () => false);
  return { setting: config.sandbox || { mode: 'host' }, boxlite: { available: boxlite.available, reasons: boxlite.reasons, version: boxlite.version }, docker: { installed: dockerInstalled }, pending: (await listSandboxChanges(root)).length };
}

/** Saves the project's command sandbox. BoxLite must be installed and reviewed first. */
export async function saveSandboxSetting(root, input, { probe } = {}) {
  const { loadConfig, saveConfig, validateSandbox } = await import('./config.js');
  const { boxliteProbe } = await import('./sandbox-boxlite.js');
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['mode', 'image'].includes(key))) throw new Error('Choose where commands run.');
  const setting = input.mode === 'host' ? null : validateSandbox({ mode: input.mode, image: input.image });
  if (setting?.mode === 'boxlite') {
    const check = probe || await boxliteProbe({ load: false });
    if (!check.available) throw new Error(check.reasons.join(' '));
  }
  const config = await loadConfig(root);
  if (setting) config.sandbox = setting; else delete config.sandbox;
  await saveConfig(root, config);
  return setting || { mode: 'host' };
}
