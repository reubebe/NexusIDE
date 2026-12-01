// The eight Design A themes as semantic tokens. Canvas, surface, accent and
// text come from the implementation brief's swatches; the remaining tokens are
// derived to meet WCAG 2.2 AA, which test/themes.test.js checks for every theme.
// This module has no DOM dependency so the contrast test can import it.
export const THEMES = Object.freeze([
  { id: 'midnight', name: 'Nexus Midnight', note: 'Signature dark blue', mode: 'dark', tokens: {
    bg: '#101827', surface: '#151f30', 'surface-2': '#1b263a', elevated: '#1f2b41', sidebar: '#0d1422', ink: '#eff3fa', muted: '#b0bacb', quiet: '#9ea9bc',
    line: '#27324a', 'line-strong': '#5d6b85', hover: '#1f2a40', selection: '#263a63', focus: '#91adff', accent: '#91adff', 'accent-ink': '#0b1220', 'accent-bg': '#1c2a4b',
    button: '#91adff', 'button-ink': '#0b1220', warning: '#f0c987', 'warning-bg': '#2f2717', 'warning-line': '#8a7240', success: '#84dba8', 'success-bg': '#14291f', 'success-line': '#4f8f68',
    error: '#ffa59a', 'error-bg': '#33191a', 'error-line': '#a2584f', info: '#8fc7ff', 'code-ink': '#ccd5e4', 'code-bg': '#0b111d', 'terminal-bg': '#0b111d', 'terminal-fg': '#d7deea', 'terminal-cursor': '#91adff' } },
  { id: 'nordic', name: 'Nordic Light', note: 'Clean professional daylight', mode: 'light', tokens: {
    bg: '#f8fafc', surface: '#ffffff', 'surface-2': '#eaf0f6', elevated: '#ffffff', sidebar: '#eef3f8', ink: '#18283c', muted: '#46566c', quiet: '#4f5f75',
    line: '#d3dbe5', 'line-strong': '#7c8a9e', hover: '#e2e9f2', selection: '#d4e2f6', focus: '#2459ac', accent: '#2459ac', 'accent-ink': '#ffffff', 'accent-bg': '#e1eaf8',
    button: '#2459ac', 'button-ink': '#ffffff', warning: '#7a5000', 'warning-bg': '#fdf1d8', 'warning-line': '#9a7016', success: '#1c6b3e', 'success-bg': '#e3f3e9', 'success-line': '#5d9c76',
    error: '#a32a1d', 'error-bg': '#fbe7e4', 'error-line': '#c05b4f', info: '#1f5a9e', 'code-ink': '#2c3b50', 'code-bg': '#eef3f8', 'terminal-bg': '#fbfcfe', 'terminal-fg': '#1c2a3e', 'terminal-cursor': '#2459ac' } },
  { id: 'graphite', name: 'Graphite', note: 'Neutral low-distraction dark', mode: 'dark', tokens: {
    bg: '#191a1e', surface: '#202126', 'surface-2': '#27282e', elevated: '#2b2c33', sidebar: '#151619', ink: '#edeff5', muted: '#b2b5c1', quiet: '#a2a6b3',
    line: '#33353c', 'line-strong': '#6e727e', hover: '#2a2b32', selection: '#363a55', focus: '#b4bdfb', accent: '#b4bdfb', 'accent-ink': '#15161a', 'accent-bg': '#2b2e45',
    button: '#b4bdfb', 'button-ink': '#15161a', warning: '#ebcb90', 'warning-bg': '#30291c', 'warning-line': '#86744a', success: '#93d8ae', 'success-bg': '#1b2a22', 'success-line': '#55886a',
    error: '#ffa69c', 'error-bg': '#331d1d', 'error-line': '#9c5a53', info: '#a1c8ff', 'code-ink': '#cfd2dc', 'code-bg': '#141518', 'terminal-bg': '#141518', 'terminal-fg': '#dcdee6', 'terminal-cursor': '#b4bdfb' } },
  { id: 'ocean', name: 'Ocean', note: 'Deep blue and cyan', mode: 'dark', tokens: {
    bg: '#102332', surface: '#152f3e', 'surface-2': '#1a3848', elevated: '#1e3e4f', sidebar: '#0c1d2a', ink: '#e5f6fa', muted: '#abc9d4', quiet: '#9bbcc8',
    line: '#244657', 'line-strong': '#5b8497', hover: '#1b3a4b', selection: '#1f5466', focus: '#64d5e7', accent: '#64d5e7', 'accent-ink': '#06202a', 'accent-bg': '#123f4e',
    button: '#64d5e7', 'button-ink': '#06202a', warning: '#f2d08f', 'warning-bg': '#33301e', 'warning-line': '#8f7c4b', success: '#86e2b5', 'success-bg': '#123326', 'success-line': '#4f9576',
    error: '#ffaba2', 'error-bg': '#3a2226', 'error-line': '#a5625c', info: '#96d8ff', 'code-ink': '#c8e0e8', 'code-bg': '#0b1a26', 'terminal-bg': '#0b1a26', 'terminal-fg': '#d4ecf2', 'terminal-cursor': '#64d5e7' } },
  { id: 'forest', name: 'Forest', note: 'Muted natural greens', mode: 'dark', tokens: {
    bg: '#15231e', surface: '#1c2d26', 'surface-2': '#22362e', elevated: '#263b33', sidebar: '#111c18', ink: '#ecf5ef', muted: '#afc5b8', quiet: '#9fb7a9',
    line: '#2c4439', 'line-strong': '#5f8170', hover: '#223a30', selection: '#2b5340', focus: '#83d2a6', accent: '#83d2a6', 'accent-ink': '#0d1f17', 'accent-bg': '#1f3f31',
    button: '#83d2a6', 'button-ink': '#0d1f17', warning: '#e9cb8c', 'warning-bg': '#312c1a', 'warning-line': '#857446', success: '#9fe3bd', 'success-bg': '#183526', 'success-line': '#58916e',
    error: '#ffa89d', 'error-bg': '#382321', 'error-line': '#9e5f56', info: '#a2cbff', 'code-ink': '#cadbd0', 'code-bg': '#0f1a16', 'terminal-bg': '#0f1a16', 'terminal-fg': '#d5e5db', 'terminal-cursor': '#83d2a6' } },
  { id: 'paper', name: 'Warm Paper', note: 'Warm reading palette', mode: 'light', tokens: {
    bg: '#f6f3ec', surface: '#fbf9f4', 'surface-2': '#ece7de', elevated: '#fffdf8', sidebar: '#efeadf', ink: '#302d29', muted: '#5a5248', quiet: '#62594e',
    line: '#ddd5c7', 'line-strong': '#8f8576', hover: '#e7e0d3', selection: '#e8d9c2', focus: '#78542d', accent: '#78542d', 'accent-ink': '#ffffff', 'accent-bg': '#efe2cf',
    button: '#78542d', 'button-ink': '#ffffff', warning: '#7a4d00', 'warning-bg': '#f8e8c8', 'warning-line': '#93722d', success: '#2c6a38', 'success-bg': '#e4f0dc', 'success-line': '#58864f',
    error: '#a02a1c', 'error-bg': '#f8e3dc', 'error-line': '#b35a49', info: '#2a5c89', 'code-ink': '#40392f', 'code-bg': '#f1ece2', 'terminal-bg': '#fcfaf5', 'terminal-fg': '#302d29', 'terminal-cursor': '#78542d' } },
  { id: 'aurora', name: 'Aurora', note: 'Violet and lavender', mode: 'dark', tokens: {
    bg: '#191727', surface: '#211e33', 'surface-2': '#28243d', elevated: '#2d2944', sidebar: '#141221', ink: '#f2effb', muted: '#bcb5d2', quiet: '#aca5c4',
    line: '#363151', 'line-strong': '#6d6690', hover: '#2a2640', selection: '#3d3466', focus: '#c1abff', accent: '#c1abff', 'accent-ink': '#1a1430', 'accent-bg': '#322a54',
    button: '#c1abff', 'button-ink': '#1a1430', warning: '#eecd90', 'warning-bg': '#342b1d', 'warning-line': '#8a7649', success: '#96dfb6', 'success-bg': '#1b2e28', 'success-line': '#579072',
    error: '#ffa8b7', 'error-bg': '#3a1f2a', 'error-line': '#a65c6d', info: '#accbff', 'code-ink': '#d2cbe6', 'code-bg': '#12101d', 'terminal-bg': '#12101d', 'terminal-fg': '#dcd6ee', 'terminal-cursor': '#c1abff' } },
  { id: 'contrast', name: 'High Contrast', note: 'Maximum separation', mode: 'dark', tokens: {
    bg: '#000000', surface: '#101010', 'surface-2': '#1a1a1a', elevated: '#1f1f1f', sidebar: '#000000', ink: '#ffffff', muted: '#f2f2f2', quiet: '#e6e6e6',
    line: '#8a8a8a', 'line-strong': '#d9d9d9', hover: '#262626', selection: '#454500', focus: '#ffff00', accent: '#ffff00', 'accent-ink': '#000000', 'accent-bg': '#2e2e00',
    button: '#ffff00', 'button-ink': '#000000', warning: '#ffd166', 'warning-bg': '#2b2100', 'warning-line': '#ffd166', success: '#5cff9d', 'success-bg': '#002a12', 'success-line': '#5cff9d',
    error: '#ff8080', 'error-bg': '#2d0000', 'error-line': '#ff8080', info: '#66ccff', 'code-ink': '#ffffff', 'code-bg': '#0a0a0a', 'terminal-bg': '#000000', 'terminal-fg': '#ffffff', 'terminal-cursor': '#ffff00' } },
]);

export const SYSTEM_THEMES = Object.freeze({ dark: 'midnight', light: 'nordic' });
export const themeById = id => THEMES.find(theme => theme.id === id);

// Terminal colours that ignore the app theme, for people who prefer it.
export const CLASSIC_TERMINAL = Object.freeze({ background: '#090a0d', foreground: '#d4d9e5', cursor: '#f1c88b' });

// WCAG relative luminance and contrast ratio.
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
// Text pairs need 4.5:1; control boundaries, focus rings and graph marks need 3:1.
export const TEXT_PAIRS = [
  ...['bg', 'surface', 'surface-2', 'elevated', 'sidebar', 'hover', 'selection'].map(back => ['ink', back]),
  ...['bg', 'surface', 'surface-2', 'sidebar', 'hover'].flatMap(back => [['muted', back], ['quiet', back]]),
  ...['bg', 'surface', 'surface-2', 'accent-bg', 'sidebar'].map(back => ['accent', back]),
  ['accent-ink', 'accent'], ['button-ink', 'button'],
  ...['warning', 'success', 'error'].flatMap(tone => [[tone, `${tone}-bg`], [tone, 'bg'], [tone, 'surface']]),
  ['info', 'bg'], ['info', 'surface'], ['code-ink', 'code-bg'], ['terminal-fg', 'terminal-bg'],
];
export const NON_TEXT_PAIRS = [['line-strong', 'bg'], ['line-strong', 'surface'], ['focus', 'bg'], ['focus', 'surface'], ['accent', 'bg'], ['success-line', 'bg'], ['error-line', 'bg'], ['warning-line', 'bg']];
