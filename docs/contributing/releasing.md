# Releasing new versions

How a release of the packages is made. The commit conventions are also in `AGENTS.md`.

The project uses **semantic-release** with conventional commits to automate versioning, changelog generation, and npm
publishing.

## Release workflow

The `Release` workflow (`.github/workflows/release.yml`) runs it by hand from the Actions page of GitHub, on `main`
only. It publishes as a trusted publisher of npm, with OIDC instead of a token (see
[Trusted publishing](#trusted-publishing)), and has two inputs:

- `dry-run` prints the next version without releasing it.
- `stage` stages the packages instead of publishing them (see [Staged releases](#staged-releases)).

It first runs every job of the `CI` workflow (`.github/workflows/ci.yml`, called with `workflow_call`) on the commit it
releases, a dry run included, and releases only once they all pass, so a commit whose CI failed or never finished is
never published.

It then runs `npm run release`, which runs the following steps automatically:

1. **`prerelease`** — checks the tokens (`tools/check-tokens.js`), then runs `npm run build -- --sourceMap false` to
   produce fresh `dist/` output for all packages.
2. **Commit analysis** (`@semantic-release/commit-analyzer`) — determines the next version (`patch` / `minor` / `major`)
   from commit messages since the last tag.
3. **Release notes** (`@semantic-release/release-notes-generator`) — builds human-readable notes.
4. **Changelog** (`@semantic-release/changelog`) — appends notes to `CHANGELOG.md`.
5. **Version bump** (`@semantic-release/npm`, no publish) — updates `version` in the root `package.json` and in the
   `package.json` of every published package, listed in `release.config.js` (and `tools/lock-samples.js`): `core`,
   `common`, `ai`, `openai`, `data`, `web`, `redis`, `bullmq`, `cron`, `nodemailer`, `twilio`, `opentelemetry`,
   `realtime`, `mcp`, `payments`, `stripe`, `blockchain`, `ethereum`, `messaging`, `imap`, `slack`, `handlebars`, `sharp`, `ffmpeg`, `skill`, `testing`,
   `tooling`, `cli`, `client` and `create`.
6. **Package copy** (`@semantic-release/exec`) — runs `node ./tools/copy-packages.js` to sync built packages into
   `node_modules/@appweaver`.
7. **Git commit** (`@semantic-release/git`) — commits the updated `package.json` files and `CHANGELOG.md` with a chore
   commit, then semantic-release tags the release and pushes both, before anything is published.
8. **Publish** (`@semantic-release/exec`) — publishes each package's `dist/` directory to the npm registry with
   `node ./tools/publish-package.js <package> <version>` (a Node script, since semantic-release runs its commands with
   `cmd.exe` on Windows), every package after the ones it depends on, skipping a version the registry already has (see
   [A release failing halfway](#a-release-failing-halfway)):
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
   cd packages/messaging/dist  && npm publish
   cd packages/imap/dist       && npm publish
   cd packages/slack/dist      && npm publish
   cd packages/handlebars/dist && npm publish
   cd packages/sharp/dist      && npm publish
   cd packages/ffmpeg/dist     && npm publish
   cd packages/skill/dist      && npm publish
   cd packages/testing/dist    && npm publish
   cd packages/tooling/dist    && npm publish
   cd packages/create/dist     && npm publish
   cd packages/cli/dist        && npm publish
   cd packages/client/dist     && npm publish
   ```
   Then `@semantic-release/github` creates the GitHub release, without commenting on the released pull requests and
   issues (`successComment: false`).
9. **Sample lockfiles** (`@semantic-release/exec`) — once the packages are published, runs
   `node ./tools/lock-samples.js <version> --commit`, which raises the `@appweaver/*` ranges of the samples to
   `^<version>`, pins their lockfile entries to the built `dist` manifests and their `npm pack` integrity (the exact
   published tarballs), adds the entries of the released packages a sample needs but its lockfile lacks (a package
   published for the first time), lets npm and Bun resolve the rest of the tree, and commits the changes separately,
   since the release commit is made before the packages are published. The registry is never asked for the new release,
   so there is no wait for it to propagate. Bun trusts the entries of `bun.lock` and never resolves an outdated one
   again, so when the lockfile lacks a version the releases need, the script resolves its packages from scratch in a
   temporary workspace of the built manifests. Never change a version in a lockfile by hand: it keeps the integrity
   hash of the old version, which only fails on a clean install.
10. **`postrelease`** — runs `git push --follow-tags` to push the commits and tag to the remote.

## Trusted publishing

Every package has a trusted publisher on npm: the `release.yml` workflow of `lmatosevic/appweaver`, allowed to run
`npm publish` and `npm stage publish`. npm exchanges the OIDC token of the workflow (`id-token: write`) for a short-lived
one and adds the provenance of the package, so a direct release uses no stored token. Renaming the workflow or the
repository breaks it until every package is registered again.

```bash
# Needs npm login with 2FA, a token is rejected
npm trust list @appweaver/<package>

# Registers a package, which must exist on npm. An existing registration is removed first with
# npm trust revoke @appweaver/<package> --id <trust-id>
npm trust github @appweaver/<package> --file release.yml --repo lmatosevic/appweaver --allow-publish --allow-stage-publish
```

A new registration expires unless its first publish succeeds within 2 days, and npm does not validate it when it is saved.
Check that a release used it by its provenance, which a package published with a token lacks:

```bash
npm view @appweaver/<package> dist.attestations.url
```

The `NPM_TOKEN` secret is still needed: `tools/check-tokens.js` checks it, it lists the staged packages, and it stages a
package without a trusted publisher. It is a granular token of the `@appweaver` scope with the **Read and write (stage
only)** permission, so it cannot publish a version on its own. npm removes publishing directly with a token in January 2027.

## Staged releases

With the `stage` input of the workflow (`NPM_STAGE=true` locally), `tools/publish-package.js` runs `npm stage publish`
instead of `npm publish`: the registry keeps every package hidden until a maintainer approves it with 2FA. Use it for a
release to inspect first, such as a major version.

1. Run the `Release` workflow with `stage` checked.
2. Inspect the packages in the **Staged Packages** tab of the npm account settings, or with `npm stage list` and
   `npm stage download <stage-id>`.
3. Approve all of them in that tab, or one at a time with `npm stage approve <stage-id>`, in the publish order of
   `release.config.js`, since the packages depend on each other.

Only the packages wait for the approval. The release commit, the tag, the GitHub release and the lockfiles of the
samples are pushed by the workflow, so the samples cannot be installed until the packages are approved, and a rejected
version keeps its tag and its changelog entry.

A version already staged is skipped like a published one, but only with an `NPM_TOKEN`, since OIDC cannot list the staged
packages; without one the registry rejects the duplicate.

## Publishing a new package

A package has no trusted publisher until it exists on npm, so a direct release fails on it, after the tag is pushed.
Add it to `release.config.js` and `tools/lock-samples.js`, then release it for the first time in one of two ways:

- **Staged**, with no manual publish: run the `Release` workflow with `stage` checked and approve every package. The new
  one is staged with the `NPM_TOKEN`, which must cover the whole `@appweaver` scope. npm creates it with a public
  `0.0.0-stage` placeholder, and its first version stays hidden until the approval.
- **By hand**, to keep the release direct: after `npm run build` and `npm login`, run `npm publish` in
  `packages/<package>/dist`, which publishes the current version of the repository with 2FA.

Then register its [trusted publisher](#trusted-publishing) right before the next release, since the registration expires
after 2 days: after a staged first release it can wait until then, after a manual one the release follows at once.

## A release failing halfway

The release commit and the tag are pushed before the packages are published, so running the workflow again finds nothing
to release. To publish the remaining packages, before anything else is merged to `main`:

1. Fix the cause, i.e. the trusted publisher of the package it failed on.
2. Delete the tag: `git push origin :refs/tags/v<version>`, and `git tag -d v<version>` locally.
3. Run the `Release` workflow again, with the same `stage` input. It computes the same version, and skips the packages
   already published or staged.
4. Remove the second entry of the version from `CHANGELOG.md`.

## Registry

All packages are published to the public @appweaver organization npm registry:

```
https://www.npmjs.com/package/@appweaver
```

A release needs a valid `NPM_TOKEN` and a `GITHUB_TOKEN` (or `GH_TOKEN`) for the GitHub release;
`tools/check-tokens.js` stops it when either one is missing or rejected. The workflow has both. OIDC works only in the
workflow, so a release run locally is a dry run (`npm run release -- --dry-run`) or a staged one (`NPM_STAGE=true`).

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
