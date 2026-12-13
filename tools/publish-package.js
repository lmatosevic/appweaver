require('dotenv/config');

const path = require('path');
const { spawnSync } = require('child_process');
const { moduleName, packagesDir, distDir } = require('./constants');

// Publishes the built package, skipping a version the registry already has, so
// a release failing halfway publishes the remaining packages when run again.
// Written in Node rather than as a shell line, since semantic-release runs its
// commands with cmd.exe on Windows.
//
// With NPM_STAGE=true it stages the package instead, hidden on the registry
// until a maintainer approves it with 2FA.
//
//   node tools/publish-package.js common 2.0.0

const [pkg, version] = process.argv.slice(2);

if (!pkg || !version) {
  console.error('Usage: node tools/publish-package.js <package> <version>');
  process.exit(1);
}

const name = `${moduleName}/${pkg}`;
const cwd = path.join(packagesDir, pkg, distDir);
const stage = process.env.NPM_STAGE === 'true';

// npm view prints nothing (or fails with E404) for a version not published
const view = npm(['view', `${name}@${version}`, 'version'], {
  cwd,
  encoding: 'utf8'
});
if (view.status === 0 && view.stdout.trim()) {
  console.log(`${name}@${version} is already published, skipping`);
  process.exit(0);
}

if (stage && isStaged()) {
  console.log(`${name}@${version} is already staged, skipping`);
  process.exit(0);
}

const publish = npm(stage ? ['stage', 'publish'] : ['publish'], {
  cwd,
  stdio: 'inherit'
});
process.exit(publish.status ?? 1);

/**
 * Whether the version waits for its approval, which npm view does not show.
 * Listing needs a token, OIDC is not enough: without one the version counts as
 * not staged, and the registry rejects a duplicate.
 */
function isStaged() {
  const list = npm(['stage', 'list', name, '--json'], {
    cwd,
    encoding: 'utf8'
  });
  return (
    list.status === 0 &&
    JSON.parse(list.stdout).some((item) => item.version === version)
  );
}

/**
 * Runs npm synchronously. On Windows, npm is a script run through the shell,
 * which takes the command as a single line of arguments without spaces.
 */
function npm(args, options) {
  if (process.platform === 'win32') {
    return spawnSync(['npm', ...args].join(' '), { ...options, shell: true });
  }
  return spawnSync('npm', args, options);
}
