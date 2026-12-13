// Apple Silicon Macs refuse to run apps without at least an ad-hoc code signature.
// Without a paid Apple Developer certificate we ad-hoc sign the app here,
// before electron-builder makes the .dmg / .zip.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.platform !== 'darwin') {
    console.log('  • skipping ad-hoc signing (only possible on macOS)');
    return;
  }
  if (process.env.CSC_LINK || process.env.CSC_NAME) return; // a real certificate will be used instead
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log(`  • ad-hoc signing ${app}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
