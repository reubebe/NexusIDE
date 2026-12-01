// Provider keys in the macOS Keychain. Values are sent once to the local
// server when saved and are never read back into the page.
export function createProviderKeys({ api, changed = () => {} }) {
  const $ = id => document.getElementById('provider-keys-' + id);
  const element = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
  let busy = false;
  const run = fn => async event => { event?.preventDefault(); if (busy) return; busy = true; try { await fn(); } catch (e) { $('status').textContent = e.message; } finally { busy = false; } };
  async function load() {
    const status = await api('keys');
    $('unsupported').hidden = status.supported; $('body').hidden = !status.supported;
    if (!status.supported) return;
    $('names').replaceChildren(...status.names.map(name => Object.assign(element('option'), { value: name })));
    const items = status.saved.map(name => {
      const li = element('li'), note = status.fromTerminal.includes(name) ? 'saved; the terminal value is in use this session' : status.active.includes(name) ? 'in use' : 'saved';
      const remove = element('button', 'Remove', 'text-button'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${name} from the Keychain`);
      remove.onclick = run(async () => { await api(`keys/${name}`, 'DELETE'); $('status').textContent = `Removed ${name} from the Keychain.`; await load(); changed(); });
      li.append(element('code', name), element('span', ` ${note} `, 'helper'), remove);
      return li;
    });
    $('saved').replaceChildren(...(items.length ? items : [element('li', 'No keys saved in the Keychain yet.', 'helper')]));
  }
  $('form').onsubmit = run(async () => {
    const name = $('name').value.trim(), value = $('value').value.trim();
    $('value').value = '';
    const result = await api('keys', 'PUT', { name, value });
    $('status').textContent = result.active ? `Saved ${name} in the Keychain. It is in use now.` : `Saved ${name} in the Keychain. The value exported in your terminal stays in use until NexusIDE restarts without it.`;
    $('name').value = ''; await load(); changed();
  });
  $('import').onclick = () => { $('import-confirm').hidden = false; $('import-run').focus(); };
  $('import-cancel').onclick = () => { $('import-confirm').hidden = true; $('import').focus(); };
  $('import-run').onclick = run(async () => {
    $('status').textContent = 'Running your login shell once…';
    const result = await api('keys/import-shell', 'POST', { approved: true });
    $('import-confirm').hidden = true;
    $('status').textContent = result.imported.length ? `Imported ${result.imported.join(', ')}.${result.skipped.length ? ` Skipped ${result.skipped.join(', ')} (placeholder or unsupported value).` : ''}`
      : `No provider keys were found in your shell.${result.skipped.length ? ` Skipped ${result.skipped.join(', ')} (placeholder or unsupported value).` : ''}`;
    await load(); changed();
  });
  return { load };
}
