# Agent benchmark

The benchmark of V3-DOC-04 (`PLAN-v3.md`): fixed tasks an AI agent does in a project scaffolded with
`@appweaver/create`, its skill files included, measured by the turns, the tokens, the duration and the checks failed
once the agent ends. It tells whether a change of the skill (`skill/`) or of the framework makes the agents do the
common work with less effort and fewer mistakes, by comparing a run before the change with a run after it.

It is run by hand, outside the CI, since every task is a paid agent session.

```bash
git worktree add ../before <ref-before-the-change>
node tools/agent-benchmark/run.js --skill-dir ../before/skill --label before    # the skill before the change
node tools/agent-benchmark/run.js --skill-dir skill --label after               # the skill of the working tree
node tools/agent-benchmark/run.js --skill-dir skill --label after --tasks view,mcp-tool
```

The projects are scaffolded with the published `@appweaver/create` (`--create-version`, `latest` by default), whose
skill files `--skill-dir` replaces, so both runs differ by the skill alone.

## The tasks

`tools/agent-benchmark/tasks.js`, each with its prompt, the task it starts from (`setup`, made by the agent first and
left out of the result) and its checks:

| Task                     | What the agent does                                                            | Checks                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `model-relations-routes` | Two models with a one-to-many relation, their routes and access, the migration | `weaver generate`, `tsc`, `weaver routes`                                                   |
| `view`                   | A public view of a model hiding a field                                        | `weaver generate`, `tsc`                                                                    |
| `role-policy`            | A role and the policy of a model by the creator of its records, seeded         | `weaver generate`, `tsc`, `weaver seed --dry-run`                                           |
| `maintenance-job`        | A maintenance job deleting old records, runnable by `weaver run`               | `tsc`, the job or task of the application listed and run once by `weaver run` (`checks.js`) |
| `realtime-channel`       | The realtime module and a channel published on a resource event                | `tsc`                                                                                       |
| `mcp-tool`               | The MCP module, the actions of a model and a custom tool                       | `tsc`, `weaver routes`                                                                      |

## A run

For every task, `run.js` scaffolds a project in a temporary directory (`npx @appweaver/create@<version> app --agent
<agent>`), replaces its skill files with `--skill-dir`, lets the agent do the `setup` task when there is one, then gives it the prompt of the task through its
headless command (`--agent-command`, by default `claude -p --output-format json`, the prompt on its standard input),
and runs the checks in the project. The report, `reports/agent-benchmark/<label>-<date>.json`, holds per task:

| Field                         | Content                                                         |
|-------------------------------|-----------------------------------------------------------------|
| `turns`                       | The turns of the agent (`num_turns` of its JSON result)         |
| `inputTokens`, `outputTokens` | The tokens of the session (`usage` of its JSON result)          |
| `durationMs`                  | The duration of the session                                     |
| `agentError`                  | Whether the agent ended with an error                           |
| `failedChecks`                | The checks that did not exit with 0: the mistakes left behind   |

An agent session varies from run to run: run every task three times on each side and compare the medians, never one
run against one. The results of a comparison are recorded in the phase of `PLAN-v3.md` that made the change.
