# keel reference

Everything keel does, by part. For how to use it day to day, read [GUIDE.md](GUIDE.md).

- [Skills](#skills)
- [Agents](#agents)
- [Hooks](#hooks)
- [CLI](#cli)
- [project.json](#projectjson)
- [Files and formats](#files-and-formats)
- [What `keel check` checks](#what-keel-check-checks)
- [What the guard blocks](#what-the-guard-blocks)
- [Exit codes](#exit-codes)

---

## Skills

| Skill | Use it when | What it does |
|---|---|---|
| `/keel:init [light\|full]` | Setting keel up in a repository | Reads the repo, asks mode, areas and owner, runs `keel init`, then `/keel:adopt` (existing code) or registers your brief (new project), offers the git hooks |
| `/keel:adopt [folder]` | Teaching keel an existing project | `keel scan`, reads docs, subagents per area on large repos, one confirmation, then summary, features, checks linked to existing tests, rules as proposed records, questions; `keel adopted`; baseline. Changes no code |
| `/keel:decide <rule>` | Someone states a rule, number, limit, policy or choice | Searches records and questions, says what changes, writes or supersedes the record with the quote, opens questions for gaps, runs `keel check` |
| `/keel:ask <what is blocked>` | A product answer is needed | Answers engineering questions itself; stores product questions in the pattern; builds the reversible default |
| `/keel:answer <Q> <answer>` | The owner answers | Writes the decision if the answer is a rule, files the answer, turns what remains to build into a ticket |
| `/keel:state [feature]` | "Where are we?", "how far along?", "what's next?" | `keel state` output (work and proof per feature, next up, blocked), what blocks the tickets, what waits for the owner |
| `/keel:feature <T-n \| id> [what]` | Building, changing or fixing something | The ticket and its acceptance lines (they become checks), decisions, `ticket start` (the scope), one test per check, verify, review, `ticket done` |
| `/keel:ticket [add\|promote\|list\|drop]` | Something to do that is not the work in hand; the backlog | Captures drafts, promotes them with acceptance lines, lists what is next and blocked, drops with a reason; the rank goes to the owner as a proposal |
| `/keel:verify [quick\|full]` | Before saying "done", a commit or a PR | `keel check --changed`, `keel verify` (tests, lint, types), the app; a fix loop of at most three rounds; records `feature verified --run` with evidence keel produced |
| `/keel:review [quick\|deep] [base]` | Before a commit or PR | Fresh-context reviewers, a separate verifier, only confirmed findings |

Every skill that changes state ends with `keel check` and quotes its last line.

---

## Agents

| Agent | Tools | Model | Role |
|---|---|---|---|
| `keel:reviewer` | Read, Grep, Glob, Bash (read-only git and keel) | Sonnet | Reviews a diff through one lens: correctness, rules, quality, security or regressions. `/keel:review` picks the lenses by the feature's `risk`. Returns `path:line \| severity \| defect \| scenario \| fix`, at most 15 lines |
| `keel:verifier` | Read, Grep, Glob, Bash (read-only git and keel) | Sonnet | Tries to prove each finding wrong. Returns `CONFIRMED` or `REJECTED` per finding, with a reason at `path:line` |

---

## Hooks

Defined in `hooks/hooks.json`. Each runs `node "${CLAUDE_PLUGIN_ROOT}/bin/keel" hook <name>` and does nothing outside a keel project or on unreadable input.

| Event | Matcher | Command | Effect |
|---|---|---|---|
| SessionStart | `startup\|resume\|clear\|compact` | `hook brief` | Prints the brief as context |
| UserPromptSubmit | all | `hook prompt` | Prints a one-line decision reminder as context |
| PreToolUse | `Edit\|Write\|NotebookEdit\|Bash\|mcp__.*create_pull_request` | `hook guard` | Exit 2 with a reason blocks the call ([what it blocks](#what-the-guard-blocks)); a missing review that does not block is passed to Claude as context |
| Stop | all | `hook stop` | Exit 2 keeps Claude working while `keel check --changed` fails ([gate](#gate)) |

---

## CLI

Run `keel help` for the summary. All commands work from any folder inside the project; they find the nearest `.keel/project.json` above. The search stops at the top of a git work tree: a worktree (for example under `.claude/worktrees/`) uses the `.keel/` checked out in it, never the main checkout's, so commit `.keel/` and keel's docs. A worktree with none says so in its session brief, and keel does not act there.

Options take a value as the next argument or with `=` (`--area=S`). A repeated option becomes a list (only `--option` accepts that). Results print as JSON on stdout; errors print `keel: <message>` and a hint on stderr with exit code 1.

`--help` or `-h` anywhere prints the command's usage and does nothing else (`keel decision renumber --help`, also `keel help decision renumber`). An option the command does not take is refused before anything is written. A value that starts with `--` is written with `=`: `--title='--force is refused'`.

### `keel version` (or `--version`, `-v`)

Prints the installed keel version. The session brief's first line shows it too (`keel 0.11.1 · <project> · …`).

### `keel rules [rules|questions|briefing]`

Prints keel's working rules, the question pattern, or the subagent brief template. Skills run these instead of reading plugin files, so no file-read permission is needed.

### `keel init [--name N] [--mode full|light] [--pattern P]`

Creates `.keel/` and the docs skeleton in the current folder. Never overwrites a file. Fails if `.keel/project.json` exists.

### `keel decision …`

| Command | Effect |
|---|---|
| `decision next <AREA>` | Prints the next free id of an area, padded to 3 digits. It takes nothing: `decision new` takes the number, and may get a later one if another session wrote a record meanwhile ([numbers across worktrees](#numbers-across-worktrees)) |
| `decision new …` | Writes a new record (options below) |
| `decision accept <ID> --by WHO [--quote TEXT]` | Moves a `proposed` record to `accepted`. A product record needs an owner and a quote |
| `decision list [--area A] [--status S]` | One line per record: id, status, kind, title |

`decision new` options:

| Option | Required | Rule |
|---|---|---|
| `--area` | yes | A configured area letter |
| `--title` | yes | The rule as one sentence, 8 characters or more, one line |
| `--kind` | yes | `product` or `engineering` |
| `--by` | yes | Who stated or proposed it |
| `--decision` | yes | The rule, exactly, with every number and its unit |
| `--status` | no | `proposed` (default) or `accepted`. An accepted product rule needs `--by` in `owners` and `--quote` |
| `--quote` | for accepted product | The owner's words. Written first under Why as `The owner, <date>: "<words>"` |
| `--why`, `--context`, `--consequences`, `--alternatives`, `--code`, `--flows` | no | Section bodies. No Why and no quote gives `Unknown. Needs the owner's answer: …` |
| `--supersedes <ID>` | no | The old record's status becomes `superseded by <new ID> (<by>, <date>)`; the new record's Context starts with `Replaces <ID>`. A record already superseded cannot be superseded again |

### `keel question …`

| Command | Effect |
|---|---|
| `question add …` | Validates against the pattern, numbers it (never reused), stores it, renders `OPEN_QUESTIONS.md` and the state |
| `question answer <Q> --answer A\|TEXT --by WHO [--quote] [--decision ID] [--work TEXT [--feature F] [--accept TEXT ...]]` | Product questions need an owner. A letter expands to the option's text. Files a row in `RESOLUTIONS_<date>.md`; `--work` makes a ticket from the answer on the question's feature (or `--feature`): ready with `--accept` lines, else a draft |
| `question withdraw <Q> --reason WHY --by WHO` | Removes a question that is no longer needed or is replaced; files it as withdrawn |
| `question list [--kind K]` | Prints open questions in the pattern |
| `question add … --source WHERE` | What backs the recommendation (a decision, an adviser, a contract); rendered under the options. A product question may recommend no option: it renders "No recommendation: the owner decides". An engineering question recommends exactly one |
| `question add … --section S` | Groups the question under `### S` in the open-questions file |
| `question import --file F` | Imports questions kept by hand before keel: a JSON list (or `{ "questions": [...] }`) of `{ id, kind, question, blocks, options, default }` with optional `uid`, `asked`, `section`, `splitFrom` (the hand-kept number a split question came from), `source`, `feature`, `decision`. Numbers, uids and asked dates are kept; wording rules are not applied; nothing is imported if any item fails |
| `question mark` | Adds keel's markers (`<!-- keel:questions -->` … `<!-- /keel:questions -->`) to the open-questions file: from then on keel rewrites only that block, and the header, footer and pointers around it are yours (the guard allows edits there, never inside the block). A file keel wrote whole before markers existed keeps only its title; run it again on a file marked by 0.11.0 to remove the old generated copy |

`question add` options: `--kind`, `--question`, `--blocks`, `--option` (2 to 4, mark the recommended one with a leading `*`; typed labels such as `A)` are removed), `--default`, `--feature`, `--decision`, or all of it as `--json '{"kind":…,"options":["*…","…"]}'`.

### `keel feature …`

| Command | Effect |
|---|---|
| `feature add <ID> --title T [--status S] [--files GLOBS]` | Ids are lowercase words joined by dots (`booking.cancel`). Status: `planned` (default), `building`, `built`, `mocked`, `dropped` |
| `feature check <ID> --add TEXT` | Adds a numbered check. Numbers are never reused |
| `feature set <ID> [--status] [--title] [--files --reason] [--remove-files GLOBS] [--decision IDS] [--remove-decision IDS] [--remove-check N]` | `--files` and `--decision` add to the lists; `--remove-decision` unlinks decisions the feature cites, also ones that no longer exist; `--remove-files` drops globs the feature owns; `--remove-check` drops the check and its test link (and a link whose check is already gone); adding files to a feature that already has some needs `--reason` and is logged as `feature.files`; when that feature's scope is open, the scope takes the new globs too. `--status built` is refused until every check has a test, the verification is current, and each of the feature's decisions is cited (`Decision: <ID>`) in its code |
| `feature list` / `feature show <ID>` | List, or one feature as JSON |

### Linking existing tests

`keel feature check <ID> --add TEXT --test 'FILE::TEST NAME'` adds a check already proved by a test, without editing the test. `keel feature check <ID> --link N --test 'FILE::TEST NAME'` links one to an existing check. The file must exist and contain the name exactly. Linked tests count as coverage; `check` fails when a linked test is renamed or removed.

### `keel scan`

Prints facts about the repository as JSON: file count, languages by file count, manifests, their `test`/`e2e`/`verify`/`check`/`lint`/`typecheck`/`dev`/`build` scripts, test files per folder, the code layout (top 40 folders), docs (README, CLAUDE.md, AGENTS.md, architecture, overview, state, roadmap, spec, PRD, decisions, ADRs and everything under `docs/`) and decision folders.

### `keel summary set --file F | --text T`

Writes the project summary between `<!-- keel:summary -->` markers in the state file (adding a "The project" section if missing). 40 characters to 40 lines. `keel brief` prints its first 15 lines at the start of every session.

### `keel adopted`

Marks the end of an adoption in the history. The weekly table counts only what happens after it.

### `keel githooks install|uninstall|status`

Also writes keel's block in `.gitattributes`: the JSON stores merge through keel's driver, `history.jsonl` as a union, and the Markdown files keel writes into (the state file, `OPEN_QUESTIONS.md`, `ARCHITECTURE.md`) through `keel-text`: the team's text merges like any file and conflicts as usual, while keel's marked blocks are kept as ours and rewritten by `post-merge` (the state file not after a fast-forward, which merged nothing). A file keel writes whole (no markers) is kept as ours. Rerun `install` after upgrading from 0.10, whose driver kept the whole state file as ours.

Installs `pre-commit` (`keel hook git pre-commit`: `check --changed`), `commit-msg` (adds `Feature: <id>` when a scope is active, and `Ticket: T-<n>` when you hold a ticket in progress) and `pre-push` (`check`, then `verify.quick`) into `core.hooksPath` or `.git/hooks`. Each is a marked block placed first in the hook file, so an existing hook's `exit 0` cannot skip it; uninstall removes only the block and deletes a file left empty. The block finds `keel` on PATH, else the CLI that installed it; without either it prints a note and lets git go on. `gate` decides: `enforce` blocks (exit 1), `observe` prints, `off` skips.

### `keel feature verified <ID> --command CMD [--evidence TEXT ...]`

Records that the feature's verification passed: the command, the time, a fingerprint of the contents of the files matching the feature's globs (except the files keel rewrites itself: the state file, `OPEN_QUESTIONS.md`, `ARCHITECTURE.md` and `RESOLUTIONS_*.md`), and any `--evidence` given (what the command alone does not show: a screenshot path, a flow driven in the app). Refused while any check has no test or `keel check` has errors. When the fingerprint no longer matches, the feature shows as `stale`.

`keel feature verified --stale --command CMD` records the verification again for every feature that is stale, after one passing run of the full test command. It prints `verified` and `failed` (each with its problem) and exits 1 when any failed. Use it when a shared file (a server entry point, a config) made several features stale at once.

### `keel verify [--full]`

Runs `verify.quick` (or `verify.full`), then `verify.lint` and `verify.types` when set, in the project root, and stops at the first failure. Prints `PASS`/`FAIL` per step with its last three output lines; exits 1 on a failure. `keel feature verified <id> --run [--full]` does the same and, when every step passed, records the verification itself: the commands joined with `&&` and each step's last line as evidence. `--stale --run` does it for every stale feature.

### `keel module add|set|list`

The architecture as records. `.keel/architecture.json` (CLI only) holds each module: what it is for (`--about`), the files it owns (`--files` globs), the modules it may import (`--uses`) and the decisions behind it (`--decision`, required on every add and set). `docs/ARCHITECTURE.md` gets a generated table between `<!-- keel:architecture -->` markers; write diagrams and reasons around it.

With at least one module, `keel check`:
- fails on a relative JS/TS import (`import … from './x'`, `export … from`, `import('./x')`, `require('./x')`) from one module into another its `uses` does not list;
- warns on a code file that belongs to no module;
- fails when `ARCHITECTURE.md` no longer matches (`keel render` rewrites it).

Package imports and path aliases are not checked yet. The brief names the modules, or says none are defined.

### Teams

| Need | How keel does it |
|---|---|
| Only the owner decides product rules | `owners` entries may carry an email: `"Ana Ruiz <ana@x.io>"`. Then the session's git identity (`git var GIT_AUTHOR_IDENT`) decides who is an owner; `sessionOwner` is ignored. `decision new --status accepted`, `decision accept`, `question answer` and superseding a product rule are refused unless `--by` is an owner **and** the git identity is that owner. Once one owner has an email, an owner without one cannot act. The identity is what git reports (`user.email`): it stops mistakes and other people's sessions, not someone who edits their own git config |
| Two branches add records at once | `keel githooks install` writes a `.gitattributes` block and a `merge.keel` driver: questions, features, reviews and architecture merge as data; a number taken on both branches is renumbered on the merged branch's side and printed. `history.jsonl` merges as a union of lines; generated files (`STATE.md`, `OPEN_QUESTIONS.md`, `ARCHITECTURE.md`) keep ours and the `post-merge` hook rewrites them |
| Two branches write the same decision number | In worktrees of one repository it cannot happen ([below](#numbers-across-worktrees)). In separate clones `keel check` fails (`id P-012 is also used by …`) and the post-merge hook says so. `keel decision renumber <record file> --refs "<globs>"` moves one record to the next free number, or with `--to P-762` to that one when it is free, and rewrites the old id in the files named. Its links in features, modules, tickets, questions, the open scope and the record it replaced move too. When another record keeps the old number, only the links that came with the renumbered record's side of the merge move; those git cannot place are left and listed in `unclear` |
| Who works on what | `keel scope start` records the holder (git identity) on the feature, in `features.json`, so it is committed and seen by everyone; another person's start is refused unless they pass `--take`; `scope clear` releases it. The brief lists features held by others |
| Rules for people and tools without keel | `keel ci github` writes `.github/workflows/keel.yml`: `keel check --strict`, and `keel verify` when `verify.quick` is set, on every pull request and push to main, pinned to the keel version. It fetches the full history, which the review warning needs; rerun it to update a workflow written before that |

The merge driver lives in `.git/config`, which git does not share: every clone runs `keel githooks install` once (`keel githooks status` shows `merge-driver`).

### Feature risk

`keel feature add|set <id> --risk low|normal|high` (default `normal`). `/keel:review` reviews `low` with the correctness lens; `normal` with correctness, rules and quality; `high` adds security and regressions and two verifiers. `/keel:feature` adds abuse-case checks (limits, authorization, cross-site requests, malformed input, sign-out) to a `high` feature.

### Numbers across worktrees

`decision new` and `decision renumber` take their number in git's common directory, which every worktree of a repository shares (`keel/numbers/`, one empty file per number, created atomically). So two sessions in two worktrees never get the same number, also when they ask at the same moment or have committed nothing. Records written before this, in another worktree or on any local or fetched branch, count as taken too.

- A number taken and not used (a record deleted, a worktree removed) stays taken. Gaps are normal; a number is never reused, since something may already cite it.
- Separate clones share no such folder. There a collision shows after the merge, as above.
- Tickets, questions and findings are not reserved: the merge driver renumbers them.

### `keel review add|resolve|done|list`

Review findings are records, like decisions and questions. `/keel:review` writes each one the verifier judged, in `.keel/reviews.json` (CLI only):

| Command | Does |
|---|---|
| `review add --feature F --severity important\|nit\|pre-existing --verdict confirmed\|rejected --summary TEXT [--where PATH:LINE] [--reason WHY]` | Numbers the finding `R-n`. A confirmed one is `open`; a rejected one is closed at once and needs `--reason` |
| `review resolve R-n --fixed WHAT \| --answered WHY` | Closes an open finding: fixed, or kept with a reason |
| `review done` | Records that the code this branch changes, as it is now, was reviewed (each file's content, in `reviews.json`). Run it when the reviewers have read the diff, also when they found nothing, and before fixing what they found |
| `review list [--open] [--feature F]` | Prints the findings |

An open `important` finding blocks `feature set <id> --status built`. A confirmed important finding opens a `bug` draft from it (`T-n` in the result); `review resolve --answered` drops that draft, and `ticket done` on it is refused while the finding is open. `keel state` shows open findings per feature.

**When a review is missing.** keel counts the changed lines of product code (the `code` globs, without tests, docs and ignored files) between where the branch left the main branch and the files as they are now, minus what `review done` recorded. The main branch is the nearest of `origin`'s default branch, `main`, `master` and `develop`.

| Feature's `risk` | Asks with no review yet, from | Asks again after a review, from | Then |
|---|---|---|---|
| `low` | 200 lines | 200 lines | Warning |
| `normal` | 40 lines | 40 lines | Warning |
| `high` | 1 line | 20 lines | `ticket done` and opening a pull request are refused (`gate: enforce`); `observe` only warns |

It is said in four places: `ticket done` (that feature's files), opening a pull request from Claude (`gh pr create`, `glab mr create`, a GitHub tool's `create_pull_request`; the whole branch), a full `keel check` (a warning, so an error with `--strict`, and in the `keel ci github` workflow), and `pre-push` (said, never blocked). For the whole branch, `high` applies to the files of high-risk features the branch worked on (a scope or ticket it started), not to every feature that owns a changed path. `mode: light` and `gate: off` skip it.

### `keel ticket …`

Tickets are the work to do, `T-n`, in `.keel/tickets.json` (CLI only). They replace the features' work lists of keel before 0.12: the first `keel` command after the upgrade turns each item into a draft ticket (`ticket.migrate`).

| Command | Effect |
|---|---|
| `ticket add <TITLE> [--kind task\|bug\|debt] [--feature F] [--accept TEXT ...] [--check F#N ...] [--from REF] [--after T-n\|Q-n ...] [--draft]` | Numbers the ticket (never reused). With a feature and its proof it is `ready`, and each `--accept` line becomes a check of the feature (the same text reuses the check); otherwise it is a `draft`, and the result lists what it lacks. `--from` names where it came from (`Q-n`, `R-n`, `T-n` or a decision id) |
| `ticket promote <T-n> [--kind] [--feature] [--title] [--accept ...] [--check ...]` | Draft → ready, with what it lacked |
| `ticket set <T-n> [--title] [--accept ...] [--check ...] [--remove-check ...] [--after ...] [--remove-after ...]` | Changes an open ticket. On a ready or in-progress ticket each new acceptance line becomes a check of its feature; a draft keeps its lines until promoted. `--remove-check` takes a check off the ticket (`#n` or `F#n`), for one removed from the feature or no longer part of the work; a ready or in-progress ticket keeps at least one. Only the holder changes a ticket in progress. Logged as `ticket.set` |
| `ticket start <T-n> [--take]` | Ready → in progress (`doing`): the person in this session holds it and the feature's scope opens. Refused for a draft, for a ticket another person holds (unless `--take`), while a ticket it waits on is not done, while you hold another ticket in progress, and while another feature's scope is open. On your own ticket in progress it reopens the scope if it was cleared, and changes nothing else. The result has the scope's globs, and a `notice` when the ticket, its checks or its finding name an existing path outside them |
| `ticket stop <T-n>` | Puts your ticket in progress back to ready |
| `ticket done <T-n>` | Closes your ticket in progress. Code no review has read is a `warning` in the result, or a refusal on a high-risk feature. Refused until every check it names has a test, the feature's verification is current, the finding it came from is resolved, and every ticket it waits on is done |
| `ticket drop <T-n> --reason WHY [--by OWNER]` | Closes it undone. A ticket from an answer (`from Q-n`) needs `--by` an owner |
| `ticket rank <T-n> <N\|none>` | The order of work, 1 first; the owner's act (Claude proposes it) |
| `ticket list [--feature F] [--status S] [--all] [--json]` / `ticket show <T-n>` | Open tickets (with `--all` the closed ones too), each with what it waits on |

Kinds and what makes them ready: a `task` names at least one acceptance line or existing check; a `bug` adds at least one acceptance line (the check its regression test cites); a `debt` adds none and names the existing checks it must keep passing. A ticket is **blocked**, computed and never stored, while a ticket it waits on (`--after T-n`) is open or a question it waits on (`--after Q-n`) is open. Next up is the ready, unblocked tickets by rank, then by number.

Tickets are opened by keel too: `question answer --work` (from the answer), `review add` of a confirmed important finding (a bug draft from it), and `decision new --supersedes` (a draft on each feature citing the old record: bring its code to the new rule).

### `keel state [FEATURE] [--json]`

Two measures per feature, never blended into one percent:

| Part | How it is computed |
|---|---|
| Work | Tickets of the feature: done / (done + open ready or in progress), the blocked ones and what they wait on, drafts |
| Proof | Checks with a test (cited by at least one `Covers:` or a linked test) / checks, and whether the verification is current, stale or missing |
| In progress, next up, blocked, drafts | From the tickets, as above |
| Scope | The active feature, when its scope started, files changed (git) inside the scope's globs, widenings |
| Weekly | Per ISO week from the history log: tickets done, features moved to `built`, checks added, decisions written (the last 6 weeks, after the last `keel adopted`) |

With FEATURE it lists the feature's checks without a test and its blocked tickets. `--json` gives all of it, plus the 8 most recent events. `keel progress` still answers in 0.12, as `keel state` with a note; it goes in 0.13.

### History log

`.keel/history.jsonl`, one JSON event per line, written by the CLI only: `decision.new`, `decision.accept`, `question.add`, `question.answer`, `question.withdraw`, `feature.add`, `feature.check`, `feature.status` (with `from` and `to`), `feature.verified` (with `evidence`, or `stale: true`), `feature.link`, `feature.files`, `review.finding`, `review.resolve`, `review.done`, `module.add`, `module.set`, `decision.renumber`, `summary.set`, `adopt.done`, `githooks.install`, `scope.start`, `scope.widen` (with the reason), `scope.deps`, `scope.clear`, `question.import`, `proposal.add`, `proposal.apply`, `proposal.reject`, `config.set`, `baseline.shrink`, `store.repair` (with what it raised or relinked), `ticket.add`, `ticket.promote`, `ticket.set`, `ticket.start`, `ticket.stop`, `ticket.done`, `ticket.drop`, `ticket.rank`, `ticket.migrate`. A check added from a ticket's acceptance line is a `feature.check` with the ticket's id. Each has `at` (ISO time) and the ids involved.

### `keel scope …`

| Command | Effect |
|---|---|
| `scope start <FEATURE> [--files GLOBS]` | Locks edits to the feature's globs plus `alwaysInScope` |
| `scope widen <GLOB> [<GLOB> ...] --reason WHY` | Adds the globs with one reason, as one `scope.widen` event. A glob already in scope is listed in `already` and not added. When the scope has grown by three paths or more, none of its feature's tickets is in progress and another feature's ticket is ready, the result has a `notice`: the work is probably that ticket's. Commas separate globs, except inside braces: `src/{a,b}/**` is one glob |
| `scope deps <DECISION>` | Allows dependency changes, tied to an existing record. Works without a feature scope |
| `scope clear` / `scope show` | End the scope, or print it |

### `keel check [--changed] [--strict] [--json]`

Checks the whole project ([what](#what-keel-check-checks)). `--changed` limits code and test checks to files git reports as changed or untracked. `--strict` turns warnings into errors. Exit 1 on any error.

### `keel baseline`

Runs `check`, records every current error in `.keel/baseline.json` (by file and a hash of message plus line text, with counts), and from then on `check` skips those. Rerunning it records today's errors again, new ones included; to drop only fixed ones, use `shrink`.

| Command | Effect |
|---|---|
| `baseline status` | Recorded, still present, fixed, percent fixed, and the ten files with the most left |
| `baseline shrink` | Drops the entries that no longer occur, so a fixed error cannot come back unnoticed. Never adds one |

### `keel tests suggest [--json]`

Test files with no `Covers:`, grouped by the feature each most likely tests: features whose files match the test, else those whose folders share the longest path with it (two segments at least). Files with no candidate are listed apart. Nothing is written: confirm with the owner, add the checks and `Covers:` lines, then `keel baseline shrink`.

### `keel state mark [--after HEADING]`

Adopts a hand-written state file: adds keel's block (`<!-- keel:state -->` … `<!-- /keel:state -->`) at the end, or after the section whose heading contains HEADING, and fills it. keel owns only that block; the rest stays yours. `keel check` warns while the state file has no block.

### `keel propose`, `keel proposals`, `keel apply`, `keel reject`

A change only the owner makes, proposed by anyone and applied by the owner with one command:

| Command | Effect |
|---|---|
| `propose --reason WHY -- <keel command>` | Stores the command as `p<n>` in `.keel/proposals.json` and prints what it changes. Proposable: `config set`, `scope`, `question`, `decision`, `feature`, `module`, `review`, `summary`, `ticket` |
| `proposals` | Each open proposal with its preview, reason and the command to apply it |
| `apply p<n>` | Runs the command, closes the proposal and logs `proposal.apply` with who applied it. On a team (owners with emails) only an owner's git identity may apply |
| `reject p<n> --reason WHY` | Closes it unapplied |

Claude's guard refuses `keel apply`, `keel reject`, `keel config set` and `keel ticket rank`: the owner runs them in their own terminal.

### `keel config show [KEY] | set KEY VALUE`

`show` prints the configuration (defaults included) or one key (a dot path: `verify.quick`). `set` writes one key of `.keel/project.json`; VALUE is JSON, or plain text. A value that makes the configuration invalid is refused and nothing changes.

### `keel path install [--dir DIR]`

Writes a `keel` script in DIR (default `~/.local/bin`) that runs the newest keel the plugin installed, so the command survives plugin updates. Says how to add DIR to PATH when it is not there.

### `keel repair`

Run it after a merge that had conflicts, or one made by keel 0.12.1 or older. Raises `lastId` to the highest number present in `tickets.json`, `questions.json`, `reviews.json` and `proposals.json`, and prints what it raised. It does nothing when they are right, and logs `store.repair` when it changed something. The merge driver up to 0.12.1 left `lastId` too low when it renumbered closed items; `keel check` then says `number is above lastId`. It does not renumber two items that share a number: `keel check` reports them, and nothing in the store says which one a link means. Make that merge again with a driver that has the fix, or from the other side.

It also corrects a ticket whose `from R-n` names another branch's finding, because the finding was renumbered in the merge (`relinked`). `keel review add` gives a ticket its finding's feature and summary, so only the one finding with both is taken as the right one. A link to a missing finding, or to one of another feature, that this does not settle is listed in `unclear` and not changed. The post-merge hook does the same after a merge without conflicts. Links to renumbered questions are not checked.

### `keel render`, `keel brief`

`render` regenerates `OPEN_QUESTIONS.md` and the state block. `brief` prints the session summary.

### `keel hook guard|brief|prompt|stop`

For hooks only. Reads the Claude Code event as JSON on stdin.

The stop gate adds two checks to `keel check --changed`, for what the guard cannot see (a file written by a script):

- A file in `.keel/` that only the CLI writes, whose content is neither what keel last wrote (recorded in the git folder, `keel-written.json`) nor what is committed.
- With a scope active, a changed file outside it (also one whose path the guard could not tell) that changed after the scope started (the files already changed then are recorded in the scope).

The guard also refuses an inline script (`python -c`, `node -e`, a heredoc into an interpreter) that names one of keel's files and writes.

---

## project.json

Only people edit `.keel/project.json`; the guard blocks Claude. Missing keys take these defaults.

| Key | Default | Meaning |
|---|---|---|
| `name` | folder name | Shown in the brief |
| `mode` | `full` | `light` disables the scope guard, the dependency guard and the stop gate |
| `decisions` | `docs/decisions` | Folder of records, questions and resolutions |
| `state` | `docs/STATE.md` | State file holding the generated block. A hand-written one is adopted with `keel state mark` |
| `areas` | `P` platform, `D` product | `{ "<LETTER>": { "folder": "…", "about": "…" } }`. Order matters: ask about the first area first |
| `legacyBelow` | `{}` | Per area, records up to this number may lack `Status:` and `Kind:` lines |
| `owners` | `["owner"]` | Names that may accept product rules and answer product questions |
| `sessionOwner` | `false` | `true` when the person working in Claude sessions is the owner (solo projects): product rules they state are accepted. `false` (team projects): they stay `proposed` unless the person says in the session that they are the owner. The brief states which |
| `ownerDecides` | money, legal, user promises, limit numbers | Shown when the kind is wrong |
| `code` | common source extensions | Globs scanned for `Decision:` citations |
| `tests.files` | `*.test.*`, `*.spec.*`, `*Test.kt`, `*Tests.swift`, `test_*.py`, `*_test.go` | Globs of test files |
| `tests.require` | `case` | `case`: every test case cites; `file`: one citation per file; `off` |
| `ignore` | build output, dependencies, `.keel`, `.claude` | Globs never scanned |
| `manifests` | package and lock files of npm, Gradle, SwiftPM, CocoaPods, Python, Go, Cargo, Ruby, PHP | Files whose edit needs `scope deps` |
| `alwaysInScope` | `docs/**`, `.keel/**` | Always editable during a scope |
| `gate` | `enforce` | `enforce`, `observe` (log to `.keel/gate.log`) or `off` |
| `gateMaxBlocks` | `2` | Stop-gate blocks per session before it lets Claude stop and report |
| `verify.quick`, `verify.full`, `verify.app` | `null` | The test commands (`keel verify`, the pre-push hook) and how to start the app |
| `verify.lint`, `verify.types` | `null` | The quality gate: `keel verify` runs them after the tests and fails on the first failure |
| `shared` | `[]` | Other repositories of the same product whose decisions code here may cite: `[{ "name": "web", "path": "../web" }]`. A path without a keel project is a warning, and citations it would resolve become warnings |
| `pattern`, `stacks` | `null`, `[]` | Recorded for pattern packs; not used yet |

Globs support `**`, `*`, `?` and `{a,b}`.

---

## Files and formats

### Decision record

`docs/decisions/<folder>/<ID>-<slug>.md` (the same layout many ADR setups use):

```markdown
# S-001: Renters get half back when cancelling 24 to 48 hours before pickup

Status: accepted (owner, 2026-11-25)
Kind: product

## Context
## Decision
## Why
## Alternatives rejected
## Consequences
## Code
## Flows
## Revision
```

Status values: `proposed (<who>, <date>)`, `accepted (<who>, <date>)`, `superseded by <ID>` with an optional `(<who>, <date>)`. The "who" part may contain commas. A record's rule is never edited after acceptance: supersede it.

### questions.json

```json
{ "lastId": 12, "closed": [ { "id": 11, "answered": "2026-11-25", "by": "owner", "decision": "D-004" } ], "open": [ { "id": 12, "kind": "product", "question": "…?", "blocks": "…",
  "options": [ { "key": "A", "text": "…", "recommended": true }, { "key": "B", "text": "…" } ],
  "default": "…", "feature": "booking.cancel", "decision": "S-001", "asked": "2026-11-25" } ] }
```

### features.json

```json
{ "booking.cancel": { "title": "Cancel a booking", "status": "building", "decisions": ["S-001"],
  "checks": { "1": "More than 48h before pickup refunds 100%" }, "lastCheck": 1,
  "files": ["src/bookings/**"], "added": "2026-11-25" } }
```

### tickets.json

```json
{ "lastId": 14, "open": [ { "id": 14, "uid": "3f9a1c2e", "kind": "task", "title": "Refund half between 24 and 48 hours",
  "status": "doing", "feature": "booking.cancel", "checks": ["booking.cancel#3"], "from": "Q-12", "after": ["T-9"],
  "holder": { "by": "Ana <ana@x.io>", "since": "2026-11-25" }, "rank": 1, "by": "Ana <ana@x.io>", "added": "2026-11-25", "started": "2026-11-25" } ],
  "closed": [ { "id": 9, "status": "done", "done": "2026-11-24", "…": "…" } ] }
```

Open tickets are `draft`, `ready` or `doing`; closed ones `done` (with `done`) or `dropped` (with `dropped: { reason, by, at }`). A draft may keep `accept`: its acceptance lines, made checks when it is promoted.

### State block

`keel render`, `keel check` and every changing command rewrite the text between `<!-- keel:state -->` and `<!-- /keel:state -->` in the state file: work and proof for the whole project, a features table (status, work from tickets, checks with a test, verified, decisions), the tickets in progress, next up, blocked and drafts, and what waits for the owner. Everything outside the markers is yours.

---

## What `keel check` checks

| Area | Error | Warning |
|---|---|---|
| Records | File name and title ids differ; id in the wrong area folder; duplicate id; bad or missing `Status:`/`Kind:` (unless legacy); superseded by a missing record; a superseding record that never names the old one | |
| Questions | Missing parts of the pattern; wrong option keys; not exactly one recommended; unknown feature or decision; number above `lastId`; duplicate numbers; `OPEN_QUESTIONS.md` out of date | |
| Features | Bad id or status; no title; a cited decision that does not exist | |
| Tickets | Bad kind or status; a number shared or above `lastId`; a ticket in the wrong list; a feature, check, `from` or `after` that does not exist; a ready ticket with no feature; your ticket in progress while its feature's scope is not open; a done ticket whose check no longer has a test | |
| State | — (the generated block is refreshed in place, so work and proof stay current) | |
| Review | — | Changed code no review has read, by risk ([when](#keel-review-addresolvedonelist)) |
| Architecture | An import across modules that `uses` does not allow; `ARCHITECTURE.md` out of date | A code file in no module |
| Code | `Decision: <ID>` that does not exist, or a proposed product rule (every id in a `Decision: A, B` list counts) | Cites a superseded rule; a comment names a `Q-n` that is answered, withdrawn or never asked (only comments are read, so `"Q-7"` in a string is ignored) |
| Tests | A case that cites nothing (by `tests.require`); `Covers:` naming a missing feature, check or decision | A check of a `building`/`built` feature with no test, or more than one |

---

## What the guard blocks

| Call | Blocked when | In light mode |
|---|---|---|
| Edit/Write of `OPEN_QUESTIONS.md` | Always: it is generated | Blocked |
| Edit/Write of `.keel/questions.json`, `features.json`, `scope.json`, `baseline.json`, `history.jsonl`, `reviews.json`, `architecture.json`, `proposals.json`, `tickets.json` | Always: CLI only | Blocked |
| Edit/Write of `.keel/project.json` | Always: a change cannot edit its own checks | Blocked |
| Bash writing to those `.keel` files (`>`, `tee`, `sed -i`, `rm`, `mv`, `cp`, `truncate`), from any folder; reading or copying them elsewhere is free | Always | Blocked |
| Edit/Write of a manifest file | No `scope deps` decision. For `package.json`, only when a dependency field (`dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `overrides`, `resolutions`) changes; scripts are free | Allowed |
| Bash `npm/pnpm/yarn/bun add\|install <pkg>`, `pip install`, `poetry add`, `uv add`, `cargo add`, `go get`, `gem install`, `bundle add`, `composer require`, `pod install` | No `scope deps` decision | Allowed |
| Edit/Write of a code file (`code` globs) with no feature in progress | Always in full mode: code belongs to a feature | Allowed |
| Edit/Write outside the scope | A scope is active and the path matches neither its globs nor `alwaysInScope` | Allowed |
| Bash that writes a file (`>`, `>>`, `tee`, `sed -i`, `cp`, `mv`) | The written file would be blocked as an Edit. keel follows `cd`, subshells and the variables the command sets; text inside quotes, comments and heredoc bodies is ignored. A path it cannot tell (`$(…)`, a variable from outside, a loop variable) is not blocked: the stop gate reads what changed | Allowed |
| Opening a pull request (`gh pr create`, `glab mr create`, a `create_pull_request` tool) | A high-risk feature of the branch has code no review has read ([when a review is missing](#keel-review-addresolvedonelist)) | Allowed |
| Bash `git commit`/`git push` with `--no-verify` or `-n` | Always: only a person may skip a git hook | Allowed |
| Bash `keel apply`, `keel reject`, `keel config set`, `keel ticket rank` | Always: the owner's acts | Blocked |

Paths outside the project are never blocked.

---

## Gate

On Stop, with `mode: full` and `gate: enforce`, keel runs `check --changed`:

- no errors: Claude stops;
- errors, fewer than `gateMaxBlocks` blocks so far in this session: exit 2, and the errors go back to Claude;
- limit reached: Claude may stop, and is told to report what still fails.

A Stop event already caused by a block (`stop_hook_active`) is never blocked again, so the gate cannot loop.

---

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success; for hooks, allow |
| 1 | A keel error (bad input, a rule refused, `check` found errors) |
| 2 | Hooks only: block the tool call, or keep Claude working |
