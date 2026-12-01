# NexusIDE VS Code launcher

With NexusIDE installed in Applications, the extension needs no settings: it runs the app's bundled Node runtime and command line. To use a source checkout instead, set `nexuside.cliPath` (and optionally `nexuside.nodePath`) in **user settings**. Install it permanently by packaging a VSIX (`npx @vscode/vsce package --skip-license --allow-missing-repository`; the extension has no license file or repository field, and these flags let packaging go ahead without them) and choosing **Extensions › … › Install from VSIX**, or press F5 in this folder for a development host.

Commands: **NexusIDE: Initialize Project**, **NexusIDE: Run Agent**, and **NexusIDE: Start Dashboard**. The workspace must be trusted. Commands launch Node with an argument array in the integrated terminal; user tasks are not interpolated into a shell command.

This extension is a thin launcher for the same runtime. Activation, command registration and real CLI terminal initialization passed in VS Code 1.127.0 with a synthetic trusted workspace. Interactive agent selection and dashboard launch still need user-flow verification. Repeat the host check from the source root with `node scripts/verify-vscode.js`; it uses temporary settings and does not change your normal profile. For multiple workspace folders, use the intended folder as the primary folder when selecting an agent.
