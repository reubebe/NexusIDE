// Interface preferences. Appearance belongs to the person, so it follows them
// between projects and lives in their home folder. Layout, the last view and
// unsent drafts belong to one project and stay in that project's local state.
// The desktop web view keeps no browser storage between launches, so these
// files are what make the choices persist. Nothing here leaves this computer.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { readState, writeState } from './state.js';

export const THEME_IDS = Object.freeze(['system', 'midnight', 'nordic', 'graphite', 'ocean', 'forest', 'paper', 'aurora', 'contrast']);
export const TEXT_SIZES = Object.freeze([14, 15, 16, 17, 18]);
export const APPEARANCE_DEFAULTS = Object.freeze({ theme: 'system', textSize: 15, motion: 'system', terminal: 'theme' });

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const appearanceRules = {
  theme: value => THEME_IDS.includes(value),
  textSize: value => TEXT_SIZES.includes(value),
  motion: value => ['system', 'reduce', 'full'].includes(value),
  terminal: value => ['theme', 'classic'].includes(value),
};

export function validateAppearance(input) {
  if (!isObject(input)) throw new Error('Appearance settings must be an object.');
  const value = { ...APPEARANCE_DEFAULTS };
  for (const [key, setting] of Object.entries(input)) {
    if (!Object.hasOwn(appearanceRules, key) || !appearanceRules[key](setting)) throw new Error(`Unsupported appearance setting: ${key}.`);
    value[key] = setting;
  }
  return value;
}

const appearanceFile = home => path.join(home || os.homedir(), '.nexus', 'preferences', 'appearance.json');

export async function loadAppearance(home) {
  try { return validateAppearance(JSON.parse(await readFile(appearanceFile(home), 'utf8'))); }
  // A missing or unreadable preference file falls back to defaults instead of
  // blocking the workspace; the next save replaces it.
  catch { return { ...APPEARANCE_DEFAULTS }; }
}

export async function saveAppearance(home, input) {
  const value = validateAppearance(input), file = appearanceFile(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temporary, file);
  return value;
}

// Project UI state: bounded so a misbehaving page cannot grow it without limit.
const VIEW = /^[a-z][a-z-]{0,39}$/, THREAD = /^[A-Za-z0-9-]{1,80}$/, SECTION = /^[a-z][a-z-]{0,29}$/;
const MAX_DRAFTS = 30, MAX_DRAFT = 20000;
const between = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
const layoutRules = {
  sidebar: value => between(value, 180, 360),
  sidebarCollapsed: value => typeof value === 'boolean',
  inspector: value => between(value, 240, 520),
  inspectorOpen: value => typeof value === 'boolean',
  inspectorTab: value => ['activity', 'team', 'context'].includes(value),
  dock: value => between(value, 120, 720),
  dockOpen: value => typeof value === 'boolean',
  focus: value => typeof value === 'boolean',
  sections: value => isObject(value) && Object.keys(value).length <= 12 && Object.entries(value).every(([key, open]) => SECTION.test(key) && typeof open === 'boolean'),
};

export function validateUiState(input) {
  if (!isObject(input)) throw new Error('Interface state must be an object.');
  const value = {};
  for (const [key, setting] of Object.entries(input)) {
    if (key === 'lastView') { if (typeof setting !== 'string' || !VIEW.test(setting)) throw new Error('Invalid last view.'); value.lastView = setting; }
    else if (key === 'lastThread') { if (setting !== null && (typeof setting !== 'string' || !THREAD.test(setting))) throw new Error('Invalid conversation id.'); value.lastThread = setting; }
    else if (key === 'onboarding') { if (!['open', 'skipped', 'done'].includes(setting)) throw new Error('Invalid setup state.'); value.onboarding = setting; }
    else if (key === 'environment') { if (!['development', 'research', 'creative', 'general'].includes(setting)) throw new Error('Invalid working environment.'); value.environment = setting; }
    else if (key === 'homeDraft') { if (typeof setting !== 'string' || setting.length > MAX_DRAFT) throw new Error('Draft is too long.'); value.homeDraft = setting; }
    else if (key === 'drafts') {
      if (!isObject(setting) || Object.keys(setting).length > MAX_DRAFTS) throw new Error(`Keep at most ${MAX_DRAFTS} drafts.`);
      for (const [thread, text] of Object.entries(setting)) if (!THREAD.test(thread) || typeof text !== 'string' || text.length > MAX_DRAFT) throw new Error('Invalid draft.');
      value.drafts = { ...setting };
    } else if (key === 'layout') {
      if (!isObject(setting)) throw new Error('Layout must be an object.');
      for (const [name, part] of Object.entries(setting)) if (!Object.hasOwn(layoutRules, name) || !layoutRules[name](part)) throw new Error(`Unsupported layout setting: ${name}.`);
      value.layout = { ...setting };
    } else throw new Error(`Unsupported interface setting: ${key}.`);
  }
  return value;
}

export async function loadUiState(root) {
  try { return validateUiState(await readState(root, 'ui', 'state.json', {})); }
  catch { return {}; }
}

// Merge a partial update. Layout and drafts merge one level deep; an empty
// draft removes that conversation's draft.
export async function updateUiState(root, patch) {
  const update = validateUiState(patch), current = await loadUiState(root), next = { ...current, ...update };
  if (update.layout) next.layout = { ...current.layout, ...update.layout, ...(update.layout.sections ? { sections: { ...current.layout?.sections, ...update.layout.sections } } : {}) };
  if (update.drafts) {
    const drafts = { ...current.drafts, ...update.drafts };
    for (const [thread, text] of Object.entries(drafts)) if (!text) delete drafts[thread];
    const kept = Object.entries(drafts).slice(-MAX_DRAFTS);
    next.drafts = Object.fromEntries(kept);
  }
  const value = validateUiState(next);
  await writeState(root, 'ui', 'state.json', value);
  return value;
}
