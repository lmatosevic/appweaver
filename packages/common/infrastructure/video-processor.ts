import { Readable } from 'node:stream';
import { VideoConfig } from '../types';

/** The type a processed video is stored with, which may differ from the one of its upload. */
export type VideoOutput = {
  /** The MIME type of the processed video, i.e. `video/mp4`. */
  mimeType: string;
  /** The extension of its file, without the dot, i.e. `mp4`. */
  extension: string;
};

/**
 * Transcodes the uploaded videos to one format, i.e. H.264 in an MP4 scaled down to a size, by the video config of
 * their file field. Without a video processor the videos are stored as they are uploaded.
 */
export abstract class VideoProcessor {
  /**
   * Checks if the processor transcodes the videos of a MIME type.
   *
   * @param {string} mimeType - The MIME type of the video, i.e. `video/quicktime`.
   * @return {boolean} `true` if the videos of the type are transcoded.
   */
  abstract supports(mimeType: string): boolean;

  /**
   * The type the videos of a file field are stored with, known before they are transcoded.
   *
   * @param {string} mimeType - The MIME type of the uploaded video.
   * @param {VideoConfig} [config] - The video config of the file field.
   * @return {VideoOutput} The MIME type and the extension of the transcoded video.
   */
  abstract output(mimeType: string, config?: VideoConfig): VideoOutput;

  /**
   * Transcodes a video by the video config of its file field. The stream fails with a `FileError`:
   * `FILE_PROCESSING_FAILED` for a content that is not a video of the type or exceeds the `maxDuration`,
   * `FILE_PROCESSOR_ERROR` when the processor itself fails.
   *
   * @param {Readable} stream - The stream of the uploaded video.
   * @param {string} mimeType - The MIME type of the uploaded video.
   * @param {VideoConfig} [config] - The video config of the file field: format, size, frame rate and bitrate.
   * @return {Readable} The stream of the transcoded video, of the type of {@link output}.
   */
  abstract process(
    stream: Readable,
    mimeType: string,
    config?: VideoConfig
  ): Readable;

  /**
   * Checks that the processor can transcode in this instance, i.e. that its binaries run. Called at the start of an
   * instance transcoding the videos of a file field, never of one leaving them all to a worker instance, which only
   * calls {@link supports} and {@link output}.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the processor cannot run.
   */
  assertAvailable?(): void;
}
