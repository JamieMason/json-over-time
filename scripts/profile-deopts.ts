import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const build = new URL('../', import.meta.url);
const log = new URL('v8.log', build);
execFileSync(
  process.execPath,
  [
    '--log-ic',
    '--log-deopt',
    '--no-logfile-per-isolate',
    '--logfile=v8.log',
    'scripts/profile.js',
    ...process.argv.slice(2),
  ],
  { cwd: build, stdio: 'inherit' },
);

// Deoptigate splits file:line:column at the first colon, including the one in a file: URL.
writeFileSync(log, readFileSync(log, 'utf8').replaceAll(build.href, './'));
execSync('deoptigate', { cwd: build, stdio: 'inherit' });
