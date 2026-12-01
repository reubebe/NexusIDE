import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, chmod } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { defaults, installAgent } from '../src/agents.js';
import { listSkills } from '../src/skills.js';
import { loadConfig } from '../src/config.js';
import { approvalTitle } from '../src/acp.js';
import { mcpApprovalText } from '../ui/approvals.js';
import { startServer } from '../src/server.js';

const b64 = text => Buffer.from(text).toString('base64');
async function project(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexus-integrations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const agent of defaults) await installAgent(root, agent);
  const app = await startServer({ root, port: 0 }); t.after(() => app.close());
  const origin = new URL(app.url).origin, headers = { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' };
  const call = async (route, method = 'GET', body) => { const response = await fetch(origin + '/api/' + route, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, data: await response.json() }; };
  return { root, call };
}
// A stand-in MCP server with two tools, written into the project like a downloaded one.
async function echoServer(root) {
  const sdk = new URL('../node_modules/@modelcontextprotocol/sdk/dist/esm/', import.meta.url).href, file = path.join(root, 'echo-mcp');
  await writeFile(file, `#!${process.execPath}
import { Server } from ${JSON.stringify(sdk + 'server/index.js')};
import { StdioServerTransport } from ${JSON.stringify(sdk + 'server/stdio.js')};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(sdk + 'types.js')};
const server = new Server({ name: 'echo', version: '1' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
  { name: 'echo', description: 'Repeat the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'add', description: 'Add two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } }] }));
server.setRequestHandler(CallToolRequestSchema, async request => ({ content: [{ type: 'text', text: JSON.stringify(request.params.arguments) }] }));
await server.connect(new StdioServerTransport());
`);
  await chmod(file, 0o755);
  return file;
}

test('a downloaded agent file is previewed, then added with the name and permissions the person chose', async t => {
  const { root, call } = await project(t);
  const markdown = '---\nname: Code Reviewer\ndescription: Reviews code\ntools: Read, Edit, Bash\nmodel: sonnet\n---\nReview the change and report concrete problems with file references.\n';
  let { status, data } = await call('agents/import/preview', 'POST', { fileName: 'code-reviewer.md', content: markdown });
  assert.equal(status, 200);
  assert.equal(data.name, 'code-reviewer');
  assert.equal(data.format, 'markdown-frontmatter');
  assert.deepEqual(data.requested, { read: true, write: false, execute: false });
  assert.deepEqual(data.mentionedTools, ['Read', 'Edit', 'Bash']);
  assert.equal(data.exists, false);
  ({ status, data } = await call('agents/import', 'POST', { fileName: 'code-reviewer.md', content: markdown, allow: { write: true } }));
  assert.equal(status, 201);
  const saved = JSON.parse(await readFile(path.join(root, '.nexus', 'agents', 'code-reviewer.json'), 'utf8'));
  assert.deepEqual(saved.permissions, { read: true, write: true, execute: false });
  assert.match(saved.instructions, /^Review the change/);
  const record = JSON.parse(await readFile(path.join(root, '.nexus', 'imports', 'code-reviewer.json'), 'utf8'));
  assert.equal(record.source, 'downloaded file: code-reviewer.md');
  assert.deepEqual(record.mentionedTools, ['Read', 'Edit', 'Bash']);
  assert.equal((await call('agents/import', 'POST', { fileName: 'code-reviewer.md', content: markdown })).status, 409);
  assert.equal((await call('agents/import', 'POST', { fileName: 'code-reviewer.md', content: markdown, name: 'reviewer-two' })).status, 201);

  // A NexusIDE file's own grants are reported, never applied; skills references are kept.
  const native = { version: 1, name: 'shared-helper', instructions: 'Help.', permissions: { read: true, write: true, execute: true }, skills: ['tiny-skill'], mcp: ['github'], provider: 'their-model', applications: ['blender'] };
  ({ data } = await call('agents/import/preview', 'POST', { fileName: 'shared-helper.json', content: JSON.stringify(native) }));
  assert.deepEqual(data.requested, { read: true, write: true, execute: true });
  assert.deepEqual(data.removed, ['mcp', 'applications', 'provider']);
  assert.deepEqual(data.skills, [{ name: 'tiny-skill', installed: false }]);
  assert.equal((await call('agents/import', 'POST', { fileName: 'shared-helper.json', content: JSON.stringify(native), allow: {} })).status, 201);
  const helper = JSON.parse(await readFile(path.join(root, '.nexus', 'agents', 'shared-helper.json'), 'utf8'));
  assert.deepEqual(helper, { version: 1, name: 'shared-helper', instructions: 'Help.', permissions: { read: true, write: false, execute: false }, skills: ['tiny-skill'] });

  assert.equal((await call('agents/import/preview', 'POST', { fileName: 'tool.exe', content: 'MZ' })).status, 400);
  assert.equal((await call('agents/import/preview', 'POST', { fileName: 'bad.json', content: '{' })).status, 400);
  assert.equal((await call('agents/import/preview', 'POST', { fileName: '../x.md', content: 'x' })).status, 400);
  assert.equal((await call('agents/import/preview', 'POST', { fileName: 'big.md', content: 'x'.repeat(250000) })).status, 400);
});

test('a skill folder is scanned before it is imported, and unsafe folders are refused', async t => {
  const { root, call } = await project(t);
  const files = { 'SKILL.md': b64('---\nname: tiny-skill\ndescription: A tiny test skill.\n---\nGreet the person by name.\n'), 'notes/readme.md': b64('Extra notes.'), '.git/config': b64('[core]') };
  let { status, data } = await call('skills/upload/preview', 'POST', { folderName: 'tiny-skill', files });
  assert.equal(status, 200);
  assert.equal(data.name, 'tiny-skill');
  assert.equal(data.fileCount, 2);
  assert.ok(data.scan.verdict && data.scan.counts);
  ({ status, data } = await call('skills/upload', 'POST', { folderName: 'tiny-skill', files }));
  assert.equal(status, 201);
  assert.deepEqual(data.files.sort(), ['SKILL.md', 'notes/readme.md']);
  assert.ok((await listSkills(root)).some(skill => skill.name === 'tiny-skill'));
  assert.equal((await call('skills/upload', 'POST', { folderName: 'tiny-skill', files })).status, 409);
  for (const bad of [{ '../SKILL.md': files['SKILL.md'] }, { '/etc/SKILL.md': files['SKILL.md'] }, { 'a\\b': b64('x'), 'SKILL.md': files['SKILL.md'] }, { 'notes.md': b64('x') }, { 'SKILL.md': 'not base64!' }])
    assert.equal((await call('skills/upload/preview', 'POST', { folderName: 'bad', files: bad })).status, 400);
});

test('MCP servers are added, checked for their tools, narrowed and removed', async t => {
  const { root, call } = await project(t);
  const command = await echoServer(root);
  assert.equal((await call('mcp/echo-server', 'PUT', { definition: { command, args: [], tools: [] } })).status, 200);
  const { status, data } = await call('mcp/echo-server/check', 'POST', {});
  assert.equal(status, 200);
  assert.deepEqual(data.tools.map(tool => tool.name), ['echo', 'add']);
  assert.equal((await call('mcp/echo-server', 'PUT', { definition: { command, args: [], tools: ['echo'] } })).status, 200);
  assert.deepEqual((await loadConfig(root)).mcp['echo-server'].tools, ['echo']);
  assert.equal((await call('mcp/web-tool', 'PUT', { definition: { transport: 'http', url: 'http://example.com/mcp', tools: [] } })).status, 400);
  assert.equal((await call('mcp/Bad Name', 'PUT', { definition: { command, args: [], tools: [] } })).status, 400);
  await installAgent(root, { version: 1, name: 'tool-user', instructions: 'Use tools.', permissions: { read: true, write: false }, mcp: ['echo-server'] });
  const removed = await call('mcp/echo-server', 'DELETE');
  assert.deepEqual(removed.data.usedBy, ['tool-user']);
  assert.equal((await loadConfig(root)).mcp['echo-server'], undefined);
  assert.equal((await call('mcp/echo-server', 'DELETE')).status, 404);
});

test('editors (VS Code chat, Zed) see imported agents and approve MCP connections in words', async t => {
  const { root, call } = await project(t);
  const command = await echoServer(root);
  await call('mcp/echo-server', 'PUT', { definition: { command, args: [], tools: ['echo'] } });
  await call('agents/import', 'POST', { fileName: 'tool-user.md', content: 'Use the echo tool when asked.' });
  const agent = JSON.parse(await readFile(path.join(root, '.nexus', 'agents', 'tool-user.json'), 'utf8'));
  await writeFile(path.join(root, '.nexus', 'agents', 'tool-user.json'), JSON.stringify({ ...agent, mcp: ['echo-server'] }));
  const { AcpClient } = createRequire(import.meta.url)('../extensions/vscode/acp-client.cjs');
  const asked = [];
  const client = new AcpClient({ node: process.execPath, cli: fileURLToPath(new URL('../src/cli.js', import.meta.url)), cwd: root, demo: true,
    onPermission: async params => { asked.push(params.toolCall.title); return { outcome: { outcome: 'selected', optionId: 'allow' } }; } });
  t.after(() => client.stop());
  await client.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  const session = await client.request('session/new', { cwd: root, mcpServers: [] });
  assert.ok(session.modes.availableModes.some(mode => mode.id === 'tool-user'));
  await client.request('session/set_mode', { sessionId: session.sessionId, modeId: 'tool-user' });
  const result = await client.request('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'Say hello.' }] });
  assert.equal(result.stopReason, 'end_turn');
  assert.ok(asked.includes('Connect to MCP server echo-server'), JSON.stringify(asked));
  assert.equal(approvalTitle({ path: 'NOTES.md' }), 'Write NOTES.md');
  assert.equal(approvalTitle({ type: 'mcp-call', server: 'echo-server', tool: 'echo' }), 'Use MCP tool echo-server/echo');
  // The dashboard's chat and Action review use the same words.
  assert.equal(mcpApprovalText({ type: 'mcp-connect', name: 'echo-server', command: '/bin/node', args: ['server.js', 'stdio'] }), 'connect to MCP server echo-server, which starts /bin/node server.js stdio');
  assert.equal(mcpApprovalText({ type: 'mcp-connect', name: 'web', transport: 'http', url: 'https://example.com/mcp' }), 'connect to MCP server web at https://example.com/mcp');
  assert.equal(mcpApprovalText({ type: 'mcp-call', server: 'echo-server', tool: 'echo' }), 'use MCP tool echo-server/echo');
  assert.equal(mcpApprovalText({ path: 'NOTES.md' }), null);
});
