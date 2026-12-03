// Gets the two pinned BoxLite tarballs and checks them against the reviewed
// integrity hashes before anything installs them. Used by npm run
// boxlite:install and by macOS packaging.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { BOXLITE_PIN } from '../src/sandbox-boxlite.js';
import { runProcess } from '../src/process.js';

export const BOXLITE_PACKAGES = Object.keys(BOXLITE_PIN.integrity);
const tarballName = name => `${name.slice(1).replace('/', '-')}-${BOXLITE_PIN.version}.tgz`;

/** Paths of verified tarballs, from `from` (a folder of tarballs) or downloaded into `into` with npm pack. */
export async function verifiedBoxliteTarballs({ from, into, env, cwd }) {
  const folder = from || into;
  if (!from) {
    const result = await runProcess('npm', ['pack', ...BOXLITE_PACKAGES.map(name => `${name}@${BOXLITE_PIN.version}`), '--pack-destination', into, '--silent'], { cwd: cwd || into, env, timeoutMs: 300000, maxBytes: 200000 });
    if (result.code !== 0) throw new Error(`Could not download BoxLite ${BOXLITE_PIN.version}: ${result.output.trim().split('\n').at(-1)}`);
  }
  const present = new Set(await readdir(folder));
  const paths = [];
  for (const name of BOXLITE_PACKAGES) {
    const file = tarballName(name);
    if (!present.has(file)) throw new Error(`Missing ${file} in ${folder}.`);
    const integrity = 'sha512-' + createHash('sha512').update(await readFile(path.join(folder, file))).digest('base64');
    if (integrity !== BOXLITE_PIN.integrity[name]) throw new Error(`${file} does not match the reviewed BoxLite build.`);
    paths.push(path.join(folder, file));
  }
  return paths;
}

/** Installs verified tarballs into `projectDir/node_modules` without touching package.json or the lockfile, and runs no install scripts. */
export async function installBoxliteTarballs(projectDir, tarballs, { env } = {}) {
  const result = await runProcess('npm', ['install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', '--offline', ...tarballs], { cwd: projectDir, env, timeoutMs: 300000, maxBytes: 200000 });
  if (result.code !== 0) throw new Error(`Could not install BoxLite: ${result.output.trim().split('\n').at(-1)}`);
}
