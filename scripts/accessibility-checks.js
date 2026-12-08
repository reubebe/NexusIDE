import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { saveConfig } from '../src/config.js';

// Uses the existing disposable browser/project. The model is deterministic and
// loopback-only; this verifies interaction and permission behavior, not AI quality.
export async function checkAccessibility({ evaluate, send, until, root, checks = [] }) {
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  };
  await evaluate(`document.getElementById('command-trigger').focus(); document.getElementById('command-trigger').click()`);
  await until(`document.activeElement.getAttribute('aria-label') === 'Search commands'`);
  await key('Tab', 'Tab', 9, 8);
  assert.equal(await evaluate(`document.activeElement.closest('dialog')?.open`), true, 'Shift-Tab must stay inside the modal.');
  await key('Escape', 'Escape', 27);
  assert.deepEqual(await evaluate(`({open:document.querySelector('dialog').open, focus:document.activeElement.id})`), { open: false, focus: 'command-trigger' });
  checks.push('palette-keyboard-dismissal-and-focus-return');
  await evaluate(`document.getElementById('command-trigger').click(); const search = document.querySelector('.command-palette input'); search.value = 'Files'; search.dispatchEvent(new Event('input'));`);
  assert.match(await evaluate(`document.getElementById('command-status').textContent`), /^1 matching item\b/);
  await key('ArrowDown', 'ArrowDown', 40); await key('Enter', 'Enter', 13);
  await until(`!document.getElementById('files').hidden`);
  assert.equal(await evaluate(`document.activeElement === document.querySelector('#files h1')`), true);
  checks.push('palette-filter-selection-and-destination-focus');

  // Exercise concurrent arrivals and delayed resolution on the real component.
  const stable = await evaluate(`(async () => {
    const {createApprovalView} = await import('/approvals.js');
    const host = document.createElement('div'); document.body.append(host);
    const container=document.createElement('div'), summary=document.createElement('p'), review=document.createElement('button'), fallback=document.createElement('p'); fallback.tabIndex=-1;
    host.append(container,summary,review,fallback);
    let calls=0, finish;
    const render=createApprovalView({container,summary,review,fallback,showWorkspace:()=>{},notice:()=>{},decide:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}});
    const a={id:'first',request:{path:'first.txt'}}, b={id:'second',request:{path:'second.txt'}};
    render([a]); const button=container.querySelector('button'); button.focus(); render([a,b]);
    const kept=document.activeElement===button && container.querySelector('button')===button;
    button.click(); button.click(); const pendingFocus=document.activeElement===button;
    render([b]); const moved=document.activeElement===container.querySelector('h3'); finish(); await Promise.resolve();
    render([]); const finalFocus=document.activeElement===fallback;
    host.remove(); return {kept,pendingFocus,moved,finalFocus,calls};
  })()`);
  assert.deepEqual(stable, { kept: true, pendingFocus: true, moved: true, finalFocus: true, calls: 1 });
  checks.push('approval-arrivals-preserve-focus-and-pending-decisions-submit-once');

  const model = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const request = JSON.parse(text), done = request.messages.some(m => m.role === 'tool');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: done ? { content: 'Fixture finished.' } : { tool_calls: [{ id: 'approval-fixture', function: { name: 'write_file', arguments: JSON.stringify({ path: 'approval-fixture.txt', content: 'approved fixture\n' }) } }] } }] }));
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  try {
    await saveConfig(root, { version: 1, providers: { fixture: { kind: 'compatible', model: 'test', baseUrl: `http://127.0.0.1:${model.address().port}/v1` } }, routes: { default: 'fixture' }, mcp: {} });
    for (const outcome of ['decline', 'approve', 'cancel']) {
      await evaluate(`document.querySelector('[data-tab="workspace"]').click(); document.getElementById('agent-select').value='coder'; document.getElementById('task').value='Write the synthetic approval fixture'; document.getElementById('demo').checked=false; document.getElementById('run-form').requestSubmit(); document.querySelector('[data-tab="agents"]').click(); document.getElementById('agent-editor').focus();`);
      await until(`!document.getElementById('review-approvals').hidden`);
      assert.equal(await evaluate(`document.activeElement.id`), 'agent-editor', 'Approval arrival must not steal editor focus.');
      assert.match(await evaluate(`document.getElementById('approval-status').textContent`), /1 approval request/);
      await evaluate(`document.getElementById('review-approvals').click()`);
      assert.equal(await evaluate(`document.activeElement === document.querySelector('#approvals h3')`), true);
      if (outcome === 'cancel') await evaluate(`document.getElementById('cancel').click()`);
      else await evaluate(`{ const button = document.querySelector('#approvals button[aria-label^="${outcome === 'approve' ? 'Approve' : 'Decline'}"]'); button.focus(); button.click(); }`);
      await until(`document.getElementById('review-approvals').hidden && !document.getElementById('task-status').textContent.startsWith('Running') && !document.getElementById('task-status').textContent.startsWith('Waiting')`);
      const status = await evaluate(`document.getElementById('task-status').textContent`);
      assert.match(status, outcome === 'approve' ? /^Execution finished/ : outcome === 'decline' ? /^Failed/ : /^Cancelled/);
      if (outcome !== 'cancel') assert.equal(await evaluate(`document.activeElement.id`), 'task-status');
      if (outcome === 'decline') await assert.rejects(readFile(path.join(root, 'approval-fixture.txt')), { code: 'ENOENT' });
      else assert.equal(await readFile(path.join(root, 'approval-fixture.txt'), 'utf8'), 'approved fixture\n');
      checks.push(`real-runtime-approval-${outcome}-status-and-side-effects`);
    }
  } finally { await new Promise(resolve => model.close(resolve)); }

  // Keyboard-only conversation (offline demo): Enter sends from the composer,
  // Shift+Enter adds a line, the reply exposes named controls and Stop hides
  // once the reply finishes.
  await evaluate(`document.querySelector('[data-tab="chat"]').click(); document.getElementById('chat-demo').checked = true;`);
  await until(`!document.getElementById('chat').hidden && !document.getElementById('chat-send').disabled`);
  // With no saved profiles the list must still be usable and say why it is short.
  const header = await evaluate(`({ disabled: document.getElementById('chat-profile').disabled, options: [...document.getElementById('chat-profile').options].map(o => o.textContent),
    note: document.getElementById('chat-profile-note').hidden ? '' : document.getElementById('chat-profile-note-text').textContent })`);
  assert.equal(header.disabled, false, 'Model profile must be usable before the first message.');
  assert.deepEqual(header.options, ['Agent route (no model set up)']);
  assert.match(header.note, /no saved model profiles/);
  // Choosing a profile before the first message starts the conversation with it.
  await saveConfig(root, { version: 1, providers: { 'local-fixture': { kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:9/v1' } }, routes: {}, mcp: {} });
  await evaluate(`document.querySelector('[data-tab="workspace"]').click(); document.querySelector('[data-tab="chat"]').click()`);
  await until(`[...document.getElementById('chat-profile').options].some(o => o.value === 'local-fixture')`);
  assert.equal(await evaluate(`document.querySelectorAll('#chat-threads [aria-current="true"]').length`), 0);
  await evaluate(`{ const s = document.getElementById('chat-profile'); s.value = 'local-fixture'; s.dispatchEvent(new Event('change')); }`);
  await until(`(document.getElementById('chat-profile').value === 'local-fixture' && document.querySelector('#chat-threads [aria-current="true"]')) || !document.getElementById('chat-consent').hidden`);
  if (await evaluate(`!document.getElementById('chat-consent').hidden`)) await evaluate(`document.getElementById('chat-consent-confirm').click()`);
  await until(`document.getElementById('chat-profile').value === 'local-fixture' && Boolean(document.querySelector('#chat-threads [aria-current="true"]')) && document.getElementById('chat-profile-note').hidden`);
  await evaluate(`{ const input = document.getElementById('chat-input'); input.focus(); input.value = 'Keyboard-only question'; input.dispatchEvent(new Event('input')); }`);
  await key('Enter', 'Enter', 13, 8);
  assert.match(await evaluate(`document.getElementById('chat-input').value`), /\n$/, 'Shift+Enter must add a line, not send.');
  await key('Enter', 'Enter', 13);
  await until(`[...document.querySelectorAll('#chat-log .chat-turn.assistant .chat-badge')].some(badge => badge.textContent === 'Completed')`);
  const chat = await evaluate(`({ turns: document.querySelectorAll('#chat-log .chat-turn').length, input: document.getElementById('chat-input').value, focus: document.activeElement.id,
    actions: [...document.querySelectorAll('#chat-log .chat-turn-actions button')].map(b => b.textContent), stopHidden: document.getElementById('chat-stop').hidden,
    thread: document.querySelector('#chat-threads [aria-current="true"]')?.textContent || '' })`);
  assert.equal(chat.turns, 2);
  assert.equal(chat.input, '');
  assert.equal(chat.focus, 'chat-input', 'Focus stays in the composer after sending.');
  assert.ok(chat.actions.some(text => text.startsWith('Evidence')) && chat.actions.includes('Run record'));
  assert.equal(chat.stopHidden, true);
  assert.match(chat.thread, /Keyboard-only question/);
  checks.push('chat-keyboard-send-newline-and-reply-controls');

  // Evidence pane: find-sources form, run graph diagram and review shortcut by keyboard.
  const press = async label => {
    assert.equal(await evaluate(`{ const b = [...document.querySelectorAll('#chat-evidence-body button, #chat-log button')].find(b => b.textContent.startsWith(${JSON.stringify(label)})); b ? (b.focus(), true) : false }`), true, `${label} button missing`);
    await key('Enter', 'Enter', 13);
  };
  await press('Evidence');
  await until(`[...document.querySelectorAll('#chat-evidence-body button')].some(b => b.textContent === 'Find sources…')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#chat-evidence-body button')].some(b => b.textContent.startsWith('Request independent review (reviewer)'))`), true, 'Review shortcut must name the reviewing agent.');
  await press('Find sources');
  await until(`document.activeElement?.closest('.evidence-form') && document.activeElement.tagName === 'INPUT'`);
  const form = await evaluate(`({ unlabeled: [...document.querySelectorAll('.evidence-form input, .evidence-form select, .evidence-form textarea')].filter(e => !e.labels?.length).length,
    consentRequired: document.querySelector('.evidence-form input[type=checkbox]').required, query: document.activeElement.value })`);
  assert.deepEqual([form.unlabeled, form.consentRequired], [0, true]);
  assert.match(form.query, /Keyboard-only question/);
  await press('Cancel');
  await until(`[...document.querySelectorAll('#chat-evidence-body button')].some(b => b.textContent === 'Run graph')`);
  await press('Run graph');
  await until(`Boolean(document.querySelector('#chat-evidence-body svg.run-graph-svg'))`);
  const graph = await evaluate(`{ const svg = document.querySelector('#chat-evidence-body svg.run-graph-svg'); const ids = svg.getAttribute('aria-labelledby').split(' ');
    ({ role: svg.getAttribute('role'), title: document.getElementById(ids[0])?.textContent, desc: document.getElementById(ids[1])?.textContent, boxes: svg.querySelectorAll('.graph-box').length,
       listItems: document.querySelectorAll('#chat-evidence-body .run-graph li').length, open: document.querySelector('#chat-evidence-body .run-graph-details').open }) }`);
  assert.equal(graph.role, 'img');
  assert.match(graph.title, /^Run graph for reply/);
  assert.match(graph.desc, /step/);
  assert.ok(graph.boxes >= 1 && graph.boxes === graph.listItems && graph.open);
  checks.push('chat-evidence-find-sources-graph-and-review-by-keyboard');

  // Code map without a codegraph connection says so and offers the setup path.
  await evaluate(`document.querySelector('[data-tab="code-map"]').click()`);
  await until(`document.getElementById('code-map-status').textContent.includes('codebase-memory-mcp')`);
  const codeMap = await evaluate(`({ option: document.getElementById('code-map-project').options[0].textContent, setup: !document.getElementById('code-map-setup').hidden })`);
  assert.deepEqual(codeMap, { option: 'Not set up for this project', setup: true });
  // Set up Code map by keyboard with a stand-in executable: checked, never run here.
  const stub = path.join(path.dirname(root), 'cbm-tools', 'codebase-memory-mcp');
  await mkdir(path.dirname(stub), { recursive: true });
  await writeFile(stub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await evaluate(`document.getElementById('code-map-setup').focus()`);
  await key('Enter', 'Enter', 13);
  await until(`!document.getElementById('code-map-setup-panel').hidden`);
  const panel = await evaluate(`({ unlabeled: [...document.querySelectorAll('#code-map-setup-panel input, #code-map-setup-panel select')].filter(e => !e.labels?.length).length,
    consentDisabled: document.getElementById('code-map-setup-approved').disabled, configureDisabled: document.getElementById('code-map-configure').disabled })`);
  assert.deepEqual(panel, { unlabeled: 0, consentDisabled: true, configureDisabled: true });
  await evaluate(`{ const input = document.getElementById('code-map-exe'); input.value = ${JSON.stringify(stub)}; input.dispatchEvent(new Event('input')); document.getElementById('code-map-check').focus(); }`);
  await key('Enter', 'Enter', 13);
  await until(`document.getElementById('code-map-exe-info').textContent.includes('SHA-256') && !document.getElementById('code-map-setup-approved').disabled`);
  assert.match(await evaluate(`document.getElementById('code-map-setup-consent-text').textContent`), /I approve running .*codebase-memory-mcp \(SHA-256 [a-f0-9]{12}…\)/);
  await evaluate(`{ const box = document.getElementById('code-map-setup-approved'); box.focus(); box.click(); document.getElementById('code-map-configure').focus(); }`);
  await key('Enter', 'Enter', 13);
  await until(`document.getElementById('code-map-setup-panel').hidden && document.getElementById('code-map-status').textContent.startsWith('Code map is set up')`);
  await evaluate(`{ const box = document.getElementById('code-map-approved'); box.focus(); box.click(); }`);
  assert.deepEqual(await evaluate(`({ build: document.getElementById('code-map-build').disabled, load: document.getElementById('code-map-connect').disabled, command: document.getElementById('code-map-command').textContent.includes('SHA-256') })`), { build: false, load: false, command: true });
  checks.push('empty-profile-and-code-map-states-explain-setup');

  // Connections: the Keychain panel is labelled and never shows a key value.
  await evaluate(`document.querySelector('[data-tab="settings"]').click()`);
  await until(`document.getElementById('provider-keys-saved').children.length > 0 || !document.getElementById('provider-keys-unsupported').hidden`);
  await evaluate(`document.querySelector('#provider-keys summary').focus()`);
  await key('Enter', 'Enter', 13);
  const keysPanel = await evaluate(`({ open: document.getElementById('provider-keys').open, unlabeled: [...document.querySelectorAll('#provider-keys input')].filter(e => !e.labels?.length).length,
    password: document.getElementById('provider-keys-value').type, importConfirmHidden: document.getElementById('provider-keys-import-confirm').hidden })`);
  assert.deepEqual(keysPanel, { open: true, unlabeled: 0, password: 'password', importConfirmHidden: true });
  checks.push('keychain-panel-labelled-and-masked');

  // Tasks: "Use several agents" is keyboard operable, labelled, and numbers agents in tick order.
  await evaluate(`document.querySelector('[data-tab="workspace"]').click()`);
  await until(`document.querySelectorAll('#team-agents input').length >= 2`);
  await evaluate(`document.getElementById('use-team').focus()`);
  await key(' ', 'Space', 32);
  await until(`!document.getElementById('team-picker').hidden`);
  await evaluate(`{ const boxes = document.querySelectorAll('#team-agents input'); boxes[1].click(); boxes[0].click(); }`);
  const picker = await evaluate(`({ unlabeled: [...document.querySelectorAll('#team-picker input')].filter(e => !e.labels?.length).length, selectDisabled: document.getElementById('agent-select').disabled,
    order: [...document.querySelectorAll('#team-agents .team-order')].map(e => e.textContent).filter(Boolean).join(','), arrow: document.getElementById('team-hint').textContent.includes('→') })`);
  assert.deepEqual(picker, { unlabeled: 0, selectDisabled: true, order: '2,1', arrow: true });
  await evaluate(`{ document.querySelectorAll('#team-agents input:checked').forEach(box => box.click()); document.getElementById('use-team').click(); }`);
  checks.push('several-agents-picker-labelled-and-ordered');

  // Agents: New agent opens a labelled form by keyboard, creates the agent and opens it in the editor.
  await evaluate(`document.querySelector('[data-tab="agents"]').click()`);
  await until(`!document.getElementById('agents').hidden`);
  await evaluate(`document.getElementById('new-agent').focus()`);
  await key('Enter', 'Enter', 13);
  await until(`!document.getElementById('agent-builder').hidden`);
  const builder = await evaluate(`({ focused: document.activeElement?.id, expanded: document.getElementById('new-agent').getAttribute('aria-expanded'), unlabeled: [...document.querySelectorAll('#agent-builder input, #agent-builder textarea')].filter(e => !e.labels?.length).length })`);
  assert.deepEqual(builder, { focused: 'new-agent-name', expanded: 'true', unlabeled: 0 });
  await evaluate(`{ document.getElementById('new-agent-name').value = 'a11y-writer'; document.getElementById('new-agent-instructions').value = 'Summarise the files you are given.'; document.getElementById('agent-builder').requestSubmit(); }`);
  await until(`[...document.querySelectorAll('#agent-cards h3')].some(h => h.textContent === 'a11y-writer') && JSON.parse(document.getElementById('agent-editor').value || '{}').name === 'a11y-writer' && document.activeElement?.id === 'new-agent'`);
  checks.push('new-agent-form-labelled-creates-and-opens-agent');

  // Files reach the page's file fields the way a person's choice in the file panel does.
  const setFiles = async (selector, files) => {
    const { root: documentNode } = await send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await send('DOM.querySelector', { nodeId: documentNode.nodeId, selector });
    await send('DOM.setFileInputFiles', { nodeId, files });
  };

  // Agents: a downloaded agent file is previewed with its grants off, then added.
  const agentFile = path.join(root, 'downloaded-reviewer.md');
  await writeFile(agentFile, '---\nname: Downloaded Reviewer\ntools: Read, Edit\n---\nReview changes and report problems with file references.\n');
  await setFiles('#import-agent-file', [agentFile]);
  await until(`!document.getElementById('agent-import').hidden`);
  const importer = await evaluate(`({ focused: document.activeElement?.id, name: document.getElementById('agent-import-name').value, write: document.getElementById('agent-import-write').checked, execute: document.getElementById('agent-import-execute').checked, notes: document.getElementById('agent-import-notes').children.length, unlabeled: [...document.querySelectorAll('#agent-import input')].filter(e => !e.labels?.length).length })`);
  assert.deepEqual(importer, { focused: 'agent-import-name', name: 'downloaded-reviewer', write: false, execute: false, notes: 1, unlabeled: 0 });
  await evaluate(`document.getElementById('agent-import').requestSubmit()`);
  await until(`[...document.querySelectorAll('#agent-cards h3')].some(h => h.textContent === 'downloaded-reviewer') && JSON.parse(document.getElementById('agent-editor').value || '{}').name === 'downloaded-reviewer'`);
  checks.push('import-agent-previews-and-adds-read-only');

  // Skill Foundry: a skill folder is scanned before it is imported.
  const skillFolder = path.join(root, 'downloaded-skill');
  await mkdir(skillFolder, { recursive: true });
  await writeFile(path.join(skillFolder, 'SKILL.md'), '---\nname: tidy-notes\ndescription: Keep notes short and dated.\n---\nWrite short, dated notes.\n');
  await writeFile(path.join(skillFolder, 'example.md'), 'Example note.\n');
  await evaluate(`document.querySelector('[data-tab="foundry"]').click()`);
  await until(`!document.getElementById('foundry').hidden`);
  // A folder field takes the folder itself, as the system file panel gives it.
  await setFiles('#import-skill-folder', [skillFolder]);
  await until(`!document.getElementById('skill-import').hidden`);
  assert.deepEqual(await evaluate(`({ summary: document.getElementById('skill-import-summary').textContent.startsWith('tidy-notes:'), verdict: document.getElementById('skill-import-verdict').textContent.includes('Findings:'), focused: document.activeElement?.id })`), { summary: true, verdict: true, focused: 'skill-import-submit' });
  await evaluate(`document.getElementById('skill-import').requestSubmit()`);
  await until(`document.getElementById('skill-library-status').textContent.startsWith('Imported tidy-notes')`);
  checks.push('skill-folder-scanned-then-imported');

  // Connections: an MCP server is added, checked for its tools and narrowed to one.
  const sdk = new URL('../node_modules/@modelcontextprotocol/sdk/dist/esm/', import.meta.url).href, server = path.join(root, 'echo-mcp');
  await writeFile(server, `#!${process.execPath}
import { Server } from ${JSON.stringify(sdk + 'server/index.js')};
import { StdioServerTransport } from ${JSON.stringify(sdk + 'server/stdio.js')};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(sdk + 'types.js')};
const s = new Server({ name: 'echo', version: '1' }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'echo', description: 'Repeat the text', inputSchema: { type: 'object' } }, { name: 'add', description: 'Add two numbers', inputSchema: { type: 'object' } }] }));
s.setRequestHandler(CallToolRequestSchema, async r => ({ content: [{ type: 'text', text: JSON.stringify(r.params.arguments) }] }));
await s.connect(new StdioServerTransport());
`);
  await chmod(server, 0o755);
  await evaluate(`document.querySelector('[data-tab="settings"]').click()`);
  await until(`!document.getElementById('settings').hidden`);
  await evaluate(`document.getElementById('mcp-add').focus()`);
  await key('Enter', 'Enter', 13);
  await until(`!document.getElementById('mcp-form').hidden && document.activeElement?.id === 'mcp-name'`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#mcp-form input, #mcp-form textarea')].filter(e => !e.labels?.length).length`), 0);
  await evaluate(`{ document.getElementById('mcp-name').value = 'echo-server'; document.getElementById('mcp-command').value = ${JSON.stringify(server)}; document.getElementById('mcp-form').requestSubmit(); }`);
  await until(`[...document.querySelectorAll('.mcp-tools input')].map(b => b.value).join(',') === 'echo,add'`);
  await evaluate(`{ document.querySelector('.mcp-tools input[value="echo"]').click(); document.querySelector('.mcp-tools button').click(); }`);
  await until(`document.getElementById('mcp-list-status').textContent.includes('may use echo')`);
  checks.push('mcp-server-added-checked-and-narrowed');

  // Agents: the skill and the MCP server are connected to an agent with checkboxes, then saved.
  await evaluate(`document.querySelector('[data-tab="agents"]').click()`);
  await until(`!document.getElementById('agents').hidden && !document.getElementById('agent-connections').disabled && !!document.querySelector('#agent-skill-options input[value="tidy-notes"]') && !!document.querySelector('#agent-mcp-options input[value="echo-server"]')`);
  await evaluate(`{ document.querySelector('#agent-skill-options input[value="tidy-notes"]').click(); document.querySelector('#agent-mcp-options input[value="echo-server"]').click(); }`);
  const connected = await evaluate(`(() => { const d = JSON.parse(document.getElementById('agent-editor').value); return { skills: d.skills, mcp: d.mcp, unlabeled: [...document.querySelectorAll('#agent-connections input')].filter(e => !e.labels?.length).length, canSave: !document.getElementById('save-agent').disabled }; })()`);
  assert.deepEqual(connected, { skills: ['tidy-notes'], mcp: ['echo-server'], unlabeled: 0, canSave: true });
  await evaluate(`document.getElementById('save-agent').click()`);
  await until(`document.getElementById('save-agent').disabled`);
  checks.push('agent-skills-and-mcp-connected-with-checkboxes');

  // Task board: a task is created from the keyboard with checks and priority.
  await evaluate(`document.querySelector('[data-tab="board"]').click()`);
  await until(`!document.getElementById('board').hidden && document.querySelectorAll('.board-lane').length >= 5`);
  await evaluate(`{ if (!document.getElementById('board-create').hidden) document.getElementById('board-create-cancel').click(); if (!document.getElementById('board-intake').hidden) document.getElementById('intake-close').click(); document.getElementById('board-new').focus(); }`);
  await key('Enter', 'Enter', 13);
  await until(`!document.getElementById('board-create').hidden && document.activeElement?.id === 'board-title'`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#board-create input, #board-create textarea, #board-create select')].filter(e => !e.labels?.length).length`), 0);
  await evaluate(`{ document.getElementById('board-title').value = 'Audit the importer'; document.getElementById('board-checks').value = 'Preview shows sources\\nDuplicates are refused'; document.getElementById('board-priority').value = 'high'; document.getElementById('board-create').requestSubmit(); }`);
  await until(`document.getElementById('board-status').textContent === 'Created “Audit the importer”.' && document.activeElement?.id === 'board-new'`);
  const created = await evaluate(`(() => { const card = [...document.querySelectorAll('.board-lane[data-status="todo"] .board-card')].find(c => c.querySelector('h3').textContent === 'Audit the importer'); return card && { chip: card.querySelector('.board-chip')?.textContent, checks: [...card.querySelectorAll('.board-meta li')].map(l => l.textContent) }; })()`);
  assert.deepEqual(created, { chip: 'High priority', checks: ['Unassigned', '0 of 2 checks ticked'] });
  checks.push('board-task-created-from-keyboard');

  // Requirements import: a preview with sources, linked ticks, then the tasks reach the board.
  const requirements = '## Collect feedback\nAsk five users.\n- [ ] Notes saved\n\n## Summarise feedback\nWrite a summary.\nDepends on: Collect feedback\n';
  await evaluate(`document.getElementById('board-import').click()`);
  await until(`!document.getElementById('board-intake').hidden && document.activeElement?.id === 'intake-file'`);
  await evaluate(`{ document.getElementById('intake-text').value = ${JSON.stringify(requirements)}; document.getElementById('intake-name').value = 'feedback.md'; document.getElementById('intake-preview').click(); }`);
  await until(`document.activeElement?.tagName === 'H3' && document.activeElement.textContent === '2 tasks found in feedback.md'`);
  const tick = key => `document.querySelector('#intake-result input[value="${key}"]')`;
  await evaluate(`${tick('collect-feedback')}.click()`);
  assert.deepEqual(await evaluate(`[${tick('collect-feedback')}.checked, ${tick('summarise-feedback')}.checked, document.querySelector('#intake-result .form-actions .primary').textContent]`), [false, false, 'Add 0 tasks to the board']);
  await evaluate(`${tick('summarise-feedback')}.click()`);
  assert.deepEqual(await evaluate(`[${tick('collect-feedback')}.checked, ${tick('summarise-feedback')}.checked, document.querySelector('#intake-result .form-actions .primary').textContent]`), [true, true, 'Add 2 tasks to the board']);
  await evaluate(`document.querySelector('#intake-result .form-actions .primary').click()`);
  await until(`document.getElementById('board-status').textContent === 'Added 2 tasks from the document.' && document.getElementById('board-intake').hidden`);
  checks.push('requirements-previewed-with-sources-then-added');

  // A task cannot start before the task it waits on is accepted.
  const card = title => `[...document.querySelectorAll('.board-card')].find(c => c.querySelector('h3').textContent === ${JSON.stringify(title)})`;
  await until(`(${card('Summarise feedback')})?.querySelector('.board-waiting')?.textContent === 'Waits on “Collect feedback”'`);
  await evaluate(`(${card('Summarise feedback')}).querySelector('.board-card-open').click()`);
  await until(`document.getElementById('board-task').open && document.activeElement?.id === 'board-task-title' && document.activeElement.textContent === 'Summarise feedback'`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#board-task input, #board-task select, #board-task textarea')].filter(e => !e.labels?.length && !e.getAttribute('aria-label')).length`), 0);
  await evaluate(`document.querySelector('#board-task .board-moves button').click()`);
  await until(`document.getElementById('board-task-status').textContent === 'Waiting on "Collect feedback". Accept it first, or remove the dependency.'`);
  await key('Escape', 'Escape', 27);
  await until(`!document.getElementById('board-task').open && document.activeElement?.classList.contains('board-card-open') && document.activeElement.textContent === 'Summarise feedback'`);
  checks.push('board-dependencies-hold-back-start-and-sheet-returns-focus');

  // The first task goes for review and is accepted from the Review Center.
  await evaluate(`(${card('Collect feedback')}).querySelector('.board-card-open').click()`);
  await until(`document.getElementById('board-task').open && document.querySelector('#board-task .board-moves button')?.textContent === 'Start'`);
  await evaluate(`document.querySelector('#board-task .board-moves button').click()`);
  await until(`document.querySelector('#board-task .board-moves button')?.textContent === 'Send for review'`);
  await evaluate(`document.querySelector('#board-task .board-moves button').click()`);
  await until(`document.getElementById('board-task-meta').textContent.startsWith('Awaiting review')`);
  await evaluate(`document.getElementById('board-task-close').click()`);
  await until(`!document.getElementById('board-task').open && [...document.querySelectorAll('.board-lane[data-status="review"] h3')].some(h => h.textContent === 'Collect feedback')`);
  await evaluate(`document.querySelector('[data-tab="review"]').click()`);
  const reviewItem = `[...document.querySelectorAll('#review-list .review-item')].find(b => b.querySelector('.review-item-title').textContent === 'Collect feedback')`;
  await until(`!document.getElementById('review').hidden && !!(${reviewItem})`);
  await evaluate(`(${reviewItem}).click()`);
  await until(`document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'Collect feedback'`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#review-detail input, #review-detail textarea, #review-detail select')].filter(e => !e.labels?.length && !e.getAttribute('aria-label')).length`), 0);
  await evaluate(`document.querySelector('#review-detail .board-checklist input').click()`);
  await until(`[...document.querySelectorAll('#review-detail button')].some(b => b.textContent === 'Accept task')`);
  await evaluate(`[...document.querySelectorAll('#review-detail button')].find(b => b.textContent === 'Accept task').click()`);
  await until(`!(${reviewItem}) && document.getElementById('notice').textContent === 'Accepted “Collect feedback”.'`);
  checks.push('review-center-accepts-a-task-after-its-checks');

  // A plan gets a note on one step; the revised plan replaces it only when asked.
  const planItem = `[...document.querySelectorAll('#review-list .review-item')].find(b => b.querySelector('.review-item-title').textContent === 'Plan the synthetic release')`;
  await until(`!!(${planItem})`);
  await evaluate(`(${planItem}).click()`);
  await until(`document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'Plan: Plan the synthetic release'`);
  await evaluate(`document.querySelector('#review-detail .review-steps button').click()`);
  await until(`document.activeElement?.tagName === 'TEXTAREA' && document.querySelector('#review-detail .review-note-form select').selectedOptions[0].textContent.startsWith('Step step-1')`);
  await evaluate(`{ document.activeElement.value = 'Check the changelog format first.'; document.querySelector('#review-detail .review-note-form').requestSubmit(); }`);
  await until(`[...document.querySelectorAll('#review-detail button')].some(b => b.textContent === 'Revise with my notes (1)')`);
  assert.equal(await evaluate(`document.querySelector('#review-detail .review-note .helper').textContent`), 'Not sent yet');
  await evaluate(`[...document.querySelectorAll('#review-detail button')].find(b => b.textContent === 'Revise with my notes (1)').click()`);
  await until(`!document.getElementById('workspace').hidden`);
  await until(`document.getElementById('task-status').textContent === 'Plan saved · Open Review to decide'`);
  await evaluate(`document.querySelector('[data-tab="review"]').click()`);
  await until(`[...document.querySelectorAll('#review-list .review-item .review-item-title')].filter(t => t.textContent === 'Plan the synthetic release').length === 1`);
  await evaluate(`(${planItem}).click()`);
  await until(`document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'Plan: Plan the synthetic release'`);
  await evaluate(`[...document.querySelectorAll('#review-detail button')].find(b => b.textContent === 'Dismiss').click()`);
  await until(`!(${planItem}) && document.getElementById('notice').textContent === 'Plan dismissed.'`);
  checks.push('review-center-revises-a-plan-from-notes-then-dismisses-it');

  // A BoxLite change set: only the files ticked are applied.
  const sandboxItem = `[...document.querySelectorAll('#review-list .review-item')].find(b => b.querySelector('.review-item-title').textContent === 'python3 format.py')`;
  await until(`!!(${sandboxItem})`);
  await evaluate(`(${sandboxItem}).click()`);
  await until(`document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'Changes from python3 format.py' && !!document.querySelector('#review-detail .sandbox-file input')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#review-detail input, #review-detail textarea, #review-detail select')].filter(e => !e.labels?.length && !e.getAttribute('aria-label')).length`), 0);
  const applyText = `[...document.querySelectorAll('#review-detail .form-actions button')][0].textContent`;
  assert.equal(await evaluate(applyText), 'Apply 2 selected changes');
  await evaluate(`[...document.querySelectorAll('#review-detail .sandbox-file input')].find(i => i.value === 'notes.md').click()`);
  assert.equal(await evaluate(applyText), 'Apply 1 selected change');
  await evaluate(`[...document.querySelectorAll('#review-detail .form-actions button')][0].click()`);
  await until(`!(${sandboxItem}) && document.getElementById('notice').textContent === 'Applied 1 file.'`);
  assert.equal(await readFile(path.join(root, 'example.txt'), 'utf8'), 'Synthetic UI audit file, formatted.\n');
  await assert.rejects(readFile(path.join(root, 'notes.md'), 'utf8'));
  checks.push('review-center-applies-only-chosen-sandbox-changes');

  // Where agent commands run: a labelled choice, saved and changed back.
  await evaluate(`document.querySelector('[data-tab="settings"]').click()`);
  await until(`document.getElementById('sandbox-form')?.dataset.loaded === 'true'`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#sandbox-form input')].filter(e => !e.labels?.length).length`), 0);
  await evaluate(`{ document.querySelector('input[name="sandbox-mode"][value="docker"]').click(); }`);
  await until(`!document.getElementById('sandbox-image-field').hidden && document.getElementById('sandbox-image').value.includes('@sha256:')`);
  await evaluate(`document.getElementById('sandbox-form').requestSubmit()`);
  await until(`document.getElementById('sandbox-status').textContent === 'Agent commands now run in Docker.'`);
  await evaluate(`{ document.querySelector('input[name="sandbox-mode"][value="host"]').click(); document.getElementById('sandbox-form').requestSubmit(); }`);
  await until(`document.getElementById('sandbox-status').textContent === 'Agent commands now run on this computer.' && document.getElementById('sandbox-image-field').hidden`);
  checks.push('sandbox-setting-labelled-saved-and-changed-back');

  // A card is run with an agent from its dialog; the run is linked to the card.
  await evaluate(`document.querySelector('[data-tab="board"]').click()`);
  const runCard = `[...document.querySelectorAll('.board-card')].find(c => c.querySelector('h3').textContent === 'Audit the importer')`;
  await until(`!!(${runCard})`);
  await evaluate(`(${runCard}).querySelector('.board-card-open').click()`);
  await until(`document.getElementById('board-task').open && !!document.querySelector('#board-task select[aria-label^="Agent to run"]')`);
  await evaluate(`{ const s = document.querySelector('#board-task select[aria-label^="Agent to run"]'); s.value = 'coder'; const demo = [...document.querySelectorAll('#board-task label.check')].find(l => l.textContent.includes('Offline demo')).querySelector('input'); demo.checked = true; [...document.querySelectorAll('#board-task button')].find(b => b.textContent === 'Run').click(); }`);
  await until(`!document.getElementById('workspace').hidden`);
  await until(`document.getElementById('task-status').textContent.startsWith('Execution finished')`);
  await evaluate(`document.querySelector('[data-tab="board"]').click()`);
  await until(`(${runCard})?.querySelector('.board-meta')?.textContent.includes('Assigned to coder')`);
  await evaluate(`(${runCard}).querySelector('.board-card-open').click()`);
  await until(`document.getElementById('board-task').open && [...document.querySelectorAll('#board-task button')].some(b => b.textContent === 'Open linked run')`);
  await evaluate(`document.getElementById('board-task-close').click()`);
  checks.push('board-card-run-with-an-agent-and-linked');
  return checks;
}
