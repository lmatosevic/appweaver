// Loads the variables of the .env file, i.e. the tokens of a release, keeping
// the ones the environment already has. Without the file there is nothing to
// load, as in a workflow.

try {
  process.loadEnvFile();
} catch {
  // no .env file
}
