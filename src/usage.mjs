import { fail } from './util.mjs';

// What each command accepts, checked before anything is read or written: an option keel does not know
// must not be dropped in silence while the command goes on and writes.
const OPTIONS = {
  help: '', version: '', rules: '',
  init: 'name mode pattern owner session-owner',
  'path install': 'dir',
  'decision next': '',
  'decision new': 'area title kind by decision status quote why context consequences alternatives code supersedes date',
  'decision accept': 'by quote',
  'decision list': 'area status',
  'decision renumber': 'to refs',
  'question add': 'kind question blocks option default feature decision source section json',
  'question answer': 'answer by quote decision work feature accept',
  'question withdraw': 'reason by',
  'question list': 'kind',
  'question import': 'file',
  'question mark': '',
  'feature add': 'title status files risk',
  'feature check': 'add test link',
  // --done-work went away in 0.12; setFeature says what replaced it.
  'feature set': 'status title risk files reason decision remove-decision remove-files remove-check done-work',
  'feature verified': 'command evidence run full stale',
  'feature list': '', 'feature show': '',
  verify: 'full',
  'review add': 'feature severity verdict summary where reason',
  'review resolve': 'fixed answered',
  'review done': '',
  review: 'open feature',
  'ticket add': 'title kind feature accept check from after draft',
  'ticket promote': 'title kind feature accept check',
  'ticket set': 'title accept check remove-check after remove-after',
  'ticket start': 'take', 'ticket stop': '', 'ticket done': '',
  'ticket drop': 'reason by',
  'ticket rank': '', 'ticket show': '',
  ticket: 'feature status all json',
  'module add': 'about files uses decision',
  'module set': 'about files uses decision',
  module: '',
  'state mark': 'after',
  state: 'json', progress: 'json',
  'scope start': 'files take',
  'scope widen': 'reason',
  scope: '',
  check: 'changed strict json',
  baseline: '',
  'tests suggest': 'json',
  scan: '',
  'summary set': 'file text',
  'ci github': '',
  githooks: '',
  adopted: '',
  propose: 'reason', proposals: '', apply: '',
  reject: 'reason',
  config: '', repair: '', render: '', brief: '',
};

const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The option names a command takes, or null for a command keel does not have (its own error says so). */
export function optionsOf(cmd, sub) {
  const names = OPTIONS[`${cmd} ${sub}`] ?? OPTIONS[cmd];
  return names === undefined ? null : names.split(' ').filter(Boolean);
}

/** Refuses an option the command does not take. */
export function checkOptions(help, { pos, opts }) {
  const [cmd, sub] = pos;
  const known = optionsOf(cmd, sub);
  if (!known) return;
  const unknown = [...Object.keys(opts).map(kebab).filter((k) => !known.includes(k)).map((k) => `--${k}`), ...pos.filter((p) => /^-[A-Za-z]$/.test(p))];
  if (!unknown.length) return;
  fail(`Unknown option ${unknown.join(', ')}. Nothing was done.`, `${usage(help, cmd, sub)}\nA value that starts with -- is written --option='--value'.`);
}

/** Whether the arguments ask for help. A value that is exactly -h or --help is written --option=-h. */
export const asksHelp = (argv) => argv.some((a) => a === '--help' || a === '-h');

/** The help text's lines for one command, or for all of `cmd`; the whole text when it has none. */
export function usage(help, cmd, sub) {
  const blocks = [];
  for (const line of help.split('\n')) {
    if (line.startsWith('  keel ')) blocks.push(line);
    else if (blocks.length && /^ {4,}\S/.test(line)) blocks[blocks.length - 1] += `\n${line}`;
  }
  const names = (block, word) => new RegExp(`^  keel (?:[^\\n]*\\| ?)?${word.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`).test(block);
  const ofCommand = blocks.filter((b) => cmd && names(b, cmd));
  const ofSub = ofCommand.filter((b) => sub && new RegExp(`^  keel ${cmd} (?:[^\\n]*\\| ?)?${sub.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`).test(b));
  const found = ofSub.length ? ofSub : ofCommand;
  return found.length ? found.join('\n') : help;
}
