import { configOverrides } from '@appweaver/common';
import { importPackage, managesDatabase } from '../../utils/package-util';

describe('package-util', () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    error = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.DATABASE_MANAGED;
    delete configOverrides.DATABASE_SCHEMA_SOURCE;
  });

  describe('importPackage', () => {
    test('imports a module of an installed package', async () => {
      const { databaseConfig } = await importPackage(
        '@appweaver/data/config',
        'generate'
      );

      expect(databaseConfig.MANAGED).toBe(true);
    });
  });

  describe('managesDatabase', () => {
    test('lets a command run on the database of the application', async () => {
      await expect(managesDatabase('migrate')).resolves.toBe(true);
      expect(error).not.toHaveBeenCalled();
    });

    test('refuses a command with database.managed off', async () => {
      configOverrides.DATABASE_MANAGED = false;

      await expect(managesDatabase('migrate')).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith(
        'weaver migrate is refused, the application does not manage its database (database.managed is false): ' +
          'run it in the application managing the database.'
      );
    });

    test('refuses a command on the database its schema is read from', async () => {
      configOverrides.DATABASE_SCHEMA_SOURCE = 'database';

      await expect(managesDatabase('seed')).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("database.schemaSource is 'database'")
      );
    });
  });
});
