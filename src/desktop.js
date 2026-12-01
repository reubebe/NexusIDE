import { spawn } from 'node:child_process';
import os from 'node:os';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.js';
import { keychain } from './keychain.js';
import { commandEnvironment } from './process.js';
import { desktopBinary, desktopAppBinary } from '../scripts/build-desktop.js';

export async function launchDesktop(root, { onReady = () => {} } = {}) {
  if (process.platform !== 'darwin') throw new Error('Native desktop currently supports macOS. Use nexus serve on other platforms.');
  let executable = desktopAppBinary;
  const bundledHost = fileURLToPath(new URL('../../../MacOS/NexusIDE', import.meta.url));
  let bundled = false;
  try { await access(new URL('../../build-manifest.json', import.meta.url)); await access(bundledHost, constants.X_OK); executable = bundledHost; bundled = true; } catch {}
  try {
    await access(executable, constants.X_OK);
    // A source rebuild must not silently launch an older packaged host.
    try { if (!bundled && (await stat(desktopBinary)).mtimeMs > (await stat(executable)).mtimeMs) executable = desktopBinary; } catch {}
  }
  catch {
    executable = desktopBinary;
    try { await access(executable, constants.X_OK); }
    catch { throw new Error('Build the desktop host first: npm run desktop:build'); }
  }
  await keychain.hydrate().catch(() => {});
  const app = await startServer({ root, port: 0, preferencesHome: os.homedir() });
  let child;
  const stop = () => child?.kill('SIGTERM');
  try {
    child = spawn(executable, ['--session-stdin'], { cwd: root, env: commandEnvironment(), stdio: ['pipe', 'ignore', 'inherit'] });
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    // Keep the bearer token out of command arguments and inherited environment.
    child.stdin.on('error', () => {});
    child.stdin.write(app.url + '\n');
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => onReady({ origin: new URL(app.url).origin, pid: child.pid }));
      child.once('exit', (code, signal) => code === 0 || signal === 'SIGTERM' ? resolve() : reject(new Error(`Desktop host exited with code ${code}.`)));
    });
  } finally {
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
    child?.stdin.destroy(); stop();
    await app.close();
  }
}
