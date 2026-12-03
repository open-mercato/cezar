export const targets = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64-gnu': 'aarch64-unknown-linux-gnu.2.28',
  'linux-arm64-musl': 'aarch64-unknown-linux-musl',
  'linux-x64-gnu': 'x86_64-unknown-linux-gnu.2.28',
  'linux-x64-musl': 'x86_64-unknown-linux-musl',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
};

export const requiredMarker = 'rooted-files-required';
export const addonName = (variant) => `rooted-files-${variant}.node`;
export const expectedAddons = Object.keys(targets).map(addonName);

export function hostVariant() {
  const libc = process.platform === 'linux'
    ? process.report.getReport().header.glibcVersionRuntime ? '-gnu' : '-musl'
    : '';
  return `${process.platform}-${process.arch}${libc}`;
}
