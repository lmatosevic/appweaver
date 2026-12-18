import { execFile, execFileSync } from 'node:child_process';
import { ErrorCode, FileError } from '@appweaver/common';
import { ffmpegConfig } from '../config';

/** The output of a finished run of `ffmpeg` or `ffprobe`. */
export type BinaryResult = {
  /** The exit code, `0` for a run without an error. */
  code: number;
  stdout: string;
  stderr: string;
};

/**
 * Runs `ffmpeg` or `ffprobe`, stopped after the `ffmpeg.timeout` config. A run that ends with an error exit code
 * resolves with it, since it tells about the file as often as about the binary.
 *
 * @param {string} binary - The binary, a name or a path.
 * @param {string[]} args - The arguments.
 * @param {AbortSignal} [signal] - Stops the run when aborted.
 * @return {Promise<BinaryResult>} The exit code and the output of the run.
 * @throws {FileError} `FILE_PROCESSOR_ERROR` if the binary cannot be run, is stopped or does not finish in time.
 */
export function runBinary(
  binary: string,
  args: string[],
  signal?: AbortSignal
): Promise<BinaryResult> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        timeout: ffmpegConfig.TIMEOUT,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        signal
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr });
        } else if (typeof error.code === 'number') {
          resolve({ code: error.code, stdout, stderr });
        } else {
          reject(
            new FileError(
              ErrorCode.FileProcessorError,
              runFailure(binary, error),
              { processor: 'ffmpeg' },
              { cause: error }
            )
          );
        }
      }
    );
  });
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

function runFailure(
  binary: string,
  error: Error & { code?: unknown; killed?: boolean }
): string {
  if (error.code === 'ENOENT' || error.code === 'EACCES') {
    return `Unable to run '${binary}': install FFmpeg, or set its path in the \`ffmpeg\` config (FFMPEG_PATH, FFMPEG_PROBE_PATH)`;
  }
  if (error.name === 'AbortError') {
    return `'${binary}' was stopped, since its output is no longer read`;
  }
  if (error.killed) {
    return `'${binary}' did not finish within ${ffmpegConfig.TIMEOUT} ms, the \`ffmpeg.timeout\` config (FFMPEG_TIMEOUT)`;
  }
  return `'${binary}' failed: ${error.message}`;
}
