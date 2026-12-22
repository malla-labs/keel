import fs from 'node:fs';
import path from 'node:path';

// Reads a shell command far enough to know which files it writes and from which folder: quotes,
// heredocs, comments, subshells, `cd`, and variables the command itself sets. What it cannot know (a
// variable from outside, `$(…)`, a loop variable) is marked unknown, never guessed: a guard that
// guesses refuses work in a scratch folder as if it were in the repository.

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '}', '!', 'time']);
const RUNNERS = new Set(['sudo', 'env', 'command', 'nohup', 'exec', 'builtin', 'xargs']);
const DECLARE = new Set(['export', 'local', 'declare', 'readonly', 'typeset']);
const ASSIGN_RE = /^([A-Za-z_]\w*)(\+?)=/;

/**
 * The simple commands of a shell command, in order: { words, writes, cwd }. A word or written file is
 * { text, known }; `known` is false when part of it cannot be told. `cwd` is null when it cannot be told.
 */
export function readShell(command, cwd) {
  const src = String(command);
  const out = [];
  const lookup = (state, name) => {
    if (name === 'PWD') return state.cwd;
    if (state.vars.has(name)) return state.vars.get(name);
    return name === 'HOME' ? process.env.HOME ?? null : null;
  };
  const clone = (s) => ({ cwd: s.cwd, prev: s.prev, vars: new Map(s.vars) });

  /** Reads from `i` until the parenthesis that closes this level, or the end. Returns the index after it. */
  function read(i, state, nested) {
    let cmd = { words: [], writes: [] };
    let cur = null; // the word being read
    let redirect = null; // set after `>` or `<`: the next word is its file
    let heredocs = [];
    let cases = 0;
    const add = (text, known = true, quoted = false) => {
      cur ??= { text: '', known: true, quoted: false };
      cur.text += text;
      if (!known) cur.known = false;
      if (quoted) cur.quoted = true;
    };
    const endWord = () => {
      if (!cur) return;
      const w = cur;
      cur = null;
      if (redirect) {
        const isFd = redirect.dup && /^(?:\d+|-)$/.test(w.text);
        if (redirect.out && !isFd) cmd.writes.push(w);
        redirect = null;
        return;
      }
      if (!cmd.words.length && !w.quoted) {
        if (w.text === 'case') cases++;
        if (w.text === 'esac') cases = Math.max(0, cases - 1);
      }
      cmd.words.push(w);
    };
    const endCommand = () => {
      endWord();
      redirect = null;
      if (cmd.words.length || cmd.writes.length) finish(cmd, state, out);
      cmd = { words: [], writes: [] };
    };
    const inTest = () => cmd.words[0]?.text === '[[';
    /** `$…` at i: adds its value, or an unknown. Returns the index after it. */
    const dollar = (at, quoted) => {
      const n = src[at + 1];
      if (n === '(') {
        if (src[at + 2] === '(') { add('', false, quoted); return skipArithmetic(at + 1); }
        add('', false, quoted);
        return read(at + 2, clone(state), true);
      }
      if (n === '{') {
        const end = src.indexOf('}', at);
        const stop = end === -1 ? src.length : end + 1;
        const m = /^\$\{(\w+)\}$/.exec(src.slice(at, stop));
        const v = m ? lookup(state, m[1]) : null;
        add(v ?? src.slice(at, stop), v != null, quoted);
        return stop;
      }
      if (n === "'" && !quoted) {
        let j = at + 2;
        while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
        const text = src.slice(at + 2, j);
        add(text, !text.includes('\\'), true);
        return j + 1;
      }
      const m = /^\$([A-Za-z_]\w*|[\d?@*#$!-])/.exec(src.slice(at, at + 200));
      if (!m) { add('$', true, quoted); return at + 1; }
      const v = lookup(state, m[1]);
      add(v ?? m[0], v != null, quoted);
      return at + m[0].length;
    };
    const backtick = (at, quoted) => {
      const end = src.indexOf('`', at + 1);
      add('', false, quoted);
      return end === -1 ? src.length : end + 1;
    };

    while (i < src.length) {
      const c = src[i];
      if (c === "'") {
        const j = src.indexOf("'", i + 1);
        add(src.slice(i + 1, j === -1 ? src.length : j), true, true);
        i = j === -1 ? src.length : j + 1;
      } else if (c === '"') {
        add('', true, true);
        i++;
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\' && /[$`"\\\n]/.test(src[i + 1] ?? '')) { if (src[i + 1] !== '\n') add(src[i + 1]); i += 2; }
          else if (src[i] === '$') i = dollar(i, true);
          else if (src[i] === '`') i = backtick(i, true);
          else add(src[i++]);
        }
        i++;
      } else if (c === '\\') {
        if (src[i + 1] !== '\n' && i + 1 < src.length) add(src[i + 1], true, true);
        i += 2;
      } else if (c === '$') i = dollar(i, false);
      else if (c === '`') i = backtick(i, false);
      else if (c === '#' && !cur) { while (i < src.length && src[i] !== '\n') i++; }
      else if (c === '~' && !cur && /^~(?:[/\s;&|)]|$)/.test(src.slice(i, i + 2))) { add(process.env.HOME ?? '~', Boolean(process.env.HOME)); i++; }
      else if (c === '\n') {
        endCommand();
        i++;
        for (const h of heredocs) i = skipHeredoc(i, h);
        heredocs = [];
      } else if (/\s/.test(c)) { endWord(); i++; }
      else if (inTest() && /[<>()&|]/.test(c)) { endWord(); i++; }
      else if ((c === '<' || c === '>') && src[i + 1] === '(') { add('', false); i = read(i + 2, clone(state), true); }
      else if (c === '<' && src.startsWith('<<', i) && src[i + 2] !== '<') {
        endWord();
        const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(src.slice(i, i + 200));
        if (m) heredocs.push({ dash: Boolean(m[1]), tag: m[2] ?? m[3] ?? m[4] });
        i += m ? m[0].length : 2;
      } else if (c === '<') {
        if (cur && !cur.quoted && /^\d+$/.test(cur.text)) cur = null;
        endWord();
        i += src.startsWith('<<<', i) ? 3 : /[&>]/.test(src[i + 1] ?? '') ? 2 : 1;
        redirect = { out: false };
      } else if (c === '>' || (c === '&' && src[i + 1] === '>')) {
        if (c === '&') { endWord(); i++; }
        // `2>` holds messages, not work: only what goes to standard output is judged.
        let fd = null;
        if (cur && !cur.quoted && /^\d+$/.test(cur.text)) { fd = cur.text; cur = null; }
        endWord();
        i++;
        if (src[i] === '>' || src[i] === '|') i++;
        const dup = src[i] === '&';
        if (dup) i++;
        redirect = { out: fd === null || fd === '1', dup };
      } else if (c === '(') {
        if (src[i + 1] === '(' && !cur) { i = skipArithmetic(i); continue; }
        if (cur) { cur.known = false; endWord(); i = read(i + 1, clone(state), true); continue; } // `a=(…)`, `f() {`
        endCommand();
        i = read(i + 1, clone(state), true);
      } else if (c === ')') {
        endCommand();
        i++;
        if (nested && !cases) return i;
      } else if (c === ';' || c === '&' || c === '|') { endCommand(); i++; }
      else { add(c); i++; }
    }
    endCommand();
    return i;
  }

  function skipArithmetic(i) {
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) return i + 1;
    }
    return i;
  }

  function skipHeredoc(i, { dash, tag }) {
    while (i < src.length) {
      let end = src.indexOf('\n', i);
      if (end === -1) end = src.length;
      const line = src.slice(i, end);
      i = end + 1;
      if ((dash ? line.replace(/^\t+/, '') : line).trimEnd() === tag) break;
    }
    return Math.min(i, src.length);
  }

  read(0, { cwd: cwd ?? null, prev: null, vars: new Map() }, false);
  return out;
}

/** Applies what a finished command does to the shell (`cd`, assignments) and records it otherwise. */
function finish(cmd, state, out) {
  let words = cmd.words;
  while (words.length && !words[0].quoted && KEYWORDS.has(words[0].text)) words = words.slice(1);
  const assign = (w) => {
    const m = ASSIGN_RE.exec(w.text);
    if (m) state.vars.set(m[1], w.known && !m[2] ? w.text.slice(m[0].length) : null);
    return Boolean(m);
  };
  const lead = words.findIndex((w) => !ASSIGN_RE.test(w.text));
  if (words.length && lead === -1) { words.forEach(assign); words = []; }
  else if (lead > 0) words = words.slice(lead);

  const name = words[0]?.known ? words[0].text : null;
  if (name === 'for' || name === 'select') { if (words[1]) state.vars.set(words[1].text, null); words = []; }
  else if (name === 'read') { for (const w of words.slice(1)) if (/^\w+$/.test(w.text)) state.vars.set(w.text, null); }
  else if (DECLARE.has(name)) words.slice(1).forEach(assign);

  if (words.length || cmd.writes.length) out.push({ words, writes: cmd.writes, cwd: state.cwd, moves: name === 'cd' || name === 'pushd' || name === 'popd' });

  if (name === 'cd' || name === 'pushd') {
    const to = words.slice(1).find((w) => w.text === '-' || w.quoted || !w.text.startsWith('-'));
    const from = state.cwd;
    if (!to) state.cwd = name === 'cd' ? process.env.HOME ?? null : null;
    else if (to.text === '-') state.cwd = state.prev;
    else state.cwd = resolveWord(to, state.cwd);
    state.prev = from;
  } else if (name === 'popd') state.cwd = null;
}

/** The absolute path a word names from `cwd`, or null when that cannot be told. */
export function resolveWord(word, cwd) {
  if (!word.known || !word.text) return null;
  if (path.isAbsolute(word.text)) return path.normalize(word.text);
  return cwd ? path.resolve(cwd, word.text) : null;
}

/** The program a command runs and its arguments, past `sudo`, `env A=b`, `xargs -0` and their options. */
export function program(words) {
  let w = words;
  while (w.length && RUNNERS.has(path.basename(w[0].text))) {
    w = w.slice(1);
    while (w.length && (/^-/.test(w[0].text) || ASSIGN_RE.test(w[0].text))) w = w.slice(1);
  }
  return { name: w.length ? path.basename(w[0].text) : '', args: w.slice(1) };
}

const isOption = (w) => !w.quoted && /^-./.test(w.text);
const operands = (args) => {
  const cut = args.findIndex((w) => w.text === '--');
  return cut === -1 ? args.filter((w) => !isOption(w)) : [...args.slice(0, cut).filter((w) => !isOption(w)), ...args.slice(cut + 1)];
};

/**
 * The files `sed -i` edits: every operand after the script. Options and their arguments are skipped
 * (`-e SCRIPT`, `-f FILE`, `-i SUFFIX`, BSD's `-i ''`), so a flag is never read as a file.
 */
function sedFiles(args) {
  let inPlace = false;
  let scriptGiven = false;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i].text;
    if (w === '--') { files.push(...args.slice(i + 1)); break; }
    if (w === '-i' || w === '--in-place') {
      inPlace = true;
      // BSD sed takes the backup suffix as the next word; an empty word ('') can only be that.
      if (args[i + 1]?.text === '' && args[i + 1].known) i++;
    } else if (/^-i./.test(w) || /^--in-place=/.test(w)) inPlace = true;
    else if (w === '-e' || w === '-f' || w === '--expression' || w === '--file') { scriptGiven = true; i++; }
    else if (/^--(?:expression|file)=/.test(w) || /^-[ef]./.test(w)) scriptGiven = true;
    else if (/^-[A-Za-z]+$/.test(w)) { if (/i/.test(w)) inPlace = true; if (/[ef]$/.test(w)) { scriptGiven = true; i++; } }
    else if (!w.startsWith('--')) files.push(args[i]);
  }
  if (!inPlace) return [];
  return scriptGiven ? files : files.slice(1);
}

/** Where `cp` and `mv` write: the last operand, or each source's name inside it when it is a folder. */
function copyTargets(args, cwd) {
  let into = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--target-directory=(.*)$/.exec(args[i].text);
    if (args[i].text === '-t' || args[i].text === '--target-directory') into = args[++i] ?? null;
    else if (m) into = { ...args[i], text: m[1] };
    else rest.push(args[i]);
  }
  const files = operands(rest);
  if (!into && files.length < 2) return [];
  const dest = into ?? files.pop();
  const abs = resolveWord(dest, cwd);
  const isDir = into || dest.text.endsWith('/') || (abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory());
  if (!isDir) return [dest];
  return files.map((f) => ({ text: `${dest.text.replace(/\/$/, '')}/${path.basename(f.text)}`, known: dest.known && f.known }));
}

/**
 * Every file a command writes, as { text, path }: `path` is absolute, or null when it cannot be told.
 * Covers redirects, `tee`, `sed -i`, `cp` and `mv`; with `removes`, also what `rm`, `mv` and `truncate` take away.
 */
export function writtenFiles(command, cwd, { removes = false } = {}) {
  const out = [];
  for (const c of readShell(command, cwd)) {
    const { name, args } = program(c.words);
    const words = [...c.writes];
    if (name === 'tee') words.push(...operands(args));
    else if (name === 'sed') words.push(...sedFiles(args));
    else if (name === 'cp' || name === 'mv') words.push(...copyTargets(args, c.cwd));
    if (removes && ['rm', 'mv', 'truncate', 'unlink'].includes(name)) words.push(...operands(args));
    for (const w of words) out.push({ text: w.text, path: resolveWord(w, c.cwd) });
    // A shell inside the shell: `bash -c '…'`, `eval '…'`.
    const script = ['bash', 'sh', 'zsh'].includes(name) ? args[args.findIndex((w) => /^-\w*c$/.test(w.text)) + 1] : name === 'eval' ? args[0] : null;
    if (script && (name === 'eval' || args.some((w) => /^-\w*c$/.test(w.text)))) out.push(...writtenFiles(script.text, c.cwd, { removes }));
  }
  return out;
}

/** The folders a command works in: where each program runs, without the `cd`s that lead there. Null stands for one that cannot be told. */
export function workFolders(command, cwd) {
  return [...new Set(readShell(command, cwd).filter((c) => !c.moves).map((c) => c.cwd))];
}
