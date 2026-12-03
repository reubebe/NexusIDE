// Settings: where approved agent commands run (this computer, BoxLite or Docker).
const SUGGESTED_IMAGE = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016';

export function createSandboxSettings({ api }) {
  const $ = id => document.getElementById(id);
  let status = null;
  const chosen = () => document.querySelector('input[name="sandbox-mode"]:checked')?.value || 'host';
  function sync() {
    const mode = chosen();
    $('sandbox-image-field').hidden = mode === 'host';
    if (mode !== 'host' && !$('sandbox-image').value) $('sandbox-image').value = SUGGESTED_IMAGE;
    const boxlite = status?.boxlite;
    $('sandbox-availability').textContent = mode === 'boxlite'
      ? (boxlite?.available ? `BoxLite ${boxlite.version} is installed and matches the reviewed build.` : `BoxLite is not available. ${boxlite?.reasons?.join(' ') || ''}`)
      : mode === 'docker' ? (status?.docker?.installed ? 'Docker is installed. Start Docker Desktop before agents run commands.' : 'Docker was not found on this computer.') : '';
  }
  function render() {
    for (const radio of document.querySelectorAll('input[name="sandbox-mode"]')) radio.checked = radio.value === status.setting.mode;
    $('sandbox-image').value = status.setting.image || '';
    sync();
    $('sandbox-form').dataset.loaded = 'true';
  }
  for (const radio of document.querySelectorAll('input[name="sandbox-mode"]')) radio.onchange = sync;
  $('sandbox-form').onsubmit = async event => {
    event.preventDefault();
    const mode = chosen();
    try {
      status = await api('sandbox', 'PUT', mode === 'host' ? { mode } : { mode, image: $('sandbox-image').value.trim() });
      render();
      $('sandbox-status').textContent = mode === 'host' ? 'Agent commands now run on this computer.' : `Agent commands now run ${mode === 'boxlite' ? 'in BoxLite' : 'in Docker'}.`;
    } catch (error) { $('sandbox-status').textContent = error.message; }
  };
  return { async load() { status = await api('sandbox'); render(); } };
}
