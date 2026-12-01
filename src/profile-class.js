// Where a provider profile sends content and how it is billed, from
// configuration only. Shared by Chat (profile consent) and Code map (Explain).
const local = endpoint => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname); } catch { return false; } };

/** Where a profile sends content and how it is billed, from configuration only. */
export function profileClass(config, name) {
  if (name === null) return { profile: null, transmission: 'route-default', billing: 'route-default' };
  const p = config.providers[name];
  if (!p) throw new Error('Unknown provider profile.');
  if (p.disabled === true) throw new Error('This provider profile is disabled.');
  if (p.kind === 'claude-subscription') return { profile: name, kind: p.kind, model: p.model, transmission: 'remote', billing: 'subscription', endpoint: 'official CLI' };
  if (p.kind === 'demo') return { profile: name, kind: p.kind, model: p.model, transmission: 'none', billing: 'none' };
  const endpoint = p.baseUrl || (p.kind === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1');
  return local(endpoint) ? { profile: name, kind: p.kind, model: p.model, transmission: 'local', billing: 'local', endpoint: new URL(endpoint).origin }
    : { profile: name, kind: p.kind, model: p.model, transmission: 'remote', billing: 'api-per-token', endpoint: new URL(endpoint).origin };
}
