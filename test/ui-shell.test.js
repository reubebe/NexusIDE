import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { THEMES, TEXT_PAIRS, NON_TEXT_PAIRS, contrast, SYSTEM_THEMES } from '../ui/themes.js';
import { resolveTheme } from '../ui/appearance.js';
import { layoutTeam, teamStepStates } from '../ui/teams.js';
import { startServer } from '../src/server.js';
import { defaults, installAgent } from '../src/agents.js';

const html = await readFile(new URL('../ui/index.html', import.meta.url), 'utf8');

test('all eight themes meet WCAG 2.2 AA for text and non-text contrast', () => {
  assert.equal(THEMES.length, 8);
  assert.deepEqual(THEMES.map(t => t.id), ['midnight', 'nordic', 'graphite', 'ocean', 'forest', 'paper', 'aurora', 'contrast']);
  for (const theme of THEMES) {
    for (const [fore, back] of TEXT_PAIRS) assert.ok(contrast(theme.tokens[fore], theme.tokens[back]) >= 4.5, `${theme.id}: ${fore} on ${back}`);
    for (const [fore, back] of NON_TEXT_PAIRS) assert.ok(contrast(theme.tokens[fore], theme.tokens[back]) >= 3, `${theme.id}: ${fore} against ${back}`);
  }
  // Every theme defines the same semantic tokens, so no view falls back to another theme's colour.
  const names = Object.keys(THEMES[0].tokens).sort();
  for (const theme of THEMES) assert.deepEqual(Object.keys(theme.tokens).sort(), names, theme.id);
  assert.equal(contrast('#000000', '#ffffff').toFixed(1), '21.0');
});

test('System follows macOS appearance with Midnight and Nordic Light', () => {
  assert.equal(resolveTheme('system', false).id, SYSTEM_THEMES.dark);
  assert.equal(resolveTheme('system', true).id, SYSTEM_THEMES.light);
  assert.equal(resolveTheme('ocean', true).id, 'ocean');
  assert.equal(resolveTheme('unknown', false).id, 'midnight');
});

test('team graphs place each step after everything it depends on', () => {
  const steps = [{ id: 'plan', agent: 'architect' }, { id: 'build', agent: 'coder', dependsOn: ['plan'] }, { id: 'review', agent: 'reviewer', dependsOn: ['plan'] }, { id: 'merge', agent: 'coder', dependsOn: ['build', 'review'] }];
  const layout = layoutTeam(steps);
  const at = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  assert.ok(at.plan.x < at.build.x && at.build.x === at.review.x && at.review.x < at.merge.x);
  assert.notEqual(at.build.y, at.review.y);
  assert.equal(layout.edges.length, 4);
  for (const { from, to } of layout.edges) assert.ok(from.x < to.x);
});

test('step states come only from recorded events and pending approvals', () => {
  const team = { name: 'relay', steps: [{ id: 'step-1', agent: 'architect' }, { id: 'step-2', agent: 'coder', dependsOn: ['step-1'] }, { id: 'step-3', agent: 'reviewer', dependsOn: ['step-2'] }] };
  const job = { id: 'job-1', status: 'running', team, events: [{ type: 'step-start', step: 'step-1' }, { type: 'step-finish', step: 'step-1', status: 'completed' }] };
  const approvals = [{ id: 'a1', job: 'job-1', request: { type: 'workflow', step: 'step-2' } }, { id: 'a2', job: 'other-job', request: { type: 'workflow', step: 'step-3' } }];
  assert.deepEqual(teamStepStates(job, approvals), { 'step-1': 'completed', 'step-2': 'waiting', 'step-3': 'queued' });
  assert.deepEqual(teamStepStates({ ...job, status: 'failed' }, []), { 'step-1': 'completed', 'step-2': 'blocked', 'step-3': 'blocked' });
  assert.deepEqual(teamStepStates({ ...job, status: 'cancelled', events: [...job.events, { type: 'step-start', step: 'step-2' }] }, []), { 'step-1': 'completed', 'step-2': 'cancelled', 'step-3': 'cancelled' });
  assert.deepEqual(teamStepStates({ ...job, events: [{ type: 'step-finish', step: 'step-1', status: 'not-a-state' }] }, []), { 'step-1': 'queued', 'step-2': 'queued', 'step-3': 'queued' });
});

test('the shell exposes the seven areas, every view, and accessible panels', () => {
  const tabs = [...html.matchAll(/data-tab="([a-z-]+)"/g)].map(m => m[1]);
  assert.equal(new Set(tabs).size, tabs.length, 'each view has one navigation button');
  for (const tab of tabs) assert.match(html, new RegExp(`<section id="${tab}" class="tab"`), `view ${tab}`);
  for (const area of ['Home', 'Conversations', 'Projects', 'Agents &amp; teams', 'Tasks &amp; runs', 'Knowledge', 'Tools', 'Settings']) assert.ok(html.includes(`<span class="nav-text">${area}</span>`), area);
  for (const [, controls] of html.matchAll(/role="tab"[^>]*aria-controls="([a-z-]+)"/g)) assert.match(html, new RegExp(`id="${controls}" role="tabpanel"`));
  for (const [, label] of html.matchAll(/role="separator"[^>]*aria-label="([^"]+)"/g)) assert.ok(label.startsWith('Resize'));
  assert.equal([...html.matchAll(/role="separator"/g)].length, 3);
  assert.match(html, /<a class="skip-link" href="#main-content">/);
  assert.match(html, /<main id="main-content" tabindex="-1">/);
  assert.match(html, /Offline demo \(scripted, not live AI\)/);
  assert.match(html, /<h1 id="home-title">Your agents\. Your models\. One workspace\.<\/h1>/);
});

test('the dashboard serves the shell modules and Design A brand files', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-shell-assets-')); t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  const app = await startServer({ root, port: 0 }); t.after(() => app.close());
  const origin = new URL(app.url).origin;
  for (const asset of ['/shell.js', '/home.js', '/teams.js', '/themes.js', '/appearance.js', '/brand/nexus-symbol.svg', '/brand/nexus-symbol-light.svg', '/brand/nexus-symbol-mono.svg']) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200, asset);
    if (asset.endsWith('.svg')) assert.match(await response.text(), /Four folded paths converge/);
  }
});

test('team step details show recorded model, tokens and time, and leave out what was not recorded', async () => {
  const { stepDetailText } = await import('../ui/teams.js');
  const now = Date.parse('2026-12-02T10:01:00.000Z');
  assert.equal(stepDetailText({ model: 'qwen3:8b', input: 1000, output: 284, startedAt: '2026-12-02T10:00:00.000Z', finishedAt: '2026-12-02T10:00:42.000Z' }, 'completed', now), 'qwen3:8b · 1,284 tokens · 42 s');
  assert.equal(stepDetailText({ model: 'qwen3:8b', input: 10, output: 5, startedAt: '2026-12-02T09:59:00.000Z', lastAt: '2026-12-02T10:00:30.000Z' }, 'running', now), 'qwen3:8b · 15 tokens so far · running 2 min 0 s · last activity 30 s ago');
  assert.equal(stepDetailText({ model: 'gpt-x', input: 0, output: 0, usageReported: false }, 'completed', now), 'gpt-x · usage not reported');
  assert.equal(stepDetailText(undefined, 'queued', now), '');
});

test('the run meter shows context, tokens, cost and time from recorded events only', async () => {
  const { meterFrom, meterText } = await import('../ui/meter.js');
  const meter = meterFrom([
    { type: 'model-request', at: '2026-12-08T10:00:00.000Z', context: { chars: 19200, limit: 160000 } },
    { type: 'model-response', at: '2026-12-08T10:00:20.000Z', totals: { input: 1000, output: 284, reported: true }, cost: 0.0021 },
  ]);
  assert.equal(meterText(meter, { now: Date.parse('2026-12-08T10:00:42.000Z') }), 'Context 12% (19k of 160k characters) · 1,284 tokens · about $0.0021 · 42 s so far');
  assert.equal(meterText({ ...meter, finishedAt: meter.lastAt }, { running: false }), 'Context 12% (19k of 160k characters) · 1,284 tokens · about $0.0021 · 20 s');
  assert.equal(meterText(meterFrom([{ type: 'model-response', at: '2026-12-08T10:00:00.000Z', totals: { input: 0, output: 0, reported: false }, cost: null }]), { now: Date.parse('2026-12-08T10:00:05.000Z') }), 'Tokens not reported · 5 s so far');
  assert.equal(meterText(undefined), '');
});
