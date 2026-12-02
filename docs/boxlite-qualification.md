# BoxLite qualification

**Decision (2 December 2026): go, as an opt-in backend. Not enabled yet.**
BoxLite 0.15.0 passed every qualification check on a 32 GB Apple silicon Mac
(macOS 27.2.1). It stays off until it is wired into agent runs with Review and
verified inside the packaged app (see [Before it can be switched on](#before-it-can-be-switched-on)).
Docker remains the supported sandbox; nothing falls back to host execution.

## What was checked

`scripts/qualify-boxlite.js` runs real micro-VMs against fixed fixtures and writes a
receipt to `.nexus/verification/boxlite/`. All 13 checks passed:

| Check | Result |
| --- | --- |
| Reviewed build | Version 0.15.0 and the native module's SHA-256 match the pin; npm integrity matched the registry. |
| Network off | Only `lo` and an unrouted `dummy0` exist, with no routes. DNS, the host gateway, `host.boxlite.internal` and an internet address all failed. A listener on the Mac received no connection. |
| Host files invisible | No host shares are mounted and the home folder does not exist in the guest. |
| Snapshot run | The fixture's tests passed in the VM. `.git`, `.nexus`, `.env` and key files were never copied in. |
| Export check | A hostile command's link to `/etc/passwd`, its `.git` hook, `.env` and a 6 MB file were rejected. A FIFO came back only as an empty regular file. The project was unchanged before import. |
| Import | Approved changes applied; a file edited on the Mac during the run was refused as stale. |
| Cancel | Cancelling stopped the command and the VM within seconds, with no VM process left. |
| Timeout | A three-second limit stopped `sleep 300`. |
| Memory | Allocating 1.5 GB in a 512 MiB box failed with `MemoryError`. The VM process peaked at 135 MiB on the Mac. |
| Disk | A 2 GB box stopped a 4 GB write at about 1.95 GB. |
| Output | 20 MB of output was cut at 100 KB and the command killed. |
| No carry-over | A second project's box saw nothing written by the first. |
| Killed host | Killing the Node process ended its VM within 5 seconds; the leftover box folder was reclaimed when BoxLite next started. |

Measured on that Mac, image cached: a box starts in about 1.2 s. Running the fixture's
unit tests end to end (copy in, run, copy out, check) took 1.3 to 1.4 s, against 0.6 s for
Docker with Docker Desktop already running. BoxLite does not need Docker Desktop at all.

## How the backend works

`src/sandbox-boxlite.js` loads only the pinned build, then for each command:

1. copies a filtered snapshot of the project (no protected paths, links or special
   files; at most 20,000 files and 256 MB) into a fresh VM with no network;
2. runs the command as argv with a working folder inside `/workspace`, a timeout, and
   output streamed and capped at 100 KB;
3. copies `/workspace` out to a temporary folder and checks every entry: links, special
   files, protected names, control characters and files over 5 MB are rejected, and the
   rest become a list of added, modified and deleted files with hashes;
4. stops the VM (it is removed automatically) and deletes the snapshot.

Nothing reaches the project until `importChanges` is called with the approved paths. Each
approved file must still match the version the box started from, and the staged copy
must still match its hash.

## Rerun the qualification

The SDK is not a NexusIDE dependency. Install the pinned packages in a separate folder,
then point the script at them:

```sh
mkdir -p ~/boxlite-trial && cd ~/boxlite-trial && npm init -y >/dev/null
npm install --ignore-scripts @boxlite-ai/boxlite@0.15.0 @boxlite-ai/boxlite-darwin-arm64@0.15.0
cd /path/to/NexusIDE
node scripts/qualify-boxlite.js --sdk ~/boxlite-trial/node_modules/@boxlite-ai/boxlite --home ~/boxlite-trial/home [--docker]
```

The first run downloads the digest-pinned `python:3.12-slim` image. `--docker` adds the
comparison and needs Docker Desktop running.

## Findings to carry forward

- **One runtime per state folder.** A second process, or a second runtime in the same
  process, cannot open the folder until the first process exits. Two NexusIDE windows
  therefore cannot share one BoxLite folder; use one folder per window or say clearly
  that BoxLite is in use elsewhere.
- **Files outside the chosen folder.** BoxLite unpacks its runtime (about 68 MB: the VM
  helper, guest agent, guest kernel and disk tools) into
  `~/Library/Application Support/boxlite/runtimes/`. The helper is signed locally with
  the `hypervisor` and `disable-library-validation` entitlements.
- **Output collection.** The simple `SimpleBox.exec` collects all output in memory; the
  backend uses the streaming API with a cap instead.
- **Noisy change lists.** Running tests writes files such as `__pycache__/`. Proposed
  changes should respect `.gitignore` before they are shown for review.
- **Security history.** BoxLite published four critical advisories in 2026, all fixed
  by 0.10.1 or earlier; several concern host-side image extraction. Use trusted images
  pinned by digest, and recheck advisories before each version change.
- **No network means no installs.** Dependencies must already be in the image or in the
  copied project.

## Before it can be switched on

1. Add it as a third command mode (off by default, chosen per project) whose change list
   appears in Review for approval, with `.gitignore` applied.
2. Bundle the pinned packages in the macOS app (about 100 MB more), and pass the installed
   app check with a real box.
3. Decide how several windows share BoxLite, given the one-runtime-per-folder lock.
