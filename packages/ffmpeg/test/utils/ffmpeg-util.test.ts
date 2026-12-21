import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { configOverrides, ErrorCode } from '@appweaver/common';
import {
  assertBinariesAvailable,
  isBinaryAvailable,
  Limiter,
  runBinary,
  transcodeUpload
} from '../../utils/ffmpeg-util';

// Node stands for the binaries of FFmpeg, so the runs need none of them
const node = process.execPath;
const script = (code: string) => ['-e', code];
// Windows has no signals: a process killed there ends with an exit code, like a failed run
const describeWithSignals =
  process.platform === 'win32' ? describe.skip : describe;

describe('ffmpeg-util', () => {
  afterEach(() => {
    delete configOverrides.FFMPEG_TIMEOUT;
    delete configOverrides.FFMPEG_VIDEO_TIMEOUT;
    delete configOverrides.FFMPEG_PATH;
    delete configOverrides.FFMPEG_PROBE_PATH;
    delete configOverrides.FFMPEG_TEMP_DIR;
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

    test('stops the run of a video after its own time', async () => {
      configOverrides.FFMPEG_TIMEOUT = 60000;
      configOverrides.FFMPEG_VIDEO_TIMEOUT = 1000;

      await expect(
        runBinary(
          node,
          script('setTimeout(() => {}, 30000)'),
          undefined,
          'VIDEO_TIMEOUT'
        )
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringMatching(
          /did not finish within 1000 ms.*ffmpeg\.videoTimeout.*FFMPEG_VIDEO_TIMEOUT/
        )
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

    test('fails an aborted run only once its process ended, its files no longer open', async () => {
      const execFile = jest.spyOn(childProcess, 'execFile');
      const controller = new AbortController();
      const run = runBinary(
        node,
        script('setTimeout(() => {}, 30000)'),
        controller.signal
      );
      const child = execFile.mock.results[0].value;
      await new Promise((resolve) => child.once('spawn', resolve));
      controller.abort();

      await expect(run).rejects.toThrow('was stopped');
      expect(child.exitCode ?? child.signalCode).not.toBeNull();
      execFile.mockRestore();
    });

    describeWithSignals('on a system with signals', () => {
      test('fails for a run stopped by a signal', async () => {
        await expect(
          runBinary(node, script('process.kill(process.pid, "SIGKILL")'))
        ).rejects.toMatchObject({
          code: ErrorCode.FileProcessorError,
          message: expect.stringContaining('failed')
        });
      });
    });
  });

  describe('transcodeUpload', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-util-test-'));
      configOverrides.FFMPEG_TEMP_DIR = path.join(tempDir, 'uploads');
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const left = () => fs.readdirSync(path.join(tempDir, 'uploads'));

    test('gives the output written from the upload, then removes its files', async () => {
      const output = transcodeUpload(
        Readable.from([Buffer.from('up'), Buffer.from('load')]),
        'appweaver-test-',
        async (inputPath, outputPath) => {
          expect(path.dirname(inputPath)).toContain('appweaver-test-');
          const content = await fs.promises.readFile(inputPath, 'utf8');
          await fs.promises.writeFile(outputPath, content.toUpperCase());
        }
      );

      await expect(buffer(output)).resolves.toEqual(Buffer.from('UPLOAD'));
      expect(left()).toEqual([]);
    });

    test('fails with the error of the run', async () => {
      const output = transcodeUpload(
        Readable.from([Buffer.from('upload')]),
        'appweaver-test-',
        () => Promise.reject(new Error('Not a video'))
      );

      await expect(buffer(output)).rejects.toThrow('Not a video');
      expect(left()).toEqual([]);
    });

    test('fails with the error of the upload, without a run', async () => {
      const upload = new PassThrough();
      const run = jest.fn();
      const output = transcodeUpload(upload, 'appweaver-test-', run);
      const result = buffer(output);

      upload.destroy(new Error('Upload aborted'));

      await expect(result).rejects.toThrow('Upload aborted');
      expect(run).not.toHaveBeenCalled();
    });

    test('stops the run once its output is destroyed', async () => {
      let signal: AbortSignal | undefined;
      const output = transcodeUpload(
        Readable.from([Buffer.from('upload')]),
        'appweaver-test-',
        (_inputPath, _outputPath, runSignal) => {
          signal = runSignal;
          return new Promise((_resolve, reject) =>
            runSignal.addEventListener('abort', () =>
              reject(new Error('Stopped'))
            )
          );
        }
      );
      const closed = new Promise((resolve) => output.once('close', resolve));
      output.resume();
      while (!signal) {
        await new Promise(setImmediate);
      }

      output.destroy();
      await closed;

      expect(signal.aborted).toBe(true);
      expect(left()).toEqual([]);
    });
  });

  describe('assertBinariesAvailable', () => {
    let execFileSync: jest.SpiedFunction<typeof childProcess.execFileSync>;

    beforeEach(() => {
      // No binary runs with any argument on every system, so the runs are stubbed: every binary but the missing one
      execFileSync = jest
        .spyOn(childProcess, 'execFileSync')
        .mockImplementation((binary) => {
          if (binary === '/missing/binary') {
            throw new Error(`spawnSync ${binary} ENOENT`);
          }
          return Buffer.alloc(0);
        });
      configOverrides.FFMPEG_PATH = 'ffmpeg';
      configOverrides.FFMPEG_PROBE_PATH = 'ffprobe';
    });

    afterEach(() => {
      execFileSync.mockRestore();
    });

    test.each(['FFMPEG_PATH', 'FFMPEG_PROBE_PATH'])(
      'fails when the binary of %s cannot be run',
      (key) => {
        configOverrides[key] = '/missing/binary';

        expect(() =>
          assertBinariesAvailable('video', 'VIDEO_PROVIDER')
        ).toThrow(
          expect.objectContaining({
            code: ErrorCode.ConfigurationInvalid,
            message: expect.stringMatching(
              new RegExp(
                `FFmpeg video processor cannot run '/missing/binary'.*${key}.*VIDEO_PROVIDER=none`
              )
            )
          })
        );
      }
    );

    test('passes when both binaries run', () => {
      expect(() =>
        assertBinariesAvailable('audio', 'AUDIO_PROVIDER')
      ).not.toThrow();
      expect(
        execFileSync.mock.calls.map(([binary, args]) => [binary, args])
      ).toEqual([
        ['ffmpeg', ['-version']],
        ['ffprobe', ['-version']]
      ]);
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
