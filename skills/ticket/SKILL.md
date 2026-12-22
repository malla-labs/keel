---
name: ticket
description: Capture, shape and order keel tickets - a draft for an idea or a bug noticed in passing, a draft promoted to ready with its acceptance lines, the list of what is next and blocked, a ticket dropped with its reason. Use when the user says "add a ticket", "note this for later", "what's in the backlog", "what's next", "promote", "drop T-n", "rank", or mentions something to do that is not the work in hand.
argument-hint: "[add <what> | promote T-n | list | drop T-n | rank T-n <n>]"
---

# Tickets

Run `keel rules` first and follow it. Building a ticket is `/keel:feature T-n`; this skill shapes the list.

1. **Capture.** Anything to do that is not the work in hand: `keel ticket add "<what is to be done>" [--feature <id>] [--kind task|bug|debt] [--from Q-n|R-n|T-n|<decision id>]`. Without a feature or acceptance lines it is a draft: say its number and go back to the work in hand.
2. **Promote** a draft when it is clear what proves it: `keel ticket promote T-n --feature <id> --accept "<one observable behaviour>" [--accept …]`. Each line becomes a check of the feature. A bug needs at least one line (its regression check); a debt adds none and names the checks it must keep passing (`--check <id>#<n>`). Behaviour the owner decides (money, limits, promises) is asked with `/keel:ask` first, with a default.
3. **Change** an open ticket when the work changes, never by hand: `keel ticket set T-n --accept "<new behaviour>"` (a new check), `--remove-check #n` (a check the feature dropped, or no longer part of this work), `--title`, `--after T-n|Q-n`, `--remove-after`. If the scope was cleared while the ticket is yours, `keel ticket start T-n` reopens it.
4. **Order.** A ticket that must wait says so when it is added: `--after T-n` (another ticket) or `--after Q-n` (an open question). The rank is the owner's: propose it (`keel propose --reason '<why>' -- ticket rank T-n <n>`) and tell them to run `keel apply p<n>`. Never run `keel ticket rank` yourself.
5. **List.** `keel ticket list` (open), `--status draft`, `--feature <id>`, `--all`. `keel state` shows what is next and what is blocked.
6. **Drop** only with a reason: `keel ticket drop T-n --reason "<why it will not be done>"`. A ticket from the owner's answer (`from Q-n`) is the owner's to drop: ask them.
7. Report in at most 5 lines: the tickets added or changed with their numbers and status, and what is next.
