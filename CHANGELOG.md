# Changelog

## Unreleased

Conversation-first workspace, built on the existing runtime. Evidence and test results are in [NEXUSIDE_IMPLEMENTATION_AND_AUDIT.md](NEXUSIDE_IMPLEMENTATION_AND_AUDIT.md).

### Added

- **Desktop-style workspace.** A collapsible sidebar groups every view into seven areas (Home, Conversations, Projects, Agents & teams, Tasks & runs, Knowledge, Tools) with Settings at the bottom and recent conversations in between. An inspector shows approval requests with their exact scope, the current task's recorded events, the running team's step states and project context. A status bar shows the runtime, project, model route, offline-demo state and waiting approvals. The sidebar, inspector and a terminal dock resize by pointer or keyboard, and focus mode hides the side panels. Below 900 and 1,180 pixels the sidebar and inspector become drawers.
- **Home.** One composer starts a conversation with an agent or runs a saved team. Home lists recent conversations, runs and (in the desktop app) projects, and a first-run checklist checks real configuration.
- **Eight themes** (Nexus Midnight, Nordic Light, Graphite, Ocean, Forest, Warm Paper, Aurora, High Contrast) built from semantic tokens, plus System, adjustable text size (14 to 18 px), reduced motion and terminal colours. A test checks WCAG 2.2 AA contrast for every theme's colour pairs.
- **Persistent interface state.** Appearance is saved per person (`~/.nexus/preferences/appearance.json`); layout, the last view, the open conversation and unsent drafts are saved per project in `.nexus`. The desktop web view keeps no browser storage, so these live with the local runtime. Servers started by tests and scripts keep appearance in memory.
- **Team builder and team graphs** in Agents & teams. Teams save through `PUT /api/teams/:name` in the runtime's own format; a step whose agent can write, run commands or use tools always keeps its approval gate. Team runs now emit a `step-finish` event and record their steps on the job, so the inspector shows real queued, waiting, running, completed, failed and cancelled states.
- `scripts/verify-real-workflows.js` runs real agent, team, conversation and restart checks against a local Ollama model, optionally inside a packaged bundle (`--app`). Its receipt for this build is in `docs/evidence/2026-11-30/`.
- **Project switching from the page** in the desktop app: recent projects and **Open another project…** go through a narrow native bridge that accepts only the main frame of the current local session and only folders the app opened before.
- **Several agents on one goal.** On the Tasks tab, **Use several agents** lets you tick two to eight agents and run them as a team, one after another (each builds on the previous report) or side by side. The team is saved as `relay-…` or `panel-…`, and ticking the same agents again reuses it. Agents that can change files, run commands or use external tools ask for approval before their step. With agents ticked, **Plan this task first** uses only those agents.
- **Chat** is the dashboard's default view. Conversations are stored per project in the existing SQLite store and survive restarts. Replies stream over an authenticated event stream with replay after reconnect, and **Stop reply** cancels the run. Replies cut off by a stopped process show as Interrupted.
- `@agent` at the start of a message selects the agent. Later mentions become handoff proposals that you preview and approve. Each handoff runs with a fresh context and the receiving agent's own grants.
- Source and video cards. Links in a reply are labelled retrieved or unverified. With **Allow web sources**, an agent can fetch one approved HTTPS page (`fetch_web_source`) or check a YouTube or Vimeo link through oEmbed (`verify_video`). You can retrieve or recheck links yourself, and a changed source marks earlier citations stale.
- Per-reply memory inspection (with notes changed or deleted since use flagged) and a run graph built from recorded events.
- A per-conversation model profile, with recorded consent before switching to a remote or differently billed connection.
- Connections: accounts are grouped as direct API, subscription CLI, local endpoint or gateway, with saved connection-test status and an approved **Test connection** action.
- Opt-in `"stream": true` for compatible Chat Completions profiles.
- Code map relationships are labelled matched, inferred or unrated.
- **Find sources** searches Wikipedia (no key) or Brave Search (`BRAVE_SEARCH_API_KEY`) for candidate links, from a reply or through the agent tool `search_web`. Every query needs approval, and results stay unverified until retrieved.
- **Load player** shows a checked YouTube or Vimeo video in its card, using YouTube's privacy-enhanced player or Vimeo's do-not-track player. Nothing loads before you select it.
- **Add transcript** stores a transcript you supply (WebVTT, SRT or timestamped text) after redacting credentials. Timestamps link into the video, and agents read it only with your approval (`read_video_transcript`).
- The run graph is drawn as a diagram, with the step list and run-record links below it.
- **Request independent review** opens a handoff preview for a different agent with a fresh context.
- **Set up Code map…** configures an existing codebase-memory-mcp executable for the current project after you check its SHA-256 and approve it. **Build index** creates or refreshes the index, with cancellation. Nothing is downloaded.
- **Explain with a model** in Code map: preview the exact message (the function's current lines and direct callers and callees) and its destination, then send it to a saved profile. Line citations in the answer are checked against the excerpt that was sent.
- `scripts/verify-code-explain.js` checks setup, indexing, queries and an explanation end to end with a real executable and a local model.
- **Save provider keys in the macOS Keychain** in Connections, typed in or imported once from your login shell. Saved keys load whenever NexusIDE starts, so the app works when opened from the Dock. Only key names are ever shown.
- Code map setup now uses codebase-memory-mcp's shared index folder, with index names unique per project, so several projects no longer compete for the tool's one-folder rule. **Remove this project's index** deletes only the current project's indexes, and **Change setup…** moves an older per-project setup to the shared folder.
- `scripts/memory-benchmark.js` runs a held-out memory benchmark with cross-project, private-scope, deletion and stale-revision traps. Experimental memory models such as MeMo stay off unless a research flag is passed.
- `scripts/verify-live-evidence.js` (needs `--approve-network`) and `scripts/verify-live-streaming.js` check the real services. Their receipts are in `docs/evidence/2026-11-27/`.
- **Chat panel in VS Code and Cursor.** A NexusIDE icon in the activity bar opens a chat with the project's agents: pick an agent, type, and the reply streams in; follow-ups continue the conversation and **New chat** starts over. File changes show an approval card (**Allow once** or **Decline**). The panel talks to `nexus acp`, the bridge Zed uses, so the runtime, model routes, saved runs and approvals are NexusIDE's own; it refuses file and terminal requests from the agent, and replies are inserted as plain text under a strict content policy.
- `npm run vscode:install` packages the VS Code extension and installs it in VS Code and Cursor. The user guide's editor section now walks through installing it, chatting, connecting a model the first time, the commands and common problems, with a picture of the chat panel.
- **Editor setup from the installed app.** The VS Code launcher (it also runs in Cursor) finds NexusIDE in Applications and uses the app's bundled Node runtime and command line, so it needs no settings; `nexuside.cliPath` and `nexuside.nodePath` still take precedence. Version 0.4.0 packages as a VSIX for a normal install. The editor guide adds a two-line `nexus` command that runs the installed app, and its Zed example now uses the app's paths.

### Changed

- The original task form is now the **Tasks** tab.
- Design A (Nexus Convergence) is the brand: four folded paths meeting at one point. The SVG masters (dark, light and one-colour marks, horizontal lockups and a README banner), the app icon and ICNS, the favicon, the editor extension icon and the architecture illustration all come from one geometry source, `scripts/generate-brand-assets.js`, measured from the approved brief. The tagline is "Your agents. Your models. One workspace."
- Web source receipts record a plain-text page title and publisher.
- Guide screenshots were recaptured for the new Chat view, including a new `chat.png`, and the callouts on the annotated Tasks and Connections images were re-aligned.
- The UI audit measures a failing contrast sample a second time before failing. A sample that passes the second time is still listed in the receipt.

### Fixed

- Keys saved in the Keychain from Connections reached only the desktop app and `nexus serve`, so a cloud key saved in the app failed from Zed, the VS Code launcher or a terminal run. Every command that can call a model now loads them. A key already exported in the shell still takes precedence.
- VS Code closed the launcher's terminal tab as soon as a command finished, so an agent's answer disappeared the moment it printed. The tab now stays open with a short note on how the command ended, and any key closes it.
- **NexusIDE: Run Agent** in a folder that wasn't set up showed a raw `ENOENT` error. It now sets the folder up first, as the desktop app does when it opens a folder.
- A provider-owned key such as `OPENAI_API_KEY` could be sent to any base URL configured in a profile. It is now refused for endpoints other than that provider's own.
- In the macOS app, links that open in a new window did nothing. User-activated HTTPS links now open in the default browser. The first fix only handled WebKit's new-window callback, which never ran because the navigation policy cancelled the request first; a click test in the installed app caught this, and the policy now hands approved links to the default browser itself.
- Stopping a streamed reply kept reading tokens until the model finished; against a local model it took 9.5 seconds to settle. The stream reader is now cancelled at once (30 ms in the same test).
- Text that had already streamed vanished when you stopped a reply. It is now kept and labelled as a partial reply, and it is never used as context.
- Automatic conversation titles could end mid-word. They now end on a whole word with an ellipsis.
- Every Code map query started codebase-memory-mcp from scratch, about 9 seconds each. The dashboard now reuses one approved session per project, so later queries take under 0.1 seconds. It closes after 90 idle seconds, on errors, before indexing and on shutdown.
- Code map approval covered only the configured path. It now also covers the executable's SHA-256.
- Chat's **Model profile** list was disabled until a conversation existed, and its default entry said "configured default" even when nothing was configured. You can now choose a profile first (it starts the conversation), the default entry names the real route or says "no model set up", and an empty project links to Connections.
- Code map showed "Load indexes first" when no `codegraph` connection existed. It now says the view is not set up for this project, explains that it needs codebase-memory-mcp, and links to Connections.
