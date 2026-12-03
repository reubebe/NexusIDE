import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildDesktop } from './build-desktop.js';
import { commandEnvironment, runProcess } from '../src/process.js';
import { assertContainedSymlinks, assertDeploymentTarget, assertRuntimeMetadata, assertSystemLibraries, copyPayload, MINIMUM_MACOS, publishArtifacts, safeVersion, sha256 } from './desktop-package-utils.js';
import { EMPTY_ENTITLEMENTS, JIT_ENTITLEMENTS, signingArguments, signingPolicy, signingPreflight, verifySignedDmg, verifySignedTarget } from './macos-signing.js';
import { BOXLITE_PIN, verifyBoxlite } from '../src/sandbox-boxlite.js';
import { installBoxliteTarballs, verifiedBoxliteTarballs } from './boxlite-packages.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = path.join(root, 'dist');

export function applicationPlist(version, arch) {
  safeVersion(version);
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Unsupported application architecture.');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleExecutable</key><string>NexusIDE</string>
<key>CFBundleIdentifier</key><string>dev.nexuside.desktop</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>NexusIDE</string>
<key>CFBundleIconFile</key><string>NexusIDE.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>${MINIMUM_MACOS}</string>
<key>LSArchitecturePriority</key><array><string>${arch === 'x64' ? 'x86_64' : arch}</string></array>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`;
}

async function checked(command, args, options = {}) {
  const result = await runProcess(command, args, { timeoutMs: 120000, maxBytes: 100000, ...options });
  if (result.code !== 0) throw new Error(`${path.basename(command)} failed (${result.stopped || result.code}).\n${result.output}`);
  return result.output;
}

async function inspectBinary(binary, { library = false } = {}) {
  const ownInstallName = library ? (await checked('/usr/bin/otool', ['-D', binary])).trim().split('\n').at(-1).trim() : undefined;
  const libraries = assertSystemLibraries(await checked('/usr/bin/otool', ['-L', binary]), { ownInstallName });
  assertDeploymentTarget(await checked('/usr/bin/otool', ['-l', binary], { maxBytes: 1000000 }));
  return libraries;
}

async function nodeLicense(version, localLicense) {
  let text;
  if (localLicense) text = await readFile(localLicense, 'utf8');
  else {
    // License text only: executable bytes always come from the explicitly selected local Node.
    const url = `https://raw.githubusercontent.com/nodejs/node/${version}/LICENSE`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
    if (!response.ok) throw new Error('Could not retrieve the matching Node license. Set NEXUS_NODE_LICENSE to a local copy for an offline build.');
    text = await response.text();
  }
  if (text.length > 1000000 || !text.includes('Node.js is licensed')) throw new Error('Invalid Node license text.');
  return text;
}

export async function packageDesktop({ mode = process.env.NEXUS_SIGNING_MODE || 'development', identity = process.env.NEXUS_CODESIGN_IDENTITY || '-', teamId = process.env.NEXUS_TEAM_ID, nodeBinary = process.env.NEXUS_NODE_BINARY || process.execPath, nodeLicenseFile = process.env.NEXUS_NODE_LICENSE } = {}) {
  if (process.platform !== 'darwin') throw new Error('macOS packaging must run on macOS.');
  const policy = signingPolicy({ mode, identity, teamId });
  await signingPreflight(policy);
  let expectedRevision;
  if (mode === 'release') {
    const source = await runProcess('git', ['status', '--porcelain'], { cwd: root });
    if (source.code !== 0 || source.output.trim()) throw new Error('Release signing requires a clean committed source checkout.');
    expectedRevision = (await checked('git', ['rev-parse', 'HEAD'], { cwd: root })).trim();
  }
  const arch = process.arch;
  const metadata = JSON.parse(await checked(nodeBinary, ['-p', 'JSON.stringify({version:process.version,arch:process.arch,platform:process.platform,modules:process.versions.modules})']));
  assertRuntimeMetadata(metadata, arch);
  const runtimeLibraries = await inspectBinary(nodeBinary);
  const packageMetadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const version = safeVersion(packageMetadata.version);
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [name, dependency] of Object.entries(lock.packages || {})) {
    if (name && !dependency.dev && (!dependency.integrity || !dependency.resolved?.startsWith('https://registry.npmjs.org/'))) throw new Error(`Unpinned or non-registry production dependency: ${name}`);
  }
  const license = await nodeLicense(metadata.version, nodeLicenseFile);
  await mkdir(outputDirectory, { recursive: true });
  const staging = await mkdtemp(path.join(outputDirectory, '.package-'));
  let published = false;
  try {
    const volume = path.join(staging, 'volume');
    const app = path.join(volume, 'NexusIDE.app');
    const contents = path.join(app, 'Contents');
    const payload = path.join(contents, 'Resources', 'app');
    const runtime = path.join(contents, 'Resources', 'runtime');
    const bundledNode = path.join(runtime, 'bin', 'node');
    const executable = path.join(contents, 'MacOS', 'NexusIDE');
    await mkdir(path.dirname(executable), { recursive: true });
    await mkdir(path.dirname(bundledNode), { recursive: true });
    await copyFile(nodeBinary, bundledNode); await chmod(bundledNode, 0o755);
    await writeFile(path.join(runtime, 'LICENSE'), license);
    await copyPayload(root, payload);
    await copyFile(path.join(payload, 'ui', 'brand', 'NexusIDE.icns'), path.join(contents, 'Resources', 'NexusIDE.icns'));
    await buildDesktop({ output: executable });
    await inspectBinary(executable);
    await writeFile(path.join(contents, 'Info.plist'), applicationPlist(version, arch));

    // Never copy the developer's node_modules or run third-party installation scripts.
    const buildEnvironment = { ...commandEnvironment(), PATH: `${path.dirname(bundledNode)}:${process.env.PATH || '/usr/bin:/bin'}` };
    const npmUserConfig = path.join(staging, 'npm-user.rc'), npmGlobalConfig = path.join(staging, 'npm-global.rc');
    await writeFile(npmUserConfig, ''); await writeFile(npmGlobalConfig, '');
    await checked('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', `--userconfig=${npmUserConfig}`, `--globalconfig=${npmGlobalConfig}`, `--cache=${path.join(staging, 'npm-cache')}`], { cwd: payload, env: buildEnvironment, timeoutMs: 180000 });
    const prebuilds = path.join(payload, 'node_modules', 'node-pty', 'prebuilds');
    for (const entry of await readdir(prebuilds)) {
      if (entry !== `darwin-${arch}`) await rm(path.join(prebuilds, entry), { recursive: true, force: true });
    }
    await checked(bundledNode, [path.join(payload, 'scripts', 'setup-pty.js')], { cwd: payload, env: { PATH: '/usr/bin:/bin' } });
    await assertContainedSymlinks(payload);
    const nativeDirectory = path.join(prebuilds, `darwin-${arch}`);
    const nativeBinaries = [path.join(nativeDirectory, 'pty.node'), path.join(nativeDirectory, 'spawn-helper')];
    for (const binary of nativeBinaries) await inspectBinary(binary);
    // BoxLite (Apple silicon only): the pinned tarballs, checked against the reviewed
    // hashes, installed without scripts. Its native module keeps BoxLite's own
    // signature so the pinned hash still holds inside the app.
    let boxlite = null;
    if (arch === 'arm64' && process.env.NEXUS_WITHOUT_BOXLITE !== '1') {
      if (mode === 'release') throw new Error('Release builds re-sign every binary, which would break BoxLite\'s pinned hash. Build with NEXUS_WITHOUT_BOXLITE=1 until signed-hash pinning exists.');
      const npmEnvironment = { ...buildEnvironment, npm_config_userconfig: npmUserConfig, npm_config_globalconfig: npmGlobalConfig, npm_config_cache: path.join(staging, 'npm-cache') };
      const downloads = path.join(staging, 'boxlite-tarballs'); await mkdir(downloads);
      const tarballs = await verifiedBoxliteTarballs({ from: process.env.NEXUS_BOXLITE_TARBALLS, into: downloads, env: npmEnvironment, cwd: staging });
      await installBoxliteTarballs(payload, tarballs, { env: npmEnvironment });
      const verified = await verifyBoxlite(path.join(payload, 'node_modules', '@boxlite-ai', 'boxlite'));
      await inspectBinary(verified.addon, { library: true });
      boxlite = { version: BOXLITE_PIN.version, addonSha256: BOXLITE_PIN.addonSha256, integrity: BOXLITE_PIN.integrity, signature: 'vendor ad-hoc, unchanged' };
    }
    const git = await runProcess('git', ['rev-parse', 'HEAD'], { cwd: root });
    const dirty = await runProcess('git', ['status', '--porcelain'], { cwd: root });
    if (mode === 'release' && (git.code !== 0 || git.output.trim() !== expectedRevision || dirty.code !== 0 || dirty.output.trim())) throw new Error('Source changed during release packaging.');
    const manifest = {
      version, arch, minimumMacOS: MINIMUM_MACOS, builtAt: new Date().toISOString(), ...policy, notarized: false,
      sourceRevision: git.code === 0 ? git.output.trim() : null, sourceDirty: dirty.code === 0 ? Boolean(dirty.output.trim()) : null,
      lockfileSha256: await sha256(path.join(payload, 'package-lock.json')),
      runtime: { ...metadata, inputSha256: await sha256(nodeBinary), systemLibraries: runtimeLibraries },
      dependencies: Object.fromEntries(Object.entries(lock.packages).filter(([name, info]) => name && !info.dev).map(([name, info]) => [name, { version: info.version, integrity: info.integrity }])),
      boxlite,
      limitations: ['Architecture-specific build', ...(mode === 'release' ? ['Not yet notarized'] : ['No Developer ID signature or notarization']), 'No clean-machine certification', 'External tools/models/integrations require separate installation'],
    };
    await writeFile(path.join(contents, 'Resources', 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const jitEntitlements = path.join(staging, 'node-entitlements.plist'), emptyEntitlements = path.join(staging, 'empty-entitlements.plist');
    await writeFile(jitEntitlements, JIT_ENTITLEMENTS); await writeFile(emptyEntitlements, EMPTY_ENTITLEMENTS);
    for (const binary of [bundledNode, ...nativeBinaries, app]) {
      const jit = binary === bundledNode && policy.hardenedRuntime;
      await checked('/usr/bin/codesign', signingArguments(policy, binary, jit ? jitEntitlements : emptyEntitlements));
      await verifySignedTarget(binary, policy, { jit });
    }
    await checked('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
    if (boxlite) await checked(bundledNode, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(payload, 'src', 'sandbox-boxlite.js'))}); await m.verifyBoxlite(${JSON.stringify(path.join(payload, 'node_modules', '@boxlite-ai', 'boxlite'))});`], { cwd: staging, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30000 });

    // Starts a real PTY with the bundled ABI, and checks SQLite plus application dependencies.
    const smokeCode = `const assert=require('node:assert/strict'); const {createRequire}=require('node:module'); const req=createRequire(process.argv[1]); const db=new (require('node:sqlite').DatabaseSync)(':memory:'); assert.equal(db.prepare('select 1 as value').get().value,1); db.close(); for (const name of ['yaml','@modelcontextprotocol/sdk/server/index.js','@agentclientprotocol/sdk']) req.resolve(name); const pty=req('node-pty'); let output=''; const child=pty.spawn('/bin/sh',['-c','printf NEXUS_PTY_OK'],{cwd:process.cwd(),env:{PATH:'/usr/bin:/bin'}}); const timer=setTimeout(()=>{child.kill();process.exit(1)},5000); child.onData(value=>output+=value); child.onExit(value=>{clearTimeout(timer);assert.equal(value.exitCode,0);assert.match(output,/NEXUS_PTY_OK/);console.log('bundled-runtime-ok')});`;
    await checked(bundledNode, ['-e', smokeCode, path.join(payload, 'package.json')], { cwd: staging, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 15000 });
    await symlink('/Applications', path.join(volume, 'Applications'));
    await writeFile(path.join(volume, 'READ ME.txt'), `NexusIDE ${version} (${arch})\n\nDrag NexusIDE.app to Applications. Open it and choose a project folder. Node and the dashboard runtime are included; Node/npm are not needed to launch.\n\nThis build uses ${policy.signing} signing and is NOT yet notarized. Gatekeeper may block it. Do not disable Gatekeeper globally. See docs/macos-release.md for the explicit notarization workflow.\n\nExternal models, Git, Python and integration tools are separate prerequisites. Project state stays in the chosen project's .nexus directory; app preferences are under ~/Library/Application Support/NexusIDE.\n`);
    const dmgName = `NexusIDE-${version}-${arch}.dmg`, reportName = `NexusIDE-${version}-${arch}.json`;
    const dmg = path.join(staging, dmgName);
    // Current macOS recommends diskutil for image creation. Probe the documented
    // interface so older supported build hosts retain their hdiutil path.
    const imageHelp = await runProcess('/usr/sbin/diskutil', ['image', 'create', 'from', '--help'], { timeoutMs: 10000, maxBytes: 10000 });
    const imageBackend = imageHelp.code === 0 && imageHelp.stdout.includes('--volumeName') ? 'diskutil' : 'hdiutil';
    if (imageBackend === 'diskutil') await checked('/usr/sbin/diskutil', ['image', 'create', 'from', '--format', 'UDZO', '--volumeName', 'NexusIDE', volume, dmg], { timeoutMs: 180000 });
    else await checked('/usr/bin/hdiutil', ['create', '-volname', 'NexusIDE', '-srcfolder', volume, '-format', 'UDZO', dmg], { timeoutMs: 180000 });
    await checked('/usr/bin/hdiutil', ['verify', dmg], { timeoutMs: 120000 });
    if (policy.signing === 'developer-id') {
      await checked('/usr/bin/codesign', ['--force', '--sign', policy.signingIdentity, '--timestamp', dmg]);
      await verifySignedDmg(dmg, policy);
    }
    const report = { ...manifest, imageBackend, dmgSha256: await sha256(dmg), bundledNodeSha256: await sha256(bundledNode), checks: ['system-only-dynamic-linkage', 'minimum-os-targets', 'lockfile-production-install', 'contained-dependency-symlinks', 'bundled-node-abi', 'real-pty', 'sqlite', 'code-signature', 'disk-image-integrity'] };
    await writeFile(path.join(staging, reportName), JSON.stringify(report, null, 2) + '\n');
    if (mode === 'release' && ((await checked('git', ['rev-parse', 'HEAD'], { cwd: root })).trim() !== expectedRevision || (await checked('git', ['status', '--porcelain'], { cwd: root })).trim())) throw new Error('Source changed before release publication.');
    const previousArtifacts = await publishArtifacts([{ source: app, name: 'NexusIDE.app' }, { source: dmg, name: dmgName }, { source: path.join(staging, reportName), name: reportName }], outputDirectory);
    published = true;
    return { app: path.join(outputDirectory, 'NexusIDE.app'), dmg: path.join(outputDirectory, dmgName), report: path.join(outputDirectory, reportName), previousArtifacts, ...policy, arch, runtime: metadata.version };
  } catch (error) { error.message += `\nBuild staging preserved for diagnosis: ${staging}`; throw error; }
  finally { if (published) await rm(staging, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await packageDesktop(), null, 2));
