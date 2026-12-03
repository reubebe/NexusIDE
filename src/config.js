import { validateBudget } from './run-budget.js';
import { subscriptionProvider } from './subscription-provider.js';
import { readState, writeState, safeName } from './state.js';
import { createProvider, validateProviderOptions } from './providers.js';
import { getSecret } from './vault.js';
import { validateEmbedding } from './embedding-config.js';
import { credentialEndpointAllowed } from './provider-catalog.js';
import { validateWebSearchConfig } from './web-search.js';

/** Where agent commands run: on this computer (default), in Docker, or in a BoxLite VM. */
export function validateSandbox(sandbox) {
  if (!sandbox || typeof sandbox !== 'object' || Array.isArray(sandbox) || Object.keys(sandbox).some(k => !['mode', 'image'].includes(k))) throw new Error('Sandbox settings take a mode and an image.');
  if (!['host', 'docker', 'boxlite'].includes(sandbox.mode)) throw new Error('Sandbox mode must be host, docker or boxlite.');
  if (sandbox.mode === 'host' ? sandbox.image !== undefined : !(typeof sandbox.image === 'string' && /^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(sandbox.image))) throw new Error(sandbox.mode === 'host' ? 'Host mode takes no image.' : 'The sandbox image must be pinned by sha256 digest, for example python:3.12-slim@sha256:….');
  return sandbox;
}
export const defaultConfig = { version: 1, providers: {}, routes: {}, limits: { maxSteps: 20, maxContextChars: 160000 }, mcp: {} };
export async function loadConfig(root) { return validateConfig(await readState(root, 'config', 'project.json', structuredClone(defaultConfig))); }
export function validateConfig(config) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(config) || config.version !== 1 || !object(config.providers) || !object(config.routes) || !object(config.mcp)) throw new Error('Invalid project configuration.');
  if (Object.keys(config).some(k => !['version', 'providers', 'routes', 'limits', 'mcp', 'applications', 'embeddings', 'webSearch', 'sandbox'].includes(k))) throw new Error('Unknown configuration field.');
  if (config.sandbox !== undefined) validateSandbox(config.sandbox);
  if (config.embeddings !== undefined) validateEmbedding(config.embeddings);
  if (config.webSearch !== undefined) validateWebSearchConfig(config.webSearch);
  for (const name of Object.keys(config.routes)) { safeName(name); if (typeof config.routes[name] !== 'string' || !Object.hasOwn(config.providers, config.routes[name])) throw new Error('Route must name a configured provider.'); }
  if (config.limits && (!Number.isInteger(config.limits.maxSteps) || config.limits.maxSteps < 1 || config.limits.maxSteps > 100 || !Number.isInteger(config.limits.maxContextChars) || config.limits.maxContextChars < 1000 || config.limits.maxContextChars > 2000000)) throw new Error('Invalid run limits.');
  validateBudget(config.limits);
  for (const [name, p] of Object.entries(config.providers)) {
    safeName(name);
    if (!object(p) || !['anthropic', 'compatible', 'responses', 'demo', 'claude-subscription'].includes(p.kind) || typeof p.model !== 'string' || !p.model.trim()) throw new Error(`Invalid provider ${name}`);
    if (Object.keys(p).some(k => !['kind', 'model', 'baseUrl', 'keyEnv', 'keySecret', 'inputCostPerMillion', 'outputCostPerMillion', 'timeoutMs', 'maxOutputTokens', 'tokenLimitField', 'vision', 'stream', 'label', 'disabled', 'accountId', 'accountBinding'].includes(k))) throw new Error('Provider configuration contains unsupported fields. Store keys in environment variables or the vault.');
    if (p.kind === 'claude-subscription') {
      if (!/^[a-f0-9-]{36}$/.test(p.accountId || '') || !/^[a-f0-9]{64}$/.test(p.accountBinding || '') || Object.keys(p).some(k => !['kind', 'model', 'accountId', 'accountBinding', 'timeoutMs', 'label', 'disabled'].includes(k))) throw new Error('Invalid subscription profile. Reconnect the official CLI account.');
    } else if (p.accountId !== undefined || p.accountBinding !== undefined) throw new Error('Only subscription profiles can bind CLI accounts.');
    if (p.label !== undefined && (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 120)) throw new Error('Invalid profile label.');
    if (p.disabled !== undefined && typeof p.disabled !== 'boolean') throw new Error('Invalid profile enabled state.');
    validateProviderOptions(Object.fromEntries(['timeoutMs', 'maxOutputTokens', 'tokenLimitField', 'vision', 'stream'].filter(k => p[k] !== undefined).map(k => [k, p[k]])));
    if (p.baseUrl !== undefined) {
      if (typeof p.baseUrl !== 'string') throw new Error('Provider baseUrl must be a URL.');
      const url = new URL(p.baseUrl);
      if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Provider endpoint must use HTTPS or local HTTP without credentials, query or fragment.');
    }
    if (p.keySecret) { safeName(p.keySecret); if (p.keyEnv) throw new Error('Choose keyEnv or keySecret, not both.'); }
    if (p.keyEnv !== undefined && (typeof p.keyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(p.keyEnv))) throw new Error('Invalid key environment variable.');
    for (const key of ['inputCostPerMillion', 'outputCostPerMillion']) if (p[key] !== undefined && (!Number.isFinite(p[key]) || p[key] < 0)) throw new Error('Invalid token rate.');
  }
  for (const [name, m] of Object.entries(config.mcp)) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name) || !object(m) || !Array.isArray(m.tools) || m.tools.some(t => typeof t !== 'string')) throw new Error('Invalid MCP server definition.');
    if (m.transport === 'http') {
      if (typeof m.url !== 'string') throw new Error('HTTP MCP needs a URL.');
      const url = new URL(m.url);
      if (url.username || url.password || url.hash || url.search || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('MCP URL must use HTTPS or local HTTP, without credentials, query or fragment.');
      if (m.keyEnv !== undefined && (typeof m.keyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(m.keyEnv))) throw new Error('Invalid MCP credential variable.');
      if (Object.keys(m).some(k => !['transport', 'url', 'keyEnv', 'tools'].includes(k))) throw new Error('Unknown HTTP MCP setting.');
    } else {
      if (m.transport !== undefined && m.transport !== 'stdio') throw new Error('Unsupported MCP transport.');
      if (typeof m.command !== 'string' || !m.command || !Array.isArray(m.args) || m.args.some(a => typeof a !== 'string')) throw new Error('Invalid MCP server definition.');
      if (Object.keys(m).some(k => !['transport', 'command', 'args', 'tools', 'envKeys'].includes(k))) throw new Error('Unknown MCP setting. Use envKeys to reference credentials.');
    }
    if (m.envKeys !== undefined && (!Array.isArray(m.envKeys) || m.envKeys.some(k => typeof k !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(k)))) throw new Error('Invalid MCP environment keys.');
  }
  if (config.applications !== undefined && !object(config.applications)) throw new Error('applications must be an object.');
  for (const [name, app] of Object.entries(config.applications || {})) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name) || !object(app) || typeof app.command !== 'string' || !app.command || !Array.isArray(app.args) || app.args.some(a => typeof a !== 'string')) throw new Error('Invalid application definition.');
    if (Object.keys(app).some(k => !['command', 'args', 'cwd', 'envKeys', 'timeoutMs'].includes(k))) throw new Error('Unsupported application setting.');
    if (app.cwd !== undefined && typeof app.cwd !== 'string') throw new Error('Application cwd must be a path.');
    if (app.timeoutMs !== undefined && (!Number.isInteger(app.timeoutMs) || app.timeoutMs < 1000 || app.timeoutMs > 3600000)) throw new Error('Application timeout must be 1 second to 1 hour.');
    if (app.envKeys !== undefined && (!Array.isArray(app.envKeys) || app.envKeys.some(k => typeof k !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(k)))) throw new Error('Invalid application environment keys.');
  }
  return config;
}
export async function saveConfig(root, config) { await writeState(root, 'config', 'project.json', validateConfig(config)); }
export async function routeProvider(root, agent, { demo = false, providerName, env = process.env, accountHome } = {}) {
  if (demo) return createProvider({ NEXUS_PROVIDER: 'demo' });
  const config = await loadConfig(root);
  const selected = providerName || agent.provider || (Object.hasOwn(config.routes, agent.name) ? config.routes[agent.name] : undefined) || config.routes.default;
  if (!selected) {
    // No saved route: only the command line's environment variables can supply a model.
    // Say what to do in the app, not just which variable is missing.
    if (!env.NEXUS_MODEL && (env.NEXUS_PROVIDER || 'compatible') !== 'demo') throw new Error(`No model is set for the ${agent.name} agent. In Connections, choose a model and set "Use for" to the workspace default or to ${agent.name}, or pick a model profile in the conversation. From the command line, set NEXUS_MODEL and NEXUS_BASE_URL, or use --demo.`);
    return createProvider(env);
  }
  const p = Object.hasOwn(config.providers, selected) ? config.providers[selected] : undefined;
  if (!p) throw new Error(`Unknown provider profile: ${selected}`);
  if (p.disabled === true) throw new Error('The selected provider profile is disabled. Choose another route explicitly.');
  if (p.kind === 'claude-subscription') { const provider = subscriptionProvider(p, { home: accountHome }); provider.profile = selected; return provider; }
  const endpoint = p.baseUrl || (p.kind === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1');
  // Checked before the key is read, so a mismatched profile never transmits it.
  if (p.keyEnv && !credentialEndpointAllowed(p.keyEnv, endpoint)) throw new Error(`Refusing to send ${p.keyEnv} to ${new URL(endpoint).origin}. That key belongs to a different provider endpoint; use a separate variable or vault secret for this endpoint.`);
  if (p.keyEnv && !env[p.keyEnv]) throw new Error(`Provider credential is unavailable: ${p.keyEnv}`);
  const provider = createProvider({ NEXUS_PROVIDER: p.kind, NEXUS_MODEL: p.model, NEXUS_BASE_URL: p.baseUrl, NEXUS_API_KEY: p.keySecret ? await getSecret(root, p.keySecret, env.NEXUS_VAULT_PASSWORD) : p.keyEnv ? env[p.keyEnv] : undefined }, Object.fromEntries(['timeoutMs', 'maxOutputTokens', 'tokenLimitField', 'vision', 'stream'].filter(k => p[k] !== undefined).map(k => [k, p[k]])));
  provider.profile = selected;
  provider.rates = { input: p.inputCostPerMillion, output: p.outputCostPerMillion };
  return provider;
}
