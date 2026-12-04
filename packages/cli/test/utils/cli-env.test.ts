import { setCliLogEnv } from '../../utils/cli-env';

describe('cli-env', () => {
  describe('setCliLogEnv', () => {
    test.each([[['run', 'report:daily', '--json']], [['r', 'src/tasks/a.ts']]])(
      'writes the logs of a task run %j to stderr',
      (args) => {
        const env: NodeJS.ProcessEnv = {};

        setCliLogEnv(args, env);

        expect(env).toEqual({ LOG_STREAM: 'stderr' });
      }
    );

    test('keeps the stream the environment sets for a task', () => {
      const env: NodeJS.ProcessEnv = { LOG_STREAM: 'stdout' };

      setCliLogEnv(['run', 'report'], env);

      expect(env).toEqual({ LOG_STREAM: 'stdout' });
    });

    test.each([[['run']], [['run', '--json']], [['doctor']], [[]]])(
      'silences the logs of the command %j',
      (args) => {
        const env: NodeJS.ProcessEnv = {};

        setCliLogEnv(args, env);

        expect(env).toEqual({ WEAVER_CLI: 'true' });
      }
    );
  });
});
