import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { protectedName, resolveProjectPath } from './file-policy.js';
import { runProcess } from './process.js';

// Optional micro-VM backend; off by default and never installed by NexusIDE.
// Each command runs in an ephemeral BoxLite Linux VM that receives a filtered
// copy of the project, has no network interface and fixed limits. Its results
// come back as a change set checked file by file; nothing reaches the project
// until the person approves it, and each approved file is rechecked against the
// version the box started from. There is never a fallback to host execution.
export const BOXLITE_PIN = Object.freeze({
  version: '0.15.0',
  addonSha256: '124a60e9063d91b0026a6943979a924ad7d3550ec3bd6562b162eab20d4aa52c',
  integrity: {
    '@boxlite-ai/boxlite': 'sha512-zzkS01sOEh4iEiEj9B98nNQMsIBrLxhHOdXiv4n2qS2cgA5gamyF0/uBilSMGC8PUqsIkxWf/hOoQOz5c4ppmQ==',
    '@boxlite-ai/boxlite-darwin-arm64': 'sha512-EKpTK1K6VU6a1pAYsoHpeLoAIjC9BfiK6iDjCBvjnunkaOLUuVlMwWxE9vsDoJUtszWndEUrWiTYb2fBAGPb0g==',
  },
});
export const BOXLITE_LIMITS = Object.freeze({ snapshotFiles: 20000, snapshotBytes: 256 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, changedBytes: 50 * 1024 * 1024, outputBytes: 100000, timeoutSecs: 600, memoryMib: 1024, cpus: 2, diskSizeGb: 4, activeBoxes: 2 });
const DIGEST_IMAGE = /^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/;
const portable = relative => relative.split(path.sep).join('/');

export async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Where the pinned SDK is installed: NEXUS_BOXLITE_SDK, or this checkout's (or the app's) node_modules. */
export function boxliteSdkDir(env = process.env) {
  return env.NEXUS_BOXLITE_SDK || fileURLToPath(new URL('../node_modules/@boxlite-ai/boxlite', import.meta.url));
}
/** BoxLite's own state (images, boxes). One runtime may use it at a time. */
export function boxliteHome(env = process.env) {
  return env.NEXUS_BOXLITE_HOME || path.join(os.homedir(), '.nexus', 'boxlite');
}

/** Checks the installed build against the pin without loading it. */
export async function verifyBoxlite(sdkDir) {
  if (typeof sdkDir !== 'string' || !path.isAbsolute(sdkDir)) throw new Error('Name the folder of the installed @boxlite-ai/boxlite package.');
  let pkg;
  try { pkg = JSON.parse(await readFile(path.join(sdkDir, 'package.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('BoxLite is not installed. Run npm run boxlite:install, or use the NexusIDE app, which includes it.'); throw error; }
  if (pkg.name !== '@boxlite-ai/boxlite' || pkg.version !== BOXLITE_PIN.version) throw new Error(`NexusIDE was reviewed with BoxLite ${BOXLITE_PIN.version}; this folder has ${pkg.name}@${pkg.version}.`);
  const addon = path.join(path.dirname(sdkDir), 'boxlite-darwin-arm64', 'boxlite.darwin-arm64.node');
  if (await sha256File(addon).catch(() => null) !== BOXLITE_PIN.addonSha256) throw new Error('The BoxLite native module does not match the reviewed build.');
  return { sdkDir, addon, version: pkg.version };
}

/** Loads the reviewed BoxLite build only: the pinned version and native module. */
export async function loadBoxlite(sdkDir) {
  await verifyBoxlite(sdkDir);
  return import(pathToFileURL(path.join(sdkDir, 'dist', 'index.js')).href);
}

/**
 * Opens the runtime. Another process (another window, or the CLI) may hold the
 * state folder; wait for it briefly rather than fail at once.
 */
export async function openBoxliteRuntime(sdk, home, { waitMs = 60000, pauseMs = 1000 } = {}) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const ends = Date.now() + waitMs;
  for (;;) {
    try { return new (sdk.getJsBoxlite())({ homeDir: home }); }
    catch (error) {
      if (!/already using directory/i.test(String(error?.message)) || Date.now() > ends) throw /already using directory/i.test(String(error?.message)) ? new Error('BoxLite is busy in another NexusIDE window or command. Try again when it finishes.') : error;
      await new Promise(resolve => setTimeout(resolve, pauseMs));
    }
  }
}

/** Can BoxLite run here? Reasons are given when it cannot. `load: false` verifies without loading the native module. */
export async function boxliteProbe({ sdkDir = boxliteSdkDir(), load = true, platform = process.platform, arch = process.arch, darwinMajor = Number(os.release().split('.')[0]) } = {}) {
  const reasons = [];
  if (platform !== 'darwin' || arch !== 'arm64') reasons.push('BoxLite needs a Mac with Apple silicon.');
  else {
    if (darwinMajor < 21) reasons.push('BoxLite needs macOS 12 or later.');
    const hv = await runProcess('/usr/sbin/sysctl', ['-n', 'kern.hv_support'], { timeoutMs: 5000 }).catch(() => null);
    if (hv?.output?.trim() !== '1') reasons.push('This Mac reports no hypervisor support.');
  }
  let sdk = null;
  if (!reasons.length) { try { sdk = load ? await loadBoxlite(sdkDir) : (await verifyBoxlite(sdkDir), null); } catch (error) { reasons.push(error.message); } }
  return { available: !reasons.length, reasons, version: BOXLITE_PIN.version, sdk };
}

/** A filtered copy of the project for the box: no protected paths, links or special files. */
export async function snapshotProject(root, { maxFiles = BOXLITE_LIMITS.snapshotFiles, maxBytes = BOXLITE_LIMITS.snapshotBytes } = {}) {
  const staging = await mkdtemp(path.join(os.tmpdir(), 'nexus-boxlite-in-'));
  const manifest = new Map(), skipped = [], queue = [''];
  let bytes = 0;
  try {
    while (queue.length) {
      const relative = queue.shift();
      for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
        const child = relative ? path.join(relative, entry.name) : entry.name;
        // node_modules is copied (builds need it); every other protected name stays home.
        if (protectedName(entry.name) && entry.name.toLowerCase() !== 'node_modules') { skipped.push({ path: portable(child), reason: 'protected' }); continue; }
        if (entry.isSymbolicLink()) { skipped.push({ path: portable(child), reason: 'link' }); continue; }
        if (entry.isDirectory()) { await mkdir(path.join(staging, child)); queue.push(child); continue; }
        if (!entry.isFile()) { skipped.push({ path: portable(child), reason: 'special file' }); continue; }
        if (manifest.size >= maxFiles) throw new Error(`The project has more than ${maxFiles.toLocaleString('en')} files to copy into the sandbox.`);
        const source = path.join(root, child), target = path.join(staging, child);
        await copyFile(source, target, constants.COPYFILE_EXCL);
        const info = await lstat(target);
        bytes += info.size;
        if (bytes > maxBytes) throw new Error(`The project is larger than ${Math.round(maxBytes / 1048576)} MB, the most the sandbox copies in.`);
        // Hash the copy, which is exactly what the box receives.
        manifest.set(portable(child), { size: info.size, sha256: await sha256File(target) });
      }
    }
    return { staging, manifest, bytes, skipped };
  } catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
}

/** Compares what came back from the box with what went in. Links, special files and protected paths are never accepted. */
export async function exportChanges(exportDir, manifest, { fileBytes = BOXLITE_LIMITS.fileBytes, changedBytes = BOXLITE_LIMITS.changedBytes } = {}) {
  const changes = [], rejected = [], seen = new Set(), queue = [''];
  let total = 0;
  while (queue.length) {
    const relative = queue.shift();
    for (const entry of await readdir(path.join(exportDir, relative), { withFileTypes: true })) {
      const child = relative ? path.join(relative, entry.name) : entry.name, key = portable(child), full = path.join(exportDir, child);
      if (/[\u0000-\u001f\u007f]/.test(entry.name)) { rejected.push({ path: key, reason: 'name contains control characters' }); continue; }
      if (protectedName(entry.name) && entry.name.toLowerCase() !== 'node_modules') { rejected.push({ path: key, reason: 'protected path' }); continue; }
      const info = await lstat(full);
      if (info.isSymbolicLink()) { rejected.push({ path: key, reason: 'link' }); continue; }
      if (info.isDirectory()) { queue.push(child); continue; }
      if (!info.isFile()) { rejected.push({ path: key, reason: 'special file' }); continue; }
      seen.add(key);
      const base = manifest.get(key);
      if (info.size > fileBytes) { rejected.push({ path: key, reason: `larger than ${Math.round(fileBytes / 1048576)} MB` }); continue; }
      const sha256 = await sha256File(full);
      if (base && base.sha256 === sha256) continue;
      if (total + info.size > changedBytes) { rejected.push({ path: key, reason: `changes exceed ${Math.round(changedBytes / 1048576)} MB in total` }); continue; }
      total += info.size;
      changes.push({ path: key, kind: base ? 'modified' : 'added', size: info.size, sha256, baseSha256: base?.sha256 ?? null });
    }
  }
  for (const [key, base] of manifest) if (!seen.has(key) && !rejected.some(r => key === r.path || key.startsWith(r.path + '/'))) changes.push({ path: key, kind: 'deleted', size: 0, sha256: null, baseSha256: base.sha256 });
  return { changes: changes.sort((a, b) => a.path.localeCompare(b.path)), rejected, changedBytes: total };
}

/**
 * Applies approved changes. A file that changed on the host since the box
 * started is refused as stale; the staged copy must still match its hash.
 */
export async function importChanges(root, exportDir, changes, approved) {
  const wanted = new Set(approved), applied = [], stale = [], refused = [];
  for (const change of changes.filter(c => wanted.has(c.path))) {
    let target;
    try { target = await resolveProjectPath(root, change.path); }
    catch (error) { refused.push({ path: change.path, reason: error.message }); continue; }
    const current = await sha256File(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (change.kind === 'added' ? current !== null : current !== change.baseSha256) { stale.push({ path: change.path, reason: change.kind === 'added' ? 'A file now exists there.' : 'It changed in your project after the sandbox started.' }); continue; }
    if (change.kind === 'deleted') { await unlink(target); applied.push(change.path); continue; }
    const staged = path.join(exportDir, ...change.path.split('/'));
    if ((await lstat(staged)).isSymbolicLink() || await sha256File(staged) !== change.sha256) { refused.push({ path: change.path, reason: 'The staged copy changed after review.' }); continue; }
    await mkdir(path.dirname(target), { recursive: true });
    await resolveProjectPath(root, change.path);
    const temporary = `${target}.${randomUUID()}.nexus-import`;
    await copyFile(staged, temporary, constants.COPYFILE_EXCL);
    const handle = await open(temporary, 'r'); try { await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, target);
    applied.push(change.path);
  }
  return { applied, stale, refused };
}

let active = 0;
/**
 * Runs one command in a fresh box and returns its output plus the checked
 * change set. The caller reviews the changes and calls importChanges, then
 * discard() to delete the staged copy.
 */
export async function runInBoxlite({ sdk, runtime, root, cwd, command, args = [], image, signal, limits = BOXLITE_LIMITS, onEvent = () => {}, exportTo }) {
  if (!DIGEST_IMAGE.test(image ?? '')) throw new Error('The sandbox image must be pinned by sha256 digest.');
  if (typeof command !== 'string' || !command || command.includes('\0') || !Array.isArray(args) || args.some(a => typeof a !== 'string' || a.includes('\0'))) throw new Error('Expected an executable and string arguments.');
  // Compare real paths: on macOS, /var and /tmp are links into /private.
  root = await realpath(root);
  const relative = path.relative(root, await realpath(cwd ?? root));
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || relative.split(path.sep).some(protectedName)) throw new Error('The working folder must be an ordinary folder inside the project.');
  if (active >= limits.activeBoxes) throw new Error(`${limits.activeBoxes} sandboxes are already running. Wait for one to finish.`);
  active++;
  const receipt = { id: randomUUID(), backend: 'boxlite', version: BOXLITE_PIN.version, image, network: 'disabled', limits: { memoryMib: limits.memoryMib, cpus: limits.cpus, diskSizeGb: limits.diskSizeGb, timeoutSecs: limits.timeoutSecs, outputBytes: limits.outputBytes }, started: new Date().toISOString() };
  let snapshot, exportDir, box;
  try {
    snapshot = await snapshotProject(root, { maxFiles: limits.snapshotFiles, maxBytes: limits.snapshotBytes });
    receipt.snapshot = { files: snapshot.manifest.size, bytes: snapshot.bytes, skipped: snapshot.skipped.length };
    signal?.throwIfAborted();
    box = await runtime.create({ image, cpus: limits.cpus, memoryMib: limits.memoryMib, diskSizeGb: limits.diskSizeGb, workingDir: '/', autoRemove: true, detach: false,
      network: { outbound: { mode: 'disabled' }, inbound: { mode: 'disabled' } } });
    receipt.box = box.id; onEvent({ type: 'sandbox-created', box: box.id });
    const setup = await (await box.exec('mkdir', ['-p', '/workspace'], null, false, null, 30, '/')).wait();
    if (setup.exitCode !== 0) throw new Error('The sandbox could not prepare its workspace.');
    await box.copyIn(`${snapshot.staging}/.`, '/workspace', { recursive: true, overwrite: true, followSymlinks: false });
    signal?.throwIfAborted();
    const execution = await box.exec(command, args, null, false, null, limits.timeoutSecs, relative ? `/workspace/${portable(relative)}` : '/workspace');
    const kill = () => { receipt.cancelled = true; execution.kill().catch(() => {}); };
    signal?.addEventListener('abort', kill, { once: true });
    // A cancel that arrived while the command was starting still counts.
    if (signal?.aborted) kill();
    let output = '', truncated = false;
    const pump = async stream => {
      for (let chunk = await stream.next(); chunk !== null; chunk = await stream.next()) {
        if (truncated) continue;
        if (Buffer.byteLength(output) + Buffer.byteLength(chunk) > limits.outputBytes) { output += chunk.slice(0, Math.max(0, limits.outputBytes - Buffer.byteLength(output))); truncated = true; execution.kill().catch(() => {}); }
        else output += chunk;
      }
    };
    await Promise.all([execution.stdout().then(pump), execution.stderr().then(pump)]);
    const result = await execution.wait();
    signal?.removeEventListener('abort', kill);
    Object.assign(receipt, { exitCode: result.exitCode, truncated, finished: new Date().toISOString() });
    if (exportTo !== undefined) {
      if (typeof exportTo !== 'string' || !path.isAbsolute(exportTo)) throw new Error('Export folder must be absolute.');
      await mkdir(exportTo, { recursive: true, mode: 0o700 });
      if ((await readdir(exportTo)).length) throw new Error('Export folder must be empty.');
      exportDir = exportTo;
    } else exportDir = await mkdtemp(path.join(os.tmpdir(), 'nexus-boxlite-out-'));
    await box.copyOut('/workspace/.', exportDir, { recursive: true, overwrite: true, followSymlinks: false });
    const checked = await exportChanges(exportDir, snapshot.manifest, limits);
    receipt.export = { changes: checked.changes.length, rejected: checked.rejected.length, bytes: checked.changedBytes };
    const staged = exportDir; exportDir = null;
    return { exitCode: result.exitCode, output, truncated, cancelled: receipt.cancelled === true, ...checked, exportDir: staged, receipt, discard: () => rm(staged, { recursive: true, force: true }) };
  } finally {
    active--;
    if (box) await box.stop().catch(() => {});
    if (snapshot) await rm(snapshot.staging, { recursive: true, force: true });
    if (exportDir) await rm(exportDir, { recursive: true, force: true });
  }
}
