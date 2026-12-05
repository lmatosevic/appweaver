import {
  findDependents,
  moduleNextSteps,
  parseModuleNames,
  resolveModules,
  sortModules
} from '../../scaffold/modules';

describe('modules', () => {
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
        'Unknown module: cron. Must be one of following: data, web, redis, queue, scheduler, mailer, sms, payments, templates, locales, timeseries, telemetry, realtime, ai, mcp, docker.'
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
    test('tells to generate and migrate for the models of the payments', () => {
      const steps = moduleNextSteps(['data', 'payments']);

      expect(steps).toHaveLength(2);
      expect(steps[0]).toContain(
        'Run "weaver generate", then "weaver migration new payments"'
      );
      expect(steps[1]).toContain('PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY');
    });

    test('lists nothing for the modules ready once they are added', () => {
      expect(moduleNextSteps(['redis', 'queue'])).toEqual([]);
    });
  });
});
