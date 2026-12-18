import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const videoConfig = defineConfig('video', {
  /** Video processor transcoding the uploaded videos: `auto` (`ffmpeg` when its module is enabled, otherwise none,
   * keeping the videos as they are uploaded), `ffmpeg`, `none`, or the module path of an implementation. Default:
   * `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' }),
  /** When the videos are transcoded: `background` by a job of the queue, the upload answering at once with the video
   * as uploaded, or `inline` in the upload. The `video.processing` of a file field overrides it. Default:
   * `'background'`. */
  PROCESSING: Type.Enum(
    { inline: 'inline', background: 'background' },
    { default: 'background' }
  )
});
