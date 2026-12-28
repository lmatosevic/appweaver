import { Command } from 'commander';
import { startCommand } from '../../start/start-command';
import { startProject } from '../../start/start-project';

jest.mock('../../start/start-project', () => ({
  startProject: jest.fn(async () => 0)
}));

const mockStartProject = startProject as jest.MockedFunction<
  typeof startProject
>;

describe('start-command', () => {
  const parse = async (args: string[]) => {
    const program = new Command('weaver').exitOverride();
    startCommand(program);
    await program.parseAsync(args, { from: 'user' });
  };

  afterEach(() => {
    jest.clearAllMocks();
    process.exitCode = undefined;
  });

  describe('startCommand', () => {
    test('starts the project with the default project file', async () => {
      await parse(['start']);

      expect(mockStartProject).toHaveBeenCalledWith(
        'tsconfig.build.json',
        undefined
      );
      expect(process.exitCode).toBe(0);
    });

    test('passes the watch mode and its project file', async () => {
      await parse(['s', '--watch', '--project', 'tsconfig.dev.json']);

      expect(mockStartProject).toHaveBeenCalledWith('tsconfig.dev.json', true);
    });

    test('exits with the code of an application that failed', async () => {
      mockStartProject.mockResolvedValueOnce(1);

      await parse(['start']);

      expect(process.exitCode).toBe(1);
    });
  });
});
