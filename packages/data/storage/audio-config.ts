import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const audioConfig = defineConfig('audio', {
  /** Audio processor transcoding the uploaded audio: `auto` (`ffmpeg` when its module is enabled, otherwise none,
   * keeping the audio as it is uploaded), `ffmpeg`, `none`, or the module path of an implementation. Default:
   * `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});
