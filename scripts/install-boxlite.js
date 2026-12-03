// Installs the reviewed BoxLite build into this checkout's node_modules for
// development. Not run by npm install; NexusIDE never installs it on its own.
//   npm run boxlite:install [-- --from FOLDER_WITH_TARBALLS]
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOXLITE_PIN, boxliteProbe, verifyBoxlite } from '../src/sandbox-boxlite.js';
import { installBoxliteTarballs, verifiedBoxliteTarballs } from './boxlite-packages.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2), from = args.includes('--from') ? path.resolve(args[args.indexOf('--from') + 1]) : undefined;
if (process.platform !== 'darwin' || process.arch !== 'arm64') { console.error('BoxLite in NexusIDE needs a Mac with Apple silicon.'); process.exit(1); }
const temporary = from ? null : await mkdtemp(path.join(os.tmpdir(), 'nexus-boxlite-download-'));
try {
  const tarballs = await verifiedBoxliteTarballs({ from, into: temporary });
  await installBoxliteTarballs(root, tarballs);
  await verifyBoxlite(path.join(root, 'node_modules', '@boxlite-ai', 'boxlite'));
  const probe = await boxliteProbe({ load: false });
  console.log(`BoxLite ${BOXLITE_PIN.version} is installed and matches the reviewed build. ${probe.available ? 'This Mac can run it.' : probe.reasons.join(' ')}`);
  console.log('Choose it with: nexus sandbox use boxlite IMAGE@sha256:DIGEST (or in Settings, Connections).');
} finally { if (temporary) await rm(temporary, { recursive: true, force: true }); }
