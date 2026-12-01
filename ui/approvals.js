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

export function createApprovalView({ container, summary, review, showWorkspace, decide, notice, fallback }) {
  const panels = new Map();
  const describe = request => mcpApprovalText(request) || (request.path ? `write to ${request.path}`
    : request.command ? `run ${request.command}` : request.type || 'requested action');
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
      panel.append(title, detail);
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
