// Writes the Design A (Nexus Convergence) SVG masters from one geometry source.
// The four folded paths come from the approved implementation brief (page 2),
// measured in its vector artwork, and are normalized into a 64-unit square.
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const brand = path.join(root, 'ui/brand');
// Brief coordinates: a 79.62-unit square starting at (69.19, 187.19).
const origin = [69.191406, 187.191406], size = 79.617188, margin = 6, k = (64 - 2 * margin) / size;
const quads = [
  ['a', [[69.191406, 187.191406], [92.238281, 187.191406], [119.476562, 214.429688], [107.953125, 225.953125]]],
  ['b', [[148.808594, 187.191406], [148.808594, 210.238281], [121.570312, 237.476562], [110.046875, 225.953125]]],
  ['a', [[148.808594, 266.808594], [125.761719, 266.808594], [98.523438, 239.570312], [110.046875, 228.046875]]],
  ['b', [[69.191406, 266.808594], [69.191406, 243.761719], [96.429688, 216.523438], [107.953125, 228.046875]]],
];
const f = n => +n.toFixed(2);
export const markPaths = quads.map(([tone, points]) => ({ tone, d: 'M' + points.map(([x, y]) => `${f(margin + (x - origin[0]) * k)} ${f(margin + (y - origin[1]) * k)}`).join('L') + 'Z' }));
// Colors from the brief: light tone + indigo on dark surfaces, deep navy + indigo on light ones.
export const palettes = {
  dark: { a: '#BCC9FF', b: '#818CF8' },
  light: { a: '#14243B', b: '#6366D9' },
  mono: { a: '#0B0F19', b: '#0B0F19' },
  'mono-white': { a: '#FFFFFF', b: '#FFFFFF' },
};
const desc = 'Four folded paths converge on one point: independent agents meeting in one workspace.';
export const markSvg = (palette, { title = 'NexusIDE', idPrefix = 'nx' } = {}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-labelledby="${idPrefix}-title ${idPrefix}-desc">
  <title id="${idPrefix}-title">${title}</title>
  <desc id="${idPrefix}-desc">${desc}</desc>
${markPaths.map(p => `  <path fill="${palettes[palette][p.tone]}" d="${p.d}"/>`).join('\n')}
</svg>
`;
const group = (palette, transform) => `<g transform="${transform}">${markPaths.map(p => `<path fill="${palettes[palette][p.tone]}" d="${p.d}"/>`).join('')}</g>`;
const font = "Geist, Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const lockup = (palette, ink, sub) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 80" role="img" aria-label="NexusIDE">
  ${group(palette, 'translate(4 8) scale(1)')}
  <text x="84" y="47" font-family="${font}" font-size="34" font-weight="700" letter-spacing="-1" fill="${ink}">NexusIDE</text>
  <text x="85" y="68" font-family="${font}" font-size="12" fill="${sub}">Your agents. Your models. One workspace.</text>
</svg>
`;
const banner = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 300" role="img" aria-label="NexusIDE. Your agents. Your models. One workspace.">
  <rect width="1200" height="300" rx="24" fill="#0F172A"/>
  ${group('dark', 'translate(96 70) scale(2.5)')}
  <text x="300" y="160" font-family="${font}" font-size="88" font-weight="700" letter-spacing="-3" fill="#F8FAFC">NexusIDE</text>
  <text x="304" y="210" font-family="${font}" font-size="28" fill="#A5B4FC">Your agents. Your models. One workspace.</text>
</svg>
`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await mkdir(brand, { recursive: true });
  const files = {
    'nexus-symbol.svg': markSvg('dark'),
    'nexus-symbol-light.svg': markSvg('light'),
    'nexus-symbol-mono.svg': markSvg('mono'),
    'nexus-symbol-mono-white.svg': markSvg('mono-white'),
    'nexus-lockup-dark.svg': lockup('dark', '#F8FAFC', '#A5B4FC'),
    'nexus-lockup-light.svg': lockup('light', '#14243B', '#475569'),
    'nexus-banner.svg': banner,
  };
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(brand, name), text);
  await writeFile(path.join(root, 'extensions/vscode/icon.svg'), markSvg('dark'));
  console.log('Wrote', Object.keys(files).length, 'brand SVGs and the editor extension icon.');
}
