import { holderName, isHolder } from './team.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fail, gitChanged, matchesAny, readJSON, today, writeJSON } from './util.mjs';
import { PROTECTED, snapshot } from './tamper.mjs';
import { getFeature, list, loadFeatures, saveFeatures } from './features.mjs';
import { indexDecisions, loadDecisions } from './decisions.mjs';
import { outsideQuestionsBlock } from './questions.mjs';
import { findRoot } from './config.mjs';
import { workFolders, writtenFiles } from './shell.mjs';

export function loadScope(project) {
  return readJSON(project.paths.scope, null);
}

/** Locks edits to one feature's files. The feature's own globs plus any extra --files. */
export function startScope(project, featureId, extra, { take = false } = {}) {
  const features = loadFeatures(project);
  const f = getFeature(features, featureId);
  const files = [...new Set([...(f.files ?? []), ...list(extra)])];
  if (!files.length) fail(`Feature ${featureId} names no files.`, 'Pass --files with the globs this work may touch, or set them on the feature.');
  // The holder is committed with the feature, so teammates see who works on it before they start.
  if (f.holder && !isHolder(project, f.holder) && !take) {
    fail(`${featureId} is held by ${f.holder.by} since ${f.holder.since}.`, 'Agree with them first; then `keel scope start ' + featureId + ' --take` records that you took it over.');
  }
  f.holder = { by: holderName(project) ?? 'someone without a git identity', since: today() };
  saveFeatures(project, features);
  // What was already changed when the scope started is not the scope's doing (the stop gate compares).
  const scope = { feature: featureId, files, widened: [], deps: [], started: today(), before: snapshot(project.root, gitChanged(project.root)) };
  writeJSON(project.paths.scope, scope);
  return scope;
}

/** A feature that owns new globs while its scope is open: the scope takes them too. Returns the globs added. */
export function followFeatureFiles(project, featureId, globs) {
  const scope = loadScope(project);
  if (scope?.feature !== featureId || !scope.files) return [];
  const added = globs.filter((g) => !scope.files.includes(g));
  if (!added.length) return [];
  scope.files = [...scope.files, ...added];
  writeJSON(project.paths.scope, scope);
  return added;
}

/** Whether every file `glob` can match is in scope already. When unsure the answer is no. */
function covered(glob, globs) {
  if (globs.includes(glob)) return true;
  if (!/[*?{]/.test(glob)) return matchesAny(glob, globs);
  return globs.some((g) => g.endsWith('/**') && !/[*?{]/.test(g.slice(0, -3)) && glob.startsWith(g.slice(0, -2)));
}

/**
 * Adds globs to the scope with one reason, as one widening. Returns { feature, files, added, already }:
 * a glob the scope covers already is not added, and a call that adds nothing records nothing.
 */
export function widenScope(project, globs, reason) {
  const scope = loadScope(project);
  if (!scope) fail('No scope is active.', 'Start one with `keel scope start <feature>`.');
  const asked = [...new Set([].concat(globs ?? []).flatMap((g) => list(g)))];
  if (!asked.length) fail('Name the globs to add: `keel scope widen \'<glob>\' \'<glob>\' --reason \'<why>\'`.');
  if (!String(reason ?? '').trim()) fail('--reason is required: why the work must touch this path.');
  const now = [...project.cfg.alwaysInScope, ...(scope.files ?? [])];
  const already = asked.filter((g) => covered(g, now));
  const added = asked.filter((g) => !already.includes(g));
  if (added.length) {
    scope.files = [...(scope.files ?? []), ...added];
    scope.widened.push({ glob: added.join(','), reason: String(reason).trim(), at: today() });
    writeJSON(project.paths.scope, scope);
  }
  return { feature: scope.feature, files: scope.files, added, ...(already.length ? { already } : {}) };
}

/** Paths a text names that exist in the project and are outside the open scope: the work may not fit it. */
export function pathsOutside(project, text) {
  const inScope = [...project.cfg.alwaysInScope, ...(loadScope(project)?.files ?? [])];
  const named = String(text).match(/[\w@.[\]-]+(?:\/[\w@.[\]-]+)+/g) ?? [];
  return [...new Set(named.map((p) => p.replace(/\.+$/, '')))]
    .filter((p) => !p.startsWith('.') && !matchesAny(p, inScope) && !matchesAny(`${p}/x`, inScope) && fs.existsSync(path.join(project.root, p)));
}

/** Allows dependency changes, tied to an existing decision. Works with or without a feature scope. */
export function allowDeps(project, decisionId) {
  if (!indexDecisions(loadDecisions(project)).has(decisionId)) fail(`Decision ${decisionId} does not exist.`, 'A new dependency needs a decision record first (`keel decision new`).');
  const scope = loadScope(project) ?? { feature: null, files: null, widened: [], deps: [], started: today() };
  if (!scope.deps.includes(decisionId)) scope.deps.push(decisionId);
  writeJSON(project.paths.scope, scope);
  return scope;
}

export function clearScope(project) {
  const scope = loadScope(project);
  if (scope?.feature) {
    const features = loadFeatures(project);
    if (isHolder(project, features[scope.feature]?.holder)) {
      delete features[scope.feature].holder;
      saveFeatures(project, features);
    }
  }
  if (fs.existsSync(project.paths.scope)) fs.rmSync(project.paths.scope);
  return { cleared: true };
}

const INSTALL_RE = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:add|install|i)\s+[^-\s]|npx\s+[\w@/.-]+\s+add\b|pip3?\s+install\s+[^-\s]|poetry\s+add|uv\s+add|cargo\s+add|go\s+get|gem\s+install|bundle\s+add|composer\s+require|swift\s+package\s+add-dependency|pod\s+install)/;

/** `keel apply`, `keel reject`, `keel config set` and `keel ticket rank` are the owner's own acts, run from their terminal. */
const OWNER_ACT_RE = /(?:^|[\s;&|(])(?:\S*\/)?keel["']?\s+(?:apply|reject|config\s+set|ticket\s+rank)\b/;

const INTERPRETER_RE = /\b(?:python3?|node|perl|ruby|deno|bun|php)\b/;
const KEEL_FILE_RE = new RegExp(`\\.keel/(?:${PROTECTED.map((f) => f.replace('.', '\\.')).join('|')})|\\.keel/project\\.json`);
const OWNED_RE = new RegExp(`(?:^|/)\\.keel/(?:${[...PROTECTED, 'project.json'].map((f) => f.replace('.', '\\.')).join('|')})$`);
const WRITE_CALL_RE = /\b(?:write|writeFile\w*|appendFile\w*|dump|replace|rename|unlink|remove|truncate)\s*\(|open\([^)]*,\s*['"][wax+]|\.write_text\(/;

/**
 * A script run inline (python -c, node -e, a heredoc) that names one of keel's files and writes.
 * A command that works only in folders of no keel project, and does not name this one, means other files.
 */
function interpreterWritesKeel(project, command, cwd) {
  if (!INTERPRETER_RE.test(command) || !KEEL_FILE_RE.test(command) || !WRITE_CALL_RE.test(command)) return false;
  return command.includes(project.root) || workFolders(command, cwd).some((d) => !d || findRoot(d));
}

/** Whether a written path is a file only the CLI writes, in this project or another. One that cannot be told is judged by its name. */
function isKeelFile({ text, path: abs }) {
  if (!OWNED_RE.test(abs ? abs.split(path.sep).join('/') : text)) return false;
  return !abs || findRoot(path.dirname(path.dirname(abs))) !== null;
}

/**
 * Decides one tool call. Returns { allow: true } or { allow: false, reason }.
 * File tools pass `rel` (path relative to the project root) and, when known, `content` (the file after the edit).
 * Bash passes `command` and `cwd`; every file the command writes is judged like a file edit.
 */
export function judge(project, { rel, command, cwd, content }) {
  const { cfg } = project;
  const scope = loadScope(project);
  if (command != null) {
    if (OWNER_ACT_RE.test(shellCode(command)) || /\/keel["']\s+(?:apply|reject|config\s+set|ticket\s+rank)\b/.test(command)) {
      return { allow: false, reason: 'Applying a proposal, changing a setting and ranking tickets are the owner\'s acts: the owner runs `keel apply <p-n>` (or `keel config set`, `keel ticket rank`) in their own terminal. Propose it instead (`keel propose --reason <why> -- <keel command>`) and tell the user what to run.' };
    }
    const at = cwd ?? project.root;
    if (writtenFiles(command, at, { removes: true }).some(isKeelFile) || interpreterWritesKeel(project, command, at)) {
      return { allow: false, reason: 'Files under .keel/ are written by the keel CLI only. Use `keel question …`, `keel feature …` or `keel scope …`.' };
    }
    if (cfg.mode === 'light') return { allow: true };
    if (/\bgit\b[^|;&]*\b(?:commit|push|merge|rebase|am)\b[^|;&]*(?:--no-verify|\s-n\b|\s-[a-zA-Z]*n[a-zA-Z]*\s)/.test(command) && /\b(?:commit|push)\b/.test(command)) {
      return { allow: false, reason: 'Skipping git hooks (--no-verify) is not allowed for Claude. Fix what keel reports, or tell the user why it cannot pass; only the user may skip a hook.' };
    }
    if (INSTALL_RE.test(command) && !scope?.deps?.length) {
      return { allow: false, reason: 'Adding a dependency needs a decision. Write the record (`keel decision new`, kind engineering), then run `keel scope deps <ID>`.' };
    }
    for (const { path: target } of writtenFiles(command, at)) {
      // A path the command does not settle is not called a violation: the stop gate reads what really changed.
      if (!target) continue;
      const r = path.relative(project.root, target).split(path.sep).join('/');
      if (r.startsWith('..') || path.isAbsolute(r)) continue;
      const v = judgeFile(project, scope, r, undefined);
      if (!v.allow) return { allow: false, reason: `${v.reason} (This Bash command writes ${r}; use Edit or Write for files, so keel can see the change.)` };
    }
    return { allow: true };
  }
  if (rel == null || rel.startsWith('..')) return { allow: true };
  return judgeFile(project, scope, rel, content);
}

function judgeFile(project, scope, rel, content) {
  const { cfg, paths } = project;
  const generated = path.relative(project.root, paths.openQuestions).split(path.sep).join('/');
  if (rel === generated) {
    // With keel's markers, the text outside them is the team's: an edit there is allowed. The block
    // itself is keel's; \`keel check\` reports it out of date if anything else changes it.
    const now = fs.existsSync(paths.openQuestions) ? outsideQuestionsBlock(fs.readFileSync(paths.openQuestions, 'utf8')) : null;
    const after = content === undefined ? now : outsideQuestionsBlock(content);
    if (!now || !after || after.block !== now.block) {
      return { allow: false, reason: now ? `The block between <!-- keel:questions --> and <!-- /keel:questions --> in ${generated} is keel's. Edit the text outside it, or use \`keel question add\` / \`keel question answer\`.` : `${generated} is generated. Use \`keel question add\` or \`keel question answer\`, or run \`keel question mark\` to keep your own text around keel's block.` };
    }
  }
  if (rel === '.keel/project.json') {
    return { allow: false, reason: '.keel/project.json holds the rules that check your work; a change cannot edit its own checks. Ask the user to change it.' };
  }
  if (['.keel/questions.json', '.keel/scope.json', '.keel/features.json', '.keel/baseline.json', '.keel/history.jsonl', '.keel/reviews.json', '.keel/architecture.json', '.keel/proposals.json', '.keel/tickets.json'].includes(rel)) {
    return { allow: false, reason: `${rel} is written by the keel CLI only. Use \`keel question …\`, \`keel feature …\`, \`keel ticket …\` or \`keel scope …\`.` };
  }
  if (cfg.mode === 'light') return { allow: true };
  if (cfg.manifests.includes(path.basename(rel)) && !scope?.deps?.length && changesDependencies(project, rel, content)) {
    return { allow: false, reason: `${rel} declares dependencies. Changing them needs a decision: write the record (\`keel decision new\`, kind engineering), then run \`keel scope deps <ID>\`.` };
  }
  if (matchesAny(rel, cfg.alwaysInScope)) return { allow: true };
  if (!scope?.feature && matchesAny(rel, cfg.code) && !matchesAny(rel, cfg.ignore)) {
    return { allow: false, reason: `No feature is in progress, so code cannot change yet. Code belongs to a feature: run /keel:feature <id> (it registers the feature, its checks and its scope), or for an existing feature \`keel scope start <id>\`.` };
  }
  if (scope?.files && !matchesAny(rel, [...cfg.alwaysInScope, ...scope.files])) {
    return { allow: false, reason: `${rel} is outside the scope of ${scope.feature} (${scope.files.join(', ')}). If the work truly needs it, run \`keel scope widen '<glob>' ['<glob>' …] --reason '<why>'\` once with every path it needs; otherwise stay in scope.` };
  }
  return { allow: true };
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'overrides', 'resolutions'];

/** True unless the change is known to leave a package.json's dependency fields alone. */
function changesDependencies(project, rel, content) {
  if (path.basename(rel) !== 'package.json' || content === undefined) return true;
  let before = {};
  try { before = JSON.parse(fs.readFileSync(path.join(project.root, rel), 'utf8')); } catch {}
  let after;
  try { after = JSON.parse(content); } catch { return true; }
  return DEP_FIELDS.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

/**
 * The command with heredoc bodies removed and quoted strings replaced by a placeholder, so text
 * inside a commit message or an echo (`<a@b.com>`, `a > b`) is never read as a redirect.
 */
export function shellCode(command) {
  let s = String(command);
  // Heredoc bodies: from the line after `<<[-]['"]?TAG['"]?` to the line holding only TAG.
  s = s.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, '<<HEREDOC$3');
  s = s.replace(/'[^']*'/g, "'Q'");
  s = s.replace(/"(?:[^"\\]|\\.)*"/g, '"Q"');
  return s;
}
