import {
  AudioProcessor,
  defineModule,
  VideoProcessor
} from '@appweaver/common';
import { ffmpegConfig } from './config';

/** The FFmpeg audio and video processors, transcoding the uploaded audio and videos. */
export default defineModule({
  name: '@appweaver/ffmpeg',
  config: [ffmpegConfig],
  loggers: ['storage'],
  providers: [
    {
      contract: AudioProcessor,
      name: 'ffmpeg',
      load: () => import('./ffmpeg-audio-processor')
    },
    {
      contract: VideoProcessor,
      name: 'ffmpeg',
      load: () => import('./ffmpeg-video-processor')
    }
  ]
});
