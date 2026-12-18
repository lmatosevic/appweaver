import { AudioProcessor, defineModule } from '@appweaver/common';
import { ffmpegConfig } from './config';

/** The FFmpeg audio processor, transcoding the uploaded audio. */
export default defineModule({
  name: '@appweaver/ffmpeg',
  config: [ffmpegConfig],
  loggers: ['storage'],
  providers: [
    {
      contract: AudioProcessor,
      name: 'ffmpeg',
      load: () => import('./ffmpeg-audio-processor')
    }
  ]
});
