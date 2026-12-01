import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
import { connectMcp } from './mcp.js';
import { acquireWorkspace } from './locks.js';
import { resolveProjectPath } from './file-policy.js';

const required = ['list_projects', 'search_graph', 'trace_path', 'check_index_coverage'];
const inside = (root, file) => { const rel = path.relative(root, file); return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
const bounded = (v, max = 300) => typeof v === 'string' && v.length <= max && !/[\x00-\x1f]/.test(v);
const regex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const digests = new Map();
/** SHA-256 of an executable, cached by file identity: the reviewed binary is about 300 MB. */
export async function executableDigest(file) {
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Not a regular file.');
  const key = [file, info.dev, info.ino, info.size, info.mtimeMs].join(':');
  if (!digests.has(key)) {
    const hash = createHash('sha256');
    await new Promise((resolve, reject) => createReadStream(file).on('data', chunk => hash.update(chunk)).once('end', resolve).once('error', reject));
    if (digests.size >= 16) digests.clear();
    digests.set(key, { sha256: hash.digest('hex'), size: info.size });
  }
  return digests.get(key);
}

export async function codeMapStatus(root) {
  const profile = (await loadConfig(root)).mcp.codegraph;
  const unavailable = reason => ({ available: false, reason });
  if (!profile) return unavailable('Configure the optional codebase-memory-mcp connection named codegraph in Connections.');
  if (profile.transport === 'http' || (profile.envKeys || []).length) return unavailable('Code map requires a local codebase-memory-mcp profile without forwarded credentials.');
  if (!required.every(tool => profile.tools.includes(tool))) return unavailable('The codegraph profile must grant list_projects, search_graph, trace_path, and check_index_coverage.');
  let executable = profile.command, scope, cache, args = [...profile.args];
  if (profile.command === '/usr/bin/env') {
    while (args[0]?.startsWith('CBM_')) {
      const setting = args.shift();
      if (setting.startsWith('CBM_ALLOWED_ROOT=')) scope = setting.slice(17);
      else if (setting.startsWith('CBM_CACHE_DIR=')) cache = setting.slice(14);
      else return unavailable('Unsupported codegraph launcher setting.');
    }
    executable = args.shift();
  }
  if (!executable || !path.isAbsolute(executable) || !['codebase-memory-mcp', 'codebase-memory-mcp.exe'].includes(path.basename(executable)) || !args.includes('--ui=false') || args.some(arg => !['--ui=false', '--tool-profile=analysis'].includes(arg))) return unavailable('Use the reviewed codebase-memory-mcp binary with --ui=false and optional --tool-profile=analysis.');
  const canonical = await realpath(root);
  if (!scope || !path.isAbsolute(scope) || !inside(canonical, await realpath(scope))) return unavailable('Set CBM_ALLOWED_ROOT to this workspace or a source folder inside it.');
  scope = await realpath(scope);
  await resolveProjectPath(canonical, path.relative(canonical, scope) || '.');
  // Approval covers the binary's content as well as its path: a replaced
  // executable produces a new digest and needs a fresh approval.
  let pinned;
  try { pinned = await executableDigest(executable); }
  catch { return unavailable(`The configured codebase-memory-mcp executable is missing or unreadable (${executable}). Set up Code map again.`); }
  const digest = createHash('sha256').update(JSON.stringify(profile)).update('\0' + pinned.sha256).digest('hex');
  // An index folder inside the project (the earlier setup) is private to it but
  // competes with other projects for the tool's one-folder-per-account rule.
  const cacheLocation = cache && path.isAbsolute(cache) && [canonical, path.resolve(root)].some(base => inside(base, path.resolve(cache))) ? 'project' : 'shared';
  return { available: true, digest, command: executable, executableSha256: pinned.sha256, cacheLocation, scope: path.relative(canonical, scope) || '.', tools: required, note: 'Queries start this local process and read its existing index. The backend may refresh its own cache. No model request is made.' };
}

function decode(raw) {
  if (typeof raw !== 'string' || raw.length > 100000) throw new Error('Code map result is too large.');
  const envelope = JSON.parse(raw);
  if (envelope.isError || envelope.truncated) throw new Error('Graph service could not complete this bounded query.');
  const value = envelope.structuredContent || JSON.parse(envelope.content?.filter(item => item.type === 'text').map(item => item.text).join(''));
  if (!value || typeof value !== 'object' || value.error) throw new Error('Invalid graph response.');
  return value;
}

/**
 * Relationship rows are static-index claims, never runtime proof. A resolver
 * confidence of at least 0.9 is "matched"; anything lower is "inferred"; a row
 * without a confidence signal is "unrated". Only the last two need checking.
 */
export function edgeClass(confidence) {
  if (!Number.isFinite(confidence)) return 'unrated';
  return confidence >= 0.9 ? 'matched' : 'inferred';
}

export function graphRows(table, limit = 20) {
  if (Array.isArray(table?.cols) && Array.isArray(table.rows)) {
    // BM25 queries use a flat qn/file table; exact-symbol and traversal queries
    // use grouped tables. Normalize both documented backend response shapes.
    return table.rows.slice(0, limit).map(row => {
      if (!Array.isArray(row)) throw new Error('Invalid graph row.');
      const value = Object.fromEntries(table.cols.map((key, i) => [key, row[i]]));
      if (!bounded(value.qn, 1800) || !value.qn) throw new Error('Invalid qualified symbol.');
      return { name: value.qn.split('.').at(-1), qualifiedName: value.qn, file: bounded(value.file) ? value.file : null, lines: bounded(value.lines, 40) ? value.lines : '', confidence: null, strategy: '', test: false };
    });
  }
  if (!Array.isArray(table?.cols) || !Array.isArray(table?.groups)) throw new Error('Unsupported graph result format.');
  const rows = [];
  for (const group of table.groups.slice(0, 100)) {
    if (!Array.isArray(group.rows) || !bounded(group.qn_prefix ?? '', 1500)) throw new Error('Invalid graph group.');
    for (const row of group.rows) {
      if (rows.length >= limit) return rows;
      if (!Array.isArray(row)) throw new Error('Invalid graph row.');
      const value = Object.fromEntries(table.cols.map((key, i) => [key, row[i]]));
      if (!bounded(value.name, 300)) throw new Error('Invalid symbol name.');
      const confidence = Number.isFinite(value.confidence) ? value.confidence : null;
      rows.push({ name: value.name, qualifiedName: group.qn_prefix ? `${group.qn_prefix}.${value.name}` : value.name, file: bounded(group.file) ? group.file : null, lines: bounded(value.lines, 40) ? value.lines : '', confidence, strategy: bounded(value.strategy, 80) ? value.strategy : '', test: value.test === true, evidenceClass: edgeClass(confidence) });
    }
  }
  return rows;
}

// Starting codebase-memory-mcp and joining its coordination daemon takes several
// seconds; a tool call takes about 0.1 s. With reuse, one session per project is
// kept briefly and only for the exact approved digest (config and binary hash).
// It is closed when idle, after any error, before indexing and on shutdown.
const sessions = new Map();
export async function closeCodeMapSession(root) {
  const canonical = await realpath(root).catch(() => root);
  const entry = sessions.get(canonical);
  if (!entry) return;
  sessions.delete(canonical); clearTimeout(entry.timer); entry.controller.abort();
  await entry.connection.close().catch(() => {});
}
export async function closeAllCodeMapSessions() { await Promise.allSettled([...sessions.keys()].map(closeCodeMapSession)); }
async function pooledSession(canonical, digest, open, signal) {
  const current = sessions.get(canonical);
  if (current?.digest === digest) { clearTimeout(current.timer); return current; }
  if (current) await closeCodeMapSession(canonical);
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('Code map connection cancelled.'));
  const timer = setTimeout(stop, 30000);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const entry = { digest, controller, connection: await open(controller.signal), timer: null };
    sessions.set(canonical, entry);
    return entry;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

export async function queryCodeMap(root, input, { connect = connectMcp, signal, reuse = false, idleMs = 90_000 } = {}) {
  if (!input || Object.keys(input).some(k => !['operation', 'digest', 'approved', 'project', 'query', 'symbol'].includes(k)) || !['projects', 'search', 'neighbors'].includes(input.operation) || input.approved !== true || !/^[a-f0-9]{64}$/.test(input.digest || '')) throw new Error('Review and approve the configured code map connection first.');
  if (input.operation !== 'projects' && (!bounded(input.project, 200) || !input.project)) throw new Error('Select an indexed project.');
  if (input.operation === 'search' && (!bounded(input.query, 120) || !input.query.trim())) throw new Error('Search needs 1–120 characters.');
  if (input.operation === 'neighbors' && (!bounded(input.symbol, 1800) || !input.symbol)) throw new Error('Select a symbol.');
  const release = await acquireWorkspace(root, root, randomUUID());
  let connection, pooled, failed = false;
  try {
    const status = await codeMapStatus(root);
    if (!status.available) throw new Error(status.reason);
    if (status.digest !== input.digest) throw new Error('Graph configuration changed. Refresh and approve it again.');
    const timeout = AbortSignal.timeout(30000), cancelled = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const open = connectionSignal => connect(root, { mcp: ['codegraph'] }, async request => request.type === 'mcp-connect' ? request.name === 'codegraph' : request.type === 'mcp-call' && required.includes(request.tool), connectionSignal);
    if (reuse) { pooled = await pooledSession(await realpath(root), status.digest, open, cancelled); connection = pooled.connection; }
    else connection = await open(cancelled);
    const call = async (name, args) => {
      const tool = connection.tools.find(t => t.description.startsWith(`[codegraph/${name}]`));
      if (!tool) throw new Error(`Graph service is missing ${name}.`);
      return decode(await connection.call(tool.name, args, reuse ? { signal: cancelled } : undefined));
    };
    const listed = await call('list_projects', { format: 'json', limit: 50 });
    const canonical = await realpath(root), projects = [];
    for (const p of (listed.projects || []).slice(0, 50)) {
      if (!bounded(p.name, 200) || typeof p.root_path !== 'string' || !path.isAbsolute(p.root_path)) continue;
      try {
        const directory = await realpath(p.root_path);
        if (!inside(canonical, directory) || !inside(path.resolve(canonical, status.scope), directory)) continue;
        const scope = path.relative(canonical, directory) || '.';
        await resolveProjectPath(canonical, scope);
        projects.push({ name: p.name, scope });
      } catch { /* inaccessible or protected project roots are not presented */ }
    }
    if (input.operation === 'projects') return { projects, truncated: Boolean(listed.has_more), backend: 'codebase-memory-mcp' };
    const project = projects.find(p => p.name === input.project);
    if (!project) throw new Error('Index is not available inside the approved workspace scope.');
    const coverage = await call('check_index_coverage', { project: project.name, scopes: ['.'], scope_limit: 10, format: 'json' });
    const freshness = { indexedAt: bounded(coverage.indexed_at, 100) ? coverage.indexed_at : 'unknown', statuses: (coverage.scopes || []).slice(0, 10).map(s => bounded(s.status, 100) ? s.status : 'unknown'), warning: 'Best-effort index coverage only. Missing edges do not prove a function is unused; check current source.' };
    const search = await call('search_graph', { project: project.name, ...(input.operation === 'search' ? { query: input.query.trim() } : { qn_pattern: '^' + regex(input.symbol) + '$' }), format: 'json', limit: 20, max_output_tokens: 5000 });
    const symbols = graphRows(search);
    // Search and relationship cards share the same validated source links.
    const sourceLinks = async rows => {
      for (const symbol of rows) {
        const candidate = symbol.file && !path.isAbsolute(symbol.file) && !symbol.file.split(/[\\/]/).includes('..') ? path.join(project.scope, symbol.file) : null;
        try { if (!candidate) throw new Error(); await resolveProjectPath(canonical, candidate); symbol.path = candidate; }
        catch { symbol.path = null; }
        delete symbol.file;
      }
      return rows;
    };
    await sourceLinks(symbols);
    if (input.operation === 'search') return { project, freshness, symbols, truncated: Boolean(search.truncated || search.has_more) };
    const selected = symbols.find(s => s.qualifiedName === input.symbol);
    if (!selected) throw new Error('Symbol no longer exists in this index. Search again.');
    const incoming = await call('trace_path', { project: project.name, function_name: input.symbol, direction: 'inbound', depth: 1, limit: 20, max_output_tokens: 5000, include_tests: true, include_evidence: true, format: 'json' });
    const outgoing = await call('trace_path', { project: project.name, function_name: input.symbol, direction: 'outbound', depth: 1, limit: 20, max_output_tokens: 5000, include_tests: true, include_evidence: true, format: 'json' });
    return { project, freshness, selected, callers: await sourceLinks(graphRows(incoming.callers)), callees: await sourceLinks(graphRows(outgoing.callees)), truncated: Boolean(incoming.truncated || incoming.has_more || outgoing.truncated || outgoing.has_more), queriedAt: new Date().toISOString() };
  } catch (error) { failed = true; throw error; }
  finally {
    try {
      if (!reuse) await connection?.close();
      else if (pooled) {
        const canonical = await realpath(root);
        if (sessions.get(canonical) !== pooled) { /* replaced or closed meanwhile */ }
        else if (failed) await closeCodeMapSession(canonical);
        else { pooled.timer = setTimeout(() => { if (sessions.get(canonical) === pooled) closeCodeMapSession(canonical); }, idleMs); pooled.timer.unref?.(); }
      }
    } finally { await release(); }
  }
}
