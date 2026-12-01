import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createKeychain, allowedKeyName, validKeyValue, keyBases } from '../src/keychain.js';
import { startServer } from '../src/server.js';

// A fake `security` tool backed by a Map. It records every invocation so the
// tests can check that secrets travel on stdin, never as process arguments.
function fakeSecurity() {
  const items = new Map(), calls = [];
  const run = async (command, args, options = {}) => {
    calls.push({ command, args, input: options.input, env: options.env });
    if (args[0] === '-i') {
      const match = /^add-generic-password -U -s (\S+) -a (\S+) -l \S+ -w (\S+)\n$/.exec(options.input || '');
      if (match) items.set(`${match[1]}/${match[2]}`, match[3]);
      return { code: 0, stdout: 'security> ', stderr: '' };
    }
    const service = args[args.indexOf('-s') + 1], account = args[args.indexOf('-a') + 1], key = `${service}/${account}`;
    if (args[0] === 'find-generic-password') return items.has(key) ? { code: 0, stdout: items.get(key) + '\n' } : { code: 44, stdout: '' };
    if (args[0] === 'delete-generic-password') return { code: items.delete(key) ? 0 : 44, stdout: '' };
    return { code: 1, stdout: '' };
  };
  return { run, items, calls };
}

async function home(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nexus-keychain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('only provider key names and plausible key values are accepted', () => {
  assert.ok(keyBases().includes('ANTHROPIC_API_KEY') && keyBases().includes('GEMINI_API_KEY') && keyBases().includes('BRAVE_SEARCH_API_KEY'));
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY2', 'GEMINI_API_KEY99', 'BRAVE_SEARCH_API_KEY']) assert.equal(allowedKeyName(name), true, name);
  for (const name of ['PATH', 'HOME', 'ANTHROPIC_API_KEY1', 'ANTHROPIC_API_KEY100', 'anthropic_api_key', 'NEXUS_VAULT_PASSWORD']) assert.equal(allowedKeyName(name), false, name);
  assert.equal(validKeyValue('sk-ant-abc123_DEF.456'), true);
  for (const value of ['short', 'has space inside key', 'quote"inside-key', 'your-key-here', 'x'.repeat(513)]) assert.equal(validKeyValue(value), false, value);
});

test('saving uses stdin, reads the key back, activates it unless the terminal set it, and removal clears it', async t => {
  const security = fakeSecurity(), env = { GEMINI_API_KEY: 'terminal-gemini-value-1234' };
  const kc = createKeychain({ run: security.run, platform: 'darwin', home: await home(t), env });
  await assert.rejects(kc.save('PATH', 'abcdefgh1234'), /known provider key name/);
  await assert.rejects(kc.save('ANTHROPIC_API_KEY', 'has spaces in it'), /Paste the whole key/);
  const saved = await kc.save('ANTHROPIC_API_KEY', 'sk-ant-test-value-123456');
  assert.deepEqual(saved, { name: 'ANTHROPIC_API_KEY', active: true });
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test-value-123456');
  const add = security.calls.find(c => c.args[0] === '-i');
  assert.ok(!add.args.join(' ').includes('sk-ant-test-value-123456'), 'the key must not appear in process arguments');
  assert.match(add.input, /-w sk-ant-test-value-123456\n$/);
  assert.equal(add.env.HOME, os.homedir(), 'the security tool always uses the real home folder');
  // A key exported in the launching terminal wins for this session.
  assert.deepEqual(await kc.save('GEMINI_API_KEY', 'keychain-gemini-value-1234'), { name: 'GEMINI_API_KEY', active: false });
  assert.equal(env.GEMINI_API_KEY, 'terminal-gemini-value-1234');
  assert.deepEqual(await kc.status(), { supported: true, saved: ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY'], active: ['ANTHROPIC_API_KEY'], fromTerminal: ['GEMINI_API_KEY'] });
  await kc.remove('ANTHROPIC_API_KEY');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  await kc.remove('GEMINI_API_KEY');
  assert.equal(env.GEMINI_API_KEY, 'terminal-gemini-value-1234', 'removing a saved key never clears a terminal export');
});

test('a save that the Keychain did not store is reported, and other platforms are refused', async t => {
  const broken = async (command, args) => args[0] === '-i' ? { code: 0, stdout: '' } : { code: 44, stdout: '' };
  await assert.rejects(createKeychain({ run: broken, platform: 'darwin', home: await home(t), env: {} }).save('OPENAI_API_KEY', 'sk-openai-value-1234'), /did not store/);
  const linux = createKeychain({ run: fakeSecurity().run, platform: 'linux', home: await home(t), env: {} });
  await assert.rejects(linux.save('OPENAI_API_KEY', 'sk-openai-value-1234'), /macOS only/);
  assert.deepEqual(await linux.hydrate(), { loaded: [] });
});

test('launch loads saved keys only where the terminal did not set them', async t => {
  const security = fakeSecurity(), dir = await home(t);
  await createKeychain({ run: security.run, platform: 'darwin', home: dir, env: {} }).save('ANTHROPIC_API_KEY', 'sk-ant-launch-value-123');
  await createKeychain({ run: security.run, platform: 'darwin', home: dir, env: {} }).save('XAI_API_KEY', 'xai-launch-value-12345');
  const env = { XAI_API_KEY: 'terminal-xai-value-123' };
  assert.deepEqual(await createKeychain({ run: security.run, platform: 'darwin', home: dir, env }).hydrate(), { loaded: ['ANTHROPIC_API_KEY'] });
  assert.deepEqual([env.ANTHROPIC_API_KEY, env.XAI_API_KEY], ['sk-ant-launch-value-123', 'terminal-xai-value-123']);
});

test('shell import needs approval, reads only marked output, and keeps values out of the result', async t => {
  const security = fakeSecurity();
  let shellCall;
  const run = async (command, args, options) => {
    if (command !== '/bin/zsh') return security.run(command, args, options);
    shellCall = { args, env: options.env };
    const marker = /process\.stdout\.write\("(NEXUS_KEYS_[a-f0-9]+)"/.exec(args[1])[1];
    return { code: 0, stdout: `oh-my-zsh banner\n${marker}${JSON.stringify({ ANTHROPIC_API_KEY2: 'sk-ant-imported-1234567', GEMINI_API_KEY: 'your-key-here' })}${marker}\n` };
  };
  const env = {}, kc = createKeychain({ run, platform: 'darwin', home: await home(t), env, shell: '/bin/zsh', node: '/opt/node path/bin/node' });
  await assert.rejects(kc.importFromShell({}), /Approve/);
  assert.equal(shellCall, undefined);
  const result = await kc.importFromShell({ approved: true });
  assert.deepEqual(result, { imported: ['ANTHROPIC_API_KEY2'], skipped: ['GEMINI_API_KEY'] });
  assert.ok(!JSON.stringify(result).includes('sk-ant-imported'));
  assert.equal(env.ANTHROPIC_API_KEY2, 'sk-ant-imported-1234567');
  assert.equal(shellCall.args[0], '-ilc');
  assert.match(shellCall.args[1], /^'\/opt\/node path\/bin\/node' -e '/);
  assert.ok(!('ANTHROPIC_API_KEY' in shellCall.env), 'the shell starts without provider keys from this process');
  const noMarker = createKeychain({ run: async () => ({ code: 0, stdout: 'nothing useful' }), platform: 'darwin', home: await home(t), env: {}, shell: '/bin/zsh' });
  await assert.rejects(noMarker.importFromShell({ approved: true }), /did not return its environment/);
});

test('the dashboard key routes return names only', async t => {
  const security = fakeSecurity(), dir = await home(t), env = {};
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-keychain-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = await startServer({ root, port: 0, keychain: createKeychain({ run: security.run, platform: 'darwin', home: dir, env }) });
  t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const call = async (route, method = 'GET', data) => { const res = await fetch(`${origin}/api/${route}`, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: res.status, text: await res.text() }; };
  const saved = await call('keys', 'PUT', { name: 'DEEPSEEK_API_KEY', value: 'sk-deepseek-value-9876' });
  assert.equal(saved.status, 200);
  assert.ok(!saved.text.includes('sk-deepseek-value-9876'));
  const listed = await call('keys');
  assert.ok(!listed.text.includes('sk-deepseek-value-9876'));
  assert.deepEqual(JSON.parse(listed.text).saved, ['DEEPSEEK_API_KEY']);
  assert.equal((await call('keys', 'PUT', { name: 'DEEPSEEK_API_KEY', value: 'sk-deepseek-value-9876', extra: 1 })).status, 400);
  assert.equal((await call('keys/import-shell', 'POST', {})).status, 400);
  assert.equal((await call('keys/DEEPSEEK_API_KEY', 'DELETE')).status, 200);
  assert.deepEqual(JSON.parse((await call('keys')).text).saved, []);
});
