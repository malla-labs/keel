---
name: feature
description: Build one ticket of a feature end to end the keel way - register the feature and the ticket, turn its acceptance lines into checks, settle its decisions and questions, start it (which locks the scope), build with one test per check, verify, review and close it. Use when the user asks to build, add, implement, change, fix or finish a feature, a screen, an endpoint or a flow, or names a ticket (T-n).
argument-hint: "<T-n, or a feature id such as booking.cancel> [what it should do]"
---

# Build a feature

Run `keel rules` first and follow it. One ticket at a time.

## 1. Start

1. **A ticket named (T-n):** `keel ticket show T-n`. A draft is promoted first (step 3). Its feature is the one to work on; skip to step 2.
   **A feature named, or a request:** `keel feature show <id>`. If it does not exist: `keel feature add <id> --title "<what the user can do>" --files "<globs this work may touch>"`. Ids are lowercase words joined by dots. Look for an open ticket that already covers the request (`keel ticket list --feature <id>`) before adding one.
2. **Risk.** Set it: `keel feature set <id> --risk high` for sign-in, sessions, payments, permissions, uploads, data deletion, or anything strangers reach over the network; `--risk low` for copy, styles and docs; leave `normal` otherwise. Risk decides how deep `/keel:review` looks.
3. **The ticket and its checks first.** Write each behaviour this work must have as one acceptance line of its ticket: `keel ticket add "<what is to be done>" --feature <id> --accept "<one behaviour, observable>" [--accept …]` (a bug: `--kind bug`, its lines the right behaviour; a cleanup that changes no behaviour: `--kind debt --check <id>#<n>` for the checks it must keep passing). For a draft: `keel ticket promote T-n --accept "…"`. Each line becomes a check of the feature. Take them from the user's words and the decisions; do not invent edge cases the user did not ask for. **High risk adds the abuse cases**, one check each, because nobody asks for them and review finds them too late: guessing and flooding have a limit; every action checks who is asking; cross-site requests are refused; a malformed or huge input is refused without a crash; sign-out and expiry end access everywhere. A limit's number is the owner's: `/keel:ask` with a default. Show the list to the user before building.
4. **Decisions.** Any rule the checks depend on and no record states: `/keel:decide` (engineering) or `/keel:ask` (product, with a reversible default). Link them: `keel feature set <id> --decision <IDs> --status building`.
5. **Start the ticket:** `keel ticket start T-n`, and read its result before anything else: `scope` is what this work may touch. If the checks need other paths, widen once now, with all of them; if most of the work is outside, the ticket is on the wrong feature: `keel ticket stop T-n` and open it there. It locks the feature's scope and marks the ticket yours; it refuses while you hold another ticket or while a ticket it waits on is not done. New code goes into the module that owns its job (`keel module list`, `docs/ARCHITECTURE.md`), and imports only what that module may use. A feature that needs a new module or a new dependency between modules records it first: `/keel:decide`, then `keel module add|set … --decision <ID>`.

## 2. Build

6. For each check, in order: write its one test (`Covers: <id>#<n>` in the name or a comment just above), run it and see it fail, then make it pass. Stop at the check; no extra features.
7. Independent checks may go to subagents: brief them as `keel rules briefing` says, one check each, in one message.
8. Something outside this ticket turns up (an idea, another bug, a cleanup): `keel ticket add "<what>" [--feature <id>]` makes it a draft, and you stay on this ticket.
9. Blocked by the scope guard: widen only with a reason, one command for all the paths (`keel scope widen '<glob>' '<glob>' --reason '<why>'`), when this work touches the path once, or propose it for the owner (`keel propose --reason '<why>' -- scope widen '<glob>' --reason '<why>'`, then tell them to run `keel apply p<n>`) when the session may not widen it itself; if the feature will own the path from now on, `keel feature set <id> --files '<glob>' --reason '<why>'`. Blocked on a dependency: record an engineering decision, then `keel scope deps <ID>`.

## 3. Close

10. `/keel:verify` (it records the verification: `keel feature verified <id> --run`). Then `/keel:review` on the diff; fix or answer every finding.
11. `keel ticket done T-n`. It refuses until every check of the ticket has a test and the verification is current, and on a high-risk feature until the change is reviewed; fix what it lists. A `warning` that code has no review: run `/keel:review` before a pull request, or say in the report that it was not reviewed. When the feature has no open ticket left and all its checks are proven: `keel feature set <id> --status built`. Then `keel scope clear`, `keel check`, `keel state <id>`. Quote the last line of each verify command and of `keel check`.
12. Report in at most 10 lines: the ticket closed, the feature's work and proof line, decisions taken, questions left for the owner, drafts added, anything mocked.
