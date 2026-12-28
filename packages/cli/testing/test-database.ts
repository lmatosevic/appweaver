import { databaseIdentity } from '../migration/verify-migration';
import { isPathInside } from '../utils';

/** A word of a database or schema name marking it as one of the tests, i.e. `my-app-test` or `test_app`. */
const TEST_NAME = /(^|[^a-z])(tests?|testing|e2e)([^a-z]|$)/i;

/**
 * Tells whether a database may be reset by the tests: an SQLite file inside the temporary directory, or a database (or
 * the schema of its URL) of a server named as one of the tests.
 *
 * @param {string} url - The connection URL.
 * @param {string} tempDir - The directory of the temporary test data.
 * @return {boolean} Whether it is a test database.
 */
export function isTestDatabase(url: string, tempDir: string): boolean {
  const identity = databaseIdentity(url);
  if (identity.startsWith('sqlite:')) {
    return isPathInside(tempDir, identity.slice('sqlite:'.length));
  }
  // An URL that cannot be parsed is its own identity, whose database is unknown
  return (
    identity !== url && TEST_NAME.test(identity.slice(identity.indexOf('/')))
  );
}

/**
 * Exits unless the database the test commands reset is one of the tests: a `DATABASE_URL` of the environment or of a
 * `.env` file outranks the one of the `test` environment of `appweaver.json`, and would be wiped instead.
 *
 * @param {string[]} urls - The connection URLs the migrations may run with.
 * @param {string} tempDir - The directory of the temporary test data.
 */
export function assertTestDatabase(urls: string[], tempDir: string): void {
  const other = urls.find((url) => url && !isTestDatabase(url, tempDir));
  if (other === undefined) {
    return;
  }
  console.error(
    `Refusing to reset ${databaseIdentity(other) === other ? 'the database of the config' : databaseIdentity(other)}: it is not a test ` +
      `database. Set the database.url of the test environment to a database with "test" in its name, or an SQLite ` +
      `file inside ${tempDir}, and check that no DATABASE_URL variable overrides it. Pass --force to reset it anyway.`
  );
  process.exit(1);
}
