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
