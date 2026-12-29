// Gives the relative imports of the client's ESM output their files (`./user` -> `./user.js`), which Node needs
const path = require('node:path');

// The resolver of the built CLI, which is not there before the build
const { resolvePathAliases } = require(
  path.join(
    __dirname,
    '..',
    'packages',
    'cli',
    'dist',
    'utils',
    'path-alias-util.js'
  )
);

resolvePathAliases(
  path.join(__dirname, '..', 'packages', 'client', 'tsconfig.esm.json'),
  {
    fullPaths: true
  }
).catch((error) => {
  console.error(error);
  process.exit(1);
});
