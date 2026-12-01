// Appearance: theme, text size, motion and terminal colours. The local runtime
// saves these per person (the desktop web view keeps no browser storage); a
// session copy only avoids a flash of the default theme while the page loads.
import { THEMES, SYSTEM_THEMES, themeById, CLASSIC_TERMINAL } from './themes.js';

export const DEFAULT_APPEARANCE = Object.freeze({ theme: 'system', textSize: 15, motion: 'system', terminal: 'theme' });
export const TEXT_SIZES = Object.freeze([[14, 'Compact'], [15, 'Default'], [16, 'Comfortable'], [17, 'Large'], [18, 'Larger']]);
const CACHE = 'nexus-appearance';

export const resolveTheme = (choice, prefersLight) => themeById(choice) || themeById(prefersLight ? SYSTEM_THEMES.light : SYSTEM_THEMES.dark);

export function createAppearance({ api, notice = () => {} }) {
  const root = document.documentElement;
  const systemLight = matchMedia('(prefers-color-scheme: light)'), systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new Set();
  let prefs = { ...DEFAULT_APPEARANCE }, persisted = false, saveTimer;
  try { prefs = { ...prefs, ...JSON.parse(sessionStorage.getItem(CACHE) || '{}') }; } catch {}
  if (!themeById(prefs.theme) && prefs.theme !== 'system') prefs.theme = 'system';

  function current() {
    const theme = resolveTheme(prefs.theme, systemLight.matches);
    const terminal = prefs.terminal === 'classic' ? CLASSIC_TERMINAL : { background: theme.tokens['terminal-bg'], foreground: theme.tokens['terminal-fg'], cursor: theme.tokens['terminal-cursor'] };
    return { prefs: { ...prefs }, theme, terminal, persisted };
  }
  function apply() {
    const { theme } = current();
    for (const [name, value] of Object.entries(theme.tokens)) root.style.setProperty(`--${name}`, value);
    root.dataset.theme = theme.id; root.dataset.mode = theme.mode; root.style.colorScheme = theme.mode;
    root.style.setProperty('--text-scale', String(prefs.textSize / 15));
    root.dataset.motion = prefs.motion === 'reduce' || (prefs.motion === 'system' && systemMotion.matches) ? 'reduce' : 'full';
    try { sessionStorage.setItem(CACHE, JSON.stringify(prefs)); } catch {}
    const state = current();
    for (const listener of listeners) listener(state);
  }
  function set(change) {
    prefs = { ...prefs, ...change };
    apply();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api('preferences', 'PUT', { appearance: prefs }).then(result => { persisted = result.persisted === true; }).catch(error => notice(`Appearance was applied but not saved: ${error.message}`));
    }, 150);
  }
  async function load() {
    try {
      const result = await api('preferences');
      persisted = result.persisted === true;
      prefs = { ...DEFAULT_APPEARANCE, ...result.appearance };
    } catch (error) { notice(`Saved appearance could not be loaded: ${error.message}`); }
    apply();
  }
  systemLight.addEventListener('change', apply);
  systemMotion.addEventListener('change', apply);
  apply();

  // Quick theme menu for the top bar. Its id is what the UI audit drives.
  function themeSelect() {
    const select = document.createElement('select'); select.id = 'theme-choice';
    const system = document.createElement('option'); system.value = 'system'; system.textContent = 'System'; select.append(system);
    for (const theme of THEMES) { const option = document.createElement('option'); option.value = theme.id; option.textContent = theme.name; select.append(option); }
    select.value = prefs.theme;
    select.addEventListener('change', () => set({ theme: select.value }));
    listeners.add(({ prefs: p }) => { if (select.value !== p.theme) select.value = p.theme; });
    const label = document.createElement('label'); label.className = 'theme-control'; label.append('Theme', select);
    return label;
  }

  // The Appearance view: real controls bound to the same preferences.
  function mountSettings(container) {
    const choices = container.querySelector('#theme-cards'), sizes = container.querySelector('#text-size-options');
    const cards = [{ id: 'system', name: 'System', note: `Follows macOS: ${themeById(SYSTEM_THEMES.dark).name} or ${themeById(SYSTEM_THEMES.light).name}`, tokens: null }, ...THEMES];
    choices.replaceChildren(...cards.map(theme => {
      const label = document.createElement('label'); label.className = 'theme-card';
      const input = document.createElement('input'); input.type = 'radio'; input.name = 'theme-card'; input.value = theme.id;
      input.addEventListener('change', () => { if (input.checked) set({ theme: theme.id }); });
      const swatches = document.createElement('span'); swatches.className = 'theme-swatches'; swatches.setAttribute('aria-hidden', 'true');
      const tokens = theme.tokens || themeById(SYSTEM_THEMES.dark).tokens, light = theme.tokens ? null : themeById(SYSTEM_THEMES.light).tokens;
      for (const color of light ? [tokens.bg, tokens.accent, light.bg, light.accent] : [tokens.bg, tokens.surface, tokens.accent, tokens.ink]) { const chip = document.createElement('i'); chip.style.background = color; swatches.append(chip); }
      const name = document.createElement('strong'); name.textContent = theme.name;
      const note = document.createElement('small'); note.textContent = theme.note;
      label.append(input, swatches, name, note);
      return label;
    }));
    sizes.replaceChildren(...TEXT_SIZES.map(([size, name]) => {
      const label = document.createElement('label');
      const input = document.createElement('input'); input.type = 'radio'; input.name = 'text-size'; input.value = String(size);
      input.addEventListener('change', () => { if (input.checked) set({ textSize: size }); });
      label.append(input, ` ${name} (${size} px)`);
      return label;
    }));
    const motion = container.querySelector('#motion-choice'), terminal = container.querySelector('#terminal-colors'), status = container.querySelector('#appearance-status');
    motion.addEventListener('change', () => set({ motion: motion.value }));
    terminal.addEventListener('change', () => set({ terminal: terminal.value }));
    const sync = ({ prefs: p, theme, persisted: saved }) => {
      for (const input of choices.querySelectorAll('input')) input.checked = input.value === p.theme;
      for (const input of sizes.querySelectorAll('input')) input.checked = Number(input.value) === p.textSize;
      motion.value = p.motion; terminal.value = p.terminal;
      status.textContent = `${p.theme === 'system' ? `System (${theme.name})` : theme.name} · ${p.textSize} px text · ${saved ? 'Saved for your user account on this computer.' : 'Applied for this session.'}`;
    };
    listeners.add(sync); sync(current());
  }

  return { load, set, current, themeSelect, mountSettings, onChange: listener => { listeners.add(listener); listener(current()); } };
}
