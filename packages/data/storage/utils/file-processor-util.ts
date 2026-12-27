import { Readable } from 'node:stream';
import {
  AudioProcessor,
  FileField,
  FileProcessingMode,
  ImageProcessor,
  VideoOutput,
  VideoProcessor
} from '@appweaver/common';
import { audioConfig } from '../audio-config';
import { imageConfig } from '../image-config';
import { videoConfig } from '../video-config';

/** The processors of the media types, each one only when enabled. */
export type FileProcessors = {
  image?: ImageProcessor;
  audio?: AudioProcessor;
  video?: VideoProcessor;
};

/** The processing of the files of a media type by the config of their file field. */
export type FileProcessor = {
  media: 'image' | 'audio' | 'video';
  /** Whether the file is processed in its upload, or by a job of the queue. */
  mode: FileProcessingMode;
  /** Whether the upload is kept beside the processed file. */
  keepOriginal: boolean;
  process: (stream: Readable) => Readable;
  /** The type of the processed file, when it is not the one of the upload. */
  output?: VideoOutput;
};

/**
 * Selects the processor of a file by its MIME type and the config of its file field: the image processor for every
 * image it supports, the audio and the video processors only for a field with an `audio` or a `video` config, since
 * encoding them again loses quality.
 *
 * @param {string} mimeType - The MIME type of the file.
 * @param {FileField} fileConfig - The config of the file field.
 * @param {FileProcessors} processors - The processors enabled.
 * @return {FileProcessor | undefined} The processor, or `undefined` for a file stored as it is.
 */
export function selectFileProcessor(
  mimeType: string,
  fileConfig: FileField,
  processors: FileProcessors
): FileProcessor | undefined {
  const { image, audio, video } = processors;

  if (image?.supports(mimeType)) {
    return {
      media: 'image',
      mode:
        fileConfig.image?.processing ??
        (imageConfig.PROCESSING as FileProcessingMode),
      keepOriginal: fileConfig.image?.keepOriginal ?? false,
      process: (stream) =>
        image.process(stream, mimeType, {
          ...fileConfig.image,
          maxPixels: fileConfig.image?.maxPixels ?? imageConfig.MAX_PIXELS
        })
    };
  }

  if (fileConfig.audio && audio?.supports(mimeType)) {
    return {
      media: 'audio',
      mode:
        fileConfig.audio.processing ??
        (audioConfig.PROCESSING as FileProcessingMode),
      keepOriginal: fileConfig.audio.keepOriginal ?? false,
      process: (stream) => audio.process(stream, mimeType, fileConfig.audio)
    };
  }

  if (fileConfig.video && video?.supports(mimeType)) {
    return {
      media: 'video',
      mode:
        fileConfig.video.processing ??
        (videoConfig.PROCESSING as FileProcessingMode),
      keepOriginal: fileConfig.video.keepOriginal ?? false,
      process: (stream) => video.process(stream, mimeType, fileConfig.video),
      output: video.output(mimeType, fileConfig.video)
    };
  }

  return undefined;
}
