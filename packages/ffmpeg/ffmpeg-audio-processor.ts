import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AudioConfig,
  AudioProcessor,
  ConfigurationError,
  createLogger,
  ErrorCode,
  FileError
} from '@appweaver/common';
import { ffmpegConfig } from './config';
import {
  AudioFormat,
  audioFormat,
  AudioSource,
  parseAudioConfig,
  parseAudioSource,
  probeArguments,
  transcodeArguments
} from './utils/audio-util';
import { isBinaryAvailable, Limiter, runBinary } from './utils/ffmpeg-util';

const logger = createLogger('storage');

/** Transcodes the uploaded audio with the `ffmpeg` and `ffprobe` binaries of FFmpeg. */
export class FfmpegAudioProcessor extends AudioProcessor {
  /** @internal */
  private readonly _limiter = new Limiter(ffmpegConfig.CONCURRENCY);

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if `ffmpeg` or `ffprobe` cannot be run.
   */
  constructor() {
    super();

    for (const [binary, key] of [
      [ffmpegConfig.PATH, 'FFMPEG_PATH'],
      [ffmpegConfig.PROBE_PATH, 'FFMPEG_PROBE_PATH']
    ]) {
      if (!isBinaryAvailable(binary)) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The FFmpeg audio processor cannot run '${binary}': install FFmpeg, set the path of the binary in ${key}, or disable the processor with AUDIO_PROVIDER=none`
        );
      }
    }
  }

  public supports(mimeType: string): boolean {
    return audioFormat(mimeType) !== undefined;
  }

  /**
   * Transcodes the audio by its config, writing it in the format of its MIME type: the first audio stream only,
   * without its tags unless they are kept, and never above the bitrate, the channels and the sample rate of the
   * upload. The upload is kept in a temporary file while it is transcoded, at most `ffmpeg.concurrency` at once.
   */
  public process(
    stream: Readable,
    mimeType: string,
    config: AudioConfig = {}
  ): Readable {
    const format = audioFormat(mimeType);
    if (!format) {
      return stream;
    }

    const controller = new AbortController();
    const output = Readable.from(
      this.transcode(stream, mimeType, format, config, controller.signal),
      { objectMode: false }
    );
    // Stops a run whose output is no longer read, i.e. of an upload that failed
    output.once('close', () => controller.abort());
    // An upload may fail before it is read, while its temporary directory is created
    stream.once('error', (e) => output.destroy(e));
    return output;
  }

  /** @internal */
  private async *transcode(
    stream: Readable,
    mimeType: string,
    format: AudioFormat,
    config: AudioConfig,
    signal: AbortSignal
  ): AsyncGenerator<Buffer> {
    const tempDir = ffmpegConfig.TEMP_DIR ?? os.tmpdir();
    await fs.mkdir(tempDir, { recursive: true });
    const dir = await fs.mkdtemp(path.join(tempDir, 'appweaver-audio-'));

    try {
      const inputPath = path.join(dir, 'input');
      const outputPath = path.join(dir, 'output');

      // A file rather than a pipe, since the index of an M4A may be at its end
      await pipeline(stream, createWriteStream(inputPath), { signal });

      const start = performance.now();
      const source = await this._limiter.run(() =>
        this.run(mimeType, format, config, inputPath, outputPath, signal)
      );

      logger.debug(
        {
          mimeType,
          codec: source.codec,
          sourceDurationMs: source.durationMs,
          durationMs: Math.round(performance.now() - start)
        },
        'Audio processed'
      );

      yield* createReadStream(outputPath);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  /** @internal */
  private async run(
    mimeType: string,
    format: AudioFormat,
    config: AudioConfig,
    inputPath: string,
    outputPath: string,
    signal: AbortSignal
  ): Promise<AudioSource> {
    const options = parseAudioConfig(config);
    const maxDurationMs = options.maxDurationMs;

    const source = await this.probe(format, inputPath, signal);
    if (!source) {
      throw new FileError(
        ErrorCode.FileProcessingFailed,
        `The content of the file is not audio of its type ${mimeType}`,
        { mimeType, reason: 'content' }
      );
    }

    const tooLong = (durationMs?: number) =>
      maxDurationMs !== undefined &&
      durationMs !== undefined &&
      durationMs > maxDurationMs;
    const tooLongError = () =>
      new FileError(
        ErrorCode.FileProcessingFailed,
        `The audio is longer than the limit of ${maxDurationMs} ms`,
        { mimeType, reason: 'duration', maxDurationMs }
      );

    if (tooLong(source.durationMs)) {
      throw tooLongError();
    }

    const result = await runBinary(
      ffmpegConfig.PATH,
      transcodeArguments(format, source, options, inputPath, outputPath),
      signal
    );
    if (result.code !== 0) {
      throw new FileError(
        ErrorCode.FileProcessorError,
        `'${ffmpegConfig.PATH}' failed to transcode the audio: ${result.stderr.trim()}`,
        { processor: 'ffmpeg' }
      );
    }

    // The duration a recording does not tell is the one of its output, cut right after the limit
    if (maxDurationMs !== undefined && source.durationMs === undefined) {
      const output = await this.probe(format, outputPath, signal);
      if (tooLong(output?.durationMs)) {
        throw tooLongError();
      }
    }

    return source;
  }

  /** @internal */
  private async probe(
    format: AudioFormat,
    filePath: string,
    signal: AbortSignal
  ): Promise<AudioSource | undefined> {
    const result = await runBinary(
      ffmpegConfig.PROBE_PATH,
      probeArguments(format, filePath),
      signal
    );
    return result.code === 0 ? parseAudioSource(result.stdout) : undefined;
  }
}
