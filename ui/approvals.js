// Approval prompts stay reachable from every workspace. Polling must neither
// steal focus nor replace a prompt while someone is reading or deciding it.
/** Plain-words text for MCP approval requests, shared with the chat. */
export function mcpApprovalText(request) {
  if (request?.type === 'mcp-connect') return request.transport === 'http'
    ? `connect to MCP server ${request.name} at ${request.url}`
    : `connect to MCP server ${request.name}, which starts ${[request.command, ...(request.args || [])].join(' ')}`;
  if (request?.type === 'mcp-call') return `use MCP tool ${request.server}/${request.tool}`;
  return null;
}

/** One line saying what an approval would do, shared by every place that asks. */
export function approvalSummary(request = {}) {
  return mcpApprovalText(request) || (request.type === 'web-search' ? `send the search "${request.query}" to ${request.provider}`
    : request.type === 'video-transcript' ? `read the transcript you supplied for ${request.title || request.videoUrl}`
    : request.url ? `${request.type === 'video-metadata' ? 'check video metadata for' : 'retrieve'} ${request.url}`
    : request.type === 'workflow' ? `start team step ${request.step}`
    : request.path ? `write to ${request.path}`
    : request.command ? `run ${request.command} ${(request.args || []).join(' ')}`.trim()
    : request.tool ? `use ${request.tool}` : request.type || 'requested action');
}

/** Where an approved command runs, in plain words. Null for other requests. */
export function commandScopeText(request = {}) {
  if (request.type !== 'command') return null;
  if (request.mode === 'boxlite') return 'Runs in a BoxLite virtual machine with no network, on a copy of the project without .git, NexusIDE state or secret files. Any file changes wait in Review for you to apply.';
  return request.mode === 'docker'
    ? 'Runs in a Docker container with no network. Project files are writable, .git is read-only, and NexusIDE state and secret files are hidden.'
    : 'Runs on your computer with your account’s permissions.';
}

export function createApprovalView({ container, summary, review, showWorkspace, decide, notice, fallback }) {
  const panels = new Map();
  const describe = approvalSummary;
  review.onclick = () => { showWorkspace(); container.querySelector('h3')?.focus(); };
  return approvals => {
    const active = document.activeElement;
    const focusedPanel = [...panels.values()].find(panel => panel.contains(active));
    const ids = new Set(approvals.map(a => a.id));
    for (const [id, panel] of panels) if (!ids.has(id)) { panel.remove(); panels.delete(id); }
    for (const approval of approvals) {
      if (panels.has(approval.id)) continue;
      const panel = document.createElement('article'); panel.className = 'panel approval';
      const title = document.createElement('h3'); title.id = `approval-${approval.id}`; title.tabIndex = -1;
      const description = describe(approval.request);
      title.textContent = `Approval needed: ${description}`;
      panel.setAttribute('aria-labelledby', title.id);
      const detail = document.createElement('pre'); detail.textContent = JSON.stringify(approval.request, null, 2);
      panel.append(title);
      const scope = commandScopeText(approval.request);
      if (scope) { const note = document.createElement('p'); note.className = 'approval-scope'; note.textContent = scope; panel.append(note); }
      panel.append(detail);
      let deciding = false;
      for (const [label, allow] of [['Approve', true], ['Decline', false]]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
        button.setAttribute('aria-label', `${label} ${description}`);
        button.onclick = async () => {
          if (deciding) return;
          deciding = true;
          const buttons = [...panel.querySelectorAll('button')]; buttons.forEach(b => b.setAttribute('aria-disabled', 'true'));
          try { await decide(approval.id, allow); }
          catch (error) { notice(error.message); }
          finally { deciding = false; buttons.forEach(b => b.removeAttribute('aria-disabled')); }
        };
        panel.append(button);
      }
      panels.set(approval.id, panel); container.append(panel);
    }
    const message = approvals.length ? `${approvals.length} approval request${approvals.length === 1 ? '' : 's'} waiting. Review requested actions before deciding.` : '';
    if (summary.textContent !== message) summary.textContent = message;
    review.hidden = !approvals.length;
    // Move focus only if the focused prompt disappeared (decision, cancellation
    // or timeout); unrelated new approvals never interrupt the current control.
    if (focusedPanel && !focusedPanel.isConnected) (container.querySelector('h3') || fallback).focus();
  };
}
