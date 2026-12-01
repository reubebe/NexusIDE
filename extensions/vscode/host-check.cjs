const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const execFile = require('node:util').promisify(require('node:child_process').execFile);

exports.run = async () => {
  const report = { verified: false, vscode: vscode.version };
  try {
    const extension = vscode.extensions.getExtension('nexuside-local.nexuside-bridge');
    assert.ok(extension, 'Extension must be present in the development host.');
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const command of ['nexuside.init', 'nexuside.runAgent', 'nexuside.dashboard']) assert.ok(commands.includes(command), command);
    assert.equal(vscode.workspace.isTrusted, true, 'Synthetic test workspace must be trusted.');
    // Run Agent sets up a folder that has no NexusIDE agents yet, then runs.
    const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = path.join(workspace, '.nexus', 'agents', 'architect.json');
    await assert.rejects(fs.access(file), 'The synthetic workspace must start without agents.');
    await vscode.commands.executeCommand('nexuside.runAgent', { agent: 'architect', task: 'Reply with the synthetic VS Code host verification.', demo: true });
    await fs.access(file).catch(() => assert.fail('Run Agent must set up a folder without agents before running.'));
    await vscode.commands.executeCommand('nexuside.init');
    let agent;
    for (let i = 0; i < 100; i++) {
      try { agent = JSON.parse(await fs.readFile(file, 'utf8')); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(agent?.name, 'architect', 'Initialize command must run the real CLI in the terminal.');
    // The tab stays open after the command finishes, so its output can be read,
    // and a key press closes it.
    await new Promise(resolve => setTimeout(resolve, 2000));
    const tab = vscode.window.terminals.filter(terminal => terminal.name === 'NexusIDE' && !terminal.exitStatus).at(-1);
    assert.ok(tab, 'The NexusIDE tab must stay open after the command finishes.');
    const closed = new Promise(resolve => { const watch = vscode.window.onDidCloseTerminal(terminal => { if (terminal === tab) { watch.dispose(); resolve(terminal.exitStatus); } }); });
    tab.sendText('x', false);
    const exit = await Promise.race([closed, new Promise(resolve => setTimeout(() => resolve(null), 5000))]);
    assert.equal(exit?.code, 0, 'A key press must close the NexusIDE tab.');
    const settings = vscode.workspace.getConfiguration('nexuside');
    const stateModule = pathToFileURL(path.join(path.dirname(settings.get('cliPath')), 'state.js')).href;
    const readRuns = `const {recentState}=await import(process.argv[1]); console.log(JSON.stringify(await recentState(process.argv[2], 'runs', 10)));`;
    let completed;
    for (let i = 0; i < 200; i++) {
      try {
        const { stdout } = await execFile(settings.get('nodePath') || 'node', ['--input-type=module', '-e', readRuns, stateModule, workspace], { timeout: 10000, maxBuffer: 2000000 });
        for (const run of JSON.parse(stdout)) {
          if (run.status === 'completed' && run.messages?.some(message => message.content?.includes('synthetic VS Code host verification'))) completed = run;
        }
        if (completed) break;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(completed, 'Run Agent command must complete a real CLI demo run.');
    // The chat view's script runs under its content policy, and a conversation
    // streams through the same bridge Zed uses (scripted replies in this check).
    const chat = extension.exports.chat;
    chat.demo = true;
    await vscode.commands.executeCommand('nexuside.openChat');
    await Promise.race([chat.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('The chat view did not load.')), 20000))]);
    const seen = [];
    chat.listeners.add(message => seen.push(message));
    await chat.send('Reply with the synthetic chat verification.');
    assert.ok(seen.some(message => message.type === 'chunk' && message.text), `The chat must stream a reply: ${JSON.stringify(seen.filter(message => message.type === 'error'))}`);
    assert.ok(seen.some(message => message.type === 'turnEnd' && message.stopReason === 'end_turn'), 'The chat turn must finish.');
    await chat.setAgent('reviewer');
    assert.equal(chat.agent, 'reviewer', 'The chat must switch agents.');
    await chat.createAgent({ name: 'host-check-writer', instructions: 'Answer in one sentence.', write: false });
    await fs.access(path.join(workspace, '.nexus', 'agents', 'host-check-writer.json'));
    assert.equal(chat.agent, 'host-check-writer', 'A new agent must be selected in the chat.');
    await assert.rejects(chat.createAgent({ name: 'host-check-writer', instructions: 'Again.' }), /already exists/);
    report.verified = true;
    report.checks = ['extension-activation', 'commands-registered', 'run-agent-sets-up-new-folder', 'trusted-workspace-initialization', 'real-cli-terminal-launch', 'tab-kept-open-until-key-press', 'interactive-run-agent-command', 'persisted-run-history', 'chat-view-loads', 'chat-streams-reply', 'chat-switches-agent', 'chat-creates-agent'];
  } catch (error) { report.error = error.message; throw error; }
  finally {
    for (const terminal of vscode.window.terminals) terminal.dispose();
    vscode.extensions.getExtension('nexuside-local.nexuside-bridge')?.exports?.chat?.dispose();
    await fs.writeFile(process.env.NEXUS_VERIFY_RESULT, JSON.stringify(report));
  }
};
