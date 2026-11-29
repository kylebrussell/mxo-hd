// Copies mxo-hd's existing build output (read-only) into .local/ (gitignored), so the proxy never builds or runs
// anything inside mxo-hd and doesn't lock files another session may rebuild:
//   .local/headless  <- mxo-hd/tools/HeadlessClient/bin/Debug/net8.0  (protocol sessions + test harness, a library here)
//   .local/hds       <- mxo-hd/hds/bin/Debug/net8.0                   (the server the dev proxy runs disposably)
// Usage (from web/): node tools/vendor-headless.mjs [path/to/mxo-hd]   (defaults to the enclosing repository; build it first)
import { cpSync, existsSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(process.argv[2] ?? '..'); // run from web/: the enclosing mxo-hd repository
const pairs = [
  ['tools/HeadlessClient/bin/Debug/net8.0', '.local/headless', 'HeadlessClient.dll'],
  ['hds/bin/Debug/net8.0', '.local/hds', 'hds.dll'],
];
for (const [from, to, marker] of pairs) {
  const src = resolve(repo, from);
  if (!existsSync(resolve(src, marker))) { console.error(`missing ${resolve(src, marker)}: build mxo-hd first`); process.exit(1); }
  rmSync(to, { recursive: true, force: true });
  cpSync(src, to, { recursive: true });
  console.log(`${to}  <-  ${src}  (${marker} ${statSync(resolve(src, marker)).mtime.toISOString()})`);
}
