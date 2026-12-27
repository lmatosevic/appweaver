import { Readable } from 'node:stream';
import Sharp, { FormatEnum, OutputInfo } from 'sharp';
import { createLogger, ImageConfig, ImageProcessor } from '@appweaver/common';

const logger = createLogger('storage');

const IMAGE_MIME_FORMATS: Record<string, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/tiff': 'tiff'
};

/** The most pixels decoded without a limit in the config: a photo of 64 megapixels, far below the 268 of sharp. */
const DEFAULT_MAX_PIXELS = 65_000_000;

/** Transforms the uploaded images with sharp. */
export class SharpImageProcessor extends ImageProcessor {
  public supports(mimeType: string): boolean {
    return Object.hasOwn(IMAGE_MIME_FORMATS, mimeType);
  }

  /**
   * Applies the EXIF-based autorotation, then resizes and compresses the image by its config, writing it in the format
   * of its MIME type without its metadata. When no config is provided, only the autorotation is applied. An image of more
   * pixels than `maxPixels` fails before it is decoded.
   */
  public process(
    stream: Readable,
    mimeType: string,
    config?: ImageConfig
  ): Readable {
    if (!this.supports(mimeType)) {
      return stream;
    }
    const format = IMAGE_MIME_FORMATS[mimeType];

    let pipeline = Sharp({
      limitInputPixels: config?.maxPixels ?? DEFAULT_MAX_PIXELS,
      sequentialRead: true
    }).rotate();

    if (config) {
      const width = config.width ?? config.maxWidth;
      const height = config.height ?? config.maxHeight;
      const fit = config.fit ?? 'inside';

      if (width || height) {
        pipeline = pipeline.resize({
          width: width ?? undefined,
          height: height ?? undefined,
          fit,
          withoutEnlargement: !config.width && !config.height
        });
      }
    }

    // The format of the MIME type it is stored with, whatever the upload holds
    const opts = config?.quality ? { quality: config.quality } : {};
    pipeline = pipeline.toFormat(format as keyof FormatEnum, opts);

    const start = performance.now();
    pipeline.once('info', (info: OutputInfo) =>
      logger.debug(
        {
          mimeType,
          format: info.format,
          width: info.width,
          height: info.height,
          size: info.size,
          durationMs: Math.round(performance.now() - start)
        },
        'Image processed'
      )
    );

    // pipe() does not forward the error of an aborted upload, which would
    // leave the image waiting for the rest of its input
    stream.once('error', (e) => pipeline.destroy(e));
    return stream.pipe(pipeline);
  }
}
