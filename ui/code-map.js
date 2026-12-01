// All graph strings remain text. No remote HTML, inline handlers, or source execution.
export function createCodeMap({ api, openSource, openTab }) {
  const $ = name => document.getElementById('code-map-' + name);
  const element = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
  const button = (text, onClick, cls) => { const b = element('button', text, cls); b.type = 'button'; b.onclick = onClick; return b; };
  let connection, busy = false, loaded = false, checked = null, building = null;
  const clear = () => { $('results').replaceChildren(); $('neighbors').replaceChildren(); $('neighbors').hidden = true; $('freshness').textContent = ''; };
  const controls = () => {
    const consent = connection?.available && $('approved').checked;
    $('connect').disabled = busy || !consent;
    $('build').disabled = busy || !consent;
    $('remove').disabled = busy || !consent;
    $('project').disabled = busy || !consent || !$('project').value;
    $('query').disabled = busy || !consent || !$('project').value;
    $('search').disabled = busy || !consent || !$('project').value;
    $('approved').disabled = busy || !connection?.available;
    $('refresh').disabled = busy;
    $('setup-approved').disabled = busy || !checked;
    $('configure').disabled = busy || !checked || !$('setup-approved').checked;
    $('check').disabled = busy || !$('exe').value.trim();
  };
  const run = fn => async event => { event?.preventDefault(); if (busy) return; busy = true; controls(); try { await fn(); } catch (e) { $('status').textContent = e.message; } finally { busy = false; controls(); } };
  const query = data => api('code-map', 'POST', { ...data, approved: $('approved').checked, digest: connection?.digest });
  const freshness = result => { $('freshness').textContent = `Scope: ${result.project.scope} · Index recorded: ${result.freshness.indexedAt} · ${result.freshness.statuses.join(', ') || 'Coverage unknown'}. ${result.freshness.warning}`; };
  const megabytes = bytes => `${(bytes / 1048576).toFixed(1)} MB`;
  const count = (n, word, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;
  function symbolCard(symbol, selected = false) {
    const card = element('div', undefined, 'code-map-symbol' + (selected ? ' selected' : ''));
    const label = element('button', symbol.name, 'code-map-symbol-name text-button'); label.type = 'button';
    label.title = symbol.qualifiedName;
    label.onclick = run(() => neighbors(symbol.qualifiedName));
    card.append(label, element('small', symbol.qualifiedName));
    if (symbol.strategy) card.append(element('small', `${symbol.strategy}${symbol.confidence !== null ? ` · confidence ${symbol.confidence}` : ''}${symbol.test ? ' · test' : ''}`));
    if (symbol.evidenceClass) card.append(element('small', symbol.evidenceClass === 'matched' ? 'Matched by the static index (high resolver confidence). Not runtime proof.' : symbol.evidenceClass === 'inferred' ? 'Uncertain: inferred by the static index. Check the source before relying on it.' : 'Uncertain: no confidence reported. Check the source before relying on it.'));
    if (symbol.path) {
      const source = element('button', `${symbol.path}${symbol.lines ? ':' + symbol.lines : ''} ↗`, 'text-button code-map-source'); source.type = 'button';
      source.onclick = run(() => openSource(symbol.path, symbol.lines)); card.append(source);
    }
    return card;
  }

  // Explain with a model: preview the exact message and destination, then send.
  async function explainPanel(selected) {
    const panel = element('section', undefined, 'code-map-explain');
    panel.setAttribute('aria-label', 'Explain this function with a model');
    panel.append(element('h2', 'Explain with a model'));
    const config = await api('config').catch(() => ({ providers: {}, routes: {} }));
    const profiles = Object.entries(config.providers || {}).filter(([, p]) => !p.disabled && p.kind !== 'demo');
    if (!profiles.length) {
      panel.append(element('p', 'Explanations need a saved model profile, such as a local Ollama model or Claude. Add one in Connections.', 'helper'), button('Open Connections', () => openTab?.('settings'), 'text-button'));
      return panel;
    }
    const select = element('select'); select.id = 'code-map-explain-profile';
    for (const [name, p] of profiles) {
      const local = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])[:/]/.test(p.baseUrl || '');
      const option = element('option', `${p.label || name} · ${p.model} · ${local ? 'stays on this computer' : p.kind === 'claude-subscription' ? 'subscription' : 'sent to the provider'}`); option.value = name;
      select.append(option);
    }
    if (config.routes?.default && profiles.some(([name]) => name === config.routes.default)) select.value = config.routes.default;
    const label = element('label', 'Model profile'); label.append(select);
    const body = element('div', undefined, 'code-map-explain-body');
    const request = () => ({ project: $('project').value, symbol: selected.qualifiedName, profile: select.value, approved: $('approved').checked, digest: connection?.digest });
    const preview = run(async () => {
      body.replaceChildren(element('p', 'Preparing the exact message…', 'helper'));
      const p = await api('code-map/explain/preview', 'POST', request());
      const where = p.destination.transmission === 'local' ? `Stays on this computer: ${p.destination.label} (${p.destination.model}) at ${p.destination.endpoint}.`
        : `Sends ${p.characters.toLocaleString()} characters to ${p.destination.endpoint} (${p.destination.label}, ${p.destination.model}). Billing: ${p.destination.billing === 'subscription' ? 'your subscription' : 'per token on that account'}.`;
      const items = [element('p', where, 'code-map-destination'), element('p', `Lines ${p.context.excerptFrom}–${p.context.excerptTo} of ${p.context.path}, plus ${count(p.context.callers, 'caller')} and ${count(p.context.callees, 'callee')} from the index.${p.redactions ? ` ${p.redactions} redaction${p.redactions === 1 ? '' : 's'} applied.` : ''}`, 'helper')];
      if (p.context.drift) items.push(element('p', 'The function name is not in the indexed lines of the current file. The index may be stale; rebuild it before trusting the excerpt.', 'chat-error'));
      if (p.context.cut) items.push(element('p', 'The excerpt stops before the function ends.', 'helper'));
      const details = element('details'); details.append(element('summary', `Exact message (${p.characters.toLocaleString()} characters)`), element('pre', p.message, 'code-map-message'));
      const send = button('Send and explain', run(async () => {
        body.replaceChildren(element('p', 'Waiting for the model…', 'helper'));
        body.replaceChildren(explanation(await api('code-map/explain', 'POST', { ...request(), previewDigest: p.digest, send: true }), selected));
      }), 'primary');
      body.replaceChildren(...items, details, send, button('Cancel', () => body.replaceChildren(), 'text-button'));
      send.focus();
    });
    panel.append(label, button('Preview what will be sent', preview, 'secondary'), body);
    return panel;
  }
  function explanation(result, selected) {
    const card = element('article', undefined, 'code-map-explanation');
    card.append(element('h3', 'Explanation'), element('p', `${result.profile} · ${result.model} · ${result.label}.`, 'helper'));
    const pattern = /\bL<?(\d{1,7})>?(?:\s*[-–]\s*L?<?(\d{1,7})>?)?(?![\w])/g;
    // Shown as plain text: simple Markdown emphasis and heading marks are dropped.
    const plainText = result.text.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '');
    // Inline `code` becomes <code>; citations outside code become checked links.
    const linked = (p, text) => {
      let cursor = 0;
      for (const match of text.matchAll(pattern)) {
        p.append(document.createTextNode(text.slice(cursor, match.index)));
        const start = Number(match[1]), end = Number(match[2] || match[1]);
        const valid = start >= result.excerptFrom && end >= start && end <= result.excerptTo;
        if (valid && selected.path) { const link = button(match[0], run(() => openSource(selected.path, `${start}-${end}`)), 'text-button code-map-citation'); link.setAttribute('aria-label', `Open lines ${start} to ${end}`); p.append(link); }
        else { const span = element('span', match[0], 'code-map-citation-outside'); span.title = 'Not inside the excerpt that was sent; may be wrong.'; p.append(span); }
        cursor = match.index + match[0].length;
      }
      p.append(document.createTextNode(text.slice(cursor)));
    };
    for (const paragraph of plainText.split(/\n{2,}/)) {
      const p = element('p');
      paragraph.split(/`([^`\n]{1,200})`/).forEach((part, index) => { if (index % 2) p.append(element('code', part)); else linked(p, part); });
      card.append(p);
    }
    const { total, outside } = result.citations;
    card.append(element('p', total ? `${total - outside} of ${total} line citations point inside the excerpt that was sent (lines ${result.excerptFrom}–${result.excerptTo}).${outside ? ' Citations outside it are marked and may be wrong.' : ''}` : 'The answer cites no lines, so none of it could be checked against the excerpt.', 'helper'));
    if (result.drift) card.append(element('p', 'The index may be stale for this function.', 'helper'));
    return card;
  }

  async function neighbors(symbol) {
    $('status').textContent = 'Reading direct relationships…';
    const result = await query({ operation: 'neighbors', project: $('project').value, symbol });
    freshness(result);
    const grid = element('div', undefined, 'code-map-grid');
    for (const [heading, symbols, selected] of [['Callers →', result.callers, false], ['Selected function →', [result.selected], true], ['Callees', result.callees, false]]) {
      const column = element('section', undefined, 'code-map-column'); column.append(element('h2', heading));
      if (!symbols.length) column.append(element('p', 'No direct relationships returned.', 'helper'));
      for (const value of symbols) column.append(symbolCard(value, selected));
      grid.append(column);
    }
    $('neighbors').replaceChildren(grid, await explainPanel(result.selected)); $('neighbors').hidden = false;
    $('status').textContent = `${count(result.callers.length, 'caller')} · ${count(result.callees.length, 'callee')} shown.${result.truncated ? ' Results limited; additional relationships were omitted.' : ''} Select a related function to continue. Source line locations come from the index.`;
    $('neighbors').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  // Setup: check an existing executable (never downloaded), choose the folder, approve.
  const consentText = () => {
    const folder = $('scope').value === '.' ? 'the whole project' : `the ${$('scope').value} folder`;
    $('setup-consent-text').textContent = checked
      ? ` I approve running ${checked.path} (SHA-256 ${checked.sha256.slice(0, 12)}…) on this computer to index ${folder} and answer Code map queries. It runs with my user permissions; its allowed-root setting limits what it indexes but is not a sandbox.`
      : ' Check the executable first.';
  };
  async function showSetup() {
    const options = await api('code-map/setup');
    $('exe-list').replaceChildren(...options.candidates.map(c => Object.assign(element('option'), { value: c.path, label: `${c.source} · ${megabytes(c.size)}` })));
    if (!$('exe').value && options.candidates[0]) $('exe').value = options.candidates[0].path;
    $('scope').replaceChildren(...options.folders.map(folder => Object.assign(element('option', folder === '.' ? 'Whole project' : folder), { value: folder })));
    $('scope').value = options.status.available && options.folders.includes(options.status.scope) ? options.status.scope : options.suggestedScope;
    $('exe-info').textContent = options.candidates.length ? `Found ${options.candidates.length} candidate${options.candidates.length === 1 ? '' : 's'}. Check one before approving.` : 'No codebase-memory-mcp executable was found on PATH or in common folders. Enter the absolute path of a copy you have reviewed.';
    $('setup-note').textContent = `${options.note} The index is stored in ${options.cache}.`;
    checked = null; $('setup-approved').checked = false; consentText();
    $('setup-panel').hidden = false;
  }
  $('exe').oninput = () => { checked = null; $('setup-approved').checked = false; $('exe-info').textContent = 'Check this executable before approving.'; consentText(); controls(); };
  $('scope').onchange = () => { $('setup-approved').checked = false; consentText(); controls(); };
  $('check').onclick = run(async () => {
    $('exe-info').textContent = 'Reading and fingerprinting the file. It is not run.';
    // macOS pauses the read while it asks whether NexusIDE may open a protected
    // folder such as Downloads; say so rather than looking stuck.
    const slow = setTimeout(() => { $('exe-info').textContent = 'Still reading. If macOS is asking whether NexusIDE may access this folder (for example Downloads), answer that prompt to continue.'; }, 3000);
    try { checked = await api('code-map/setup/check', 'POST', { executable: $('exe').value.trim() }); }
    finally { clearTimeout(slow); }
    $('exe-info').textContent = `${checked.path} · ${megabytes(checked.size)} · SHA-256 ${checked.sha256}`;
    consentText();
  });
  $('setup-approved').onchange = controls;
  $('configure').onclick = run(async () => {
    await api('code-map/setup', 'POST', { executable: checked.path, sha256: checked.sha256, scope: $('scope').value, approved: true });
    $('setup-panel').hidden = true; checked = null;
    await loadConnection();
    $('status').textContent = 'Code map is set up for this project. Allow the local process above, then select Build index.';
  });
  $('build').onclick = run(async () => {
    building = new AbortController();
    $('cancel-build').hidden = false; $('cancel-build').focus();
    $('status').textContent = 'Building the index. Large projects can take a few minutes.';
    try {
      const result = await api('code-map/index', 'POST', { approved: $('approved').checked, digest: connection?.digest }, { signal: building.signal });
      $('status').textContent = `Index ${result.name} built for ${result.scope === '.' ? 'the whole project' : result.scope} in ${(result.durationMs / 1000).toFixed(1)} s. Loading indexes…`;
      await loadIndexes();
    } catch (error) {
      throw building.signal.aborted ? new Error('Indexing cancelled. Build again before relying on the index.') : error;
    } finally { building = null; $('cancel-build').hidden = true; }
  });
  $('cancel-build').onclick = () => building?.abort();
  $('remove').onclick = () => { $('remove-confirm').hidden = false; $('remove-run').focus(); };
  $('remove-cancel').onclick = () => { $('remove-confirm').hidden = true; $('remove').focus(); };
  $('remove-run').onclick = run(async () => {
    $('status').textContent = 'Removing this project\'s index…';
    const result = await api('code-map/index/remove', 'POST', { approved: $('approved').checked, digest: connection?.digest, remove: true });
    $('remove-confirm').hidden = true; clear();
    $('project').replaceChildren(Object.assign(element('option', 'No index yet'), { value: '' }));
    $('status').textContent = result.removed.length ? `Removed ${result.removed.join(', ')}. Build index creates it again.` : 'This project had no index to remove.';
  });

  async function loadConnection() {
    loaded = true; connection = undefined; $('approved').checked = false; clear();
    $('project').replaceChildren(element('option', 'Load indexes first'));
    $('project').firstChild.value = '';
    connection = await api('code-map');
    $('connection').textContent = connection.available ? `Local codebase-memory-mcp · scope ${connection.scope}. ${connection.note}` : connection.reason;
    $('command').hidden = !connection.available;
    $('command').textContent = connection.available ? `${connection.command}\nSHA-256 ${connection.executableSha256}` : '';
    if (!connection.available) $('project').replaceChildren(Object.assign(element('option', 'Not set up for this project'), { value: '' }));
    $('setup').hidden = false;
    $('setup').textContent = connection.available ? 'Change setup…' : 'Set up Code map…';
    $('setup-panel').hidden = true; $('remove-confirm').hidden = true;
    $('status').textContent = !connection.available ? 'Code map uses the separate codebase-memory-mcp tool. It is not set up for this project. Select Set up Code map to use a copy already on this computer.'
      : connection.cacheLocation === 'project' ? 'This project keeps its index in its own folder, so Code map can conflict with other projects that are open at the same time. Select Change setup… to use the shared folder, then build the index again.'
      : 'Review the connection above, then allow the local process. Build index creates or refreshes the index; Load indexes lists it.';
  }
  const load = run(loadConnection);
  $('refresh').onclick = load;
  $('setup').onclick = run(showSetup);
  $('approved').onchange = () => { if (!$('approved').checked) clear(); controls(); };
  async function loadIndexes() {
    clear(); $('status').textContent = 'Loading indexes inside this workspace…';
    const result = await query({ operation: 'projects' });
    const options = result.projects.map(p => { const o = element('option', `${p.name} · ${p.scope}`); o.value = p.name; return o; });
    if (!options.length) { const option = element('option', 'No index yet'); option.value = ''; options.push(option); }
    $('project').replaceChildren(...options);
    $('status').textContent = result.projects.length ? `${count(result.projects.length, 'index', 'indexes')} available.${result.truncated ? ' Project list is limited to the first 50 entries.' : ''} Search for a function to begin.` : 'No index was found in the approved folder. Select Build index to create one.';
  }
  $('connect').onclick = run(loadIndexes);
  $('project').onchange = () => { clear(); controls(); };
  $('form').onsubmit = run(async () => {
    clear(); $('status').textContent = 'Searching the code index…';
    const result = await query({ operation: 'search', project: $('project').value, query: $('query').value });
    freshness(result);
    $('results').replaceChildren(...result.symbols.map(symbol => symbolCard(symbol)));
    $('status').textContent = `${count(result.symbols.length, 'symbol')} shown.${result.truncated ? ' Results limited; narrow your query.' : ''} Select a symbol to see its relationships.`;
  });
  return { load: () => { if (!loaded) return load(); } };
}
