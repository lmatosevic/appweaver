import { Readable } from 'node:stream';
import {
  createLogger,
  ErrorCode,
  FileError,
  VideoConfig,
  VideoOutput,
  VideoProcessor
} from '@appweaver/common';
import { ffmpegConfig } from './config';
import {
  assertBinariesAvailable,
  Limiter,
  runBinary,
  transcodeUpload
} from './utils/ffmpeg-util';
import {
  parseVideoConfig,
  parseVideoSource,
  videoDemuxer,
  videoFormat,
  videoProbeArguments,
  VideoSource,
  videoTranscodeArguments
} from './utils/video-util';

const logger = createLogger('storage');

/** Transcodes the uploaded videos with the `ffmpeg` and `ffprobe` binaries of FFmpeg. */
export class FfmpegVideoProcessor extends VideoProcessor {
  /** @internal */
  private readonly _limiter = new Limiter(ffmpegConfig.CONCURRENCY);

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if `ffmpeg` or `ffprobe` cannot be run.
   */
  public assertAvailable(): void {
    assertBinariesAvailable('video', 'VIDEO_PROVIDER');
  }

  public supports(mimeType: string): boolean {
    return videoDemuxer(mimeType) !== undefined;
  }

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a `format` that is not `mp4` or `webm`.
   */
  public output(_mimeType: string, config?: VideoConfig): VideoOutput {
    const { mimeType, extension } = videoFormat(config);
    return { mimeType, extension };
  }

  /**
   * Transcodes the video to the format of its config: its first video stream and its first audio stream in stereo,
   * turned the way it is shown, scaled down to the size of the config, without its tags unless they are kept. The
   * upload is kept in a temporary file while it is transcoded, at most `ffmpeg.concurrency` at once.
   */
  public process(
    stream: Readable,
    mimeType: string,
    config: VideoConfig = {}
  ): Readable {
    const demuxer = videoDemuxer(mimeType);
    if (!demuxer) {
      return stream;
    }

    return transcodeUpload(
      stream,
      'appweaver-video-',
      async (inputPath, outputPath, signal) => {
        const start = performance.now();
        const source = await this._limiter.run(() =>
          this.run(mimeType, demuxer, config, inputPath, outputPath, signal)
        );

        logger.debug(
          {
            mimeType,
            codec: source.codec,
            width: source.width,
            height: source.height,
            sourceDurationMs: source.durationMs,
            durationMs: Math.round(performance.now() - start)
          },
          'Video processed'
        );
      }
    );
  }

  /** @internal */
  private async run(
    mimeType: string,
    demuxer: string,
    config: VideoConfig,
    inputPath: string,
    outputPath: string,
    signal: AbortSignal
  ): Promise<VideoSource> {
    const options = parseVideoConfig(config);
    const maxDurationMs = options.maxDurationMs;

    // A file processed in the background may hold the output of an attempt that stored it and then failed
    let source: VideoSource | undefined;
    for (const candidate of new Set([demuxer, options.format.demuxer])) {
      source = await this.probe(candidate, inputPath, signal);
      if (source) {
        demuxer = candidate;
        break;
      }
    }
    if (!source) {
      throw new FileError(
        ErrorCode.FileProcessingFailed,
        `The content of the file is not a video of its type ${mimeType}`,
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
        `The video is longer than the limit of ${maxDurationMs} ms`,
        { mimeType, reason: 'duration', maxDurationMs }
      );

    if (tooLong(source.durationMs)) {
      throw tooLongError();
    }

    const result = await runBinary(
      ffmpegConfig.PATH,
      videoTranscodeArguments(demuxer, source, options, inputPath, outputPath),
      signal,
      'VIDEO_TIMEOUT'
    );
    if (result.code !== 0) {
      throw new FileError(
        ErrorCode.FileProcessorError,
        `'${ffmpegConfig.PATH}' failed to transcode the video: ${result.stderr.trim()}`,
        { processor: 'ffmpeg' }
      );
    }

    // The duration a recording does not tell is the one of its output, cut right after the limit
    if (maxDurationMs !== undefined && source.durationMs === undefined) {
      const output = await this.probe(
        options.format.demuxer,
        outputPath,
        signal
      );
      if (tooLong(output?.durationMs)) {
        throw tooLongError();
      }
    }

    return source;
  }

  /** @internal */
  private async probe(
    demuxer: string,
    filePath: string,
    signal: AbortSignal
  ): Promise<VideoSource | undefined> {
    const result = await runBinary(
      ffmpegConfig.PROBE_PATH,
      videoProbeArguments(demuxer, filePath),
      signal
    );
    return result.code === 0 ? parseVideoSource(result.stdout) : undefined;
  }
}
