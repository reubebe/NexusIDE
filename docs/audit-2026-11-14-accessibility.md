# Accessibility and device-validation follow-up, 2026-11-14

Continues the [November 13 follow-up](audit-2026-11-13-follow-up.md) without restarting its baseline. Executable-source commit: `26a4888dbcd7ded0bfaf1df904b2794d31fa5cd5`. No dependencies, models, cloud services or paid inference were added. The user's existing video-file changes remain untouched.

## Confirmed defects and corrections

- **Native Escape:** the installed WKWebView left the command palette open after Escape. An explicit dialog handler now closes it and returns focus to its opener. Native testing also caught WebKit's mouse-click focus behavior; the Go to button now explicitly supplies itself as the return target. Search exposes a result count and keyboard instructions, and selecting a workspace focuses its heading.
- **Native Tab navigation:** Tab skipped approval buttons with the existing WKWebView preference. The native host now sets the public `WKPreferences.tabFocusesLinks` property. Native keyboard task entry and Tab movement from an approval heading through Approve and Decline were observed after rebuilding. No machine-wide keyboard preference changed. See [Apple's API contract](https://developer.apple.com/documentation/webkit/wkpreferences/tabfocuseslinks).
- **Approval discoverability and focus:** approvals appeared only within the Tasks workspace, with generic action names. A global pending-count status and Review approvals button now remain available in other workspaces. Actions identify the requested operation. Prompt nodes survive unchanged polling and additional arrivals; disappearance of a focused prompt moves focus to the next prompt or task status. Duplicate submissions while awaiting a response are blocked without removing the focused button from keyboard navigation. Authorization remains in the existing server/runtime.

The new approval module is explicitly included in the server's static-asset allowlist. The first browser run exposed its missing entry; a dashboard regression now checks that the module is actually served as JavaScript.

## Validation actually performed

| Check | Result |
| --- | --- |
| Full Node suite | 522 passed, one existing optional graph-backend skip, zero failures; 523 total. |
| Affected dashboard, task-activity and release tests | 17 passed. |
| Browser layout/theme suite | 112 checks passed, no recorded browser errors. |
| Focused browser interaction suite | Six checks passed: palette dismissal/return, result selection/destination focus, concurrent approvals/single pending submission, and actual runtime decline/approve/cancel outcomes with fixture filesystem assertions. |
| Native WKWebView | Escape and opener focus; keyboard task entry; named approval details; cross-workspace review; Tab reachability; declined and approved write outcomes observed. The approved fixture's contents matched the request. Screenshots were visually inspected in the automation session. |
| Bundled application | All 17 existing relocated-bundle checks passed. |
| Offline lifecycle | All 13 checks passed with the existing kernel network-denial harness. |
| Portable device runner | All 13 automated lifecycle checks passed using the bundled runtime and scrubbed environment on this development Mac. |
| Installed application | Signature/manifest, native bootstrap, owned process/endpoint shutdown and executable digest match passed. |

The browser tests use a deterministic loopback provider and disposable projects, not a real model. Earlier real-model evidence remains in the previous report. The harness's first keyboard-selection diagnostic lacked the character payload needed to activate a native Chromium button with Enter; actual WKWebView selection worked. A later test reused a top-level `const` across evaluations; that binding was scoped per evaluation. Both harness problems were corrected from their observed errors; no product error was suppressed. Focused checks avoided repeatedly running the full layout matrix during diagnosis. Final combined checks passed. Logs remain in `.nexus/verification/accessibility-2026-11-14/` and the focused log files beside that directory.

## VoiceOver coverage and limit

VoiceOver's on state was observed in System Settings. With that state enabled, Control-Option-Space on the keyboard-focused Decline and Approve controls produced the expected runtime outcomes. This establishes the observed interaction only. The automation could not inspect the VoiceOver caption window: two attempts timed out, and that approach stopped. Speech content, announcement timing and full navigation using the VoiceOver cursor were not verified. Native AX names and successful activation do not establish those properties. The final observed VoiceOver setting was off, matching its initial state.

Full VoiceOver acceptance remains incomplete, including terminal output, native file dialogs, all workspace states and error announcements. [The explicit checklist](accessibility-testing.md) identifies what still needs human testing. No accessibility certification is claimed.

## Independent-device validation and artifact

The user confirmed that neither a separate Mac nor a fresh macOS VM is available. A narrow local inventory found no usable macOS VM runner. Independent clean-machine testing is blocked by that missing environment; this Mac's isolated rehearsals are not substitutes.

The app now packages a portable runner that requires no separately installed Node, npm, Python, Homebrew, Xcode or administrator privileges. It reuses the existing lifecycle checks and records OS/build, admin membership, known developer-tool locations, quarantine presence and Gatekeeper assessment. It refuses to overwrite an existing receipt and never changes security settings. Its `verified` flag applies only to the automated checks; clean-machine and release-certification flags remain false. See [usage and acceptance matrix](release-testing.md).

The actual observation on this host was an admin account with developer tools, unknown DMG quarantine history and a rejected Gatekeeper assessment (exit code 3). The artifact is ad-hoc signed and not notarized; no Gatekeeper override was applied. The source-dirty flag remains true because the user's unrelated media changes were preserved.

The updated `NexusIDE-0.4.0-arm64.dmg` was built at `2026-11-15T01:03:37.967Z` (November 14 locally), and the verified app was installed at `2026-11-15T01:08:09.594Z`. The previous application was retained. A ready-to-copy kit is at `dist/NexusIDE-device-validation-26a4888/`, containing that exact DMG, build report, command runner and checklists. [The tracked evidence receipt](evidence/2026-11-14/accessibility-desktop.json) records hashes and results. This report was written after packaging and does not change executable code.

Remaining release gates: independent clean-device testing, full VoiceOver acceptance, legitimate Developer ID signing/notarization, supported OS/architecture coverage and real cross-version upgrade validation. No public distribution readiness claim follows from this build.
