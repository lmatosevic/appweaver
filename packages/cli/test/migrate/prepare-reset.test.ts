// fkill is ESM only
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
const prepareDatabaseReset = jest.fn<Promise<void>, []>();
jest.mock('@appweaver/data/internal', () => ({
  prepareDatabaseReset: () => prepareDatabaseReset()
}));

import { prepareReset } from '../../migrate/prepare-reset';

describe('prepareReset', () => {
  test('succeeds once the database is prepared', async () => {
    prepareDatabaseReset.mockResolvedValue(undefined);

    expect(await prepareReset('migration reset')).toBe(0);
    expect(prepareDatabaseReset).toHaveBeenCalledTimes(1);
  });

  test('fails with the reason of a database in use', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    prepareDatabaseReset.mockRejectedValue(new Error('stop the application'));

    expect(await prepareReset('migration reset')).toBe(1);
    expect(error).toHaveBeenCalledWith('stop the application');
    error.mockRestore();
  });
});
