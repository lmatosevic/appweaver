import { ChildProcess, execFile, execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ConfigurationError, ErrorCode, FileError } from '@appweaver/common';
import { ffmpegConfig } from '../config';

/** The output of a finished run of `ffmpeg` or `ffprobe`. */
export type BinaryResult = {
  /** The exit code, `0` for a run without an error. */
  code: number;
  stdout: string;
  stderr: string;
};

/** The key of the `ffmpeg` config a run is stopped after: the one of the videos is far longer. */
export type BinaryTimeout = 'TIMEOUT' | 'VIDEO_TIMEOUT';

/**
 * Runs `ffmpeg` or `ffprobe`, stopped after the `ffmpeg.timeout` config. A run that ends with an error exit code
 * resolves with it, since it tells about the file as often as about the binary. It settles once the process ended,
 * a stopped one too, so its files are no longer open.
 *
 * @param {string} binary - The binary, a name or a path.
 * @param {string[]} args - The arguments.
 * @param {AbortSignal} [signal] - Stops the run when aborted.
 * @param {BinaryTimeout} [timeout='TIMEOUT'] - The config the run is stopped after.
 * @return {Promise<BinaryResult>} The exit code and the output of the run.
 * @throws {FileError} `FILE_PROCESSOR_ERROR` if the binary cannot be run, is stopped or does not finish in time.
 */
export function runBinary(
  binary: string,
  args: string[],
  signal?: AbortSignal,
  timeout: BinaryTimeout = 'TIMEOUT'
): Promise<BinaryResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      args,
      {
        timeout: ffmpegConfig[timeout],
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        signal
      },
      (error, stdout, stderr) =>
        // An aborted run is reported while its process is still ending, its files locked on Windows
        onceEnded(child, () => {
          if (!error) {
            resolve({ code: 0, stdout, stderr });
          } else if (typeof error.code === 'number') {
            resolve({ code: error.code, stdout, stderr });
          } else {
            reject(
              new FileError(
                ErrorCode.FileProcessorError,
                runFailure(binary, error, timeout),
                { processor: 'ffmpeg' },
                { cause: error }
              )
            );
          }
        })
    );
  });
}

/**
 * Transcodes an upload over temporary files: the upload is written to one, since the index of an MP4 may be at its
 * end, and the output is read from another. The run is stopped when the output is no longer read.
 *
 * @param {Readable} stream - The stream of the upload.
 * @param {string} prefix - The prefix of the temporary directory, i.e. `appweaver-audio-`.
 * @param {(inputPath: string, outputPath: string, signal: AbortSignal) => Promise<void>} run - Writes the output
 * from the upload.
 * @return {Readable} The stream of the output, failing with the error of the upload or of the run.
 */
export function transcodeUpload(
  stream: Readable,
  prefix: string,
  run: (
    inputPath: string,
    outputPath: string,
    signal: AbortSignal
  ) => Promise<void>
): Readable {
  const controller = new AbortController();

  async function* transcode(): AsyncGenerator<Buffer> {
    const tempDir = ffmpegConfig.TEMP_DIR ?? os.tmpdir();
    await fs.mkdir(tempDir, { recursive: true });
    const dir = await fs.mkdtemp(path.join(tempDir, prefix));

    try {
      const inputPath = path.join(dir, 'input');
      const outputPath = path.join(dir, 'output');

      await pipeline(stream, createWriteStream(inputPath), {
        signal: controller.signal
      });
      await run(inputPath, outputPath, controller.signal);

      yield* createReadStream(outputPath);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  const output = Readable.from(transcode(), { objectMode: false });
  // Stops a run whose output is no longer read, i.e. of an upload that failed. Before the stream is destroyed,
  // which waits for the run to end
  const destroy = output._destroy.bind(output);
  output._destroy = (error, callback) => {
    controller.abort();
    destroy(error, callback);
  };
  // An upload may fail before it is read, while its temporary directory is created
  stream.once('error', (e) => output.destroy(e));
  return output;
}

/**
 * Checks that the `ffmpeg` and `ffprobe` binaries of the config run.
 *
 * @param {string} processor - The processor needing them, named in the error, i.e. `audio`.
 * @param {string} providerKey - The config disabling the processor, i.e. `AUDIO_PROVIDER`.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` if `ffmpeg` or `ffprobe` cannot be run.
 */
export function assertBinariesAvailable(
  processor: string,
  providerKey: string
): void {
  for (const [binary, key] of [
    [ffmpegConfig.PATH, 'FFMPEG_PATH'],
    [ffmpegConfig.PROBE_PATH, 'FFMPEG_PROBE_PATH']
  ]) {
    if (!isBinaryAvailable(binary)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The FFmpeg ${processor} processor cannot run '${binary}': install FFmpeg, set the path of the binary in ${key}, or disable the processor with ${providerKey}=none`
      );
    }
  }
}

/**
 * Checks that a binary of FFmpeg runs, with its `-version` argument.
 *
 * @param {string} binary - The binary, a name or a path.
 * @return {boolean} `true` if the binary runs.
 */
export function isBinaryAvailable(binary: string): boolean {
  try {
    execFileSync(binary, ['-version'], {
      stdio: 'ignore',
      timeout: 10_000,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}

/** Runs the tasks a few at once, the others waiting for their turn in the order they came. */
export class Limiter {
  /** @internal */
  private readonly _waiting: (() => void)[] = [];
  /** @internal */
  private _active = 0;

  constructor(private readonly _limit: number) {}

  /**
   * Runs a task once one of the slots is free.
   *
   * @param {() => Promise<T>} task - The task.
   * @return {Promise<T>} The result of the task.
   */
  public async run<T>(task: () => Promise<T>): Promise<T> {
    if (this._active >= this._limit) {
      // The slot is handed over by the task that frees it, so a task coming meanwhile cannot take it
      await new Promise<void>((resolve) => this._waiting.push(resolve));
    } else {
      this._active++;
    }

    try {
      return await task();
    } finally {
      const next = this._waiting.shift();
      if (next) {
        next();
      } else {
        this._active--;
      }
    }
  }
}

/** Calls back once a process ended, right away for one that ended or never started. */
function onceEnded(child: ChildProcess, done: () => void): void {
  if (
    child.pid === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    done();
  } else {
    child.once('exit', done);
  }
}

function runFailure(
  binary: string,
  error: Error & { code?: unknown; killed?: boolean },
  timeout: BinaryTimeout
): string {
  if (error.code === 'ENOENT' || error.code === 'EACCES') {
    return `Unable to run '${binary}': install FFmpeg, or set its path in the \`ffmpeg\` config (FFMPEG_PATH, FFMPEG_PROBE_PATH)`;
  }
  if (error.name === 'AbortError') {
    return `'${binary}' was stopped, since its output is no longer read`;
  }
  if (error.killed) {
    const key = timeout === 'TIMEOUT' ? 'timeout' : 'videoTimeout';
    return `'${binary}' did not finish within ${ffmpegConfig[timeout]} ms, the \`ffmpeg.${key}\` config (FFMPEG_${timeout})`;
  }
  return `'${binary}' failed: ${error.message}`;
}
