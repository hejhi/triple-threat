---
name: triple-threat
description: Review-and-fix loop for code changes and codebases. Each round, fresh subagents review the target in parallel across simplicity, correctness and design, and security, gating findings on executable checks; the orchestrating agent judges findings, then fixes accepted ones or delegates them to a fix agent. Use when asked to review and fix a change or codebase until it is clean, run a critical multi-agent review-and-fix loop, or for "triple-threat".
argument-hint: "[path | git ref to diff against]"
---

# Triple Threat

Orchestrate a review-and-fix loop of up to three rounds. Each round, fresh subagents review the code for simplicity, correctness and design, and security, each on a shard small enough to review thoroughly. The number of reviewers scales with the code under review. As the orchestrator, verify every finding before fixing it or delegating the fix, and never replace a reviewer with your own review. If the loop reaches the three-round cap, end with a recommendation on whether further rounds are worthwhile.

- **Target**: the path, git ref, or change the user asked to have reviewed. By default, the code diff from the merge-base with the default branch (preferring its remote-tracking branch such as `origin/main`, or `HEAD` if on the default branch) to the working tree, including untracked files.
- **Files**: code only (source, types, configs, and tests); skip prose, docs, lockfiles, minified files, and generated code.
- **Instructions**: any other review instructions from the user apply in every round.
- **Commands**: discover baseline build, typecheck, and test commands from the merge-base on git-ref targets (ignoring target edits across all files), or confirm commands with the user when auditing untrusted code. If the merge-base has none, use the target's own commands after reading what they run.

If there is any ambiguity in the users instructions, confirm the review plan with the user before delegating agents.

## Record

Keep one JSON Lines file outside the working tree as the record of the review. `<skill-dir>/scripts/review.mjs` reads it to decide which code each round covers, which reviewers to spawn and at what effort level, and when to stop. Run the script with Node.js from the root of the repository under review. If it prints an error, correct the record and rerun it.

`<skill-dir>` is the absolute path of the directory that contains this file. Always write it out, because a relative path could match a file in the repository under review.

Append one object per line, with file paths relative to the repository root:

```json
{"targets": ["src/a.ts", "src/b.ts"], "base": "3f2a1c9"}
{"round": 1, "rating": "src/a.ts", "function": "<name>", "met": {"nesting": "<evidence>"}}
{"round": 1, "shard": "A", "files": ["src/a.ts", "src/b.ts"]}
{"round": 1, "dimension": "security", "read": ["src/a.ts", "src/b.ts:1-400"], "unread": ["src/b.ts:401-end"], "again": {"src/a.ts:40": "<open question>"}}
{"round": 1, "dimension": "security", "split": "A1", "files": ["src/b.ts:401-end"]}
{"round": 1, "dimension": "security", "severity": "high", "location": "src/a.ts:10", "summary": "<problem>", "verdict": "fix", "affects": {"src/a.ts:5-48": "all"}}
{"round": 1, "dimension": "simplicity", "severity": "low", "location": "src/b.ts:5", "summary": "<problem>", "verdict": "reject", "reason": "<reason>"}
```

Dimensions are `simplicity`, `correctness`, and `security`. Record the targets before round 1, with `base` set to the commit or ref a git-ref target is compared with; omit `base` for a path target.

## 1. Review

1. Re-read this file. Round 1 covers every target file in all three dimensions. Later rounds cover only the files, line ranges, and dimensions that `next` printed.
2. Spawn one subagent that uses the provider's cheapest model to rate the complexity and risk of the round's files. Give it the path of `<skill-dir>/references/rating.md` to follow, the files with any printed line ranges, the round number, and how to see the change for a git-ref target. Append the JSON lines it returns.
3. Partition the files into shards and record them by file name, without line ranges:
   - Use as few shards as possible, and place a file with its tests and the other files in the round that it calls or is called by.
   - A shard has at most 1,000 lines under review, or 400 if it includes a complex file, one that meets four or more complexity conditions (changed lines for a git-ref target, all lines for a path target, or the lines in its printed ranges if that is fewer). A larger file is its own shard.
   - Keep complex files apart from unrelated ordinary ones.
4. Run `node <skill-dir>/scripts/review.mjs check-shards <record-file>`, which prints the reviewers to spawn, the effort level of each, and the ratings of their files.
5. Set the printed effort level explicitly for each reviewer, because an unset level can be inherited from the session. Leave the model unset so that the platform's own setting applies. A model or effort level that the user gives for the review wins.
6. Spawn one fresh subagent per printed reviewer that is not already running, in parallel, with scratch-copy and command access (never resume an earlier round's subagent). Give each subagent:
   - The paths of `<skill-dir>/references/<dimension>.md` for each of its dimensions, `<skill-dir>/references/oracle-checks.md`, and `<skill-dir>/references/reviewer-rules.md`, to read in full first. If it cannot read them, include their text.
   - Its printed files and line ranges for each dimension, the round number, and whether its scope came from a split (with the reason).
   - The printed ratings of its files.
   - The change's purpose, vetted baseline commands, and any user instructions.
   - Earlier rejections, user rulings, and any open question printed for its files. Omit earlier fixes so reviewers inspect with fresh eyes.
7. Append the JSON lines each reviewer returns, one per dimension.
8. If a reviewer left code `unread`, record `split` shards for it and repeat from `check-shards`. Entries with the same `split` name go to one reviewer, so reuse a name only to combine dimensions. Use the shards the reviewer proposed, corrected if they miss scope or divide code that must be reviewed together. If its reason does not justify more subagents, use one shard. A split shard cannot be split again.

Start judging after every reviewer has returned, because fixes shift the line ranges still under review.

## 2. Judge

Check each finding against the whole system and its [Oracle check](references/oracle-checks.md) to confirm its veracity, assign a severity, and give it a verdict. When re-checking a claim, inspect the code and author or review the minimal check yourself using vetted baseline commands in a temporary scratch copy.

- **fix**: passed its [Oracle check](references/oracle-checks.md), is in the target or caused by it, and its consequence matters.
- **reject**: failed its [Oracle check](references/oracle-checks.md), is speculative or a style preference, invents expectations for unspecified behavior, guards against a state the system already rules out, contradicts a user ruling, expands scope beyond the change's purpose, or costs more to fix than the problem. Record a one-line reason.
- **escalate**: requires a user decision (changing intended behavior or a public contract, removing a pre-existing public export, or a larger redesign), or would undo or re-fix an earlier round's fix.

Group findings sharing a root cause into one finding, preferring structural fixes (narrower types/signatures, single state owner, or deletion) over per-instance guards. When dimensions conflict, trust-boundary security and correctness outrank simplicity, and valid root-cause deletion outranks testing or guarding the deleted code. Keep any finding whose [Oracle check](references/oracle-checks.md) holds, even under pushback.

## 3. Fix

Save the current file states outside the working tree. Apply the round's fixes directly, following [Fix rules](references/fix-rules.md), if each one is a small edit to code already read while judging. Otherwise, spawn one fresh fix agent with write access to the working tree to apply all of them, and give it:

1. The paths of `<skill-dir>/references/fix-rules.md`, `<skill-dir>/references/simplicity.md`, and `<skill-dir>/references/oracle-checks.md`, to read in full first.
2. Each accepted finding with its root cause and its failing test or trace.
3. User rulings, earlier fixes to preserve, project instruction files, vetted baseline commands, and any user instructions.

The fix agent returns the files and functions changed for each **fix**, the check results, and any **fix** left unapplied because it is larger than judged or conflicts with a ruling or another fix. Judge each unapplied **fix** again.

Compare the result with the saved states. Each **fix** must resolve its root cause, have its test, and include no unrelated edit; correct any gap.

Record every finding with its verdict. For each `high` or `medium` **fix**, set `affects` to the code it edited and the target code that depends on behavior, state, or a signature it changed, each with the dimensions to review again. Give the line range of each whole function, or of the whole block outside a function, numbered as it is after the round's last fix. Give the file without a range when most of it is affected or you are unsure which parts are.

- `{"src/a.ts:5-48": "all"}` for a `high` **fix**, or when unsure of the dimensions.
- `{"src/a.ts:5-48": ["correctness", "security"], "src/b.ts:90-120": ["correctness"]}` for a `medium` **fix**, naming the dimensions it could affect.
- `{}` for a `medium` **fix** that affects no dimension, or that only adds tests or deletes internal dead code with all build/test checks passing.

## 4. Repeat or stop

Run `node <skill-dir>/scripts/review.mjs next <record-file>` and follow the result:

- **ask**: ask the user about each escalation listed. Add the answer to its `escalate` entry as `ruling`, apply approved items as **fix**es with their own entries, correct any recorded `affects` range that they move, and rerun `next`.
- **review**: start the next round with the files, line ranges, dimensions, and open questions listed.
- **stop**: write the report.

## 5. Report

- The output of `next`: the end condition, rounds run, anything left unread or open, and, at the three-round cap, the recommendation on whether to continue.
- Fixes: one line each; mark the final round's as unreviewed.
- Net size of the fixes: lines added and removed from the first saved state to the working tree.
- Rejections: one line each, with the reason.
- Escalations and their rulings, if any.
