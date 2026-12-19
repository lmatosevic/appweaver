import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const audioConfig = defineConfig('audio', {
  /** Audio processor transcoding the uploaded audio: `auto` (`ffmpeg` when its module is enabled, otherwise none,
   * keeping the audio as it is uploaded), `ffmpeg`, `none`, or the module path of an implementation. Default:
   * `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' }),
  /** When the audio is transcoded: `inline` in the upload, or `background` by a job of the queue, the upload
   * answering at once with the audio as uploaded. The `audio.processing` of a file field overrides it. Default:
   * `'inline'`. */
  PROCESSING: Type.Enum(
    { inline: 'inline', background: 'background' },
    { default: 'inline' }
  )
});
