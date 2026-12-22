import fs from 'node:fs';
import path from 'node:path';
import { fail, gitOut, matchesAny, readJSON, walk, writeJSON } from './util.mjs';
import { loadDecisions, parseId, parseRecord, takeId } from './decisions.mjs';

const STORES = ['features', 'tickets', 'questions', 'architecture', 'scope'];
const same = (x) => x.uid ?? x.id;

/** Every link to a decision in one store: { key, name, has(id), move(from, to) }. `key` survives a merge that renumbers items. */
function linksIn(store, data) {
  const inList = (key, name, holder, field) => ({
    key,
    name,
    has: (id) => (holder[field] ?? []).includes(id),
    move: (from, to) => { holder[field] = [...new Set(holder[field].map((d) => (d === from ? to : d)))]; },
  });
  const single = (key, name, holder, field) => ({ key, name, has: (id) => holder[field] === id, move: (_, to) => { holder[field] = to; } });
  const items = [...(data.open ?? []), ...(data.closed ?? [])];
  if (store === 'features') return Object.entries(data).map(([id, f]) => inList(id, `feature ${id}`, f, 'decisions'));
  if (store === 'architecture') return Object.entries(data.modules ?? {}).map(([id, m]) => inList(id, `module ${id}`, m, 'decisions'));
  // A ticket's "from R-3" or "from Q-3" is a finding or a question, also where an area has that letter.
  if (store === 'tickets') return items.filter((t) => !/^[QRT]-/.test(t.from ?? '')).map((t) => single(same(t), `T-${t.id}`, t, 'from'));
  if (store === 'questions') return items.map((q) => single(same(q), `Q-${q.id}`, q, 'decision'));
  return data.deps ? [inList('deps', 'the open scope', data, 'deps')] : [];
}

/**
 * The two sides of the merge that brought both records together: { mine, theirs }, the commits holding the
 * renumbered record and the one that keeps the number. Null when no merge tells them apart.
 */
function mergeSides(project, file, keeper) {
  const has = (rev, f) => gitOut(project.root, ['cat-file', '-e', `${rev}:./${f}`]) !== null;
  const pairs = (gitOut(project.root, ['log', '--merges', '-30', '--format=%P', 'HEAD']) ?? '').split('\n').filter(Boolean).map((l) => l.split(' '));
  if (gitOut(project.root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) pairs.unshift(['HEAD', 'MERGE_HEAD']);
  for (const [a, b] of pairs) {
    for (const [mine, theirs] of [[a, b], [b, a]]) {
      if (has(mine, file) && !has(mine, keeper) && has(theirs, keeper) && !has(theirs, file)) return { mine, theirs };
    }
  }
  return null;
}

/**
 * Moves the links of keel's own stores from the old id to the new one. When another record keeps the old id,
 * only links that came with the renumbered record move; one that git cannot place is left and named.
 */
function moveLinks(project, from, to, file, keeper) {
  const moved = [];
  const unclear = [];
  const sides = keeper && mergeSides(project, file, keeper);
  for (const store of STORES) {
    const abs = path.join(project.paths.keel, `${store}.json`);
    const data = readJSON(abs, {});
    const hits = linksIn(store, data).filter((l) => l.has(from));
    if (!hits.length) continue;
    const at = (rev) => {
      let old = {};
      try { old = JSON.parse(gitOut(project.root, ['show', `${rev}:./.keel/${store}.json`]) ?? '{}'); } catch {}
      return new Set(linksIn(store, old).filter((l) => l.has(from)).map((l) => l.key));
    };
    const mine = sides ? at(sides.mine) : new Set();
    const theirs = sides ? at(sides.theirs) : new Set();
    const before = moved.length;
    for (const l of hits) {
      if (!keeper || (mine.has(l.key) && !theirs.has(l.key))) { l.move(from, to); moved.push(l.name); }
      else if (mine.has(l.key) === theirs.has(l.key)) unclear.push(l.name);
    }
    if (moved.length > before) writeJSON(abs, data);
  }
  return { moved, unclear };
}

/**
 * Gives a record another number in its area, the next free one or `to`: after a merge, two branches may
 * both have written P-012. Renames the file, rewrites its title, moves its links in keel's stores, and
 * replaces the old id in the files `refs` names (the files that came with that record, which cite it).
 * Other references stay: they cite the record that kept the number.
 */
export function renumberRecord(project, recordFile, refs, to) {
  const abs = path.resolve(project.root, recordFile ?? '');
  if (!recordFile || !fs.existsSync(abs)) fail(`${recordFile} does not exist.`);
  const rec = parseRecord(abs, fs.readFileSync(abs, 'utf8'));
  if (!rec.id) fail(`${recordFile} is not a decision record.`);
  const { letter } = parseId(rec.id);
  const rel = (f) => path.relative(project.root, f).split(path.sep).join('/');
  const others = loadDecisions(project).filter((r) => path.resolve(r.file) !== abs);
  const keeper = others.find((r) => r.id === rec.id);
  const id = takeId(project, letter, to);
  const target = path.join(path.dirname(abs), path.basename(abs).replace(rec.id, id));
  const text = fs.readFileSync(abs, 'utf8').replace(new RegExp(`^# ${rec.id}:`), `# ${id}:`);
  fs.writeFileSync(target, text);
  fs.rmSync(abs);
  const re = new RegExp(`\\b${rec.id}\\b`, 'g');
  const changed = [];
  const rewrite = (file, pattern, by) => {
    const before = fs.readFileSync(file, 'utf8');
    const after = before.replace(pattern, by);
    if (after !== before) { fs.writeFileSync(file, after); changed.push(rel(file)); }
  };
  if (refs?.length) {
    // Record files are left alone: the one that kept the number must keep its title.
    const records = rel(project.paths.decisions) + '/';
    for (const f of walk(project.root, project.cfg.ignore).filter((x) => matchesAny(x, refs) && !x.startsWith(records))) rewrite(path.join(project.root, f), re, id);
  }
  const { moved, unclear } = moveLinks(project, rec.id, id, rel(abs), keeper && rel(keeper.file));
  // The record this one replaced names it in its status line.
  for (const r of others.filter((x) => x.supersededBy === rec.id && new RegExp(`\\b${x.id}\\b`).test(text))) {
    if (keeper && new RegExp(`\\b${r.id}\\b`).test(fs.readFileSync(keeper.file, 'utf8'))) unclear.push(`${r.id} (superseded by)`);
    else rewrite(r.file, new RegExp(`^(Status: superseded by )${rec.id}\\b`, 'm'), `$1${id}`);
  }
  return {
    from: rec.id, to: id, file: rel(target), references: changed, links: moved,
    ...(unclear.length ? { unclear, notice: `${unclear.join(', ')} still name${unclear.length > 1 ? '' : 's'} ${rec.id}, and git does not show which of the two records was meant. Read both; for a feature that meant this one: \`keel feature set <id> --decision ${id} --remove-decision ${rec.id}\`.` } : {}),
  };
}
