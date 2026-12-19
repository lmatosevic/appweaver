import { Readable } from 'node:stream';
import {
  AudioConfig,
  AudioProcessor,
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
import {
  assertBinariesAvailable,
  Limiter,
  runBinary,
  transcodeUpload
} from './utils/ffmpeg-util';

const logger = createLogger('storage');

/** Transcodes the uploaded audio with the `ffmpeg` and `ffprobe` binaries of FFmpeg. */
export class FfmpegAudioProcessor extends AudioProcessor {
  /** @internal */
  private readonly _limiter = new Limiter(ffmpegConfig.CONCURRENCY);

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if `ffmpeg` or `ffprobe` cannot be run.
   */
  public assertAvailable(): void {
    assertBinariesAvailable('audio', 'AUDIO_PROVIDER');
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

    return transcodeUpload(
      stream,
      'appweaver-audio-',
      async (inputPath, outputPath, signal) => {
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
      }
    );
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
