import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseType } from '@appweaver/common';

/**
 * The directory of a Prisma client of a database type for the raw queries of a test: the client of data on SQLite,
 * otherwise one generated without any model into the directory given.
 *
 * @param {string} dir - The directory of the test, inside the repository so the client resolves the Prisma runtime.
 * @param {DatabaseType} type - The database type.
 * @return {string} The directory of the client.
 */
export function rawClientDir(dir: string, type: DatabaseType): string {
  if (type === DatabaseType.Sqlite) {
    return path.join(__dirname, '../../prisma/client');
  }
  const output = path.join(dir, type, 'client');
  const schemaPath = path.join(dir, type, 'schema.prisma');
  fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
  fs.writeFileSync(
    schemaPath,
    `datasource db {\n  provider = "${type}"\n}\n\ngenerator client {\n  provider = "prisma-client"\n  output = "${output.replace(/\\/g, '/')}"\n}\n`
  );
  execSync(`npx prisma generate --schema "${schemaPath}"`, { stdio: 'ignore' });
  return output;
}
