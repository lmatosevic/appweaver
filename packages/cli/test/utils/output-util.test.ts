import { buildJsonReport, printJson } from '../../utils/output-util';

describe('output-util', () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('printJson', () => {
    test('prints the value as one line of JSON', () => {
      printJson({ a: [1, { b: 'c' }] });

      expect(log).toHaveBeenCalledWith('{"a":[1,{"b":"c"}]}');
    });
  });

  describe('buildJsonReport', () => {
    test('writes what is printed while building the report to stderr', async () => {
      const report = await buildJsonReport(async () => {
        console.log('loading');
        console.info('info');
        console.debug('debug');
        return { ok: true };
      });

      expect(report).toEqual({ ok: true });
      expect(log).not.toHaveBeenCalled();
      expect(error.mock.calls).toEqual([['loading'], ['info'], ['debug']]);
    });

    test('restores the console when the report fails', async () => {
      const { log: before, info, debug } = console;

      await expect(
        buildJsonReport(() => {
          throw new Error('broken');
        })
      ).rejects.toThrow('broken');

      expect(console.log).toBe(before);
      expect(console.info).toBe(info);
      expect(console.debug).toBe(debug);
    });
  });
});
