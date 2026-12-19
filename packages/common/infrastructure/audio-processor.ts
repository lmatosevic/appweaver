import { Readable } from 'node:stream';
import { AudioConfig } from '../types';

/**
 * Transcodes the uploaded audio, i.e. lowering its bitrate and normalizing its loudness by the audio config of its file
 * field. Without an audio processor the audio is stored as it is uploaded.
 */
export abstract class AudioProcessor {
  /**
   * Checks if the processor transcodes the audio of a MIME type.
   *
   * @param {string} mimeType - The MIME type of the audio, i.e. `audio/mpeg`.
   * @return {boolean} `true` if the audio of the type is transcoded.
   */
  abstract supports(mimeType: string): boolean;

  /**
   * Transcodes an audio file by the audio config of its file field. The stream fails with a `FileError`:
   * `FILE_PROCESSING_FAILED` for a content that is not audio of the type or exceeds the `maxDuration`,
   * `FILE_PROCESSOR_ERROR` when the processor itself fails.
   *
   * @param {Readable} stream - The stream of the uploaded audio.
   * @param {string} mimeType - The MIME type of the audio.
   * @param {AudioConfig} [config] - The audio config of the file field: bitrate, channels, sample rate and loudness.
   * @return {Readable} The stream of the transcoded audio, in the same format.
   */
  abstract process(
    stream: Readable,
    mimeType: string,
    config?: AudioConfig
  ): Readable;

  /**
   * Checks that the processor can transcode in this instance, i.e. that its binaries run. Called at the start of an
   * instance transcoding the audio of a file field, never of one leaving it all to a worker instance, which only calls
   * {@link supports}.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the processor cannot run.
   */
  assertAvailable?(): void;
}
