'use strict';
// NexusIDE chat in a VS Code side-bar view. Conversations run through
// `nexus acp`, the bridge Zed uses, so the runtime, model routes, saved runs
// and approval checks are NexusIDE's own. This view only shows them.
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { randomBytes } = require('node:crypto');
const { AcpClient, readable } = require('./acp-client.cjs');

class ChatView {
  constructor({ context, runtime, setUp }) {
    Object.assign(this, { context, runtime, setUp });
    this.client = null; this.sessionId = null; this.connecting = null;
    this.agents = []; this.agent = null; this.busy = false;
    this.permissions = new Map(); this.view = null;
    this.demo = false;           // scripted replies: set only by the host check
    this.listeners = new Set();  // observers used by the host check
    this.ready = new Promise(resolve => { this.markReady = resolve; });
  }
  folder() { return vscode.workspace.workspaceFolders?.[0]; }
  post(message) {
    for (const listen of this.listeners) listen(message);
    this.view?.webview.postMessage(message);
  }
  async isSetUp(folder) {
    try { await fs.access(path.join(folder.uri.fsPath, '.nexus', 'agents')); return true; } catch { return false; }
  }
  async publishState() {
    const folder = this.folder();
    this.post({ type: 'state', folder: folder?.name || null, needsSetup: folder ? !await this.isSetUp(folder) : false, agents: this.agents, agent: this.agent, busy: this.busy });
  }
  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage(message => this.receive(message).catch(error => this.post({ type: 'error', message: readable(error) })));
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
  }
  html(webview, media) {
    const nonce = randomBytes(18).toString('base64');
    const asset = file => webview.asWebviewUri(vscode.Uri.joinPath(media, file));
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${asset('chat.css')}">
<title>NexusIDE chat</title>
</head>
<body>
<header class="bar">
  <label class="visually-hidden" for="agent">Agent</label>
  <select id="agent" disabled></select>
  <button id="new-agent" type="button" class="secondary" aria-expanded="false" aria-controls="agent-form">New agent</button>
</header>
<form id="agent-form" class="agent-form" hidden aria-labelledby="agent-form-title">
  <div id="agent-form-title" class="form-title">New agent</div>
  <label for="agent-name">Name</label>
  <input id="agent-name" required maxlength="64" pattern="[a-z][a-z0-9\\-]*" autocomplete="off" spellcheck="false" aria-describedby="agent-name-help">
  <div id="agent-name-help" class="help">Lowercase letters, numbers and hyphens, for example docs-writer.</div>
  <label for="agent-instructions">What it should do</label>
  <textarea id="agent-instructions" rows="4" required></textarea>
  <label class="check"><input id="agent-write" type="checkbox"> It can propose file changes. You approve each one.</label>
  <div class="form-actions"><button id="agent-cancel" type="button" class="secondary">Cancel</button><button type="submit">Create agent</button></div>
  <div id="agent-form-status" class="help form-status" role="status"></div>
</form>
<div id="notice" class="notice" hidden></div>
<main id="log" class="log" role="log" aria-live="polite" aria-label="Conversation"></main>
<form id="composer" class="composer">
  <label class="visually-hidden" for="input">Message</label>
  <textarea id="input" rows="3" placeholder="Ask the agent. Enter sends, Shift+Enter adds a line."></textarea>
  <div class="actions">
    <button id="new-chat" type="button" class="secondary" title="Start a new conversation">New chat</button>
    <span id="status" class="status" role="status"></span>
    <button id="stop" type="button" class="secondary" hidden>Stop</button>
    <button id="send" type="submit">Send</button>
  </div>
</form>
<script nonce="${nonce}" src="${asset('chat.js')}"></script>
</body>
</html>`;
  }
  async receive(message) {
    switch (message?.type) {
      case 'ready':
        this.markReady();
        await this.publishState();
        if (this.folder() && await this.isSetUp(this.folder())) await this.connected();
        return;
      case 'send': return this.send(String(message.text ?? ''));
      case 'setAgent': return this.setAgent(String(message.agent ?? ''));
      case 'newChat': return this.newChat();
      case 'createAgent':
        try { this.post({ type: 'agentCreated', name: await this.createAgent(message) }); }
        catch (error) { this.post({ type: 'agentCreateError', message: readable(error) }); }
        return;
      case 'stop': if (this.busy && this.sessionId) this.client?.notify('session/cancel', { sessionId: this.sessionId }); return;
      case 'permission': { const finish = this.permissions.get(String(message.id)); if (finish) finish(message.allow === true); return; }
      case 'openDashboard': return vscode.commands.executeCommand('nexuside.dashboard');
    }
  }
  connected() {
    if (this.client && this.sessionId) return Promise.resolve();
    return this.connecting ??= this.connect().finally(() => { this.connecting = null; });
  }
  async connect() {
    const folder = this.folder();
    if (!folder) throw new Error('Open a folder to chat with its NexusIDE agents.');
    const { cli, node } = await this.runtime();
    const client = new AcpClient({
      node, cli, cwd: folder.uri.fsPath, demo: this.demo,
      onUpdate: params => {
        const update = params?.update;
        if (client === this.client && params.sessionId === this.sessionId && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') this.post({ type: 'chunk', text: update.content.text });
      },
      onPermission: params => this.askPermission(params),
      onExit: () => { if (client === this.client) { this.client = null; this.sessionId = null; this.publishState(); } },
    });
    this.client = client;
    try {
      await client.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const session = await client.request('session/new', { cwd: folder.uri.fsPath, mcpServers: [] });
      const previous = this.agent;
      this.sessionId = session.sessionId;
      this.agents = (session.modes?.availableModes || []).map(mode => ({ id: mode.id, name: mode.name, description: mode.description || '' }));
      this.agent = session.modes?.currentModeId || this.agents[0]?.id || null;
      if (previous && previous !== this.agent && this.agents.some(agent => agent.id === previous)) {
        await client.request('session/set_mode', { sessionId: this.sessionId, modeId: previous });
        this.agent = previous;
      }
    } catch (error) {
      if (this.client === client) { this.client = null; this.sessionId = null; }
      client.stop();
      throw new Error(readable(error));
    }
    await this.publishState();
  }
  askPermission(params) {
    const id = randomBytes(8).toString('hex');
    const options = params?.options || [];
    const pick = kind => options.find(option => option.kind === kind)?.optionId;
    const detail = (params?.toolCall?.content || []).map(item => item?.content?.text || '').join('\n').trim();
    return new Promise(resolve => {
      const finish = allow => {
        if (!this.permissions.delete(id)) return;
        this.post({ type: 'permissionClosed', id, allow });
        resolve({ outcome: { outcome: 'selected', optionId: allow ? pick('allow_once') || 'allow' : pick('reject_once') || 'reject' } });
      };
      this.permissions.set(id, finish);
      this.post({ type: 'permission', id, title: String(params?.toolCall?.title || 'Approval needed'), detail });
    });
  }
  answerPermission(id, allow) { this.permissions.get(id)?.(allow === true); }
  async send(text) {
    text = text.trim();
    if (!text) return;
    if (this.busy) return this.post({ type: 'error', message: 'Wait for the current reply, or stop it, before sending another message.' });
    const folder = this.folder();
    if (!folder) return this.post({ type: 'error', message: 'Open a folder to chat with its NexusIDE agents.' });
    this.busy = true;
    await this.publishState();
    let started = false;
    try {
      if (!await this.isSetUp(folder)) { this.post({ type: 'status', text: `Setting up ${folder.name}…` }); await this.setUp(folder); }
      if (!this.client || !this.sessionId) this.post({ type: 'status', text: 'Starting NexusIDE…' });
      await this.connected();
      this.post({ type: 'status', text: 'Working…' });
      this.post({ type: 'turnStart', agent: this.agent });
      started = true;
      const result = await this.client.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] });
      this.post({ type: 'turnEnd', stopReason: result?.stopReason || 'end_turn' });
    } catch (error) {
      const message = readable(error);
      if (started) this.post({ type: 'turnEnd', stopReason: 'error' });
      this.post({ type: 'error', message, action: /No model is set/.test(message) ? 'dashboard' : undefined });
    } finally {
      for (const finish of [...this.permissions.values()]) finish(false);
      this.busy = false;
      this.post({ type: 'status', text: '' });
      await this.publishState();
    }
  }
  async setAgent(agent) {
    if (this.busy || !this.client || !this.sessionId || !this.agents.some(item => item.id === agent)) return this.publishState();
    await this.client.request('session/set_mode', { sessionId: this.sessionId, modeId: agent });
    this.agent = agent;
    await this.publishState();
  }
  async createAgent({ name, instructions, write } = {}) {
    name = String(name ?? '').trim(); instructions = String(instructions ?? '').trim();
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error('Use lowercase letters, numbers and hyphens, starting with a letter.');
    if (!instructions) throw new Error('Describe what the agent should do.');
    if (this.busy) throw new Error('Wait for the current reply to finish.');
    const folder = this.folder();
    if (!folder) throw new Error('Open a folder first.');
    this.busy = true;
    await this.publishState();
    try {
      if (!await this.isSetUp(folder)) await this.setUp(folder);
      if (await fs.access(path.join(folder.uri.fsPath, '.nexus', 'agents', `${name}.json`)).then(() => true, () => false)) throw new Error(`An agent named ${name} already exists in ${folder.name}.`);
      const { cli, node } = await this.runtime();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-agent-'));
      try {
        const file = path.join(dir, `${name}.json`);
        await fs.writeFile(file, JSON.stringify({ version: 1, name, instructions, permissions: { read: true, write: write === true } }, null, 2));
        // NexusIDE's own install command checks the definition and never overwrites an agent.
        await execFile(node, [cli, 'install', file], { cwd: folder.uri.fsPath, timeout: 60000 });
      } catch (error) {
        const reason = String(error.stderr || '').split('\n').map(line => line.trim()).filter(line => line.startsWith('NexusIDE:')).at(-1);
        throw new Error(reason ? reason.replace(/^NexusIDE:\s*/, '') : error.message);
      } finally { await fs.rm(dir, { recursive: true, force: true }); }
      if (!this.agents.some(agent => agent.id === name)) this.agents = [...this.agents, { id: name, name, description: instructions.slice(0, 150) }];
      if (this.client && this.sessionId) await this.client.request('session/set_mode', { sessionId: this.sessionId, modeId: name });
      this.agent = name;
      return name;
    } finally {
      this.busy = false;
      await this.publishState();
    }
  }
  async newChat() {
    if (this.busy) return;
    this.reset();
    if (this.folder() && await this.isSetUp(this.folder())) await this.connected();
  }
  reset() {
    const client = this.client;
    this.client = null; this.sessionId = null;
    client?.stop();
    this.post({ type: 'cleared' });
    this.publishState();
  }
  dispose() { this.client?.stop(); this.client = null; }
}

module.exports = { ChatView };
