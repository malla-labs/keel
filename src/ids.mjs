import fs from 'node:fs';
import path from 'node:path';
import { gitOut } from './util.mjs';

// Decision numbers across the worktrees of one repository. Each worktree sees only its own files, so
// "the highest number plus one" gives two of them the same number. The folder every worktree shares
// (git's common directory) holds one empty file per number taken; creating it is atomic, so of two
// sessions asking at the same moment one gets the number and the other the next.
// A number taken and never used stays taken: a gap costs nothing, and the number may already be cited.
// Separate clones share no folder: there, a collision shows after the merge (post-merge, `keel check`).

const NAME_RE = /^([A-Z])-(\d+)/;

/** The folder of taken numbers for this project, or null outside git. */
function takenDir(project) {
  const common = gitOut(project.root, ['rev-parse', '--git-common-dir'])?.trim();
  if (!common) return null;
  // Two keel projects in one repository number apart.
  const inRepo = gitOut(project.root, ['rev-parse', '--show-prefix'])?.trim().replace(/\/$/, '') ?? '';
  return path.join(path.resolve(project.root, common), 'keel', 'numbers', encodeURIComponent(inRepo || '.'));
}

function list(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

const numbers = (names, letter) => names.map((n) => NAME_RE.exec(path.basename(n))).filter((m) => m?.[1] === letter).map((m) => Number(m[2]));

/** The numbers of an area used anywhere in this repository that this checkout may not show. */
function usedElsewhere(project, letter, dir) {
  const folder = path.join(path.relative(project.root, project.paths.decisions), project.cfg.areas[letter].folder);
  const prefix = gitOut(project.root, ['rev-parse', '--show-prefix'])?.trim() ?? '';
  const found = numbers(list(dir), letter);
  // Records in the other worktrees, committed or not (also those written before numbers were reserved).
  for (const m of (gitOut(project.root, ['worktree', 'list', '--porcelain']) ?? '').matchAll(/^worktree (.+)$/gm)) found.push(...numbers(list(path.join(m[1], prefix, folder)), letter));
  // Records on branches checked out nowhere, fetched ones included.
  const log = gitOut(project.root, ['log', '--branches', '--remotes', '--not', 'HEAD', '--format=', '--name-only', '--diff-filter=AR', '--', folder]);
  found.push(...numbers((log ?? '').split('\n'), letter));
  return found;
}

/** The next free number of an area, given the highest in this checkout. Takes nothing: another session may get it first. */
export function peekNumber(project, letter, highestHere) {
  const dir = takenDir(project);
  return Math.max(highestHere, ...(dir ? usedElsewhere(project, letter, dir) : [])) + 1;
}

/** Takes the next free number of an area for good. Outside git, or when the shared folder cannot be written, it is only the next one. */
export function takeNumber(project, letter, highestHere) {
  let n = peekNumber(project, letter, highestHere);
  const dir = takenDir(project);
  if (!dir) return n;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return n; }
  for (;; n++) {
    try {
      fs.writeFileSync(path.join(dir, `${letter}-${n}`), '', { flag: 'wx' });
      return n;
    } catch (e) {
      if (e.code !== 'EEXIST') return n;
    }
  }
}

/** Takes one chosen number. False when it is used or taken anywhere in this repository. */
export function takeChosen(project, letter, n) {
  const dir = takenDir(project);
  if (!dir) return true;
  if (usedElsewhere(project, letter, dir).includes(n)) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${letter}-${n}`), '', { flag: 'wx' });
  } catch (e) {
    return e.code !== 'EEXIST';
  }
  return true;
}
