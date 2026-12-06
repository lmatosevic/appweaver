# Releasing new versions

How a release of the packages is made. The commit conventions are also in `AGENTS.md`.

The project uses **semantic-release** with conventional commits to automate versioning, changelog generation, and npm
publishing.

## Release workflow

The `Release` workflow (`.github/workflows/release.yml`) runs it by hand from the Actions page of GitHub, on `main`
only, with the `NPM_TOKEN` secret of the repository (a granular token bypassing 2FA) and the `GITHUB_TOKEN` of the
workflow; its `dry-run` input prints the next version without releasing it. It first runs every job of the `CI`
workflow (`.github/workflows/ci.yml`, called with `workflow_call`) on the commit it releases, a dry run included, and
releases only once they all pass, so a commit whose CI failed or never finished is never published. Locally:

```bash
# From the repository root:
npm run release
```

This runs the following steps automatically:

1. **`prerelease`** — checks the tokens (`tools/check-tokens.js`), then runs `npm run build -- --sourceMap false` to
   produce fresh `dist/` output for all packages.
2. **Commit analysis** (`@semantic-release/commit-analyzer`) — determines the next version (`patch` / `minor` / `major`)
   from commit messages since the last tag.
3. **Release notes** (`@semantic-release/release-notes-generator`) — builds human-readable notes.
4. **Changelog** (`@semantic-release/changelog`) — appends notes to `CHANGELOG.md`.
5. **Version bump** (`@semantic-release/npm`, no publish) — updates `version` in the root `package.json` and in the
   `package.json` of every published package, listed in `release.config.js` (and `tools/lock-samples.js`): `core`,
   `common`, `ai`, `openai`, `data`, `web`, `redis`, `bullmq`, `cron`, `nodemailer`, `twilio`, `opentelemetry`,
   `realtime`, `mcp`, `payments`, `stripe`, `blockchain`, `ethereum`, `handlebars`, `sharp`, `skill`, `testing`,
   `tooling`, `cli`, `client` and `create`.
6. **Package copy** (`@semantic-release/exec`) — runs `node ./tools/copy-packages.js` to sync built packages into
   `node_modules/@appweaver`.
7. **Publish** (`@semantic-release/exec`) — publishes each package's `dist/` directory to the npm registry with
   `node ./tools/publish-package.js <package> <version>` (a Node script, since semantic-release runs its commands with
   `cmd.exe` on Windows), every package after the ones it depends on, skipping a version the registry already has, so a
   release failing halfway publishes the remaining packages when run again:
   ```bash
   cd packages/common/dist     && npm publish
   cd packages/core/dist       && npm publish
   cd packages/ai/dist         && npm publish
   cd packages/openai/dist     && npm publish
   cd packages/data/dist       && npm publish
   cd packages/web/dist        && npm publish
   cd packages/redis/dist      && npm publish
   cd packages/bullmq/dist     && npm publish
   cd packages/cron/dist       && npm publish
   cd packages/nodemailer/dist && npm publish
   cd packages/twilio/dist     && npm publish
   cd packages/opentelemetry/dist && npm publish
   cd packages/realtime/dist   && npm publish
   cd packages/mcp/dist        && npm publish
   cd packages/payments/dist   && npm publish
   cd packages/stripe/dist     && npm publish
   cd packages/blockchain/dist && npm publish
   cd packages/ethereum/dist   && npm publish
   cd packages/handlebars/dist && npm publish
   cd packages/sharp/dist      && npm publish
   cd packages/skill/dist      && npm publish
   cd packages/testing/dist    && npm publish
   cd packages/tooling/dist    && npm publish
   cd packages/create/dist     && npm publish
   cd packages/cli/dist        && npm publish
   cd packages/client/dist     && npm publish
   ```
8. **Git commit** (`@semantic-release/git`) — commits the updated `package.json` files and `CHANGELOG.md` with a chore
   commit, then tags the release, and `@semantic-release/github` creates the GitHub release,
   without commenting on the released pull requests and issues (`successComment: false`).
9. **Sample lockfiles** (`@semantic-release/exec`) — once the packages are published, runs
   `node ./tools/lock-samples.js <version> --commit`, which raises the `@appweaver/*` ranges of the samples to
   `^<version>`, pins their lockfile entries to the built `dist` manifests and their `npm pack` integrity (the exact
   published tarballs), adds the entries of the released packages a sample needs but its lockfile lacks (a package
   published for the first time, with the root workspace of `bun.lock`), lets npm and Bun resolve the rest of the tree,
   and commits the changes separately, since the
   release commit is made before the packages are published. The registry is never asked for the new release, so there
   is no wait for it to propagate.
10. **`postrelease`** — runs `git push --follow-tags` to push the commits and tag to the remote.

## Registry

All packages are published to the public @appweaver organization npm registry:

```
https://www.npmjs.com/package/@appweaver
```

Ensure your environment has a valid `NPM_TOKEN`, with the right to publish and create the packages of the scope, and a
`GITHUB_TOKEN` (or `GH_TOKEN`) for the GitHub release, before running a release; `tools/check-tokens.js` stops the
release when either one is missing or rejected.

## Commit message conventions

`semantic-release` derives the version bump from commit prefixes:

| Prefix                                            | Version bump |
| ------------------------------------------------- | ------------ |
| `fix:`                                            | patch        |
| `feat:`                                           | minor        |
| `feat!:` / `BREAKING CHANGE` footer               | major        |
| `chore:`, `docs:`, `style:`, `refactor:`, `test:` | no release   |

Never add attribution trailers or footers (`Co-Authored-By`, `Claude-Session`, `Generated with ...`) to commit messages
or pull request descriptions: semantic-release copies the commit messages into `CHANGELOG.md` and the release notes.
