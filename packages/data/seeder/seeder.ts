import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
  ConfigurationError,
  Database,
  ErrorCode,
  importModule,
  isFunction,
  makeHash
} from '@appweaver/common';
import { Seeder as SeederRecord } from '../prisma/client/client';
import { LifecycleManager } from '@appweaver/core/internal';
import { isPrismaError, PrismaDatabase } from '../database';
import { inject } from '@appweaver/core';

/** The seeders directory of a module, whose seeders run before the ones of the application. */
export type ModuleSeeders = {
  /** The name of the module, prefixing the names of its seeders, i.e. `billing/1-plans`. */
  name: string;
  /** The absolute path of the seeders directory. */
  path: string;
};

/** The options of a run of the seeders. */
export type SeedOptions = {
  /** Runs every repeatable seeder again, changed or not, i.e. to check that it can run twice. */
  rerunRepeatable?: boolean;
};

/** The outcome of a run of the seeders. */
export type SeedResult = {
  /** The number of seeders executed, or that a dry run would execute */
  executed: number;
  /** The number of repeatable seeders found, executed or not */
  repeatable: number;
};

/** A seeder file, with the name it is recorded under. */
type SeederFile = {
  path: string;
  name: string;
  /** Run again whenever its checksum changes, a `<name>.repeatable.ts` file. */
  repeatable: boolean;
};

/** The extension of a seeder file, and the suffix of a repeatable one before it. */
const SEEDER_EXTENSION = /\.(js|ts)$/;
const REPEATABLE_SUFFIX = /\.repeatable$/;

/**
 * Represents a seeder class that manages the application seeders processes.
 */
export class Seeder extends LifecycleManager {
  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);

  constructor(
    private readonly _dirPath: string,
    private readonly _continueOnError: boolean = false,
    private readonly _fixWarnings: boolean = false,
    private readonly _moduleSeeders: ModuleSeeders[] = [],
    private readonly _dryRun: boolean = false,
    private readonly _strictChecksums: boolean = false
  ) {
    super();
  }

  /**
   * Executes the seeders by discovering, validating, and running seeder files.
   * A seeder runs once, and one changed afterwards only has its new checksum
   * recorded, or is warned about with strict checksums. A repeatable seeder
   * (`<name>.repeatable.ts`) runs again whenever it changes. Files that do
   * not exist but are present in the database table are warned about. A dry
   * run only logs the seeders it would execute and the warnings it would fix.
   *
   * @param {SeedOptions} [options={}] - The options of the run.
   * @return {Promise<SeedResult>} The number of seeders executed and of the
   * repeatable ones found, once all seeders have been processed. Logs
   * relevant information during execution.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when two files of a
   * directory share a name, i.e. `1-roles.ts` and `1-roles.repeatable.ts`.
   */
  public async seed(options: SeedOptions = {}): Promise<SeedResult> {
    await this.init();

    // The seeders of the modules run first, in their load order
    const directories = [
      ...this._moduleSeeders,
      { name: '', path: this._dirPath }
    ];
    const seederFiles: SeederFile[] = [];
    const missing: string[] = [];
    for (const { name, path: dirPath } of directories) {
      try {
        seederFiles.push(...(await this.loadSeederFiles(dirPath, name)));
      } catch {
        console.warn(`Seeders directory ${dirPath} is not accessible`);
        missing.push(name);
      }
    }
    if (missing.length === directories.length) {
      console.error('No seeders directory is accessible');
      return { executed: 0, repeatable: 0 };
    }
    this.assertUniqueNames(seederFiles);

    let calledSeedersCount: number = 0;

    const relativePath = this._dirPath
      .replace(process.cwd(), '.')
      .replace(/\\/g, '/');
    const modulesCount = this._moduleSeeders.length;

    console.log(
      `${seederFiles.length} seeder${seederFiles.length === 1 ? '' : 's'} found in ${relativePath}${
        modulesCount > 0
          ? ` and ${modulesCount} module${modulesCount === 1 ? '' : 's'}`
          : ''
      }`
    );
    console.log('');

    const recorded = await this.recordedSeeders();

    // For each seeder file, skip if it has already been seeded, otherwise
    // execute all of it's exported functions and write results to a database
    for (const seederFile of seederFiles) {
      const seederName = seederFile.name;

      const seeder = recorded.get(seederName);
      const checksum = seeder
        ? await this.seederHash(seederFile.path)
        : undefined;
      const changed = !!seeder && checksum !== seeder.checksum;
      const again =
        !!seeder &&
        seederFile.repeatable &&
        (changed || !!options.rerunRepeatable);

      if (seeder && !again) {
        if (changed) {
          await this.reportChanged(seeder, checksum!);
        }
        continue;
      }

      if (this._dryRun) {
        console.log(`Would seed ${seederName}${again ? ' again' : ''}`);
      } else {
        console.log(`Seeding ${seederName}${again ? ' again' : ''}...`);
        await this.executeSeeder(seederFile, seeder);
        console.log(`${seederName} seeded`);
      }
      console.log('');

      calledSeedersCount++;
    }

    // The seeders of a missing directory are not reported as deleted
    const seederNames = new Set(seederFiles.map((file) => file.name));
    const seedersWithoutFiles = [...recorded.values()].filter(
      (seeder) =>
        !seederNames.has(seeder.seederName) &&
        !missing.includes(this.seederOwner(seeder.seederName))
    );
    for (const seeder of seedersWithoutFiles) {
      console.warn(
        `Warning: seeder ${seeder.seederName} does not exist but is present in database table`
      );

      if (this._fixWarnings && !this._dryRun) {
        await this._db.client().seeder.delete({ where: { id: seeder.id } });
      }
      if (this._fixWarnings) {
        console.log(
          `Fix: ${this._dryRun ? 'would remove' : 'removed'} seeder from database`
        );
      }

      console.log('');
    }

    const seeders = `${calledSeedersCount} seeder${calledSeedersCount === 1 ? '' : 's'}`;
    if (calledSeedersCount === 0) {
      console.log(`No pending seeders to execute`);
    } else if (this._dryRun) {
      console.log(`${seeders} would be executed`);
    } else {
      console.log(`Executed ${seeders}`);
    }
    if (this._dryRun) {
      console.log('Dry run, no seeder was run.');
    }

    return {
      executed: calledSeedersCount,
      repeatable: seederFiles.filter((file) => file.repeatable).length
    };
  }

  /** Destroys the services the seeder started, i.e. the database connection. */
  public async close(): Promise<void> {
    await this.destroy();
  }

  /** @internal */
  private async loadSeederFiles(
    dirPath: string,
    moduleName: string
  ): Promise<SeederFile[]> {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter(
        (e) =>
          e.isFile() &&
          SEEDER_EXTENSION.test(e.name) &&
          !e.name.endsWith('.d.ts')
      )
      .map((e) => e.name)
      .sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      )
      .map((fileName) => {
        const baseName = fileName.replace(SEEDER_EXTENSION, '');
        const name = baseName.replace(REPEATABLE_SUFFIX, '');
        return {
          path: path.join(dirPath, fileName),
          name: moduleName ? `${moduleName}/${name}` : name,
          repeatable: REPEATABLE_SUFFIX.test(baseName)
        };
      });
  }

  /**
   * Fails when two files are recorded under one name, the repeatable suffix
   * not being part of it.
   *
   * @internal
   */
  private assertUniqueNames(seederFiles: SeederFile[]): void {
    const paths = new Map<string, string>();
    for (const { name, path: filePath } of seederFiles) {
      const taken = paths.get(name);
      if (taken) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The seeders ${path.basename(taken)} and ${path.basename(filePath)} share the name ${name}, rename one of them`
        );
      }
      paths.set(name, filePath);
    }
  }

  /**
   * Reports a seeder changed after it ran, which is not run again: its new
   * checksum is recorded, or with strict checksums only warned about until
   * the warnings are fixed.
   *
   * @internal
   */
  private async reportChanged(
    seeder: SeederRecord,
    checksum: string
  ): Promise<void> {
    const record = !this._strictChecksums || this._fixWarnings;
    if (record && !this._dryRun) {
      await this._db.client().seeder.update({
        where: { id: seeder.id },
        data: { checksum }
      });
    }

    if (!this._strictChecksums) {
      console.log(
        `Seeder ${seeder.seederName} changed after it ran, its new checksum ${
          this._dryRun ? 'would be' : 'was'
        } recorded`
      );
      console.log('');
      return;
    }

    console.warn(
      `Warning: seeder ${seeder.seederName} has different checksum: ${checksum}, expected checksum: ${seeder.checksum}`
    );
    if (this._fixWarnings) {
      console.log(
        `Fix: seeder checksum ${this._dryRun ? 'would be ' : ''}updated`
      );
    }
    console.log('');
  }

  /**
   * Runs the functions of a seeder and records it, over its record when it
   * runs again.
   *
   * @internal
   */
  private async executeSeeder(
    seederFile: SeederFile,
    recorded?: SeederRecord
  ): Promise<void> {
    const start = new Date();

    const { value, error } = await importModule(seederFile.path);
    if (error) {
      if (this._continueOnError) {
        console.error(error);
        return;
      }
      throw error;
    }

    const logs: string[] = [];

    // Execute all exported functions from a seeder file and log errors or
    // function responses
    for (const seederFn of Object.values(value)) {
      if (isFunction(seederFn)) {
        try {
          const result = await seederFn();
          if (result) {
            logs.push(JSON.stringify(result));
          }
        } catch (e) {
          if (!this._continueOnError) {
            throw e;
          }
          console.error(e);
          logs.push(`Error: ${(e as Error).message}`);
        }
      }
    }

    const checksum = await this.seederHash(seederFile.path);

    const data = {
      checksum,
      startedAt: start,
      finishedAt: new Date(),
      logs: logs.length > 0 ? logs.join('\n') : null
    };

    // Write the seeder result into the database
    if (recorded) {
      await this._db
        .client()
        .seeder.update({ where: { id: recorded.id }, data });
    } else {
      await this._db
        .client()
        .seeder.create({ data: { ...data, seederName: seederFile.name } });
    }
  }

  /**
   * Reads the recorded seeders by their names. A dry run of a database that is not migrated yet has none, so it lists
   * every seeder.
   *
   * @internal
   */
  private async recordedSeeders(): Promise<Map<string, SeederRecord>> {
    try {
      const seeders = await this._db.client().seeder.findMany();
      return new Map(seeders.map((seeder) => [seeder.seederName, seeder]));
    } catch (e) {
      // P1003 and P2021: the database or the seeders table does not exist
      if (
        this._dryRun &&
        isPrismaError(e) &&
        ['P1003', 'P2021'].includes(String(e.code))
      ) {
        console.log(
          'The database is not migrated yet, every seeder is pending'
        );
        console.log('');
        return new Map();
      }
      throw e;
    }
  }

  /** @internal */
  private seederOwner(seederName: string): string {
    const owner = this._moduleSeeders.find(({ name }) =>
      seederName.startsWith(`${name}/`)
    );
    return owner?.name ?? '';
  }

  /** @internal */
  private async seederHash(seederFile: string): Promise<string> {
    return makeHash(fs.createReadStream(seederFile, 'utf8'));
  }
}
