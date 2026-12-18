import { Readable } from 'node:stream';
import { configOverrides } from '@appweaver/common';
import { selectFileProcessor } from '../../../storage/utils/file-processor-util';

describe('file-processor-util', () => {
  const processor = (supported: boolean) => ({
    supports: jest.fn().mockReturnValue(supported),
    process: jest.fn((stream: Readable) => stream)
  });
  const videoProcessor = (supported: boolean) => ({
    ...processor(supported),
    output: jest
      .fn()
      .mockReturnValue({ mimeType: 'video/mp4', extension: 'mp4' })
  });

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('selectFileProcessor', () => {
    test('selects the image processor for an image, with or without an image config', () => {
      const image = processor(true);
      const stream = Readable.from([]);

      const selected = selectFileProcessor('image/png', {}, { image });
      selected!.process(stream);

      expect(selected).toMatchObject({ media: 'image', mode: 'inline' });
      expect(selected!.output).toBeUndefined();
      expect(image.process).toHaveBeenCalledWith(
        stream,
        'image/png',
        undefined
      );
    });

    test('selects the audio processor only for a field with an audio config', () => {
      const audio = processor(true);
      const stream = Readable.from([]);
      const config = { bitrate: '64k' };

      expect(selectFileProcessor('audio/mpeg', {}, { audio })).toBeUndefined();

      const selected = selectFileProcessor(
        'audio/mpeg',
        { audio: config },
        { image: processor(false), audio }
      );
      selected!.process(stream);

      expect(selected).toMatchObject({ media: 'audio', mode: 'inline' });
      expect(selected!.output).toBeUndefined();
      expect(audio.process).toHaveBeenCalledWith(stream, 'audio/mpeg', config);
    });

    test('selects the video processor only for a field with a video config, with its output', () => {
      const video = videoProcessor(true);
      const stream = Readable.from([]);
      const config = { maxWidth: 1280 };

      expect(
        selectFileProcessor('video/quicktime', {}, { video })
      ).toBeUndefined();
      expect(video.output).not.toHaveBeenCalled();

      const selected = selectFileProcessor(
        'video/quicktime',
        { video: config },
        { image: processor(false), audio: processor(true), video }
      );
      selected!.process(stream);

      expect(selected).toMatchObject({
        media: 'video',
        mode: 'background',
        keepOriginal: false,
        output: { mimeType: 'video/mp4', extension: 'mp4' }
      });
      expect(video.output).toHaveBeenCalledWith('video/quicktime', config);
      expect(video.process).toHaveBeenCalledWith(
        stream,
        'video/quicktime',
        config
      );
    });

    test('tells whether the field keeps its uploads', () => {
      expect(
        selectFileProcessor('image/png', {}, { image: processor(true) })
          ?.keepOriginal
      ).toBe(false);
      expect(
        selectFileProcessor(
          'image/png',
          { image: { keepOriginal: true } },
          { image: processor(true) }
        )?.keepOriginal
      ).toBe(true);
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: {} },
          { audio: processor(true) }
        )?.keepOriginal
      ).toBe(false);
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: { keepOriginal: true } },
          { audio: processor(true) }
        )?.keepOriginal
      ).toBe(true);
      expect(
        selectFileProcessor(
          'video/mp4',
          { video: { keepOriginal: true } },
          { video: videoProcessor(true) }
        )?.keepOriginal
      ).toBe(true);
    });

    test('selects no processor for a type none supports, or without one', () => {
      expect(
        selectFileProcessor(
          'application/pdf',
          { image: {}, audio: {}, video: {} },
          {
            image: processor(false),
            audio: processor(false),
            video: videoProcessor(false)
          }
        )
      ).toBeUndefined();
      expect(
        selectFileProcessor('image/png', { image: {}, audio: {} }, {})
      ).toBeUndefined();
      expect(
        selectFileProcessor('video/mp4', { video: {} }, {})
      ).toBeUndefined();
    });

    test('takes the mode of the field over the one of the config', () => {
      configOverrides.IMAGE_PROCESSING = 'background';
      configOverrides.AUDIO_PROCESSING = 'background';
      configOverrides.VIDEO_PROCESSING = 'inline';

      expect(
        selectFileProcessor('image/png', {}, { image: processor(true) })?.mode
      ).toBe('background');
      expect(
        selectFileProcessor(
          'image/png',
          { image: { processing: 'inline' } },
          { image: processor(true) }
        )?.mode
      ).toBe('inline');
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: {} },
          { audio: processor(true) }
        )?.mode
      ).toBe('background');
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: { processing: 'inline' } },
          { audio: processor(true) }
        )?.mode
      ).toBe('inline');
      expect(
        selectFileProcessor(
          'video/mp4',
          { video: {} },
          { video: videoProcessor(true) }
        )?.mode
      ).toBe('inline');
      expect(
        selectFileProcessor(
          'video/mp4',
          { video: { processing: 'background' } },
          { video: videoProcessor(true) }
        )?.mode
      ).toBe('background');
    });
  });
});
