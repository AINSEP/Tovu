import { execFileSync } from 'node:child_process';

export function readGit({ root, args }, _optional = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

export function resolveCommit({ root, ref }, _optional = {}) {
  return readGit({ root, args: ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`] }).trim();
}

export function readGitFile({ root, commit, file }, _optional = {}) {
  return readGit({ root, args: ['show', `${commit}:${file}`] });
}

export function snapshotChanges({ root, commit }, _optional = {}) {
  const diff = readGit({ root, args: ['diff', '--no-renames', '--name-status', '-z', commit, '--'] }).split('\0');
  const untracked = readGit({ root, args: ['ls-files', '--others', '--exclude-standard', '-z'] }).split('\0');
  const changes = new Map(untracked.filter(Boolean).map(file => [file, 'A']));
  for (let index = 0; index + 1 < diff.length; index += 2) changes.set(diff[index + 1], diff[index]);
  return changes;
}
