# Native accessibility acceptance

Use a synthetic workspace and an explicit offline demo or controlled local provider. Record artifact revision, macOS build, screen reader version, keyboard settings and test outcome. Do not copy private task data or provider credentials into evidence. An accessibility-tree inspection is distinct from hearing or reading VoiceOver output.

## Repeatable automated checks

`node scripts/verify-ui-quality.js` runs the existing layout/theme suite and the focused interaction checks. `node scripts/verify-ui-quality.js --accessibility-only` limits work to the new interaction checks. Both use an isolated Chromium profile, a disposable project and a deterministic loopback provider. They make no paid or real-model requests. Receipts are under `.nexus/verification/ui-quality/`.

Checks cover command-palette focus containment, Escape and focus restoration, search results, keyboard selection and heading focus, stable approval controls during polling/new arrivals, single submission while pending, and actual runtime approve/decline/cancel outcomes with filesystem assertions. Native WKWebView and VoiceOver testing remains necessary.

## Human/native checklist

| Flow | Acceptance criteria |
| --- | --- |
| Entry and navigation | Use Tab and Shift-Tab without a mouse. Reach the skip link, all workspace buttons, theme, command palette and task controls. Focus is visible. Hidden workspaces are absent from navigation. |
| Command palette | Open with Command-K and the Go to button. Search count and instructions are available. Tab stays inside the dialog. Arrow keys select results. Enter opens the named workspace and focuses its heading. Escape and Close restore the opener. Empty results are understandable. |
| Task setup | VoiceOver identifies agent/team, task, model route and checkbox states. Required task errors are understandable. Start an offline task and inspect its activity and final result. |
| Approvals | Using a controlled provider, request a synthetic write. Switch to another workspace. Hear the pending count without losing focus. Review approvals returns to the named request. Read its details, Tab to distinct Approve and Decline buttons, and act with keyboard/VoiceOver. |
| Outcomes | Decline preserves the file and reports failure; approve writes only the requested fixture; cancel removes pending requests and reports cancellation. Focus remains on a meaningful control when a request disappears. No repeated announcement on unchanged polling. |
| Editing and errors | Open a synthetic text file, edit, save and confirm status. Test an external edit conflict and native unsaved-change confirmation. Error content is accessible and editing is recoverable. |
| Supporting workspaces | Visit Agents, board, Foundry, Sessions, run library, Memory, Connections, Terminal, files, Studio, Visualizations, Code Map and About. Check headings, names, selection state, dynamic lists and empty/error states. Visual-only information needs a text equivalent. |
| Terminal | Start only an authorized disposable shell, enter a harmless command, read its output with VoiceOver, resize, stop and return focus to surrounding UI. |
| System dialogs | Test native project selection, denied access recovery and quit with unsaved changes using the keyboard and VoiceOver. |
| Presentation | Test dark/light themes, enlarged text, reduced motion, visible focus, small native windows, and long task/error text. |

Record each case as passed, failed, blocked or not-run with expected/actual behavior. Do not infer a full VoiceOver pass from DOM labels, screenshots, native AX names or automated Chromium checks.

Apple documents [VoiceOver activation](https://support.apple.com/guide/voiceover/vo2682/mac) and [VoiceOver commands](https://support.apple.com/guide/voiceover/cpvokys01/mac). NexusIDE uses the public [`WKPreferences.tabFocusesLinks`](https://developer.apple.com/documentation/webkit/wkpreferences/tabfocuseslinks) setting to make links and form controls reachable with Tab inside its own web view. This does not change the system keyboard preference.
