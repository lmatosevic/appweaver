/** The description of the `--json` option, the same on every command. */
export const JSON_OPTION_DESCRIPTION =
  'Print the output as JSON on stdout, for scripts and AI agents.';

/**
 * Prints a value as the JSON output of a command, on one line so a script reads it whole.
 *
 * @param {unknown} value - The output of the command.
 */
export function printJson(value: unknown): void {
  console.log(JSON.stringify(value));
}

/**
 * Builds the report of a command printing JSON, writing whatever is printed meanwhile (the `console.log` of an
 * application file or a task file loaded) to stderr, so stdout holds the JSON document alone.
 *
 * @param {Function} build - Builds the report.
 * @return {Promise<T>} The report.
 */
export async function buildJsonReport<T>(
  build: () => T | Promise<T>
): Promise<T> {
  const { log, info, debug } = console;
  console.log = console.info = console.debug = console.error;
  try {
    return await build();
  } finally {
    Object.assign(console, { log, info, debug });
  }
}
