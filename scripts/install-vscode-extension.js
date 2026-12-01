// Package the NexusIDE extension and install it in VS Code and Cursor.
//
//   npm run vscode:install
//
// Packaging uses Microsoft's packaging tool (@vscode/vsce, pinned below), which
// npx downloads on first use. Each editor is found through its command-line tool
// on PATH or its usual macOS location. On Windows the script only builds the
// .vsix file; install it from the editor's Extensions view.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VSCE = '@vscode/vsce@4.1.1';
const extension = fileURLToPath(new URL('../extensions/vscode/', import.meta.url));
const { name, version } = JSON.parse(readFileSync(path.join(extension, 'package.json'), 'utf8'));
const vsix = path.join(extension, `${name}-${version}.vsix`);
const windows = process.platform === 'win32';

console.log(`Packaging the NexusIDE extension ${version}…`);
// No path arguments, so the Windows shell needs no quoting; vsce writes the
// package into the extension folder.
const packaged = spawnSync(windows ? 'npx.cmd' : 'npx', ['--yes', VSCE, 'package', '--skip-license', '--allow-missing-repository'], { cwd: extension, stdio: 'inherit', shell: windows });
if (packaged.status !== 0 || !existsSync(vsix)) {
  console.error('Packaging failed; see the messages above.');
  process.exit(1);
}

const manual = `In VS Code or Cursor, open Extensions, choose … › Install from VSIX…, and pick:\n  ${vsix}`;
if (windows) {
  console.log(manual);
  process.exit(0);
}
const editors = [
  ['VS Code', ['code', '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code']],
  ['Cursor', ['cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor']],
];
const works = command => (!path.isAbsolute(command) || existsSync(command)) && spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
let installed = 0;
for (const [label, commands] of editors) {
  const command = commands.find(works);
  if (!command) continue;
  const result = spawnSync(command, ['--install-extension', vsix, '--force'], { encoding: 'utf8' });
  if (result.status === 0) { installed++; console.log(`Installed in ${label}.`); }
  else console.error(`Could not install in ${label}: ${(result.stderr || result.stdout || '').trim().split('\n').at(-1)}`);
}
if (installed) console.log('Reload any open window (Shift+Command+P, then "reload window"), then click the NexusIDE logo in the activity bar.');
else console.log(`VS Code or Cursor was not found. ${manual}`);
