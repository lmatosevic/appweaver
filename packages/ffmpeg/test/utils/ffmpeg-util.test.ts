import { configOverrides, ErrorCode } from '@appweaver/common';
import { isBinaryAvailable, Limiter, runBinary } from '../../utils/ffmpeg-util';

// Node stands for the binaries of FFmpeg, so the runs need none of them
const node = process.execPath;
const script = (code: string) => ['-e', code];

describe('ffmpeg-util', () => {
  afterEach(() => {
    delete configOverrides.FFMPEG_TIMEOUT;
  });

  describe('runBinary', () => {
    test('resolves the output of a run', async () => {
      await expect(
        runBinary(node, script('console.log("out"); console.error("err")'))
      ).resolves.toEqual({ code: 0, stdout: 'out\n', stderr: 'err\n' });
    });

    test('resolves the exit code of a failed run', async () => {
      await expect(
        runBinary(node, script('console.error("bad file"); process.exit(3)'))
      ).resolves.toEqual({ code: 3, stdout: '', stderr: 'bad file\n' });
    });

    test('fails for a binary that is not installed', async () => {
      await expect(runBinary('/missing/ffmpeg', [])).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('install FFmpeg'),
        details: { processor: 'ffmpeg' }
      });
    });

    test('stops a run that does not finish in time', async () => {
      configOverrides.FFMPEG_TIMEOUT = 1000;

      await expect(
        runBinary(node, script('setTimeout(() => {}, 30000)'))
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('did not finish within 1000 ms')
      });
    });

    test('stops a run when it is aborted', async () => {
      const controller = new AbortController();
      const run = runBinary(
        node,
        script('setTimeout(() => {}, 30000)'),
        controller.signal
      );
      controller.abort();

      await expect(run).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('was stopped')
      });
    });

    test('fails for a run stopped by a signal', async () => {
      await expect(
        runBinary(node, script('process.kill(process.pid, "SIGKILL")'))
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('failed')
      });
    });
  });

  describe('isBinaryAvailable', () => {
    test('is false for a binary that is not installed', () => {
      expect(isBinaryAvailable('/missing/ffmpeg')).toBe(false);
    });

    test('is false for a binary that fails', () => {
      expect(isBinaryAvailable(node)).toBe(false);
    });
  });

  describe('Limiter', () => {
    test('runs the tasks a few at once, in their order', async () => {
      const limiter = new Limiter(2);
      const started: number[] = [];
      const finish: (() => void)[] = [];
      let active = 0;
      let mostActive = 0;

      const runs = [0, 1, 2, 3, 4].map((id) =>
        limiter.run(async () => {
          started.push(id);
          mostActive = Math.max(mostActive, ++active);
          await new Promise<void>((resolve) => finish.push(resolve));
          active--;
          return id;
        })
      );

      await new Promise(setImmediate);
      expect(started).toEqual([0, 1]);

      while (finish.length > 0) {
        finish.shift()!();
        await new Promise(setImmediate);
      }

      await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2, 3, 4]);
      expect(started).toEqual([0, 1, 2, 3, 4]);
      expect(mostActive).toBe(2);
    });

    test('frees the slot of a task that fails', async () => {
      const limiter = new Limiter(1);

      await expect(
        limiter.run(() => Promise.reject(new Error('Failed')))
      ).rejects.toThrow('Failed');
      await expect(limiter.run(() => Promise.resolve('next'))).resolves.toBe(
        'next'
      );
    });
  });
});
