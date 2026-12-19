import {
  AudioProcessor,
  ImageProcessor,
  createLogger,
  ResourceModel,
  VideoProcessor
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import {
  warnUnprocessedAudio,
  warnUnprocessedImages,
  warnUnprocessedVideos
} from '../../resource/load-data-resources';

const logger = createLogger('resource');

/** Registers a model with the given file fields. */
const model = (name: string, files: Record<string, object>) =>
  context.resource.models.set(name, {
    name,
    config: { name, files }
  } as unknown as ResourceModel);

describe('load-data-resources', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    resetContext();
    warn = jest.spyOn(logger, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  describe('warnUnprocessedImages', () => {
    test('warns about the fields transforming images without a processor', () => {
      model('User', { avatar: { image: { maxWidth: 256 } }, cv: {} });
      model('Post', { cover: { image: { quality: 80 } } });

      warnUnprocessedImages();

      expect(warn).toHaveBeenCalledWith(
        { fields: ['User.avatar', 'Post.cover'] },
        expect.stringContaining('no image processor is provided')
      );
    });

    test('stays silent with an image processor', () => {
      model('User', { avatar: { image: { maxWidth: 256 } } });
      define({ supports: () => true }, ImageProcessor);

      warnUnprocessedImages();

      expect(warn).not.toHaveBeenCalled();
    });

    test('stays silent without fields transforming images', () => {
      model('User', { cv: {} });

      warnUnprocessedImages();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('warnUnprocessedAudio', () => {
    test('warns about the fields transcoding audio without a processor', () => {
      model('User', { voice: { audio: { bitrate: '64k' } }, cv: {} });
      model('Song', { track: { audio: {} }, cover: { image: {} } });

      warnUnprocessedAudio();

      expect(warn).toHaveBeenCalledWith(
        { fields: ['User.voice', 'Song.track'] },
        expect.stringContaining('no audio processor is provided')
      );
    });

    test('stays silent with an audio processor', () => {
      model('User', { voice: { audio: { bitrate: '64k' } } });
      define({ supports: () => true }, AudioProcessor);

      warnUnprocessedAudio();

      expect(warn).not.toHaveBeenCalled();
    });

    test('stays silent without fields transcoding audio', () => {
      model('User', { avatar: { image: { maxWidth: 256 } } });

      warnUnprocessedAudio();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('warnUnprocessedVideos', () => {
    test('warns about the fields transcoding videos without a processor', () => {
      model('User', { intro: { video: { maxWidth: 1280 } }, cv: {} });
      model('Lesson', { clip: { video: {} }, cover: { image: {} } });

      warnUnprocessedVideos();

      expect(warn).toHaveBeenCalledWith(
        { fields: ['User.intro', 'Lesson.clip'] },
        expect.stringContaining('no video processor is provided')
      );
    });

    test('stays silent with a video processor', () => {
      model('User', { intro: { video: {} } });
      define({ supports: () => true }, VideoProcessor);

      warnUnprocessedVideos();

      expect(warn).not.toHaveBeenCalled();
    });

    test('stays silent without fields transcoding videos', () => {
      model('User', { voice: { audio: {} } });

      warnUnprocessedVideos();

      expect(warn).not.toHaveBeenCalled();
    });
  });
});
