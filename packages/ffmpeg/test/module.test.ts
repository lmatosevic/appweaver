import path from 'node:path';
import { AudioProcessor, VideoProcessor } from '@appweaver/common';
import { sourceLoggerNames } from '@appweaver/testing';
import manifest from '../module';

describe('module', () => {
  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('provides the audio and the video processors as ffmpeg', () => {
    expect(
      manifest.providers?.map(({ contract, name }) => [contract, name])
    ).toEqual([
      [AudioProcessor, 'ffmpeg'],
      [VideoProcessor, 'ffmpeg']
    ]);
  });
});
