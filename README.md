# triple-threat

An agent skill that runs critical, practical code reviews and fixes in rounds. Each round, the orchestrating agent dispatches fresh subagents in parallel across three dimensions, and each reviewer verifies its candidates in a temporary scratch copy before reporting them:

- **Simplicity**: dead code, over-wide internal signatures, defensive bloat for impossible states, premature abstractions, and duplicate logic—verified by caller checks and passing builds/tests after deletion.
- **Correctness and design**: subtle bugs, contract mismatches, realistic performance bottlenecks, UI accessibility, public-interface test gaps, and layering flaws—verified by failing reproduction tests and mutation checks.
- **Security**: exploitable issues with a reachable attack path—verified by isolated reproductions or concrete attacker-to-sink traces.

When the subagents finish, the orchestrating agent:
- checks each finding and its verification against the whole system
- groups shared root causes and resolves cross-dimension conflicts
- fixes accepted issues at their root cause and drops unjustified downstream guards
- re-reads the skill file and runs another round on any shard that has not cleared (all three dimensions after a high-severity fix touching it; affected dimensions otherwise), passing only prior rejections and user rulings so reviewers keep fresh eyes

The loop pauses when a finding needs a user decision, and stops after four rounds or when all shards clear (no high-severity fixes touching a shard and either no medium-severity fixes, only test-addition or internal dead-code deletion medium fixes with checks passing, or fixes affecting no dimension). Style preferences and non-code files are ignored.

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

Large targets are partitioned along module boundaries into parallel shards that clear independently across rounds. Plain-language instructions after the target apply to every round, for example:

```text
/triple-threat src focus on public API compatibility
```

## Requirements

An agent that runs subagents in parallel with command and temporary scratch access, such as Claude Code or Codex.

## License

[MIT](LICENSE)
