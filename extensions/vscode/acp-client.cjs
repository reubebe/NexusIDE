'use strict';
// A small Agent Client Protocol client for `nexus acp`: JSON-RPC 2.0, one
// message per line over the bridge's standard input and output. It answers
// permission requests through a callback and refuses every other request from
// the agent, so the editor never grants file or terminal access by itself.
const { spawn } = require('node:child_process');

/** The text a person should see for an error reported by the bridge. */
function readable(error) {
  const details = error?.data?.details ?? error?.data?.message;
  return typeof details === 'string' && details.trim() ? details.trim() : error?.message || String(error);
}

class AcpClient {
  constructor({ node, cli, cwd, demo = false, env = process.env, onUpdate = () => {}, onPermission, onExit = () => {} }) {
    this.pending = new Map(); this.nextId = 1; this.stderr = ''; this.closed = null;
    this.onUpdate = onUpdate; this.onPermission = onPermission; this.onExit = onExit;
    this.child = spawn(node, [cli, 'acp', ...(demo ? ['--demo'] : [])], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    let buffer = '';
    this.child.stdout.on('data', chunk => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) this.receive(line);
      }
    });
    this.child.stderr.on('data', text => { this.stderr = (this.stderr + text).slice(-4000); });
    this.child.on('error', error => this.close(error));
    this.child.on('exit', (code, signal) => {
      const lines = this.stderr.split('\n').map(line => line.trim()).filter(line => line && !/ExperimentalWarning|--trace-warnings|^Node\.js v\d/.test(line));
      const reason = lines.filter(line => /^[A-Za-z]*Error\b/.test(line)).at(-1) || lines.at(-1);
      this.close(new Error(`NexusIDE stopped (${code === null ? signal : `exit code ${code}`}).${reason ? ' ' + reason : ''}`));
    });
  }
  receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (typeof message.method === 'string') {
      if (message.id !== undefined) this.answer(message);
      else if (message.method === 'session/update') this.onUpdate(message.params);
      return;
    }
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id);
    if (message.error) waiting.reject(Object.assign(new Error(message.error.message || 'NexusIDE request failed.'), { code: message.error.code, data: message.error.data }));
    else waiting.resolve(message.result);
  }
  async answer({ id, method, params }) {
    try {
      if (method !== 'session/request_permission' || !this.onPermission) throw Object.assign(new Error(`This editor does not support ${method}.`), { code: -32601 });
      this.write({ jsonrpc: '2.0', id, result: await this.onPermission(params) });
    } catch (error) {
      this.write({ jsonrpc: '2.0', id, error: { code: Number.isInteger(error.code) ? error.code : -32603, message: error.message } });
    }
  }
  write(message) { if (!this.closed) this.child.stdin.write(JSON.stringify(message) + '\n'); }
  request(method, params) {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.write({ jsonrpc: '2.0', id, method, params }); });
  }
  notify(method, params) { this.write({ jsonrpc: '2.0', method, params }); }
  close(error) {
    if (this.closed) return;
    this.closed = error;
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
    this.onExit(error);
  }
  stop() { this.close(new Error('The chat was closed.')); this.child.kill(); }
}

module.exports = { AcpClient, readable };
