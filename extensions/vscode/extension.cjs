const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { ChatView } = require('./chat.cjs');
// The installed desktop app carries its own Node runtime and command line, so
// the extension works without settings when NexusIDE is in Applications.
// Explicit settings still take precedence.
const BUNDLE = '/Applications/NexusIDE.app/Contents/Resources';
const BUNDLED = { node: path.join(BUNDLE, 'runtime', 'bin', 'node'), cli: path.join(BUNDLE, 'app', 'src', 'cli.js') };
async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }
async function runtime(settings) {
  let cli = settings.get('cliPath'), node = settings.get('nodePath');
  if (!cli && process.platform === 'darwin' && await exists(BUNDLED.cli) && await exists(BUNDLED.node)) { cli = BUNDLED.cli; node = node || BUNDLED.node; }
  if (!cli || !path.isAbsolute(cli)) throw new Error('Install NexusIDE in Applications, or set the NexusIDE CLI Path in user settings.');
  return { cli, node: node || 'node' };
}
// Set a folder up the way the desktop app does when it opens one.
async function setUpFolder(folder) {
  const { cli, node } = await runtime(vscode.workspace.getConfiguration('nexuside'));
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Setting up ${folder.name} for NexusIDE…` },
    () => execFile(node, [cli, 'init'], { cwd: folder.uri.fsPath, timeout: 120000 }));
}
function activate(context) {
  async function chooseFolder() {
    const folders = vscode.workspace.workspaceFolders;
    return folders?.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
  }
  async function launch(command, args = [], selectedFolder) {
    if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before running NexusIDE.');
    const folder = selectedFolder || await chooseFolder();
    if (!folder) return;
    const settings = vscode.workspace.getConfiguration('nexuside');
    const { cli, node } = await runtime(settings);
    // keep-open.cjs runs the command line and keeps the tab open once it finishes,
    // because VS Code closes an extension's terminal as soon as its program exits.
    const terminal = vscode.window.createTerminal({ name: 'NexusIDE', cwd: folder.uri.fsPath, shellPath: node, shellArgs: [path.join(context.extensionPath, 'keep-open.cjs'), node, cli, command, ...args] });
    terminal.show();
  }
  const register = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...args) => { try { await fn(...args); } catch (e) { vscode.window.showErrorMessage(e.message); } }));
  register('nexuside.init', () => launch('init'));
  register('nexuside.dashboard', () => launch('serve'));
  register('nexuside.runAgent', async (request = {}) => {
    if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace first.');
    const folder = await chooseFolder();
    if (!folder) return;
    const agents = path.join(folder.uri.fsPath, '.nexus', 'agents');
    let files;
    try { files = await fs.readdir(agents); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await setUpFolder(folder);
      files = await fs.readdir(agents);
    }
    const available = files.filter(f => /^[a-z][a-z0-9-]*\.json$/.test(f)).map(f => f.slice(0, -5));
    const agent = request.agent && available.includes(request.agent) ? request.agent : await vscode.window.showQuickPick(available, { placeHolder: 'Choose a NexusIDE agent' });
    if (!agent) return;
    const task = typeof request.task === 'string' ? request.task : await vscode.window.showInputBox({ prompt: 'What should this agent do?', ignoreFocusOut: true });
    if (task?.trim()) await launch('run', [agent, task, ...(request.demo === true ? ['--demo'] : [])], folder);
  });
  const chat = new ChatView({ context, runtime: () => runtime(vscode.workspace.getConfiguration('nexuside')), setUp: setUpFolder });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('nexuside.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => chat.reset()),
    chat,
  );
  register('nexuside.openChat', () => vscode.commands.executeCommand('nexuside.chat.focus'));
  return { chat };
}
module.exports = { activate };
