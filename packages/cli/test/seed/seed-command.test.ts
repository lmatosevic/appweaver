// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

const createSeeder = jest.fn();
const buildProject = jest.fn();

jest.mock('@appweaver/data', () => ({
  createSeeder: (...args: any[]) => createSeeder(...args)
}));
jest.mock('../../build', () => ({
  buildProject: (...args: any[]) => buildProject(...args)
}));

import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';
import { seedCommand } from '../../seed/seed-command';

describe('seedCommand', () => {
  const close = jest.fn();
  let error: jest.SpyInstance;

  const run = async (...args: string[]) => {
    const program = new Command('weaver').exitOverride();
    seedCommand(program);
    await program.parseAsync(['node', 'weaver', 'seed', ...args]);
  };

  beforeEach(() => {
    createSeeder.mockReset().mockResolvedValue({ close });
    buildProject.mockReset();
    close.mockReset();
    error = jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.DATABASE_MANAGED;
  });

  test('runs the seeders with the options', async () => {
    await run('--seeders-dir', './seeders', '--dry-run');

    expect(buildProject).not.toHaveBeenCalled();
    expect(createSeeder).toHaveBeenCalledWith({
      seedersPath: './seeders',
      continueOnError: undefined,
      fixWarnings: undefined,
      dryRun: true
    });
    expect(close).toHaveBeenCalled();
    expect(process.exit).toHaveBeenCalledWith(0);
  });

  test('builds the project first with --build-project', async () => {
    await run('--build-project', '--project', 'tsconfig.json');

    expect(buildProject).toHaveBeenCalledWith('tsconfig.json');
    expect(createSeeder).toHaveBeenCalled();
  });

  test('is refused on a database another application manages', async () => {
    configOverrides.DATABASE_MANAGED = false;

    await run('--build-project');

    expect(process.exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('weaver seed is refused')
    );
    expect(buildProject).not.toHaveBeenCalled();
    expect(createSeeder).not.toHaveBeenCalled();
  });
});
