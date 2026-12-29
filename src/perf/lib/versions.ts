import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ATTEMPTS } from '../../attempts/registry.js';

// The numbered milestones after v20 live in Git. Pin the final parser of
// each milestone so later edits to the working tree never relabel a result.
const revisions = {
  v21: '89e62ede7f4d074e56e239106c0bd8f0c36c0cf1',
  v22: 'aac26cf0e45bb8a87dd9aee4ab9b7a09e241bcff',
  v23: '9fbb4115605ddec8586f490983d2f11612a0a3e1',
  v24: '4a79d88f554d09cf57eaddf641109243020d79d7',
  v25: '117190d023abf4f038e73bf3d73ca8a47c5f28e4',
  v26: 'b6d35496b826e5a673b827935ae390134eba7aab',
  v27: 'ecfe3874a1ed689abdfdb454fd3fd601bebd088f',
  v28: 'ce8f56f064a58d6686d702ff812719b1395e178f',
  v29: 'a809f5209cb9fc2e48167bd2b0f6a4b3d21c7787',
  v30: 'bda66f7a0c83b780c020e3474d2838c3dfd3194c',
  v31: 'e53ab03537f948e9c639dbba666a5145e5a695e3',
  v32: '58f2684c4458eca5f6dbf397a70e831454cb5a9a',
};

export type Version =
  | { ids: string[]; kind: 'events' | 'native' }
  | { ids: string[]; kind: 'selector'; module: string };

const root = fileURLToPath(new URL('../../../', import.meta.url));

function snapshot(read: (file: string) => string) {
  const select = read('select.ts');
  const utf8 = select.includes("from './utf8.js'") ? read('utf8.ts') : undefined;
  return { select, utf8 };
}

function historical(revision: string) {
  return snapshot((file) =>
    execFileSync('git', ['show', revision + ':src/' + file], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
}

export function prepareVersions(directory: string) {
  const versions: Version[] = ATTEMPTS.map(({ id }) => ({ ids: [id], kind: 'events' }));
  versions.push({ ids: ['v20'], kind: 'selector', module: import.meta.resolve('../../attempts/v20-native-slices.js') });
  const missing: string[] = [];
  const sources = new Map<string, Version>();
  const files: string[] = [];
  const current = snapshot((file) => readFileSync(join(root, 'src', file), 'utf8'));
  const live = JSON.stringify(current);
  const currentModule = import.meta.resolve('../../select.js');

  function stage(id: string, source: typeof current) {
    const dir = join(directory, id);
    mkdirSync(dir);
    for (const [name, text] of Object.entries(source)) {
      if (text === undefined) continue;
      const file = join(dir, name + '.ts');
      writeFileSync(file, text);
      files.push(file);
    }
    return pathToFileURL(join(dir, 'select.js')).href;
  }

  for (const [id, revision] of Object.entries(revisions)) {
    let source: typeof current;
    try {
      source = historical(revision);
    } catch {
      missing.push(id);
      continue;
    }
    // v22 and v24 changed delivery only. Identical callback parsers share
    // one set of timings, including the current parser when it matches.
    const key = JSON.stringify(source);
    const same = sources.get(key);
    if (same) same.ids.push(id);
    else sources.set(key, { ids: [id], kind: 'selector', module: key === live ? currentModule : stage(id, source) });
  }

  if (files.length) {
    // Use the same compiler and target as the live build. Old type-only
    // imports need no historical dependencies to emit the parser modules.
    const tsc = fileURLToPath(new URL('bin/tsc', import.meta.resolve('typescript/package.json')));
    execFileSync(
      process.execPath,
      [tsc, '--ignoreConfig', '--noCheck', '--module', 'node16', '--target', 'esnext', ...files],
      {
        cwd: directory,
        stdio: 'inherit',
      },
    );
  }
  versions.push(...sources.values());
  const match = sources.get(live);
  if (match) match.ids.push('current');
  else versions.push({ ids: ['current'], kind: 'selector', module: currentModule });
  versions.push({ ids: ['native'], kind: 'native' });
  return { versions, missing };
}
