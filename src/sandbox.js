import { runProcess } from './process.js';
import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { protectedName } from './file-policy.js';
import { stateDir } from './state.js';

// The agent's file tools refuse protected paths (.git, .nexus, .env files,
// keys and credential files). A command in the container gets the same
// boundary: .git stays readable for git-aware tools but cannot be changed, so
// no hook or config can be planted for later use on the host, and NexusIDE
// state and secret files are hidden. node_modules stays writable because
// builds and tests need it.
export const SANDBOX_LIMITS = Object.freeze({ entries: 100000, mounts: 200 });

export async function protectedMounts(root, { maxEntries = SANDBOX_LIMITS.entries, maxMounts = SANDBOX_LIMITS.mounts } = {}) {
  const found = [], queue = [''];
  let seen = 0;
  while (queue.length) {
    const relative = queue.shift();
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      if (++seen > maxEntries) throw new Error(`Docker mode checks the whole project for protected files and stopped after ${maxEntries.toLocaleString('en')} entries, so it cannot confirm they are hidden. Run this command in host mode with approval instead.`);
      // A link is never mounted over or followed. Inside the container it
      // resolves within the container, not to the host path it names.
      if (entry.isSymbolicLink() || entry.name.toLowerCase() === 'node_modules') continue;
      const child = relative ? path.join(relative, entry.name) : entry.name;
      if (protectedName(entry.name)) {
        found.push({ path: child, directory: entry.isDirectory(), access: entry.name.toLowerCase() === '.git' ? 'read-only' : 'hidden' });
        continue;
      }
      if (entry.isDirectory()) queue.push(child);
    }
  }
  if (found.length > maxMounts) throw new Error(`The project has ${found.length} protected files and folders; Docker mode hides at most ${maxMounts}. Run this command in host mode with approval instead.`);
  return found;
}

// An empty, read-only file that is mounted over each hidden file.
async function hiddenFilePlaceholder(root) {
  const file = path.join(await stateDir(root, 'sandbox'), 'hidden-file');
  try {
    const info = await lstat(file);
    if (info.isFile() && info.size === 0) return file;
    await unlink(file);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  await (await open(file, 'wx', 0o400)).close();
  return file;
}

export function dockerArguments(root, cwd, command, args, image, name, protectedPaths, placeholder = null) {
  if (typeof image !== 'string' || !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Docker mode requires an image pinned by sha256 digest.');
  if (!Array.isArray(protectedPaths)) throw new Error('Docker mode requires the list of protected paths to hide.');
  const relative = path.relative(root, cwd);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || root.includes(',')) throw new Error('Invalid sandbox workspace.');
  const masks = protectedPaths.flatMap(entry => {
    if (typeof entry?.path !== 'string' || !entry.path || path.isAbsolute(entry.path) || entry.path.split(path.sep).includes('..')) throw new Error('Invalid protected path.');
    // Docker reads --mount as comma-separated fields; such a name cannot be expressed safely.
    if (/[,"\r\n]/.test(entry.path)) throw new Error(`Docker mode cannot hide "${entry.path}" because its name contains a comma, quote or line break. Rename it or use host mode.`);
    const target = '/workspace/' + entry.path.split(path.sep).join('/');
    if (entry.access === 'read-only') return ['--mount', `type=bind,src=${path.join(root, entry.path)},dst=${target},readonly`];
    if (entry.access !== 'hidden') throw new Error('Invalid protected path access.');
    if (entry.directory) return ['--mount', `type=tmpfs,dst=${target},tmpfs-size=4096,tmpfs-mode=0555`];
    if (typeof placeholder !== 'string' || !path.isAbsolute(placeholder) || placeholder.includes(',')) throw new Error('Docker mode needs an empty placeholder file to hide protected files.');
    return ['--mount', `type=bind,src=${placeholder},dst=${target},readonly`];
  });
  return ['run', '--rm', '--pull=never', '--name', name, '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--memory=1g', '--cpus=2', '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m', '--mount', `type=bind,src=${root},dst=/workspace`, ...masks, '--workdir', `/workspace/${relative.split(path.sep).join('/')}`, image, command, ...args];
}
export async function runSandbox(root, cwd, command, args, image, signal) {
  const name = `nexus-${randomUUID()}`;
  // Compare real paths: on macOS, /var and /tmp are links into /private.
  root = await realpath(root); cwd = await realpath(cwd);
  const hidden = await protectedMounts(root);
  const placeholder = hidden.some(entry => entry.access === 'hidden' && !entry.directory) ? await hiddenFilePlaceholder(root) : null;
  const dockerArgs = dockerArguments(root, cwd, command, args, image, name, hidden, placeholder);
  try { return await runProcess('docker', dockerArgs, { cwd: root, signal }); }
  finally { await runProcess('docker', ['rm', '-f', name], { cwd: root, timeoutMs: 10000 }).catch(() => {}); }
}
