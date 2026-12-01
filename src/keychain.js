import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { access, constants } from 'node:fs/promises';
import { readState, writeState } from './state.js';
import { runProcess } from './process.js';
import { discoverProviders, credentialStatus } from './provider-catalog.js';

// Provider keys saved in the macOS login Keychain. Apps opened from the Dock do
// not inherit terminal exports, so the desktop app loads saved keys into its
// own process at launch. Values never leave the server: the API reports names
// only, and child processes still receive only the minimal command environment.
// A variable exported in the terminal that started NexusIDE takes precedence.
const SECURITY = '/usr/bin/security';
const SERVICE = 'NexusIDE-provider-key';
const EXTRA = ['BRAVE_SEARCH_API_KEY', 'META_API_KEY'];
// Restricting the character set keeps values unambiguous on the security tool's
// command line, which is read from stdin rather than from process arguments.
const VALUE = /^[A-Za-z0-9._~+/=:-]{8,512}$/;

export function keyBases() { return [...new Set([...discoverProviders({}).map(p => p.keyEnv).filter(Boolean), ...EXTRA])]; }
export function allowedKeyName(name) {
  return typeof name === 'string' && keyBases().some(base => name === base || new RegExp(`^${base}(?:[2-9]|[1-9][0-9])$`).test(name));
}
export function validKeyValue(value) { return typeof value === 'string' && VALUE.test(value) && credentialStatus(value) === 'available'; }

export function createKeychain({ run = runProcess, platform = process.platform, home = os.homedir(), env = process.env, shell = os.userInfo().shell, node = process.execPath, service = SERVICE } = {}) {
  const loaded = new Set(); // names this process took from the Keychain
  // The security tool and the login shell always run with the real home folder;
  // `home` only locates the saved-names list.
  const userHome = os.homedir();
  const quiet = { timeoutMs: 15000, maxBytes: 20000, env: { PATH: '/usr/bin:/bin', HOME: userHome } };
  async function supported() {
    if (platform !== 'darwin') return false;
    try { await access(SECURITY, constants.X_OK); return true; } catch { return false; }
  }
  async function names() {
    const saved = await readState(home, 'connections', 'keychain-keys.json', { version: 1, names: [] }).catch(() => ({ names: [] }));
    return Array.isArray(saved.names) ? saved.names.filter(allowedKeyName) : [];
  }
  const remember = list => writeState(home, 'connections', 'keychain-keys.json', { version: 1, names: [...new Set(list)].sort() });
  async function read(name) {
    if (!allowedKeyName(name)) return null;
    const result = await run(SECURITY, ['find-generic-password', '-s', service, '-a', name, '-w'], quiet);
    const value = result.code === 0 ? String(result.stdout).replace(/\r?\n$/, '') : null;
    return validKeyValue(value) ? value : null;
  }
  /** Use a key in this session unless the launching terminal already set it. */
  function activate(name, value) {
    if (Object.hasOwn(env, name) && !loaded.has(name)) return false;
    env[name] = value; loaded.add(name);
    return true;
  }
  async function save(name, value) {
    if (!await supported()) throw new Error('Keychain storage is available on macOS only.');
    if (!allowedKeyName(name)) throw new Error('Choose a known provider key name.');
    if (!validKeyValue(value)) throw new Error('Paste the whole key: 8 to 512 characters, letters, digits and . _ ~ + / = : - only.');
    // Every token is restricted to unquoted-safe characters, so nothing needs escaping.
    await run(SECURITY, ['-i'], { ...quiet, input: `add-generic-password -U -s ${service} -a ${name} -l ${service}-${name} -w ${value}\n` });
    // Interactive mode does not report a failed command in its exit code: read it back.
    if (await read(name) !== value) throw new Error('The Keychain did not store the key. Check that your login keychain is unlocked, then try again.');
    await remember([...(await names()), name]);
    return { name, active: activate(name, value) };
  }
  async function remove(name) {
    if (!allowedKeyName(name)) throw new Error('Choose a known provider key name.');
    if (await supported()) await run(SECURITY, ['delete-generic-password', '-s', service, '-a', name], quiet);
    await remember((await names()).filter(saved => saved !== name));
    if (loaded.has(name)) { delete env[name]; loaded.delete(name); }
    return { name, removed: true };
  }
  async function status() {
    const saved = await names();
    return { supported: await supported(), saved, active: saved.filter(n => loaded.has(n)), fromTerminal: saved.filter(n => Object.hasOwn(env, n) && !loaded.has(n)) };
  }
  /** Load saved keys into this process at launch. Terminal exports win. */
  async function hydrate() {
    if (!await supported()) return { loaded: [] };
    const done = [];
    for (const name of await names()) {
      if (Object.hasOwn(env, name)) continue;
      const value = await read(name);
      if (value && activate(name, value)) done.push(name);
    }
    return { loaded: done };
  }
  /**
   * Run the user's login shell once and copy known provider keys into the
   * Keychain. Only names matching the provider catalog leave the shell, and
   * values are never returned to the caller.
   */
  async function importFromShell({ approved } = {}) {
    if (approved !== true) throw new Error('Approve running your login shell once to read provider keys.');
    if (!await supported()) throw new Error('Keychain storage is available on macOS only.');
    if (!shell || !shell.startsWith('/')) throw new Error('Your login shell could not be determined.');
    const marker = `NEXUS_KEYS_${randomUUID().replaceAll('-', '')}`;
    const pattern = `^(?:${keyBases().join('|')})(?:[2-9]|[1-9][0-9])?$`;
    const script = `const p=new RegExp(${JSON.stringify(pattern)});process.stdout.write(${JSON.stringify(marker)}+JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>p.test(k))))+${JSON.stringify(marker)})`;
    const quote = text => `'${String(text).replaceAll("'", `'\\''`)}'`;
    const result = await run(shell, ['-ilc', `${quote(node)} -e ${quote(script)}`], { timeoutMs: 20000, maxBytes: 500000,
      env: { HOME: userHome, USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: shell, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb', LANG: 'en_US.UTF-8' } });
    const output = String(result.stdout || ''), start = output.indexOf(marker), end = output.lastIndexOf(marker);
    if (start < 0 || end <= start) throw new Error('Your shell did not return its environment. Nothing was imported.');
    let found;
    try { found = JSON.parse(output.slice(start + marker.length, end)); } catch { throw new Error('Your shell returned an unreadable environment. Nothing was imported.'); }
    const imported = [], skipped = [];
    for (const [name, value] of Object.entries(found)) {
      if (!allowedKeyName(name) || !validKeyValue(value)) { skipped.push(name); continue; }
      await save(name, value); imported.push(name);
    }
    return { imported: imported.sort(), skipped: skipped.sort() };
  }
  return { supported, status, save, remove, hydrate, importFromShell, read };
}

export const keychain = createKeychain();
