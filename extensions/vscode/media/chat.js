// NexusIDE chat view. It runs in VS Code's webview sandbox with no network
// or file access and only exchanges messages with the extension. All text is
// inserted with textContent, so replies can never inject markup.
(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const log = $('log'), input = $('input'), form = $('composer'), agentSelect = $('agent');
  const sendButton = $('send'), stopButton = $('stop'), newButton = $('new-chat'), status = $('status'), notice = $('notice');
  const agentForm = $('agent-form'), agentButton = $('new-agent'), agentStatus = $('agent-form-status');
  let reply = null, replyAgent = 'Agent', busy = false, folder;

  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  function show(node) {
    const stick = nearBottom();
    log.append(node);
    if (stick) log.scrollTop = log.scrollHeight;
    return node;
  }
  function button(label, onClick, kind) {
    const element = document.createElement('button');
    element.type = 'button'; element.textContent = label;
    if (kind) element.className = kind;
    element.addEventListener('click', onClick);
    return element;
  }
  function message(kind, text, label) {
    const item = document.createElement('div');
    item.className = `msg ${kind}`;
    if (label) { const who = document.createElement('div'); who.className = 'who'; who.textContent = label; item.append(who); }
    const body = document.createElement('div'); body.className = 'body'; body.textContent = text;
    item.append(body);
    return show(item);
  }
  function welcome() {
    reply = null;
    log.replaceChildren();
    message('welcome', folder
      ? `Chat with the agents in ${folder}. Replies come from the model connected in NexusIDE. File changes wait for your approval here.`
      : 'Open a folder to chat with its NexusIDE agents.');
  }
  function applyState(state) {
    busy = state.busy;
    if (state.folder !== folder) { folder = state.folder; if (!log.querySelector('.msg:not(.welcome)')) welcome(); }
    const agents = state.agents || [];
    const key = agents.length ? agents.map(agent => agent.id).join(',') : state.needsSetup ? ':setup' : ':none';
    if (agentSelect.dataset.key !== key) {
      agentSelect.dataset.key = key;
      agentSelect.replaceChildren(...(agents.length ? agents.map(agent => {
        const option = document.createElement('option');
        option.value = agent.id; option.textContent = agent.name; option.title = agent.description;
        return option;
      }) : [Object.assign(document.createElement('option'), { textContent: state.needsSetup ? 'Agents appear after setup' : 'Agents' })]));
    }
    if (state.agent) agentSelect.value = state.agent;
    agentSelect.disabled = busy || !agents.length;
    sendButton.disabled = busy || !folder;
    newButton.disabled = busy;
    agentButton.disabled = busy || !folder;
    stopButton.hidden = !busy;
    notice.hidden = !state.needsSetup;
    notice.textContent = state.needsSetup ? `${folder} isn't set up for NexusIDE yet. Your first message sets it up.` : '';
    log.setAttribute('aria-busy', String(busy));
  }
  function permission({ id, title, detail }) {
    const card = document.createElement('div');
    card.className = 'msg card'; card.dataset.id = id;
    const head = document.createElement('div'); head.className = 'who'; head.textContent = `Approval needed: ${title}`;
    const pre = document.createElement('pre'); pre.textContent = detail || 'No details were provided.';
    const actions = document.createElement('div'); actions.className = 'card-actions';
    const answer = allow => vscode.postMessage({ type: 'permission', id, allow });
    // Focus stays where it is: moving it here could turn an Enter meant for the
    // message box into an approval.
    actions.append(button('Allow once', () => answer(true)), button('Decline', () => answer(false), 'secondary'));
    card.append(head, pre, actions);
    show(card);
  }
  function permissionClosed({ id, allow }) {
    const card = [...log.querySelectorAll('.card')].find(item => item.dataset.id === id);
    if (!card || card.querySelector('.outcome')) return;
    card.querySelectorAll('button').forEach(item => { item.disabled = true; });
    const outcome = document.createElement('div');
    outcome.className = 'outcome'; outcome.textContent = allow ? 'Allowed once.' : 'Declined.';
    card.append(outcome);
  }

  window.addEventListener('message', ({ data }) => {
    switch (data?.type) {
      case 'state': return applyState(data);
      case 'status': status.textContent = data.text || ''; return;
      case 'turnStart': replyAgent = data.agent || 'Agent'; reply = message('agent typing', '', replyAgent); return;
      case 'chunk': {
        // Text after an approval starts a new bubble below it, so the conversation reads in order.
        if (!reply) reply = message('agent', '', replyAgent);
        const stick = nearBottom();
        reply.querySelector('.body').textContent += data.text;
        if (stick) log.scrollTop = log.scrollHeight;
        return;
      }
      case 'turnEnd': {
        if (reply) {
          reply.classList.remove('typing');
          if (!reply.querySelector('.body').textContent) {
            if (data.stopReason === 'end_turn') reply.querySelector('.body').textContent = 'The agent finished without a written reply.';
            else reply.remove();
          }
        }
        if (data.stopReason === 'cancelled') message('note', 'Stopped.');
        reply = null;
        return;
      }
      case 'error': {
        const item = message('error', data.message);
        if (data.action === 'dashboard') item.append(button('Start the dashboard to connect a model', () => vscode.postMessage({ type: 'openDashboard' }), 'secondary'));
        return;
      }
      case 'permission':
        if (reply) { if (reply.querySelector('.body').textContent) reply.classList.remove('typing'); else reply.remove(); reply = null; }
        return permission(data);
      case 'permissionClosed': return permissionClosed(data);
      case 'cleared': return welcome();
      case 'agentCreated':
        agentForm.reset(); setFormEnabled(true); agentStatus.textContent = ''; showAgentForm(false);
        message('note', `Created ${data.name}. It is selected, so your next message goes to it.`);
        return;
      case 'agentCreateError': setFormEnabled(true); agentStatus.textContent = data.message; return;
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    message('user', text, 'You');
    input.value = '';
    vscode.postMessage({ type: 'send', text });
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
  });
  function setFormEnabled(enabled) { agentForm.querySelectorAll('input, textarea, button').forEach(element => { element.disabled = !enabled; }); }
  function showAgentForm(open) {
    agentForm.hidden = !open;
    agentButton.setAttribute('aria-expanded', String(open));
    if (open) { agentStatus.textContent = ''; $('agent-name').focus(); } else agentButton.focus();
  }
  agentButton.addEventListener('click', () => showAgentForm(agentForm.hidden));
  $('agent-cancel').addEventListener('click', () => { agentForm.reset(); showAgentForm(false); });
  agentForm.addEventListener('submit', event => {
    event.preventDefault();
    agentStatus.textContent = 'Creating…';
    const request = { type: 'createAgent', name: $('agent-name').value.trim(), instructions: $('agent-instructions').value.trim(), write: $('agent-write').checked };
    setFormEnabled(false);
    vscode.postMessage(request);
  });
  stopButton.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
  newButton.addEventListener('click', () => vscode.postMessage({ type: 'newChat' }));
  agentSelect.addEventListener('change', () => vscode.postMessage({ type: 'setAgent', agent: agentSelect.value }));

  welcome();
  vscode.postMessage({ type: 'ready' });
})();
