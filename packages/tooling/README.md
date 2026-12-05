<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The lint, format and test tooling of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/tooling" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/tooling.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/tooling.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/tooling" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/tooling.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/tooling.svg" alt="Node Version" /></a>
</p>

## Description

The ESLint, Prettier and Jest setup of an [Appweaver](https://github.com/lmatosevic/appweaver) project, released with
the framework: the tools are dependencies of this package, so a project has one dev dependency instead of every package
of its lint, format and test tooling, at the versions the framework is tested with.

A project created with `npm create @appweaver` has it as a dev dependency, already configured:

| Entry point                   | Holds                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `@appweaver/tooling/eslint`   | `eslintConfig({ rootDir, runtime?, ignores? })`, the flat config of `eslint.config.mjs`      |
| `@appweaver/tooling/prettier` | The Prettier config, `"prettier": "@appweaver/tooling/prettier"` in `package.json`           |
| `@appweaver/tooling` (Jest)   | The Jest preset on Node, `"preset": "@appweaver/tooling"` in `jest.config.json` (SWC, JUnit) |

```js
// eslint.config.mjs
import { eslintConfig } from '@appweaver/tooling/eslint';

export default eslintConfig({ rootDir: import.meta.dirname });
```

The `weaver` commands run the tools of this package, resolved from it wherever the package manager placed them
(`toolBin`), so the project's scripts need no binary of their own:

```bash
npx weaver lint [--fix] [patterns...]       # ESLint, the project by default
npx weaver format [--check] [patterns...]   # Prettier, ./**/*.ts by default
npx weaver test [--e2e] [--coverage]        # Jest on Node, bun test on Bun
```

Without the package, `weaver lint`, `weaver format` and `weaver test` (on Node) exit with 1, naming the install command:

```bash
npm install --save-dev @appweaver/tooling
```
