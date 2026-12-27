import { importPackage } from '../utils';

/**
 * Prepares the database for `prisma migrate reset`: a SQLite one leaves its write-ahead log first.
 *
 * @param {string} command - The name of the command, for the message of a missing data package.
 * @return {Promise<number>} The exit code: `0`, or `1` when the database is in use.
 */
export async function prepareReset(command: string): Promise<number> {
  const { prepareDatabaseReset } = await importPackage<
    typeof import('@appweaver/data/internal')
  >('@appweaver/data/internal', command);
  try {
    await prepareDatabaseReset();
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}
