'use strict';
// Runs one NexusIDE command in a VS Code terminal tab and keeps the tab open
// afterwards. VS Code closes an extension's terminal as soon as the program in
// it exits, which would take the command's output (an agent's answer) with it.
// Arguments arrive as an array and reach the command line unchanged: no shell
// is involved, so task text is never interpreted.
const { spawn } = require('node:child_process');

const [node, cli, ...args] = process.argv.slice(2);
// Ctrl+C reaches every process in the tab. NexusIDE handles it (the dashboard
// shuts down cleanly); this process stays to say how the command ended.
const stayForResult = () => {};
process.on('SIGINT', stayForResult);

let ended = false;
function end(message) {
  if (ended) return;
  ended = true;
  process.off('SIGINT', stayForResult);
  process.stdout.write(`\n${message} Press any key to close this tab.\n`);
  if (!process.stdin.isTTY) return;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(0));
}

const child = spawn(node, [cli, ...args], { stdio: 'inherit' });
child.on('error', error => end(`NexusIDE could not start: ${error.message}.`));
child.on('exit', (code, signal) => end(code === 0 ? 'NexusIDE finished.' : signal ? `NexusIDE stopped (${signal}).` : `NexusIDE stopped with exit code ${code}.`));
