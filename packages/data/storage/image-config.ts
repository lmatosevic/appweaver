import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const imageConfig = defineConfig('image', {
  /** Image processor transforming the uploaded images: `auto` (`sharp` when its module is enabled, otherwise none,
   * keeping the images as they are uploaded), `sharp`, `none`, or the module path of an implementation. Default:
   * `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' }),
  /** When the images are processed: `inline` in the upload, or `background` by a job of the queue, the upload
   * answering at once with the image as uploaded. The `image.processing` of a file field overrides it. Default:
   * `'inline'`. */
  PROCESSING: Type.Enum(
    { inline: 'inline', background: 'background' },
    { default: 'inline' }
  ),
  /** The most pixels of an uploaded image, its width times its height: a small file may hold an image taking gigabytes
   * once decoded. A larger one is rejected. The `image.maxPixels` of a file field overrides it. Default: `64000000`. */
  MAX_PIXELS: Type.Integer({ default: 64_000_000, minimum: 1 })
});
