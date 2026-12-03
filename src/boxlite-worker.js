// Runs one BoxLite command in its own process. The native module stays out of
// the dashboard, and BoxLite's state-folder lock is held only while a command
// runs, so several windows and the CLI can take turns.
//   node boxlite-worker.js REQUEST_JSON RESULT_JSON
// The result file is always written; the command itself may have failed.
import { readFile, writeFile } from 'node:fs/promises';
import { BOXLITE_LIMITS, boxliteProbe, openBoxliteRuntime, runInBoxlite } from './sandbox-boxlite.js';

const [requestPath, resultPath] = process.argv.slice(2);
const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => controller.abort());
let runtime, result;
try {
  const request = JSON.parse(await readFile(requestPath, 'utf8'));
  const probe = await boxliteProbe({ sdkDir: request.sdkDir });
  if (!probe.available) throw new Error(probe.reasons.join(' '));
  runtime = await openBoxliteRuntime(probe.sdk, request.home);
  controller.signal.throwIfAborted();
  const { discard, ...run } = await runInBoxlite({ runtime, root: request.root, cwd: request.cwd, command: request.command, args: request.args, image: request.image,
    signal: controller.signal, limits: { ...BOXLITE_LIMITS, ...(request.limits || {}) }, exportTo: request.exportTo });
  result = { ok: true, ...run };
} catch (error) {
  result = { ok: false, error: String(error?.message || error).slice(0, 2000), cancelled: controller.signal.aborted };
}
await writeFile(resultPath, JSON.stringify(result), { flag: 'wx', mode: 0o600 });
await runtime?.shutdown?.(10).catch(() => {});
process.exit(0);
