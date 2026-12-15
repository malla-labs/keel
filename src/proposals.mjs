import fs from 'node:fs';
import path from 'node:path';
import { fail, readJSON, today, writeJSON } from './util.mjs';
import { gitIdentity, holderName, parseOwner } from './team.mjs';
import { loadProject } from './config.mjs';

// Changes only the owner makes, proposed by anyone (Claude included) and applied by the owner with one
// command from their own terminal: a setting in .keel/project.json, a wider scope, an answer the owner
// gave in chat. The proposal holds a keel command; `keel apply` runs it as the owner and records it.
// Claude's guard refuses `keel apply`, `keel reject` and `keel config set`, so the approval is the owner's.

const EMPTY = { lastId: 0, open: [], closed: [] };
const PROPOSABLE = ['config', 'scope', 'question', 'decision', 'feature', 'module', 'review', 'summary', 'ticket'];

function file(project) {
  return path.join(project.paths.keel, 'proposals.json');
}

export function loadProposals(project) {
  return readJSON(file(project), EMPTY);
}

function parseId(arg) {
  const n = Number(String(arg ?? '').replace(/^p-?/i, ''));
  if (!Number.isInteger(n) || n < 1) fail(`"${arg}" is not a proposal number (p1, p2, …).`);
  return n;
}

export function propose(project, command, reason) {
  if (!command.length) fail('Give the keel command after `--`: `keel propose --reason WHY -- scope widen <glob> --reason WHY`.');
  if (!PROPOSABLE.includes(command[0])) fail(`"keel ${command[0]}" cannot be proposed.`, `Proposable: ${PROPOSABLE.join(', ')}.`);
  if (command[0] === 'config' && command[1] !== 'set') fail('Propose a setting as `config set <key> <value>`.');
  if (!String(reason ?? '').trim()) fail('--reason is required: why the owner should apply it.');
  const store = loadProposals(project);
  const id = store.lastId + 1;
  store.lastId = id;
  store.open.push({ id, command, reason: String(reason).trim(), by: holderName(project) ?? 'unknown', at: today() });
  writeJSON(file(project), store);
  return { id: `p${id}`, preview: preview(project, command), apply: `keel apply p${id}` };
}

/** What the command would change, in words the owner can approve. */
export function preview(project, command) {
  if (command[0] === 'config' && command[1] === 'set') {
    const before = getPath(project.cfg, command[2]);
    return `.keel/project.json ${command[2]}: ${JSON.stringify(before)} → ${JSON.stringify(parseValue(command[3]))}`;
  }
  return `keel ${command.map((a) => (/[\s'"*{}]/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a)).join(' ')}`;
}

export function formatProposals(project) {
  const store = loadProposals(project);
  if (!store.open.length) return 'No open proposals.';
  return store.open.map((p) => `p${p.id} · ${p.at} · by ${p.by}\n  ${preview(project, p.command)}\n  why: ${p.reason}\n  apply: keel apply p${p.id}   reject: keel reject p${p.id} --reason WHY`).join('\n\n');
}

/** Only an owner applies: on a team (owners with emails) the git identity must be an owner's. */
export function requireOwnerIdentity(project, act) {
  const owners = project.cfg.owners.map(parseOwner);
  if (!owners.some((o) => o.email)) return owners[0].name;
  const me = gitIdentity(project.root);
  const hit = me && owners.find((o) => o.email === me.email);
  if (!hit) fail(`Only an owner ${act}; this git identity is ${me ? me.email : 'unknown'}.`);
  return hit.name;
}

export async function applyProposal(project, idArg, run) {
  const id = parseId(idArg);
  const by = requireOwnerIdentity(project, 'applies a proposal');
  const store = loadProposals(project);
  const p = store.open.find((x) => x.id === id);
  if (!p) fail(`p${id} is not open.`, 'List them with `keel proposals`.');
  const code = await run(p.command);
  if (code !== 0) fail(`p${id} was not applied: \`${preview(project, p.command)}\` failed (above). It stays open.`);
  const after = loadProposals(project);
  after.open = after.open.filter((x) => x.id !== id);
  after.closed.push({ id, command: p.command, applied: today(), by });
  writeJSON(file(project), after);
  return { id: `p${id}`, applied: true, by };
}

export function rejectProposal(project, idArg, reason) {
  const id = parseId(idArg);
  const by = requireOwnerIdentity(project, 'rejects a proposal');
  if (!String(reason ?? '').trim()) fail('--reason is required: it tells the proposer what to do instead.');
  const store = loadProposals(project);
  const p = store.open.find((x) => x.id === id);
  if (!p) fail(`p${id} is not open.`);
  store.open = store.open.filter((x) => x.id !== id);
  store.closed.push({ id, command: p.command, rejected: today(), by, reason: String(reason).trim() });
  writeJSON(file(project), store);
  return { id: `p${id}`, rejected: true };
}

// ---------- Settings ----------

function getPath(obj, key) {
  return String(key ?? '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function parseValue(v) {
  if (v === undefined || v === true) fail('Give a value: `keel config set <key> <value>` (JSON, or plain text).');
  try { return JSON.parse(v); } catch { return v; }
}

/** Sets one key of .keel/project.json (a dot path); refused if the result is not a valid configuration. */
export function setConfig(project, key, value) {
  if (!key || !/^[A-Za-z][\w]*(?:\.[\w]+)*$/.test(key)) fail('Give a key: `keel config set verify.quick "pnpm test"`.');
  const cfgFile = path.join(project.paths.keel, 'project.json');
  const before = fs.readFileSync(cfgFile, 'utf8');
  const raw = JSON.parse(before);
  const parts = key.split('.');
  let o = raw;
  for (const k of parts.slice(0, -1)) o = o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {};
  const old = o[parts.at(-1)];
  o[parts.at(-1)] = parseValue(value);
  fs.writeFileSync(cfgFile, JSON.stringify(raw, null, 2) + '\n');
  try { loadProject(project.root); } catch (e) { fs.writeFileSync(cfgFile, before); throw e; }
  return { key, from: old ?? null, to: o[parts.at(-1)] };
}

export function showConfig(project, key) {
  return key ? getPath(project.cfg, key) ?? null : project.cfg;
}
