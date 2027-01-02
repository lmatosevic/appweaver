import {
  findDependents,
  moduleNextSteps,
  moduleRemovalSteps,
  modules,
  parseModuleNames,
  resolveModules,
  sortModules
} from '../../scaffold/modules';
import { moduleNames } from '../../scaffold/types';

describe('modules', () => {
  const context = {
    name: 'my-app',
    port: 5000,
    runtime: 'node',
    database: 'postgresql'
  } as const;

  describe('parseModuleNames', () => {
    test('parses the names given separately or separated by commas', () => {
      expect(parseModuleNames(['docker,Redis', ' mailer ', 'redis'])).toEqual([
        'redis',
        'mailer',
        'docker'
      ]);
    });

    test('rejects an unknown module', () => {
      expect(() => parseModuleNames(['redis', 'cron'])).toThrow(
        'Unknown module: cron. Must be one of following: data, web, redis, queue, scheduler, mailer, sms, s3, payments, blockchain, messaging, templates, locales, timeseries, telemetry, realtime, ai, mcp, docker, kubernetes, release.'
      );
    });
  });

  describe('sortModules', () => {
    test('sorts the modules in the order they are applied', () => {
      expect(sortModules(['docker', 'queue', 'redis', 'queue'])).toEqual([
        'redis',
        'queue',
        'docker'
      ]);
    });
  });

  describe('resolveModules', () => {
    test('adds the required modules', () => {
      expect(resolveModules(['queue', 'mailer'])).toEqual({
        modules: ['redis', 'queue', 'mailer'],
        required: [['redis', 'queue']]
      });
    });

    test('adds the data module the server requires', () => {
      expect(resolveModules(['web'])).toEqual({
        modules: ['data', 'web'],
        required: [['data', 'web']]
      });
    });

    test('leaves out the excluded modules', () => {
      expect(resolveModules(['redis', 'docker'], ['docker']).modules).toEqual([
        'redis'
      ]);
    });

    test('rejects excluding a required module', () => {
      expect(() => resolveModules(['queue'], ['redis'])).toThrow(
        'Module queue requires redis, exclude queue as well.'
      );
      expect(resolveModules(['queue', 'redis'], ['redis', 'queue'])).toEqual({
        modules: [],
        required: []
      });
    });
  });

  describe('findDependents', () => {
    test('finds the remaining modules requiring a removed one', () => {
      expect(findDependents(['redis'], ['redis', 'queue', 'docker'])).toEqual([
        ['queue', 'redis']
      ]);
      expect(findDependents(['redis', 'queue'], ['redis', 'queue'])).toEqual(
        []
      );
    });
  });

  describe('moduleNextSteps', () => {
    test('tells to migrate for the models of a module', () => {
      const steps = moduleNextSteps(['payments'], context);

      expect(steps).toEqual([
        'Run "npx weaver generate", then "npx weaver migration new add_payments" to add to the database: the models of the payments.',
        expect.stringContaining('PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY')
      ]);
    });

    test('tells of one migration for every module changing the database', () => {
      const steps = moduleNextSteps(
        ['data', 'web', 'redis', 'payments'],
        context
      );

      expect(steps).toEqual([
        'Run "npx weaver generate", then "npx weaver migration new add_data_web_payments" to add to the database: ' +
          'the table of the seeders, the User model with its roles, permissions, API keys and tokens, ' +
          'the models of the payments.',
        'Run "npm run seed" once the database is migrated, to create the roles and the admin user.',
        expect.stringContaining('PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY')
      ]);
    });

    test('names the commands of the runtime of the project', () => {
      const bun = { ...context, runtime: 'bun' } as const;

      expect(moduleNextSteps(['web', 'timeseries'], bun)).toEqual([
        expect.stringContaining(
          'Run "bun weaver generate", then "bun weaver migration new add_web"'
        ),
        expect.stringContaining('Run "bun run seed"'),
        expect.stringContaining(
          'Run "bun weaver generate", then "bun weaver migration new <name>"'
        )
      ]);
      expect(moduleRemovalSteps(['web'], bun)[0]).toContain(
        'Run "bun weaver generate", then "bun weaver migration new remove_web"'
      );
    });

    test('tells of the migration of the series fields, once a model has some', () => {
      expect(moduleNextSteps(['timeseries'], context)).toEqual([
        expect.stringMatching(
          /^Run "npx weaver generate", then "npx weaver migration new <name>" once a model declares series fields/
        )
      ]);
    });

    test('lists nothing for the modules ready once they are added', () => {
      expect(moduleNextSteps(['redis', 'queue', 'scheduler'], context)).toEqual(
        []
      );
    });

    test('tells of the sender and the SMTP server of production, the emails logged until then', () => {
      expect(moduleNextSteps(['mailer'], context)).toEqual([
        expect.stringMatching(/^Set MAILER_SENDER_ADDRESS and the SMTP server/)
      ]);
    });

    test('tells of the pipeline releasing the project on its platform', () => {
      expect(moduleNextSteps(['release'], context)).toEqual([
        expect.stringContaining('.github/workflows/release.yml')
      ]);
      expect(
        moduleNextSteps(['release'], { ...context, releasePlatform: 'gitlab' })
      ).toEqual([
        expect.stringContaining('Job token permissions'),
        expect.stringContaining('.gitlab-ci.yml')
      ]);
    });

    test('names the migration, and leaves out the generation that ran already', () => {
      const [migration] = moduleNextSteps(['data', 'web'], context, {
        migrationName: 'init',
        generated: true
      });

      expect(migration).toMatch(
        /^Run "npx weaver migration new init" to add to the database: the table of the seeders, the User model/
      );
    });

    test('tells of the migration of a module adding its tables with another one, only with both', () => {
      const keys = expect.stringContaining(
        'BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS'
      );

      expect(moduleNextSteps(['blockchain'], context)).toEqual([keys]);
      expect(
        moduleNextSteps(['blockchain'], context, {
          enabled: ['data', 'web', 'blockchain']
        })
      ).toEqual([
        'Run "npx weaver generate", then "npx weaver migration new add_blockchain" to add to the database: ' +
          'the sent transactions and the contract events of the blockchain.',
        keys
      ]);
      expect(moduleNextSteps(['data', 'blockchain'], context)[0]).toContain(
        'migration new add_data_blockchain'
      );
    });

    test('tells of the tables of an enabled module the added one brings', () => {
      expect(
        moduleNextSteps(['data'], context, { enabled: ['blockchain', 'data'] })
      ).toEqual([
        'Run "npx weaver generate", then "npx weaver migration new add_data_blockchain" to add to the database: ' +
          'the table of the seeders, the sent transactions and the contract events of the blockchain.'
      ]);
    });

    test('tells of a migration for every module with models or tables of its own', () => {
      const migrated = moduleNames.filter((name) => modules[name].migrates);

      expect(migrated).toEqual([
        'data',
        'web',
        'payments',
        'blockchain',
        'messaging'
      ]);
    });
  });

  describe('moduleRemovalSteps', () => {
    test('tells of the migration dropping what the modules added to the database', () => {
      expect(moduleRemovalSteps(['web', 'redis', 'payments'], context)).toEqual(
        [
          'Run "npx weaver generate", then "npx weaver migration new remove_web_payments" to drop from the database: ' +
            'the User model with its roles, permissions, API keys and tokens, the models of the payments. ' +
            'Their data is deleted with their tables.'
        ]
      );
    });

    test('tells of the database left behind by the data module, which has no migrations anymore', () => {
      expect(moduleRemovalSteps(['data', 'web', 'payments'], context)).toEqual([
        'The database of the project keeps its tables: drop it by hand once its data is no longer needed.'
      ]);
    });

    test('lists nothing for the modules leaving the database as it is', () => {
      expect(
        moduleRemovalSteps(['timeseries', 'queue', 'mailer'], context)
      ).toEqual([]);
      // No tables without the data module
      expect(moduleRemovalSteps(['blockchain'], context)).toEqual([]);
    });

    test('tells of the tables a module added with another enabled one', () => {
      expect(
        moduleRemovalSteps(['blockchain'], context, [
          'data',
          'web',
          'blockchain'
        ])
      ).toEqual([
        'Run "npx weaver generate", then "npx weaver migration new remove_blockchain" to drop from the database: ' +
          'the sent transactions and the contract events of the blockchain. Their data is deleted with their tables.'
      ]);
    });
  });
});
