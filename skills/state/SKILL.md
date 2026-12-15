---
name: state
description: Show where the project stands - per feature, work from tickets (done, open, blocked) and proof from tests (checks with a test, verified or stale), the ticket in progress, what is next, what is blocked, drafts, the weekly pace and what waits for the owner - from keel's own records. Use when the user asks "where are we", "how far along", "progress", "what's next", "what's pending", "what's mocked", or at the start of a work session.
argument-hint: "[feature id]"
---

# Where things stand

1. Run `keel state` (or `keel state <id>` for one feature, which lists its checks without a test and its blocked tickets) and `keel question list --kind product`.
2. Show the output as it is, in a code block. Work and proof are two measures; never add them up or turn them into one percent. Then, in at most 8 lines: what blocks the tickets (the tickets and questions they wait on), what the proof lacks (checks without a test, stale verifications, open findings), what waits for the owner (questions, proposed product records, drafts from their answers).
3. Recommend the next ticket, normally the first under "Next up" (the owner's rank, then the oldest), and why. Do not start it unless asked.
