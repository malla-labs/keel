import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

// What the guard cannot see: a file written by a script (python, node -e, a heredoc into an
// interpreter) instead of Edit, Write or a shell redirect. The stop gate compares what changed with
// what keel's CLI wrote and with the scope, so such a write is caught before the turn ends.

/** Files under .keel/ that only the CLI writes. */
export const PROTECTED = ['questions.json', 'scope.json', 'features.json', 'baseline.json', 'history.jsonl', 'reviews.json', 'architecture.json', 'proposals.json', 'tickets.json'];

const hash = (buf) => createHash('sha1').update(buf).digest('hex');
// One key per file however it was reached (/var and /private/var on macOS are the same folder).
const key = (file) => { try { return fs.realpathSync(file); } catch { return path.resolve(file); } };

function gitDirOf(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const g = path.join(d, '.git');
    if (fs.existsSync(g)) {
      if (fs.statSync(g).isDirectory()) return g;
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
      return m ? path.resolve(d, m[1].trim()) : null;
    }
    if (path.dirname(d) === d) return null;
  }
}

function registryFile(file) {
  const g = gitDirOf(path.dirname(file));
  return g ? path.join(g, 'keel-written.json') : null;
}

/** Records the content keel's CLI just wrote to a protected file. Outside git it does nothing. */
export function noteWrite(file) {
  if (path.basename(path.dirname(file)) !== '.keel' || !PROTECTED.includes(path.basename(file))) return;
  try {
    const reg = registryFile(file);
    if (!reg) return;
    const data = fs.existsSync(reg) ? JSON.parse(fs.readFileSync(reg, 'utf8')) : {};
    data[key(file)] = hash(fs.readFileSync(file));
    fs.writeFileSync(reg, JSON.stringify(data, null, 2) + '\n');
  } catch {}
}

function committed(root, file) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = path.relative(key(top), key(file)).split(path.sep).join("/");
    return hash(execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

/**
 * Protected files whose content is neither what keel's CLI last wrote nor what is committed:
 * something else wrote them. A checkout, pull or merge leaves the committed content, so it is not reported.
 */
export function tamperedFiles(project) {
  const out = [];
  const reg = registryFile(path.join(project.paths.keel, 'x'));
  if (!reg || !fs.existsSync(reg)) return out;
  let data = {};
  try { data = JSON.parse(fs.readFileSync(reg, 'utf8')); } catch { return out; }
  for (const name of PROTECTED) {
    const file = path.join(project.paths.keel, name);
    const known = data[key(file)];
    if (!known || !fs.existsSync(file)) continue;
    const now = hash(fs.readFileSync(file));
    if (now !== known && now !== committed(project.root, file)) out.push(path.relative(project.root, file).split(path.sep).join('/'));
  }
  return out;
}

/** The content of each changed file when a scope starts, so changes made before it are not blamed on it. */
export function snapshot(root, files) {
  const out = {};
  for (const f of files ?? []) {
    try { out[f] = hash(fs.readFileSync(path.join(root, f))); } catch { out[f] = null; }
  }
  return out;
}

/** Changed files outside the scope that changed after it started (not counting keel's own files). */
export function outOfScope(project, scope, changed, inScope) {
  if (!scope?.files || !changed) return [];
  const before = scope.before ?? {};
  return changed.filter((f) => {
    if (f.startsWith('.keel/') || inScope(f)) return false;
    let now = null;
    try { now = hash(fs.readFileSync(path.join(project.root, f))); } catch {}
    return !(f in before) || before[f] !== now;
  });
}
