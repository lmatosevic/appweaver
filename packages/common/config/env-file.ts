import { ConfigurationError, ErrorCode } from '../errors';

// A variable of a `.env` file, read by the grammar of dotenv: `KEY=value`, `KEY: value` or `export KEY=value`, the
// value in single, double or backtick quotes, over several lines too, or as the text up to a comment
const LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

// The quotes around a value
const QUOTED = /^(['"`])([\s\S]*)\1$/gm;

// A reference to a variable, `${NAME}` or `$NAME`, none when escaped as `\$`
const REFERENCE = /(?<!\\)\${([^{}]+)}|(?<!\\)\$([A-Za-z_][A-Za-z0-9_]*)/g;

// What follows the name of a reference: the text taken when the variable is set (`+`) or not set (`-`)
const OPERATOR = /(:\+|\+|:-|-)/;

// The references one value may expand and the length it may grow to, which only variables referring to each other
// without an end go beyond
const MAX_EXPANSIONS = 1000;
const MAX_LENGTH = 1_000_000;

/**
 * Parses the content of a `.env` file into its variables. A line that declares none is skipped, a later variable of
 * a name replaces an earlier one, and only a value in double quotes has its `\n` and `\r` read as line breaks.
 *
 * @param {string} source - The content of the file.
 * @return {Record<string, string>} The variables of the file, in its order.
 */
export function parseEnvFile(source: string): Record<string, string> {
  const variables: Record<string, string> = {};

  for (const [, key, raw = ''] of source
    .replace(/\r\n?/g, '\n')
    .matchAll(LINE)) {
    const text = raw.trim();
    const value = text.replace(QUOTED, '$2');

    variables[key] = text.startsWith('"')
      ? value.replace(/\\n/g, '\n').replace(/\\r/g, '\r')
      : value;
  }

  return variables;
}

/**
 * Expands the `$NAME` and `${NAME}` references of the variables of the `.env` files, each to a variable of the
 * environment or to one of the file before it. `${NAME:-text}` takes the text for an unset or empty variable and
 * `${NAME:+text}` for a set one, an unset reference is an empty string, and `\$` is a `$` that starts none. A
 * variable the environment holds another value of is that value, unexpanded.
 *
 * @param {Record<string, string>} variables - The variables of the files.
 * @param {Record<string, string | undefined>} environment - The environment the references are looked up in.
 * @return {Record<string, string>} The variables with their references expanded.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a variable whose references never end, i.e. one referring
 * to a variable that refers to itself.
 */
export function expandEnvVariables(
  variables: Record<string, string>,
  environment: Record<string, string | undefined>
): Record<string, string> {
  const expanded: Record<string, string> = {};

  for (const key in variables) {
    const present = environment[key];
    const value =
      present && present !== variables[key]
        ? present
        : expandValue(key, variables[key], environment, expanded);

    expanded[key] = value.replace(/\\\$/g, '$');
  }

  return expanded;
}

/** Expands the references of a value, the ones of the text a reference expands to as well. */
function expandValue(
  key: string,
  value: string,
  environment: Record<string, string | undefined>,
  expanded: Record<string, string>
): string {
  // The environment before the variables of the file
  const lookup: Record<string, string | undefined> = {
    ...expanded,
    ...environment
  };
  // The texts already expanded, which a variable referring to itself leads back to
  const seen = new Set<string>();

  let result = value;
  let expansions = 0;
  let match: RegExpExecArray | null;
  const reference = new RegExp(REFERENCE);

  while ((match = reference.exec(result)) !== null) {
    if (++expansions > MAX_EXPANSIONS || result.length > MAX_LENGTH) {
      const reason = 'a reference of the .env files that never ends';
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Invalid config: ${key} is ${reason}`,
        { errors: [`${key}: ${reason}`] }
      );
    }
    seen.add(result);

    const [template, braced, unbraced] = match;
    const expression = braced || unbraced;
    const operator = expression.match(OPERATOR)?.[0];
    const [name, ...rest] =
      operator === undefined ? [expression] : expression.split(operator);
    const text = rest.join(operator);

    const set = operator === ':+' || operator === '+';
    const fallback = set ? (lookup[name] ? text : '') : text;
    const found = set ? undefined : lookup[name];

    result = result.replace(
      template,
      found && !seen.has(found) ? found : fallback
    );

    // A variable expanded to its own value needs no further expansion
    if (result === expanded[name]) {
      break;
    }

    // The text a reference expanded to is read from its start
    reference.lastIndex = 0;
  }

  return result;
}
