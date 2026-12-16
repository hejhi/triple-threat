# triple-threat

An agent skill that runs critical, practical code reviews and fixes in rounds. Each round, the orchestrating agent dispatches fresh subagents to cover three dimensions, and each reviewer verifies its candidates in a temporary scratch copy before reporting them:

- **Simplicity**: dead code, over-wide internal signatures, defensive bloat for impossible states, premature abstractions, and duplicate logic—verified by caller checks and passing builds/tests after deletion.
- **Correctness and design**: subtle bugs, contract mismatches, realistic performance bottlenecks, UI accessibility, public-interface test gaps, and layering flaws—verified by failing reproduction tests and mutation checks.
- **Security**: exploitable issues with a reachable attack path—verified by isolated reproductions or concrete attacker-to-sink traces.

When the subagents finish, the orchestrating agent:
- checks each finding and its verification against the whole system
- groups shared root causes and resolves cross-dimension conflicts
- fixes accepted issues at their root cause, or sends them to one fix agent when they go beyond small edits, then checks the resulting diff against each finding
- re-reads the skill file and runs another round on the files that still need review (all three dimensions after a high-severity fix; affected dimensions otherwise), passing only prior rejections, user rulings, and open questions so reviewers keep fresh eyes

Each round narrows to the files a high- or medium-severity fix edited, the target files that depend on code such a fix changed, and any files a reviewer left unread or marked for a second look with a specific open question. Medium fixes that affect no dimension, or that only add tests or delete internal dead code with checks passing, do not extend the review. Reviewers are told these rules.

The number of reviewers scales with the code under review. Files are divided into shards of up to 1,000 lines, and complex files get their own shards of up to 400 lines. In the first round, a shard of up to 400 lines gets one reviewer for all three dimensions, and a larger one gets a reviewer per dimension. In later rounds, each shard gets one reviewer for the dimensions its files still need.

A file is complex if one of its functions meets at least four of [seven conditions](skills/triple-threat/references/rating.md): mixed levels of abstraction, reliance on other files, indirection, branching, chained calculations, side effects, and nesting. The provider's cheapest model rates the complexity and risk of the files each round, and reviewers receive the ratings of their files as a guide to where to start.

Reviewers run on the model your platform uses for subagents, usually the session's model, at an effort level that depends on the risk of the shard. Code that is complex, involves security, concurrency, or possible data loss, or had a high-severity fix in the previous round is reviewed at high effort. Other code is reviewed at medium effort, whatever the session's effort level is.

To set a model or effort level yourself, for example to save cost, say so in the instructions. If the platform cannot set effort per subagent, its own setting applies.

[A script](skills/triple-threat/scripts/review.mjs) applies the bookkeeping rules from a JSON Lines record of the review: it checks that every file is rated, assigned, and marked, lists the reviewers to spawn and their effort levels, selects the next round's files, and decides when to stop. The agents judge findings, severity, and what each fix affects.

A reviewer whose scope proves too large or complex can propose smaller shards, including parts of one file. The orchestrating agent approves, adjusts, or denies the split, and fresh reviewers finish that scope in the same round.

The loop pauses when a finding needs a user decision, and stops after three rounds or when no files still need review. Style preferences, non-code files, lockfiles, minified files, and generated code are ignored.

When the loop stops at three rounds, the report recommends whether to continue. The script scores each round's accepted fixes (high 10, medium 3, low 1). It recommends continuing if the last round fixed a high-severity finding, or scored at least 5 with no more rejections than fixes; otherwise it recommends stopping and names the round where returns diminished.

Note: Any changes made stay uncommitted.

## Install

```sh
npx skills add hejhi/triple-threat
```

## Usage

```text
/triple-threat              # code changes since the default branch, including uncommitted files
/triple-threat <path>       # code files under a path
/triple-threat <git-ref>    # code changes since a ref, including uncommitted files
```

Related files and their tests are reviewed together. Plain-language instructions after the target apply to every round, for example:

```text
/triple-threat src focus on public API compatibility
```

## Requirements

An agent that runs subagents in parallel with command and temporary scratch access, such as Claude Code or Codex. Node.js 18 or later is also required, and git for reviewing changes rather than a path.

## License

[MIT](LICENSE)
