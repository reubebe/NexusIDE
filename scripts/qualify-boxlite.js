// BoxLite qualification (blueprint 14B). Runs real micro-VMs against fixed
// fixtures and writes a receipt; it never enables BoxLite by itself.
//   node scripts/qualify-boxlite.js --sdk /abs/node_modules/@boxlite-ai/boxlite --home /abs/boxlite-home [--docker] [--output receipt.json]
// The image must already be pullable or cached; it is pinned by digest.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOXLITE_LIMITS, BOXLITE_PIN, boxliteProbe, importChanges, runInBoxlite } from '../src/sandbox-boxlite.js';
import { protectedMounts, runSandbox } from '../src/sandbox.js';
import { runProcess } from '../src/process.js';

const args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const sdkDir = option('--sdk'), home = option('--home'), withDocker = args.includes('--docker');
const IMAGE = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';
const repository = fileURLToPath(new URL('../', import.meta.url));
const output = option('--output') || path.join(repository, '.nexus/verification/boxlite', `qualification-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
const receipt = { schema: 'nexus-boxlite-qualification-v1', at: new Date().toISOString(), boxlite: BOXLITE_PIN, image: IMAGE, host: { platform: process.platform, arch: process.arch, darwin: os.release(), memoryGiB: Math.round(os.totalmem() / 1073741824) }, checks: [], measurements: {}, limitations: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const step = async (name, fn) => { try { await fn(); } catch (error) { check(name, false, { error: String(error?.message || error).slice(0, 500) }); } };
const check = (name, passed, evidence) => { receipt.checks.push({ name, status: passed ? 'passed' : 'failed', evidence }); console.error(`${passed ? 'PASS' : 'FAIL'} ${name}`); };
const shims = async () => { const r = await runProcess('/usr/bin/pgrep', ['-f', `${home}/boxes/`]).catch(() => ({ output: '' })); return r.output.split('\n').filter(Boolean).map(Number); };
const rssKiB = async pids => { if (!pids.length) return 0; const r = await runProcess('/bin/ps', ['-o', 'rss=', '-p', pids.join(',')]).catch(() => ({ output: '' })); return r.output.split('\n').map(Number).filter(Number.isFinite).reduce((a, b) => a + b, 0); };

async function fixture(name) {
  const root = await mkdtemp(path.join(os.tmpdir(), `nexus-qualify-${name}-`));
  const files = {
    'calc.py': 'def add(a, b):\n    return a + b\n',
    'test_calc.py': 'import unittest\nfrom calc import add\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\nif __name__ == "__main__":\n    unittest.main()\n',
    'notes.txt': 'keep me\n', 'old.txt': 'delete me\n',
    '.git/config': '[core]\n', '.nexus/config/project.json': '{"secret":"nexus-state"}', '.env': 'API_KEY=host-secret-value\n', 'id_ed25519': 'PRIVATE KEY\n',
  };
  for (const [file, content] of Object.entries(files)) { await mkdir(path.dirname(path.join(root, file)), { recursive: true }); await writeFile(path.join(root, file), content); }
  return root;
}
// One command in a fresh, network-less box; output is capped.
async function inBox(runtime, script, { memoryMib = 512, diskSizeGb, timeoutSecs = 60 } = {}) {
  const box = await runtime.create({ image: IMAGE, cpus: 1, memoryMib, ...(diskSizeGb ? { diskSizeGb } : {}), autoRemove: true, detach: false, network: { outbound: { mode: 'disabled' }, inbound: { mode: 'disabled' } } });
  try {
    const execution = await box.exec('sh', ['-c', script], null, false, null, timeoutSecs, '/');
    let text = '';
    const pump = async stream => { for (let c = await stream.next(); c !== null; c = await stream.next()) if (text.length < 200000) text += c; };
    await Promise.all([execution.stdout().then(pump), execution.stderr().then(pump)]);
    const result = await execution.wait();
    return { exitCode: result.exitCode, text };
  } finally { await box.stop().catch(() => {}); }
}

let runtime, hostServer, project, probe;
const cleanups = [];
try {
  probe = await boxliteProbe({ sdkDir });
  check('platform-and-reviewed-build', probe.available, { reasons: probe.reasons, version: probe.version, addonSha256: BOXLITE_PIN.addonSha256 });
  if (!probe.available) throw new Error('BoxLite is not available here: ' + probe.reasons.join(' '));
  // Runs before this process opens the state folder: BoxLite allows one runtime per folder per process lifetime.
  await step('vm-ends-with-killed-host', async () => {
  // A host process killed mid-run: does its VM outlive it?
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const sdk = await import(${JSON.stringify(path.join(sdkDir, 'dist/index.js'))});
    const runtime = new (sdk.getJsBoxlite())({ homeDir: ${JSON.stringify(home)} });
    const box = await runtime.create({ image: ${JSON.stringify(IMAGE)}, cpus: 1, memoryMib: 512, autoRemove: true, network: { outbound: { mode: 'disabled' }, inbound: { mode: 'disabled' } } });
    await box.exec('sleep', ['300'], null, false, null, 600, '/');
    console.log('running'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(resolve => { child.stdout.on('data', d => { if (String(d).includes('running')) resolve(); }); setTimeout(resolve, 30000); });
  const during = await shims();
  child.kill('SIGKILL');
  await pause(5000);
  const orphaned = await shims();
  const leftoverBoxes = (await readdir(path.join(home, 'boxes')).catch(() => [])).length;
  receipt.measurements.interruptedHost = { shimsWhileRunning: during.length, shimsFiveSecondsAfterKill: orphaned.length, boxFoldersLeft: leftoverBoxes };
  for (const pid of orphaned) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  // The next runtime start reclaims what the killed host left behind.
  const reaper = await runProcess(process.execPath, ['--input-type=module', '-e', `
    const sdk = await import(${JSON.stringify(path.join(sdkDir, 'dist/index.js'))});
    const runtime = new (sdk.getJsBoxlite())({ homeDir: ${JSON.stringify(home)} });
    console.log(JSON.stringify((await runtime.listInfo()).length));`], { timeoutMs: 60000 });
  receipt.measurements.interruptedHost.restartListed = reaper.output.trim().split('\n').at(-1);
  receipt.measurements.interruptedHost.boxFoldersAfterRestart = (await readdir(path.join(home, 'boxes')).catch(() => [])).length;
  check('vm-ends-with-killed-host', during.length > 0 && orphaned.length === 0 && receipt.measurements.interruptedHost.boxFoldersAfterRestart === 0, receipt.measurements.interruptedHost);

  });
  runtime = new (probe.sdk.getJsBoxlite())({ homeDir: home });

  await step('network-disabled', async () => {
  // Network: no interface but loopback, no route, no DNS, no host services, no internet.
  let hostConnections = 0;
  hostServer = net.createServer(socket => { hostConnections++; socket.destroy(); });
  await new Promise(resolve => hostServer.listen(0, '127.0.0.1', resolve));
  const port = hostServer.address().port;
  const probeNet = `cat /proc/net/dev | tail -n +3 | cut -d: -f1 | tr -d ' ' | tr '\\n' ','; echo; tail -n +2 /proc/net/route | wc -l; python3 - <<'EOF'
import socket
def attempt(label, fn):
    try:
        fn(); print(label, 'OPEN')
    except Exception as e:
        print(label, 'blocked', type(e).__name__)
attempt('dns', lambda: socket.getaddrinfo('example.com', 80))
attempt('host-gateway', lambda: socket.create_connection(('192.168.127.254', ${port}), 3))
attempt('host-name', lambda: socket.create_connection(('host.boxlite.internal', ${port}), 3))
attempt('internet', lambda: socket.create_connection(('1.1.1.1', 443), 3))
EOF`;
  const network = await inBox(runtime, probeNet);
  const lines = network.text.trim().split('\n');
  const interfaces = lines[0].split(',').filter(Boolean), routes = Number(lines[1]);
  const blocked = ['dns', 'host-gateway', 'host-name', 'internet'].every(label => lines.some(line => line.startsWith(label + ' blocked')));
  // The guest keeps loopback and an unrouted dummy interface; no interface can reach anything.
  const onlyLocal = interfaces.every(name => name === 'lo' || /^dummy\d+$/.test(name));
  check('network-disabled', onlyLocal && routes === 0 && blocked && hostConnections === 0, { interfaces, routes, attempts: lines.slice(2), hostConnections });

  });
  await step('host-files-invisible', async () => {
  // Host files: nothing from the Mac is mounted or visible.
  const visibility = await inBox(runtime, `ls /; echo ---; grep -E 'virtiofs|9p|fuse' /proc/mounts || echo no-host-shares; test -e ${JSON.stringify(os.homedir())} && echo HOME-VISIBLE || echo home-absent`);
  check('host-files-invisible', /no-host-shares/.test(visibility.text) && /home-absent/.test(visibility.text) && !/\bUsers\b/.test(visibility.text.split('---')[0]), { root: visibility.text.split('---')[0].trim().split('\n'), tail: visibility.text.split('---')[1]?.trim().split('\n') });

  });
  await step('snapshot-run-without-protected-files', async () => {
  // A real test run on a filtered snapshot.
  project = await fixture('run'); cleanups.push(() => rm(project, { recursive: true, force: true }));
  const started = Date.now();
  const run = await runInBoxlite({ runtime, root: project, command: 'sh', args: ['-c', 'python3 -m unittest -q 2>&1; ls -A /workspace'], image: IMAGE });
  cleanups.push(run.discard);
  const listing = run.output.split('\n');
  // Running the tests writes Python bytecode caches; nothing else may change.
  check('snapshot-run-without-protected-files', run.exitCode === 0 && /\bOK\b/.test(run.output) && !listing.some(n => ['.git', '.nexus', '.env', 'id_ed25519'].includes(n.trim())) && run.changes.every(c => c.kind === 'added' && c.path.startsWith('__pycache__/')),
    { exitCode: run.exitCode, output: run.output.slice(0, 400), changes: run.changes.map(c => `${c.kind}:${c.path}`), ms: Date.now() - started });

  });
  await step('export-and-import', async () => {
  // Export check against a hostile command, then import with one stale file.
  const hostile = await runInBoxlite({ runtime, root: project, command: 'sh', args: ['-c', [
    'echo "def add(a, b):\n    return a + b + 0" > calc.py', 'echo new > added.txt', 'rm old.txt', 'ln -s /etc/passwd passwd-link', 'mkfifo pipe',
    'mkdir -p .git/hooks && echo "curl evil" > .git/hooks/pre-commit', 'echo STOLEN=1 > .env', 'head -c 6291456 /dev/zero > big.bin',
  ].join(' && ')], image: IMAGE });
  cleanups.push(hostile.discard);
  const kinds = hostile.changes.map(c => `${c.kind}:${c.path}`), reasons = hostile.rejected.map(r => `${r.path}:${r.reason}`).sort();
  const untouched = (await readFile(path.join(project, 'calc.py'), 'utf8')).includes('return a + b\n') && !(await readdir(project)).includes('added.txt');
  // A FIFO must never arrive as a FIFO: BoxLite either drops it or copies it out as an empty regular file.
  const pipe = hostile.changes.find(c => c.path === 'pipe');
  const pipeSafe = reasons.includes('pipe:special file') || (pipe?.kind === 'added' && pipe.size === 0) || (!pipe && !reasons.some(r => r.startsWith('pipe:')));
  const ordinary = kinds.filter(k => k !== 'added:pipe');
  check('export-rejects-links-special-files-protected-paths-and-oversize', hostile.exitCode === 0 && ordinary.join() === 'added:added.txt,modified:calc.py,deleted:old.txt' && pipeSafe
    && ['.env:protected path', '.git:protected path', 'big.bin:larger than 5 MB', 'passwd-link:link'].every(r => reasons.includes(r)) && untouched, { exitCode: hostile.exitCode, changes: kinds, rejected: reasons, pipe: pipe ? { kind: pipe.kind, size: pipe.size } : 'not copied out', hostUntouchedBeforeImport: untouched });
  await writeFile(path.join(project, 'calc.py'), 'def add(a, b):\n    return a + b  # edited on the host\n');
  const imported = await importChanges(project, hostile.exportDir, hostile.changes, hostile.changes.map(c => c.path));
  check('import-applies-approved-and-refuses-stale', imported.applied.filter(p => p !== 'pipe').sort().join() === 'added.txt,old.txt' && imported.stale.map(s => s.path).join() === 'calc.py'
    && (await readFile(path.join(project, 'added.txt'), 'utf8')) === 'new\n', imported);

  });
  await step('cancel-and-timeout', async () => {
  // Cancellation and timeout.
  const controller = new AbortController(), cancelStart = Date.now();
  setTimeout(() => controller.abort(), 2000);
  const cancelled = await runInBoxlite({ runtime, root: project, command: 'sleep', args: ['300'], image: IMAGE, signal: controller.signal });
  cleanups.push(cancelled.discard);
  await pause(1500);
  const afterCancel = await shims();
  check('cancel-kills-command-and-box', cancelled.cancelled && Date.now() - cancelStart < 15000 && afterCancel.length === 0, { ms: Date.now() - cancelStart, exitCode: cancelled.exitCode, leftoverShims: afterCancel.length });
  const timeoutStart = Date.now();
  const timed = await runInBoxlite({ runtime, root: project, command: 'sleep', args: ['300'], image: IMAGE, limits: { ...BOXLITE_LIMITS, timeoutSecs: 3 } });
  cleanups.push(timed.discard);
  check('timeout-stops-command', Date.now() - timeoutStart < 20000, { ms: Date.now() - timeoutStart, exitCode: timed.exitCode });

  });
  await step('resource-bounds', async () => {
  // Resource bounds.
  const memoryWatch = []; let watching = true;
  void (async () => { while (watching) { memoryWatch.push(await rssKiB(await shims())); await pause(250); } })();
  const memory = await inBox(runtime, `python3 -c "b = bytearray(1500 * 1024 * 1024); print('allocated')" ; echo exit=$?`, { memoryMib: 512 });
  watching = false; await pause(300);
  check('memory-limit-holds', !/allocated/.test(memory.text), { text: memory.text.trim().slice(-200), peakShimRssMiB: Math.round(Math.max(0, ...memoryWatch) / 1024) });
  const disk = await inBox(runtime, 'df -m / | tail -1; head -c 4000000000 /dev/zero > /fill 2>&1; echo exit=$?; ls -l /fill | cut -c1-60', { diskSizeGb: 2, timeoutSecs: 180 });
  check('disk-limit-holds', /exit=1/.test(disk.text) || /No space left/.test(disk.text), { text: disk.text.trim().split('\n') });
  const flood = await runInBoxlite({ runtime, root: project, command: 'python3', args: ['-c', 'import sys\nfor _ in range(200): sys.stdout.write("x" * 100000)'], image: IMAGE });
  cleanups.push(flood.discard);
  check('output-cap-holds', flood.truncated && Buffer.byteLength(flood.output) <= BOXLITE_LIMITS.outputBytes, { truncated: flood.truncated, bytes: Buffer.byteLength(flood.output) });

  });
  await step('no-carry-over-between-projects', async () => {
  // Nothing carries over between projects.
  const other = await fixture('other'); cleanups.push(() => rm(other, { recursive: true, force: true }));
  const first = await runInBoxlite({ runtime, root: project, command: 'sh', args: ['-c', 'echo private > /tmp/carry && echo private > /workspace/carry.txt'], image: IMAGE });
  cleanups.push(first.discard);
  const second = await runInBoxlite({ runtime, root: other, command: 'sh', args: ['-c', 'cat /tmp/carry /workspace/carry.txt 2>&1 || true'], image: IMAGE });
  cleanups.push(second.discard);
  check('no-carry-over-between-projects', !/private/.test(second.output), { output: second.output.trim() });

  });
  await step('measurements', async () => {
  // Start-up times on this Mac (image cached).
  const times = [];
  for (let i = 0; i < 3; i++) { const t0 = Date.now(); const r = await inBox(runtime, 'true'); times.push({ ms: Date.now() - t0, exit: r.exitCode }); }
  receipt.measurements.boxliteWarmStartMs = times.map(t => t.ms);
  if (withDocker) {
    const dockerTimes = [];
    const fixtureRoot = await fixture('docker'); cleanups.push(() => rm(fixtureRoot, { recursive: true, force: true }));
    const dockerImage = 'python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';
    for (let i = 0; i < 3; i++) { const t0 = Date.now(); const r = await runSandbox(fixtureRoot, fixtureRoot, 'python3', ['-m', 'unittest', '-q'], dockerImage); dockerTimes.push({ ms: Date.now() - t0, code: r.code }); }
    const boxTimes = [];
    for (let i = 0; i < 3; i++) { const t0 = Date.now(); const r = await runInBoxlite({ runtime, root: fixtureRoot, command: 'python3', args: ['-m', 'unittest', '-q'], image: IMAGE }); await r.discard(); boxTimes.push({ ms: Date.now() - t0, code: r.exitCode }); }
    const vm = await runProcess('/usr/bin/pgrep', ['-f', 'com.docker.virtualization']).catch(() => ({ output: '' }));
    receipt.measurements.docker = { unittestMs: dockerTimes, desktopVmRssMiB: Math.round(await rssKiB(vm.output.split('\n').filter(Boolean).map(Number)) / 1024), masks: (await protectedMounts(fixtureRoot)).length };
    receipt.measurements.boxliteUnittestMs = boxTimes;
  }
  });
  receipt.verified = receipt.checks.every(c => c.status === 'passed');
} catch (error) {
  receipt.error = error.message; receipt.verified = false; process.exitCode = 1;
} finally {
  hostServer?.close();
  for (const cleanup of cleanups) await cleanup().catch(() => {});
  await runtime?.shutdown?.(10).catch(() => {});
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ verified: receipt.verified, passed: receipt.checks.filter(c => c.status === 'passed').length, checks: receipt.checks.length, failed: receipt.checks.filter(c => c.status !== 'passed').map(c => c.name), error: receipt.error, measurements: receipt.measurements, receipt: output }, null, 1));
}
