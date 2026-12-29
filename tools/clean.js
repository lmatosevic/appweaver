const fs = require('fs');

// Removes the files and directories given as arguments with everything in
// them, a glob pattern with all it matches. A path that does not exist is left
// as it is, and a busy one is tried again, as on Windows while a process still
// holds it.

for (const target of process.argv.slice(2)) {
  const paths = /[*?[\]{}]/.test(target) ? fs.globSync(target) : [target];
  for (const path of paths) {
    fs.rmSync(path, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100
    });
  }
}
