import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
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
  await evaluate(`document.getElementById('command-trigger').click(); const search = document.querySelector('.command-palette input'); search.value = 'Project files'; search.dispatchEvent(new Event('input'));`);
  assert.match(await evaluate(`document.getElementById('command-status').textContent`), /^1 matching workspace/);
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
  return checks;
}
