# triple-threat

An agent skill for orchestrating rounds of code reviews and fixes.

An orchestrating agent divvies up code into logical groups before dispatching subagents to review them. Each group of code receives a review across three dimensions:

- **Simplicity**: dead code, over-wide internal signatures, defensive bloat for impossible states, premature abstractions, and duplicate logic—verified by caller checks and passing builds/tests after deletion.
- **Correctness and design**: subtle bugs, contract mismatches, realistic performance bottlenecks, UI accessibility, public-interface test gaps, and layering flaws—verified by failing reproduction tests and mutation checks.
- **Security**: exploitable issues with a reachable attack path—verified by isolated reproductions or concrete attacker-to-sink traces.

Subagents must prove any findings in a temporary scratch copy in order to report an issue. When the subagents finish, the orchestrating agent:

- checks each finding and its verification against the larger system
- groups shared root causes and resolves cross-dimension conflicts
- fixes accepted issues at their root cause, or delegates to a fix agent when they go beyond small edits, verifying the result after

After a review round is complete, the orchestrating agent runs a narrower round (if applicable, determined by rules), using fresh subagents each time so as not to bias results with context.

Rounds are narrowed by first excluding reviewed code that had no findings, while including:

- functions that had high- or medium-severity fixes applied
- code that depends on such a fix
- files a reviewer left unread or marked for a second look with open questions

Note: for simple code reviews (under 400 lines), the orchestrator runs a single agent to review across each dimension. Over that, it assigns a subagent per dimension (three agents), per shard. The same rule applies every round, so later rounds use fewer agents as the code under review shrinks.

Complexity of code determines the subagent model effort (medium or high, it always uses the default model unless you specify otherwise). Complexity criteria is evaluated by [seven conditions](skills/triple-threat/references/rating.md): 

- mixed levels of abstraction
- reliance on other files
- indirection
- logic branching
- chained calculations
- side effects
- nesting

The orchestrator assigns the provider's cheapest model to determine complexity and risk of the files each round.

Reviewers run on the model your platform uses for subagents, usually the session's model, at an effort level that depends on the complexity and risk of the shard. Code that is high risk, such as involving security, concurrency, or possible data loss, or had a high-severity fix in the previous round is automatically assigned a high effort reviewer. Other code is reviewed at medium effort.

To set a model or effort level yourself, for example to save cost, just say so in the instructions.

Subagents may escalate issues to the orchestrator, who may escalate to the user for a decision as well. Rounds are capped at 3, or when no files still need review. Non-code files, lockfiles, minified files, and generated code are ignored.

When the loop stops at three rounds, the orchestrator provides a report and recommends whether to continue. It generally recommends continuing if the final round had a high-severity finding that was fixed, or if there were many findings still present. There's also a script to help the orchestrator determine whether the rounds have reached diminishing returns.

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

An agent that runs subagents in parallel with command and temporary scratch access, such as Claude Code or Codex. Node.js and git are generally required, though I am sure you can have the agents work around them if you ask nicely.

## License

[MIT](LICENSE)
