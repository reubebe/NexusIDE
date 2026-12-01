# NexusIDE implementation and audit record

**Date:** 27 November 2026
**Scope:** Implements the *NexusIDE Visual Engineering Blueprint* build packet (`START_HERE_CLAUDE_CODEX.md`, blueprint, reference-image assessment) in this local checkout.
**Status:** Development preview. Nothing here is a claim of production readiness, and nothing was deployed or published. All changes are uncommitted in the working tree.

The work extends the existing Node server, `runAgent`, provider routing, approvals, memory, web-source acquisition and code map. It adds no new agent runtime, provider database, framework or dependency.

## 1. Baseline (Gate 0)

The baseline was checked against the working tree, not against the blueprint's inventory.

- Git: `main` at `fd6c8c1`, with uncommitted hardening changes already present in `acp.js`, `assurance.js`, `code-map.js`, `sandbox.js`, `session-import.js` and their tests. Those changes are preserved.
- Tests: `npm test` gave 529 tests: 528 pass, 0 fail, 1 skipped.
- The UI polled `/api/state` every 2 seconds. Run events were kept in memory (300 per job) and shown in a task form.

| Capability (blueprint) | Baseline state |
| --- | --- |
| Persistent multi-turn threads | Absent. `--resume` continued one run's prose only. |
| Incremental streaming | Absent. 2-second polling; providers were non-streaming. |
| Cancellation | Present for dashboard jobs. |
| Source cards / citation status | Absent. Web Sources stored text receipts without a title. |
| Video cards | Absent. |
| @mentions, handoffs | Absent. Teams and workflows existed separately. |
| Run graph | Absent. Raw run JSON only. |
| Memory used by a reply | Partial. Stored on the run as ids and revisions, not shown. |
| Accounts | Flat list without connection type or connection-test status. |
| Credential to endpoint binding | Only in the provider picker. `routeProvider` would send `OPENAI_API_KEY` to any configured `baseUrl`. |
| Desktop external links | `createWebViewWith` returned `nil`, so new-window links did nothing. |

## 2. What changed

### New modules

| File | Purpose |
| --- | --- |
| `src/conversations.js` | Thread and turn records (schema 1) stored in the existing `state_records` table. Covers project identity, compare-and-swap updates with conflict retry, interrupted-turn reconciliation, bounded history, link classification, @mention parsing and the run graph. |
| `src/thread-api.js` | `/api/threads` routes: create/list/read/patch, messages, cancel, stream, evidence, handoff preview and handoff, graph, and per-reply context. Starts runs through the server's shared `launchJob`. |
| `src/thread-stream.js` | Authenticated SSE hub with hub-wide monotonic ids, per-thread replay floors, `reset` when replay is impossible, a backpressure cut-off at 1 MB queued, heartbeats, and idle-buffer pruning. |
| `src/video-sources.js` | YouTube and Vimeo URL recognition and oEmbed metadata checks through fixed endpoints. Records `transcript: not-accessed` and `embed: not-loaded`. |
| `ui/chat.js` | Three-pane conversation view: threads and agents, the conversation, and evidence and actions. All output is rendered with text nodes. |

### Modified modules (summary)

- `src/server.js`: the task launch code is now a shared `launchJob` and `createApprove`, so tasks and chat share the one-active-run rule, approvals, shutdown draining and cancellation. Adds the thread routes, `/api/accounts/check`, `projectId` in `/api/state`, and status codes 409/429 where meaningful.
- `src/runtime.js`: optional `history` (labelled untrusted context, kept separate from `task` so memory selection still uses the current message), `origin`, `webAccess` with the `fetch_web_source` and `verify_video` tools (approval per exact URL), `record.sources`, and `onDelta` passthrough.
- `src/providers.js`: opt-in streaming for `compatible` profiles. Streamed chunks are reassembled into the normal response shape and validated by the existing `compatibleResult`.
- `src/config.js` and `src/provider-catalog.js`: `credentialEndpointAllowed`, enforced in `routeProvider` before any key is read, and the `stream` option.
- `src/web-sources.js`: `pageMetadata` and `plainLabel` add a plain-text title and publisher to receipts. `createPublicJsonRequester` provides a bounded JSON GET with the same DNS, address, redirect and size checks.
- `src/account-control.js` and `ui/coordination.js`: connection type, status from saved provider-check receipts (configured, verified, failed, stale, disabled, credential-missing), and a consented **Test connection**.
- `src/code-map.js` and `ui/code-map.js`: `edgeClass` labels relationships matched (confidence of at least 0.9), inferred or unrated. Inferred and unrated rows are marked uncertain.
- `src/state.js`: the `threads` folder, `compareAndSwapRecord` and `threadSummaries`. No schema migration; `user_version` is unchanged.
- `desktop/macos/NexusDesktop.swift`: user-activated HTTPS links from the trusted dashboard frame open in the default browser.
- `ui/index.html`, `ui/app.js`, `ui/style.css`: Chat is the default tab and the task form is now **Tasks**. The new styles use the existing theme variables.
- `scripts/verify-ui-quality.js` and `scripts/accessibility-checks.js`: the first-tab focus check follows the nav order, sampling now waits two rendered frames, and a keyboard-only chat flow was added.
- Docs: `README.md`, `docs/user-guide.md` (new section 2.4), `docs/architecture.md`, `docs/providers.md`, `SECURITY.md`, `CHANGELOG.md`.

Diff size: 31 tracked files changed (+635 / -110). There are also 13 untracked entries. Ten are new from this work: the five modules and three test files above (1,919 lines), `CHANGELOG.md` and this report. The other three, `docs/assets/nexus.mp4`, `docs/evidence/2026-11-15/` and `test/comprehensive-audit.test.js`, were already present.

## 3. Status against the blueprint

| Priority | Item | Status | Notes |
| --- | --- | --- | --- |
| P0 | Durable threads, turns, restart replay | **Implemented** | NC-01, interrupted-turn test |
| P0 | Incremental streaming and cancellation | **Implemented** | Run events stream for every provider. Token deltas only for `compatible` profiles with `stream: true`. |
| P0 | Safe structured rendering | **Implemented** | Text, fenced code, links with status badges, error, approval cards, source and video cards. No HTML rendering. |
| P0 | File attachments, inline diffs, voice | **Not implemented** | Diffs remain in the run record. Voice is unsupported. |
| P0 | Trusted links and cards | **Implemented** | Retrieved vs unverified, open, retrieve, recheck/stale. |
| P0 | Search discovery adapter | **Implemented (scoped)** | Added 27 Nov: Wikipedia (no key) and Brave (`BRAVE_SEARCH_API_KEY`). Every query needs approval; results stay candidates. Wikipedia search is live-checked; Brave is fixture-tested only. See section 8. |
| P0 | Video cards | **Implemented (scoped)** | Added 27 Nov: live-checked oEmbed for YouTube and Vimeo, a click-to-load player and user-supplied transcripts. Captions are never fetched. The player has not been clicked in the installed app. |
| P1 | @mentions, handoff preview, approval, fresh context | **Implemented** | NC-05/06/07/29 |
| P1 | Run graph with receipts | **Implemented** | Built from recorded events, drawn as a tree diagram (27 Nov), with the step list and run-record links below. |
| P1 | Memory inspector in chat | **Partial** | Shows used vs current revision and flags edits and deletions. Editing stays in the Memory tab. |
| P1 | Reflection and planning patterns | **Partial** | Reflection: **Request independent review** opens a previewed fresh-context handoff (27 Nov). Planning uses the existing planner. No automatic fan-out, by design. |
| P1/P2 | Provider & Accounts improvements | **Implemented (scoped)** | Grouping, tested status, consented test, per-thread profile consent, key binding. Removal stays in Advanced connections. |
| P1/P2 | Code map evidence classes | **Implemented (scoped)** | Matched, inferred or unrated. No application-level map. |
| P2 | Optional adapters (Presenton, OCR, Floorplan, Archify, Concat, etc.) | **Deferred** | Still not piloted. Each needs a third-party download or install, which is a stop condition without your consent. No code was imported. |
| Research | MeMo | **Gate built; no model evaluated** | 27 Nov: held-out benchmark with isolation traps and a baseline result. Experimental backends need a research flag. Nothing installed, trained or downloaded. |

## 4. Defects found and fixed

Defects that were already present:

1. **Credential forwarding (NC-34).** `routeProvider` passed `keyEnv` values to any `baseUrl`. Provider-owned keys and their numbered variants are now bound to the documented origins, and the check runs before the key is read. A profile that deliberately points a vendor key at a proxy now gets a clear refusal. Use a custom variable name for that case.
2. **Dead new-window links in the macOS app.** User-activated HTTPS links now open in the default browser. This was typechecked and compiled by the desktop navigation test, but not click-tested in a rebuilt app.
3. **Source receipts had no title or publisher.** Added as plain text.
4. **Accounts did not show connection type or tested status.** Added.

Defects introduced during this work and caught by tests before completion:

5. A handoff instruction was split at dots inside URLs. Sentence boundaries now require following whitespace.
6. **Finalize race.** A read during cancellation could mark the reply interrupted, and the final write then lost the revision conflict silently. Turns now stay active until their final record is written, and updates retry on conflict (NC-04).
7. Injected evidence transports were not passed to `runAgent`, so a test attempted a real DNS lookup. They are now passed through, and the tests make no network requests.
8. Stream ids restarted after idle-buffer pruning, so a stale reader could skip events. Ids are now hub-wide, with replay floors.
9. Below 1180px, the sticky conversation list overlapped the evidence panel. Fixed.

## 5. Tests and evidence

**Final suite:** `npm test` gave 556 tests: 555 pass, 0 fail, 1 skipped (the same skip as baseline). Runtime is about 19 s. The suite uses loopback model servers and injected network transports, and makes no paid or external requests.

New tests (27):

- `test/conversations.test.js` (16): NC-01/27, 02, 03, 04, interrupted turns, 05, 06/07/29, 08, 09/12/13/14, web-tool gating, 15/16/30, 33/34/37, 24, link and graph labelling, 36, and stream id monotonicity.
- `test/evidence-sources.test.js` (7): NC-10, video parsing and verification, NC-11, key binding, streaming reassembly and incomplete streams.
- `test/chat-ui.test.js` (3): SSE frame parsing, code segmentation, mention preview.
- `test/code-map.test.js` (+1): NC-19.

**UI audit:** `node scripts/verify-ui-quality.js` covered 120 samples (15 tabs, widths 360/390/768/1280, dark and light themes) with 0 failures and 0 browser errors, plus 7 keyboard and approval flows, including the new `chat-keyboard-send-newline-and-reply-controls`. The receipt is `.nexus/verification/ui-quality/receipt.json` (local, not committed).

Two earlier runs failed one sample: Chat in the light theme at 360px, which is the first sample after the theme switch. They reported dark-theme text colour mid-render. The same view passed at 390, 768 and 1280px, and live computed colours were correct. After two retries, the method changed: the audit now waits two animation frames before sampling every tab, and the sample passes. Every sample is still recorded.

**Manual browser check** (Chrome, fixture project): sent a message, watched the streamed reply, previewed and approved a reviewer handoff, and inspected memory and the run graph. The default tab and layout bugs were fixed from this check.

**Performance** (same script; baseline is `HEAD` in a temporary worktree, three runs each, median of the per-run p50s):

| Measure | Baseline | Final |
| --- | --- | --- |
| Module import | 147 ms | 146 ms |
| Server start | 4.2 ms | 4.3 ms |
| `/api/state` p50 | 4.16 ms | 4.17 ms |
| Offline demo task p50 | 11.7 ms | 11.9 ms |
| RSS after start | 109.7 MB | 109.8 MB |
| Chat: first streamed run event p50 | n/a | 8.9 ms |
| Chat: offline reply finished p50 | n/a | 19.1 ms |
| Chat: cancel to settled turn | n/a | 10.2 ms |
| RSS after chat workload | n/a | 114.7 MB |

These are loopback offline-demo timings. They are not model latency or token cost.

### Minimum test matrix (NC-01 to NC-37)

The test files for each ID are named in the list above. "Existing" means the behaviour was unchanged and is covered by the existing suite. "Not run" items are explained below.

| ID | Result | ID | Result | ID | Result |
| --- | --- | --- | --- | --- | --- |
| NC-01 | Pass | NC-14 | Pass | NC-27 | Pass |
| NC-02 | Pass | NC-15 | Pass | NC-28 | Partial: handoff graph, budget and grants. No new planner. |
| NC-03 | Pass | NC-16 | Pass | NC-29 | Pass |
| NC-04 | Pass | NC-17 | Existing task-board tests | NC-30 | Pass (memory). Removed sources flagged in reply context. |
| NC-05 | Pass | NC-18 | Pass (transcript redaction test, 27 Nov) | NC-31 | Pass (baseline; a leaky backend is rejected) |
| NC-06 | Pass | NC-19 | Pass | NC-32 | Pass (dedicated test, 27 Nov) |
| NC-07 | Pass | NC-20 | Partial: test action disabled for demo and disabled profiles | NC-33 | Pass |
| NC-08 | Pass | NC-21 | Existing Studio tests | NC-34 | Pass |
| NC-09 | Pass | NC-22 | Existing ACP and sandbox tests | NC-35 | Existing CLI-account tests |
| NC-10 | Pass | NC-23 | Existing assurance tests; graph labels | NC-36 | Pass |
| NC-11 | Pass | NC-24 | Pass | NC-37 | Pass |
| NC-12 | Pass | NC-25 | Pass (UI audit) | | |
| NC-13 | Pass | NC-26 | Existing failure-guard tests | | |

## 6. Risks and limits

- **Live checks are narrow.** Page retrieval, Wikipedia search and oEmbed were checked live on 27 Nov against example.com, Wikipedia, YouTube and Vimeo. Brave Search has no key here and is fixture-tested only.
- **Token streaming** has been checked against a local Ollama model only, not a hosted provider.
- **Storage.** Thread records are single SQLite rows, so every update rewrites the conversation. The limits are 400 turns, 100k characters per turn and 20 MB per record. Very long conversations should be split.
- **Replay** buffers live in server memory. After a restart, readers reload, and in-flight replies become interrupted (nothing is replayed).
- **One active run per dashboard,** shared between Chat and Tasks.
- **Interface changes.** Chat is now the landing view (the guide screenshots were recaptured on 27 Nov). The key binding changes behaviour for anyone who pointed a vendor key at a proxy.
- **Handoff context** includes the reviewed answer, which may quote untrusted tool output. It is labelled as an artifact under review, not as instructions.
- **Desktop.** Rebuilt and reinstalled on 27 Nov with verified bundle and install receipts, but the link-out and player were not clicked in the app: the Claude desktop app has no macOS Screen Recording permission.
- **Robots policy.** Nexus applies every robots.txt group, so sites that fully block any named bot (Wikipedia, for one) cannot be retrieved even though they allow other agents. This is your existing, tested policy; see section 8 for the decision.
- **Embedded players** send the viewer's IP address and the dashboard's local origin to YouTube or Vimeo once loaded. Whether YouTube accepts the loopback referrer inside WKWebView is unverified.

## 7. Next actions

Items 1 to 5 and 7 from the first version of this list were done on 27 November (section 8). Remaining:

1. Decide the robots policy: keep applying every group (current), or follow RFC 9309 (the group naming the agent, else `*`) while still ignoring Allow lines. Of eight documentation sites checked, only Wikipedia's result differs.
2. Grant Screen Recording to the Claude desktop app (System Settings, Privacy & Security), then ask for the desktop click test, or run it yourself: open a reply's source card, select **Open source**, and select **Load player** on a checked video.
3. Add `BRAVE_SEARCH_API_KEY` if you want general web search, then run `node scripts/verify-live-evidence.js --approve-network` again.
4. With your consent to the cost, stream one short reply from a hosted provider.
5. Choose which optional adapter, if any, to pilot. Each needs a download or install that you approve first.
6. If conversations grow large, store turns as separate rows. Deep-link memory items to the Memory editor.
7. Review and commit. This work is mixed with your earlier uncommitted changes in some files (for example `src/code-map.js` and `test/code-map.test.js`).

## 8. Follow-up: 27 November 2026

This pass worked through the eight open items from section 7 and finished with a rebuilt, reinstalled macOS app.

| Item | Result | Evidence |
| --- | --- | --- |
| Live network check | **Done.** Through the production code paths: example.com retrieved (robots absent, title and digest recorded); Wikipedia search returned 8 candidates; the first one, a Wikipedia article, was refused by the robots policy; YouTube and Vimeo metadata verified; a nonexistent YouTube id reported unavailable (404); a source attached to a reply through the server route. Five refusals (plain HTTP, loopback, localhost, query string, unapproved) happened before any request. | `docs/evidence/2026-11-27/live-evidence.json` (10 outside requests, all listed) |
| Web search provider | **Done (scoped).** `src/web-search.js` keeps discovery separate from retrieval. Wikipedia needs no key; Brave uses `BRAVE_SEARCH_API_KEY`, sent only to Brave as a header. Each query is approved (agent tool `search_web`, or **Find sources…** on a reply), limited to ten a minute, and stored on the reply as candidates. The search route also refuses unapproved queries and unknown providers itself. | Unit and server tests; live Wikipedia search above |
| Video embedding and transcripts | **Done (scoped).** **Load player** builds the embed URL from the validated id (`youtube-nocookie.com` or Vimeo with do-not-track). CSP `frame-src` allows those two origins only, the frame is sandboxed with no autoplay, and the macOS host allows subframes only for those hosts. Transcripts come only from the user (WebVTT, SRT or timestamped text), are redacted before storage, link timestamps into the video, can be removed, and an agent reads one only through `read_video_transcript` after approval. Captions are never fetched. | NC-18 test, transcript route test, CSP assertion, player URL test |
| Live streaming | **Done (local).** Ollama 0.40.1, `qwen3:8b`, `stream: true`: first visible text after 3.4 s (the model reasons first), 13 delta events, streamed text identical to the final reply. The check found a defect: stopping took 9.5 s because the reader kept consuming tokens. Fixed; stop now settles in 30 ms end to end. | `docs/evidence/2026-11-27/live-streaming.json`; regression test |
| macOS rebuild and click test | **Rebuilt and reinstalled; not click-tested.** `npm run desktop:package` (ad-hoc signed, not notarized), bundle verification passed 17 checks, the previous app was kept as `/Applications/NexusIDE.previous-2026-11-27T18-42-02Z.app`, and the installed-copy verification passed 13 checks. Installed files match the repository by hash. The click test was blocked because the Claude desktop app lacks macOS Screen Recording permission. | `docs/evidence/2026-11-27/installed-desktop.json` |
| Guide screenshots | **Done.** `npm run docs:captures` now captures Chat first (new `chat.png`, also the README image) and checks Chat at three widths. The callouts on the annotated Tasks and Connections images were re-aligned to the current layout. The in-app guide names Chat and Tasks. | Capture receipt: verified, 31 layout checks, 0 model requests |
| Run graph diagram | **Done.** A tree diagram (reply, tools, sources, proposals, handoff replies) with state labels in every box and dashed boxes for inferred steps. It is an SVG with a title and summary; the keyboard path is the step list below it. | Layout test; keyboard check `chat-evidence-find-sources-graph-and-review-by-keyboard` |
| Optional tools and MeMo | **MeMo gate built; adapters still deferred.** `scripts/memory-benchmark.js` runs 13 held-out cases over two synthetic projects with cross-project, other-agent, deleted, archived, expired and stale-revision traps. Baseline (existing scoped lexical retrieval): recall@5 1.0, precision 0.24, 0 isolation and 0 fidelity violations. A backend that leaks another project's notes is rejected. Experimental backends need `--research`. No adapter was installed, so no third-party code or license was taken on. | NC-31 and NC-32 tests |

**Defects found and fixed in this pass**

1. Stopping a streamed reply kept reading tokens until the model finished (9.5 s against Ollama). The stream reader is now cancelled when the request is aborted.
2. Text that had already streamed disappeared when a reply was stopped. It is now kept as a `partial` part, labelled as unchecked, and excluded from model history and handoffs.
3. The search route relied on the search module alone to enforce approval. The route now refuses unapproved or unknown-provider searches before calling anything.
4. Automatic titles could end mid-word; they now end on a whole word with an ellipsis.
5. The guide capture script failed once Chat created a run before its planning check; run counts are now relative.
6. Reported from the installed app on a project with no saved profiles: Chat's **Model profile** select was disabled until a conversation existed, and "configured default" was shown when nothing was configured. A profile can now be chosen first (starting the conversation, with the usual consent check), the default entry names the real route, and an empty project gets a note linking to Connections. Code map's empty state now says it is not set up for the project and links to Connections instead of "Load indexes first". The keyboard check `empty-profile-and-code-map-states-explain-setup` covers both. The app was rebuilt and reinstalled again (install checks 13/13).

**Found, not changed (your decision).** Retrieval refuses Wikipedia articles. Wikipedia's robots.txt fully disallows several named bots, and NexusIDE deliberately applies every group, not only `*`. `test/web-sources.test.js` pins that choice. Of eight documentation sites checked (Wikipedia, MDN, Node.js, Python, RFC Editor, ACP, GitHub Docs, Microsoft Learn), only Wikipedia would change under RFC 9309 group matching.

**UI audit note.** The audit's contrast check sometimes reads dark-theme text colours from three chat-header elements right after it switches to the light theme, while the captured screenshot shows correct colours. Instead of a third rerun, the audit now measures a failing sample once more 250 ms later. Only a repeated failure counts, and a sample that recovers is still listed under `transientContrast` in the receipt. The final run recorded one such sample and no failures.

**Tests.** `npm test`: 570 tests, 569 pass, 0 fail, 1 skipped (the same skip as before). That is 14 more than the first pass: search (3), transcripts (2), stream cancellation (1), graph layout and player URL (2), titles (1), conversation search, transcript and partial-reply flows (3), and the memory benchmark (2). UI audit: verified, 120 layout samples, 8 keyboard flows, 0 failures. Provider picker capture: verified, 12 checks.

**Diff size after this pass:** 45 tracked files changed (+862 / -137), plus new untracked files: `src/web-search.js`, `src/video-transcripts.js`, `src/memory-benchmark.js`, three scripts, `test/memory-benchmark.test.js`, `docs/assets/guide/chat.png` and `docs/evidence/2026-11-27/`.

## 9. Code map setup and model explanations (27 November 2026)

Asked whether Claude or Gemini could build the code map, the recommendation was to keep the map deterministic (a parser finds call relationships exactly; a model reading files would guess, cost about 220,000 tokens per pass for this repository's `src` and `ui` alone, and differ between runs) and to use models to explain what the index found. That is what was built.

| Part | Result | Evidence |
| --- | --- | --- |
| One-click setup | **Set up Code map…** lists executables on `PATH`, in common folders or approved before (`~/.nexus/connections/codegraph-executables.json`), fingerprints the chosen file without running it, and writes the project's `codegraph` connection after approval of that SHA-256 and folder. Nothing is downloaded. | `test/code-map-setup.test.js`; keyboard check `empty-profile-and-code-map-states-explain-setup` |
| Build index | Runs the executable's one-shot `cli index_repository` for the approved folder (fast mode, 15-minute limit, cancellable), reusing the existing index name for that folder. | Same tests (exact arguments, failure, cancellation); live run: 21.7 s for four source files |
| Binary pinning | The query approval digest now covers the executable's SHA-256 (cached by file identity; the binary is 302 MB). A replaced executable needs a new approval. | `code map approval is bound to the executable content` test |
| Session reuse | Each query used to start the tool and its coordination daemon (about 9.1 s; calls themselves take about 0.12 s). The dashboard now keeps one session per project for the exact approved digest. Live: first query 9.1 s, then 64 ms and 83 ms; the explanation preview fell from 9.3 s to 79 ms. Sessions close after 90 idle seconds, on any error, before indexing and on shutdown. | Reuse test; `docs/evidence/2026-11-27/code-map-explain.json` |
| Explain with a model | Preview shows the exact message (current lines of the function, at most 160, plus direct callers and callees with their evidence class), the destination and billing. Secrets are redacted. Sending is refused if the message or destination changed (digest). Citations are checked against the excerpt; answers are stored with the message hash in `.nexus/code-explanations`. Live with `qwen3:8b`: 130 words, 9 citations, all inside the excerpt, 14.6 s, nothing left the machine. | `test/code-explain.test.js`; same receipt |

The live check found two more problems, both fixed: the prompt's placeholder `L<number>` was copied literally by the model (no citations were recognised), and sending repeated the preview's graph query.

**Caveat.** codebase-memory-mcp allows one cache folder per account at a time. Each project keeps its index in its own `.nexus/codegraph-cache`, so two NexusIDE windows using Code map in different projects at the same moment can conflict until the daemon exits (it did so within 20 seconds of the last session in testing). The Codex project has no source code, so Code map has nothing to index there.

## 10. Keychain keys and a shared Code map index folder (27 November 2026)

| Part | Result | Evidence |
| --- | --- | --- |
| Keys for the Dock-launched app | Connections can save provider keys in the macOS login Keychain, typed in or imported once from the login shell after approval. Only recognised provider key names are accepted (catalog keys, numbered `2`–`99` accounts, `BRAVE_SEARCH_API_KEY`, `META_API_KEY`). Keys reach the `security` tool on stdin, are read back to confirm the save, load at launch in the desktop app and `nexus serve`, and never appear in API responses. A terminal export of the same name wins. | `test/keychain.test.js` (6 tests, fake `security`); live round trip and live shell import with a stand-in shell and fake keys, under a separate test service, cleaned up; keyboard check `keychain-panel-labelled-and-masked` |
| Shared index folder | New setups use the tool's shared folder (`~/.cache/codebase-memory-mcp` or `CBM_CACHE_DIR`), so projects and other clients no longer compete for its one-folder-per-account rule. Index names carry a path fingerprint. Older per-project setups are reported and can be moved with **Change setup…**. | Setup tests; `cacheLocation` assertions |
| Remove this project's index | Deletes, through the tool's `delete_project`, only indexes that the query path already filtered to this project. Explicit confirmation, workspace lease, query session closed first. | Removal test; live run removed the index and listed none afterwards |

Live run (`docs/evidence/2026-11-27/code-map-explain.json`, real codebase-memory-mcp v0.11.0, local `qwen3:8b`, shared folder pointed at a temporary directory so `~/.cache` was not touched): build 21.7 s, first query 9.1 s then 53 ms, explanation with 9 of 9 citations inside the excerpt, removal 18.6 s.

Tests after this pass: 588, 587 passing, 0 failing, 1 skipped (the real-binary test, which passes when `NEXUS_CODEGRAPH_BINARY` is set). UI audit: 120 layout samples, 10 keyboard flows, no failures.

Not done by me: importing your real keys. That is your action in Connections; this work only built and tested the mechanism with fake keys.

## 11. Click test of the installed macOS app (27 November 2026)

With Screen Recording allowed for Claude, the installed app was driven by mouse and keyboard in a throwaway project (copies of four NexusIDE source files, local `qwen3:8b`). Browsers were view-only.

| Check | Result |
| --- | --- |
| Chat with a real local model | Reply streamed and completed; its two links were labelled unverified. The automatic title ended on a whole word. |
| Check video metadata, Load player | "Me at the zoo" by jawed verified through oEmbed; the YouTube privacy-enhanced player loaded inside the card. |
| Open source | **Failed first.** WebKit sends a `target="_blank"` click to the navigation policy before the new-window callback, and the policy cancelled it, so the earlier fix never ran. Fixed in `desktop/macos/NexusDesktop.swift` (approved links now open from the policy itself), rebuilt and reinstalled (13/13 install checks). Retest: Safari, the default browser, opened Example Domain in a new tab. |
| Conversation after restart | Reloaded with its source and video cards. |
| Code map setup | Offered the remembered reviewed executable, showed its SHA-256 without running it, set up `src`. macOS asked for access to the Downloads folder (where the executable lives); the check waited until that was answered. |
| Build, load, search, relationships | Index built under a fingerprinted name in the shared folder; `createWebSearch` found with its caller and callee. |
| Explain with a model | Preview said "stays on this computer" and showed the exact 3,483-character message; qwen3 answered with 12 of 12 citations inside the excerpt; a citation opened the source at that line. |
| Remove this project's index | Removed the test index only; the list showed "No index yet". |
| Keychain panel | Shown with names only; nothing was saved or imported by the test. |

Follow-ups fixed after the test: singular labels ("1 index", "1 caller"), section breaks and inline code in explanations, and a message while macOS is asking for folder access during **Check executable**. The test left `~/.cache/codebase-memory-mcp` in place (the shared index folder, now empty of the test index).

## 12. Design A redesign (30 November 2026)

Source: `NexusIDE_Design_A_UI_UX_Implementation_Brief.pdf` (13 pages), read in full, including its figures and swatches. The brief's vector artwork supplied the Design A geometry and the eight theme palettes; both were measured from the PDF rather than redrawn by eye.

### What changed

| Area | Implementation |
| --- | --- |
| Brand | Design A (Nexus Convergence) from one geometry source, `scripts/generate-brand-assets.js`: dark, light and one-colour marks, lockups, a README banner, app icon and ICNS, favicon, editor extension icon and the architecture illustration. Light themes show the brief's light treatment. |
| Shell | Collapsible sidebar with seven areas and Settings, top bar with breadcrumb, theme menu and **Go to…** (⌘K), inspector (Activity, Team, Context), terminal dock, status bar and focus mode. Sidebar, inspector and dock resize by pointer or keyboard (`role="separator"`). Drawers below 900 px (sidebar) and 1,180 px (inspector). |
| Home | Composer that starts a conversation with an agent or runs a saved team, suggested starts by working environment, recent conversations, runs and projects, and a first-run checklist that checks real configuration. |
| Themes | Eight token sets in `ui/themes.js` (no DOM dependency), applied as CSS custom properties; System maps to Nexus Midnight or Nordic Light. Text size 14 to 18 px, reduced motion, terminal colours. Hard-coded status colours moved onto semantic tokens. |
| Teams | Team builder and dependency graphs in Agents & teams; `GET/PUT /api/teams/:name` validates with the runtime's own `validateWorkflow` and forces approval on steps whose agent can write, run commands or use tools. Team runs emit `step-finish` and record their steps on the job, so step states come from recorded events. |
| Persistence | `src/ui-preferences.js`: appearance per person in `~/.nexus/preferences/appearance.json`; layout, last view, open conversation and drafts per project in `.nexus`. Only entry points pass `preferencesHome`; servers started by tests and scripts keep appearance in memory. |
| Projects | A narrow `WKScriptMessageHandler` in the macOS shell: only the main frame of the current local session can call it, only for folders the app opened before, and the existing unsaved-changes check still runs. |

### Architecture decisions and deviations from the brief

- **No framework migration.** The brief proposes React, TypeScript, Radix, Lucide, resizable-panel, Monaco, React Flow and TanStack libraries "conditional on compatibility and measured need". The redesign is built on the existing vanilla ES modules with no new runtime dependency: the shell, splitters, team graph and icon sprite are small local modules. This keeps the existing runtime contracts, CSP and packaging unchanged.
- **One runtime.** Ticked agents, the team builder and Home all produce teams the existing workflow engine runs. No second orchestration engine, data store or agent runtime was added.
- **Fonts.** Geist, Inter and JetBrains Mono are named first in the font stacks but are not bundled: adding them means downloading font files, which needs your consent. Without them macOS uses SF Pro and SF Mono.
- **Icons** are an inline SVG sprite drawn for this project rather than Lucide, to avoid a dependency and licence step.
- **Browser storage.** The desktop web view uses a non-persistent data store, so preferences and layout persist through the local runtime instead of `localStorage`.

### Evidence

| Check | Result |
| --- | --- |
| Test suite | 609 tests: 608 passed, 0 failed, 1 skipped. New: `ui-preferences`, `ui-shell` (theme contrast, layout, step states, page structure, assets) and `team-builder`. |
| UI audit (`scripts/verify-ui-quality.js`) | Verified: 680 layout and contrast checks (8 themes × 5 widths from 360 to 1,280 px × 17 views, 15,088 contrast samples), 0 failures, 11 keyboard and screen-reader flows, theme persistence across reload, System theme following macOS. Summary: `docs/evidence/2026-11-30/ui-quality.json`. |
| Real workflows (`scripts/verify-real-workflows.js`) | Run with the packaged bundle's own Node and app files against Ollama `qwen3:8b` on 127.0.0.1 (no cloud request): single-agent run with provider-reported usage, a two-step team whose writer step waited for approval and then wrote the requested file, a live conversation reply, a restart mid-reply that kept the earlier reply and marked the interrupted one cancelled, and restored drafts, layout and appearance. 9 of 9 checks. Receipt: `docs/evidence/2026-11-30/real-workflows.json`. |
| Installed app | 13 of 13 checks (`docs/evidence/2026-11-30/installed-desktop.json`); WebKit rendering of Home and Conversations checked by screenshot; the Dock shows the Design A icon. |
| Screenshots | `docs/evidence/2026-11-30/screenshots/`: Home in all eight themes, a team run waiting for approval, the team graph in the inspector, Appearance, a conversation at 1,024 px and the phone-width drawer. |

### Not done or not verified

- Drag and drop of files, images and links into the composer, with a transmission review step, is not implemented.
- The team builder edits steps, agents, dependencies and approvals. Model, skills and permissions remain per agent in the agent definition, not per step.
- No accent-colour customization and no separate editor theme (terminal colours are configurable). Monaco is not added; the existing text editor is unchanged.
- Views are not document tabs: the last view and layout are restored per project, but there are no multiple open tabs, pinned favourites or in-app back navigation between views.
- The interrupted reply in the real-workflow run kept no partial text (the runtime stopped about 1.5 seconds into the reply). Partial-text retention on shutdown was not verified here.
- Cloud providers were not exercised in this pass; real-model checks used a local Ollama model only.
- Full VoiceOver testing, Developer ID signing, notarization and clean-machine acceptance remain separate release gates. This is a development build, not a production release.
