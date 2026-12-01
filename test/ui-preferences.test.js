import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateAppearance, loadAppearance, saveAppearance, validateUiState, updateUiState, loadUiState, APPEARANCE_DEFAULTS } from '../src/ui-preferences.js';
import { startServer } from '../src/server.js';
import { defaults, installAgent } from '../src/agents.js';

async function dir(t, prefix = 'nexus-ui-prefs-') {
  const value = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(value, { recursive: true, force: true }));
  return value;
}

test('appearance accepts the eight themes, system, text sizes and motion, and nothing else', () => {
  for (const theme of ['system', 'midnight', 'nordic', 'graphite', 'ocean', 'forest', 'paper', 'aurora', 'contrast']) assert.equal(validateAppearance({ theme }).theme, theme);
  assert.deepEqual(validateAppearance({}), APPEARANCE_DEFAULTS);
  assert.equal(validateAppearance({ textSize: 18 }).textSize, 18);
  assert.throws(() => validateAppearance({ theme: 'dark' }), /theme/);
  assert.throws(() => validateAppearance({ textSize: 40 }), /textSize/);
  assert.throws(() => validateAppearance({ motion: 'fast' }), /motion/);
  assert.throws(() => validateAppearance({ script: 'x' }), /script/);
  assert.throws(() => validateAppearance([]), /object/);
});

test('appearance is saved in the person\'s home folder and survives a reload', async t => {
  const home = await dir(t);
  assert.deepEqual(await loadAppearance(home), APPEARANCE_DEFAULTS);
  await saveAppearance(home, { theme: 'ocean', textSize: 16, motion: 'reduce', terminal: 'classic' });
  assert.deepEqual(await loadAppearance(home), { theme: 'ocean', textSize: 16, motion: 'reduce', terminal: 'classic' });
  const file = path.join(home, '.nexus', 'preferences', 'appearance.json');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).theme, 'ocean');
  await writeFile(file, '{ not json');
  assert.deepEqual(await loadAppearance(home), APPEARANCE_DEFAULTS, 'a damaged file falls back to defaults');
});

test('project interface state is bounded and merges layout, sections and drafts', async t => {
  const root = await dir(t);
  await updateUiState(root, { lastView: 'home', layout: { sidebar: 260, sections: { tools: true } } });
  await updateUiState(root, { layout: { inspectorOpen: false, sections: { knowledge: true } }, drafts: { 'thread-1': 'unsent text' }, lastThread: 'thread-1' });
  let saved = await loadUiState(root);
  assert.deepEqual(saved.layout, { sidebar: 260, inspectorOpen: false, sections: { tools: true, knowledge: true } });
  assert.equal(saved.drafts['thread-1'], 'unsent text');
  await updateUiState(root, { drafts: { 'thread-1': '' } });
  saved = await loadUiState(root);
  assert.equal(saved.drafts['thread-1'], undefined, 'an empty draft is removed');
  assert.throws(() => validateUiState({ layout: { sidebar: 9999 } }), /sidebar/);
  assert.throws(() => validateUiState({ lastView: '../etc' }), /view/);
  assert.throws(() => validateUiState({ drafts: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`t${i}`, 'x'])) }), /30 drafts/);
  assert.throws(() => validateUiState({ drafts: { 't1': 'x'.repeat(20001) } }), /draft/i);
  assert.throws(() => validateUiState({ token: 'x' }), /token/);
});

test('servers started without a preferences home never write to one', async t => {
  const root = await dir(t), home = await dir(t, 'nexus-ui-home-');
  for (const agent of defaults) await installAgent(root, agent);
  const isolated = await startServer({ root, port: 0 }); t.after(() => isolated.close());
  const call = (app, route, method = 'GET', body) => fetch(new URL(app.url).origin + '/api/' + route, { method, headers: { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let response = await call(isolated, 'preferences', 'PUT', { appearance: { theme: 'aurora' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { appearance: { ...APPEARANCE_DEFAULTS, theme: 'aurora' }, persisted: false });
  assert.equal((await (await call(isolated, 'preferences')).json()).appearance.theme, 'aurora');
  assert.equal((await call(isolated, 'preferences', 'PUT', { appearance: { theme: 'neon' } })).status, 400);

  const real = await startServer({ root, port: 0, preferencesHome: home }); t.after(() => real.close());
  response = await call(real, 'preferences', 'PUT', { appearance: { theme: 'paper', textSize: 17 } });
  assert.equal((await response.json()).persisted, true);
  assert.equal(JSON.parse(await readFile(path.join(home, '.nexus', 'preferences', 'appearance.json'), 'utf8')).theme, 'paper');

  response = await call(real, 'ui-state', 'PATCH', { lastView: 'agents', layout: { dockOpen: true, dock: 300 } });
  assert.equal(response.status, 200);
  assert.deepEqual((await (await call(real, 'ui-state')).json()).layout, { dockOpen: true, dock: 300 });
  assert.equal((await call(real, 'ui-state', 'PATCH', { layout: { dock: 5 } })).status, 400);
});

test('a preferences folder that cannot be created reports an error instead of failing silently', async t => {
  const home = await dir(t);
  await mkdir(path.join(home, '.nexus'), { recursive: true });
  await writeFile(path.join(home, '.nexus', 'preferences'), 'a file where a folder is expected');
  await assert.rejects(saveAppearance(home, { theme: 'forest' }));
});
