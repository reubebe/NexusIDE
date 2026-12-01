import { readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { installAgent, validateAgent } from './agents.js';
import { writeState } from './state.js';

const AGENT_FILE_BYTES = 200000;
const slugify = value => { const slug = String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64); return /^[a-z]/.test(slug) ? slug : `agent-${slug}`.replace(/-$/, '').slice(0, 64); };
const listOf = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []).map(item => String(item).trim()).filter(Boolean).slice(0, 40);

/**
 * Read a downloaded agent file without saving anything: NexusIDE JSON, or
 * Markdown instructions from another tool (optional YAML front matter).
 * Grants in the file are reported, never applied: the person chooses them.
 */
export function parseAgentFile({ fileName, content } = {}) {
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 255 || /[\\/\0]/.test(fileName)) throw new Error('Choose one agent file.');
  if (typeof content !== 'string' || !content.trim()) throw new Error('The agent file is empty.');
  if (Buffer.byteLength(content) > AGENT_FILE_BYTES) throw new Error('Agent files must be under 200 KB.');
  const extension = path.extname(fileName).toLowerCase();
  const sha256 = createHash('sha256').update(content).digest('hex');
  if (extension === '.json') {
    let definition;
    try { definition = JSON.parse(content); } catch { throw new Error('This file is not valid JSON.'); }
    const agent = validateAgent(definition);
    const removed = ['mcp', 'applications', 'provider', 'memory', 'memoryLoadout'].filter(key => agent[key] !== undefined && !(Array.isArray(agent[key]) && !agent[key].length));
    return { format: 'nexuside-json', sha256, name: agent.name, instructions: agent.instructions, requested: { read: agent.permissions.read, write: agent.permissions.write, execute: agent.permissions.execute === true }, skills: agent.skills || [], mcp: agent.mcp || [], mentionedTools: [], removed, metadata: {} };
  }
  if (!['.md', '.markdown', '.txt'].includes(extension)) throw new Error('Choose a NexusIDE agent (.json) or Markdown instructions (.md).');
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  const meta = match ? parse(match[1], { maxAliasCount: 20 }) ?? {} : {};
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Agent metadata must be an object.');
  const instructions = (match ? match[2] : content).trim();
  if (!instructions) throw new Error('The agent file has no instructions.');
  return { format: match ? 'markdown-frontmatter' : 'markdown', sha256, name: slugify(meta.name || path.basename(fileName, extension)), instructions, requested: { read: true, write: false, execute: false }, skills: [], mcp: [], mentionedTools: listOf(meta.tools), removed: [], metadata: meta };
}

/** Save an agent from a downloaded file with the name and permissions the person chose. */
export async function importAgentFile(root, { fileName, content, name, allow = {} } = {}) {
  const parsed = parseAgentFile({ fileName, content });
  const agent = { version: 1, name: name ?? parsed.name, instructions: parsed.instructions, permissions: { read: true, write: allow.write === true, execute: allow.execute === true }, ...(parsed.skills.length ? { skills: parsed.skills } : {}) };
  validateAgent(agent);
  await installAgent(root, agent);  // exclusive: an existing agent is never replaced
  const report = { name: agent.name, source: `downloaded file: ${fileName}`, sha256: parsed.sha256, imported: new Date().toISOString(), format: parsed.format, requested: parsed.requested, granted: agent.permissions, removed: parsed.removed, mentionedTools: parsed.mentionedTools, metadata: parsed.metadata,
    warnings: ['Only instructions and chosen permissions are imported. Tools, hooks, model preferences and MCP connections in the file grant nothing; connect tools in NexusIDE.'] };
  await writeState(root, 'imports', `${agent.name}.json`, report);
  return { agent, report };
}

export async function importMarkdownAgent(root, file, { name, source, revision, licenseFile } = {}) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 200000) throw new Error('Agent must be a regular Markdown file under 200 KB.');
  const original = await readFile(file, 'utf8');
  const match = original.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  const meta = match ? parse(match[1], { maxAliasCount: 20 }) : {};
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Agent metadata must be an object.');
  const slug = name || String(meta.name || path.basename(file, '.md')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  const agent = { version: 1, name: slug, instructions: match ? match[2] : original, permissions: { read: true, write: false, execute: false } };
  const report = { name: slug, source: source || path.resolve(file), revision: revision || null, sha256: createHash('sha256').update(original).digest('hex'), imported: new Date().toISOString(), format: match ? 'markdown-frontmatter' : 'markdown', compatibility: 'instructions-only', original, metadata: meta, license: licenseFile ? await readFile(licenseFile, 'utf8') : null, warnings: ['Only instructions are imported. Tools, hooks, model preferences, memory claims and workflow semantics are not automatically implemented.', 'Read-only permissions are assigned by NexusIDE; source metadata grants no capabilities.'] };
  // Validate and create before recording provenance; duplicates never overwrite the agent.
  await installAgent(root, agent);
  await writeState(root, 'imports', `${slug}.json`, report, { exclusive: true });
  return { ...report, original: undefined, agent };
}
