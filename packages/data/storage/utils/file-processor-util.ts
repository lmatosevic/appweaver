import { Readable } from 'node:stream';
import {
  AudioProcessor,
  FileField,
  FileProcessingMode,
  ImageProcessor
} from '@appweaver/common';
import { audioConfig } from '../audio-config';
import { imageConfig } from '../image-config';

/** The processing of the files of a media type by the config of their file field. */
export type FileProcessor = {
  media: 'image' | 'audio';
  /** Whether the file is processed in its upload, or by a job of the queue. */
  mode: FileProcessingMode;
  /** Whether the upload is kept beside the processed file. */
  keepOriginal: boolean;
  process: (stream: Readable) => Readable;
};

/**
 * Selects the processor of a file by its MIME type and the config of its file field: the image processor for every
 * image it supports, the audio processor only for a field with an `audio` config, since encoding audio again loses
 * quality.
 *
 * @param {string} mimeType - The MIME type of the file.
 * @param {FileField} fileConfig - The config of the file field.
 * @param {ImageProcessor} [imageProcessor] - The image processor, when one is enabled.
 * @param {AudioProcessor} [audioProcessor] - The audio processor, when one is enabled.
 * @return {FileProcessor | undefined} The processor, or `undefined` for a file stored as it is.
 */
export function selectFileProcessor(
  mimeType: string,
  fileConfig: FileField,
  imageProcessor?: ImageProcessor,
  audioProcessor?: AudioProcessor
): FileProcessor | undefined {
  if (imageProcessor?.supports(mimeType)) {
    return {
      media: 'image',
      mode:
        fileConfig.image?.processing ??
        (imageConfig.PROCESSING as FileProcessingMode),
      keepOriginal: fileConfig.image?.keepOriginal ?? false,
      process: (stream) =>
        imageProcessor.process(stream, mimeType, fileConfig.image)
    };
  }

  if (fileConfig.audio && audioProcessor?.supports(mimeType)) {
    return {
      media: 'audio',
      mode:
        fileConfig.audio.processing ??
        (audioConfig.PROCESSING as FileProcessingMode),
      keepOriginal: fileConfig.audio.keepOriginal ?? false,
      process: (stream) =>
        audioProcessor.process(stream, mimeType, fileConfig.audio)
    };
  }

  return undefined;
}
