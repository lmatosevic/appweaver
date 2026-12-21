<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The AI agent skill of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/skill" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/skill.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/skill.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/skill" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/skill.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/skill.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/skill` is the AI agent skill of [Appweaver](https://github.com/lmatosevic/appweaver): the documentation a
coding agent (Claude Code, Codex, Cursor, Copilot, ...) reads to work on an Appweaver project. It holds `SKILL.md`,
the framework guidelines (`GUIDELINES.md`) and the reference of every module, and is released with the framework, so
the skill of a project always matches its installed framework version.

## Installation

```sh
npm install --save-dev @appweaver/skill
npx weaver skill sync
```

A project created with `npm create @appweaver` already has it as a dev dependency, its files copied for the agent of
`--agent`.

## Usage

`weaver skill sync` copies the skill into the `skills/appweaver/` of every agent directory the project has (`.claude`,
`.agents`, `.github`, `.junie`, `.kiro`, `.pi`, `.opencode`), replacing the files of the previous version, and
`weaver upgrade` runs it after upgrading the packages:

```sh
npx weaver skill sync             # copy the skill files of the installed version
npx weaver skill sync --dry-run   # print the directories that would be written
npx weaver upgrade                # upgrade the @appweaver/* packages, then sync the skill
```

The `AGENTS.md` or `CLAUDE.md` at the root of the project is a stub of the project's own, referencing the
`GUIDELINES.md` of the skill. It holds the instructions of the project and is never overwritten.

## Documentation

- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the skill itself, the index of its references
- [CLI reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/cli.md) – `weaver skill sync` and `weaver upgrade`
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package

## License

Appweaver is [MIT licensed](LICENSE).
