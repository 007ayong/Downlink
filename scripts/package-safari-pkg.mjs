import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const dist = join(root, 'dist');
const output = join(dist, `downlink-v${version}-safari.pkg`);
mkdirSync(dist, { recursive: true });
const work = mkdtempSync(join(dist, '.safari-pkg-'));
try {
  // The commit stamp rewrites a bundled resource. A fresh build prevents Xcode
  // from reusing a signature that sealed the same resource with an older stamp.
  const derivedData = join(work, 'DerivedData');
  execFileSync('/usr/bin/xcodebuild', [
    '-project', 'safari/Downlink/Downlink.xcodeproj', '-scheme', 'Downlink',
    '-configuration', 'Release', '-destination', 'generic/platform=macOS',
    '-derivedDataPath', derivedData, '-allowProvisioningUpdates',
    'LM_FILTER_WARNINGS=YES', '-quiet', 'build',
  ], { cwd: root, stdio: 'inherit' });
  const app = join(derivedData, 'Build/Products/Release/Downlink.app');
  const appVersion = execFileSync('/usr/libexec/PlistBuddy', [
    '-c', 'Print CFBundleShortVersionString', join(app, 'Contents/Info.plist'),
  ], { encoding: 'utf8' }).trim();
  if (appVersion !== version) {
    throw new Error(`Downlink.app version ${appVersion} does not match ${version}.`);
  }

  const payload = join(work, 'payload');
  const components = join(work, 'components.plist');
  const installer = join(work, 'Downlink.pkg');
  mkdirSync(payload);
  // Archive the app so downloading the installer does not expose another
  // runnable Safari extension host to Launch Services.
  const stagedApp = join(payload, 'Downlink.app');
  execFileSync('/usr/bin/ditto', [app, stagedApp], { stdio: 'inherit' });
  // Verify the exact app and all nested code (including the Safari extension)
  // going into the installer. Never replace the output if verification fails.
  execFileSync('/usr/bin/codesign', [
    '--verify', '--deep', '--strict', '--verbose=2', stagedApp,
  ], { stdio: 'inherit' });
  execFileSync('/usr/bin/pkgbuild', ['--analyze', '--root', payload, components], { stdio: 'inherit' });
  const componentList = JSON.parse(execFileSync('/usr/bin/plutil', [
    '-convert', 'json', '-o', '-', components,
  ], { encoding: 'utf8' }));
  function disableRelocation(bundles) {
    for (const bundle of bundles) {
      bundle.BundleIsRelocatable = false;
      if (bundle.ChildBundles) disableRelocation(bundle.ChildBundles);
    }
  }
  disableRelocation(componentList);
  writeFileSync(components, JSON.stringify(componentList));
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', components]);
  const signingIdentity = process.env.DOWNLINK_INSTALLER_SIGN_IDENTITY;
  execFileSync('/usr/bin/pkgbuild', [
    '--root', payload, '--component-plist', components,
    '--identifier', 'cc.winapps.downlink.installer', '--version', version,
    '--install-location', '/Applications',
    ...(signingIdentity ? ['--sign', signingIdentity, '--timestamp'] : []),
    installer,
  ], { stdio: 'inherit' });
  renameSync(installer, output);
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(output);
