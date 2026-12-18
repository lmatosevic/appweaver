import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const ffmpegConfig = defineConfig('ffmpeg', {
  /** The `ffmpeg` binary, a name found in the `PATH` or a path. Default: `'ffmpeg'`. */
  PATH: Type.String({ default: 'ffmpeg' }),
  /** The `ffprobe` binary, a name found in the `PATH` or a path. Default: `'ffprobe'`. */
  PROBE_PATH: Type.String({ default: 'ffprobe' }),
  /** The longest a run of `ffmpeg` takes before it is stopped and the upload fails, milliseconds or a duration string.
   * Default: `'5m'`. */
  TIMEOUT: Duration({ default: '5m', minimum: 1000 }),
  /** The longest the transcoding of a video takes before it is stopped and fails, milliseconds or a duration string.
   * Default: `'30m'`. */
  VIDEO_TIMEOUT: Duration({ default: '30m', minimum: 1000 }),
  /** The most files of a media type processed at once, the others waiting for their turn. Default: `2`. */
  CONCURRENCY: Type.Integer({ default: 2, minimum: 1 }),
  /** Directory of the temporary files of the uploads being processed (default: the temporary directory of the
   * system). */
  TEMP_DIR: Type.Optional(Type.String())
});
