// Portable evidence collection. Running this script cannot establish that the
// computer is clean or that a human completed the interactive acceptance matrix.
import assert from 'node:assert/strict';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runProcess } from '../src/process.js';
import { verifyRelease } from './verify-release.js';

const { values } = parseArgs({ options: Object.fromEntries(['app', 'report', 'dmg', 'output'].map(key => [key, { type: 'string' }])) });
for (const key of ['app', 'report', 'dmg', 'output']) assert.ok(values[key] && path.isAbsolute(values[key]), `Provide an absolute --${key} path.`);
assert.equal(process.platform, 'darwin', 'Desktop acceptance requires macOS.');
// Reserve the report before expensive checks; never overwrite old evidence.
const output = await open(values.output, 'wx', 0o600);
const probe = (command, args) => runProcess(command, args, { timeoutMs: 30000, maxBytes: 4000 });
try {
  const os = await probe('/usr/bin/sw_vers', []);
  const groups = await probe('/usr/bin/id', ['-Gn']);
  const quarantine = await probe('/usr/bin/xattr', ['-p', 'com.apple.quarantine', values.dmg]);
  const gatekeeper = await probe('/usr/sbin/spctl', ['--assess', '--type', 'execute', values.app]);
  const developerToolLocations = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/opt/homebrew/bin/brew', '/usr/local/bin/brew', '/Library/Developer/CommandLineTools', '/Applications/Xcode.app'];
  const tools = [];
  for (const location of developerToolLocations) {
    try { await lstat(location); tools.push(location); } catch (error) { if (error.code !== 'ENOENT') tools.push(`${location} (unreadable)`); }
  }
  const receipt = await verifyRelease({ appPath: values.app, reportPath: values.report, dmgPath: values.dmg });
  receipt.suite = 'nexus-device-acceptance-evidence-v1';
  receipt.deviceObservation = {
    os: os.code === 0 ? os.stdout.trim() : 'unavailable',
    accountIsAdmin: groups.code === 0 ? groups.stdout.trim().split(/\s+/).includes('admin') : null,
    developerToolsAtKnownLocations: tools,
    developerToolsAbsentVerified: false,
    dmgQuarantineAttributePresent: quarantine.code === 0 ? true : null,
    gatekeeperAssessment: { exitCode: gatekeeper.code, stopped: gatekeeper.stopped, accepted: gatekeeper.code === 0 && !gatekeeper.stopped },
    // An OS assessment is not observation of a successful first Finder launch.
    firstFinderLaunchVerified: false,
  };
  receipt.cleanMachineVerified = false;
  receipt.releaseCertified = false;
  receipt.manualEvidenceRequired = 'Attach the completed docs/release-testing.md matrix from the independent device. Keep not-run checks explicit. This receipt covers automated checks only.';
  await output.writeFile(JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ verified: receipt.verified, checks: receipt.checks.length, receipt: values.output, cleanMachineVerified: false, releaseCertified: false }, null, 2));
  if (!receipt.verified) process.exitCode = 1;
} finally { await output.close(); }
