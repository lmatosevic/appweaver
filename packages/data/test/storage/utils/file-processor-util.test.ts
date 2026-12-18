import { Readable } from 'node:stream';
import { configOverrides } from '@appweaver/common';
import { selectFileProcessor } from '../../../storage/utils/file-processor-util';

describe('file-processor-util', () => {
  const processor = (supported: boolean) => ({
    supports: jest.fn().mockReturnValue(supported),
    process: jest.fn((stream: Readable) => stream)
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

      const selected = selectFileProcessor('image/png', {}, image, undefined);
      selected!.process(stream);

      expect(selected).toMatchObject({ media: 'image', mode: 'inline' });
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

      expect(
        selectFileProcessor('audio/mpeg', {}, undefined, audio)
      ).toBeUndefined();

      const selected = selectFileProcessor(
        'audio/mpeg',
        { audio: config },
        processor(false),
        audio
      );
      selected!.process(stream);

      expect(selected).toMatchObject({ media: 'audio', mode: 'inline' });
      expect(audio.process).toHaveBeenCalledWith(stream, 'audio/mpeg', config);
    });

    test('tells whether the field keeps its uploads', () => {
      expect(
        selectFileProcessor('image/png', {}, processor(true))?.keepOriginal
      ).toBe(false);
      expect(
        selectFileProcessor(
          'image/png',
          { image: { keepOriginal: true } },
          processor(true)
        )?.keepOriginal
      ).toBe(true);
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: {} },
          undefined,
          processor(true)
        )?.keepOriginal
      ).toBe(false);
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: { keepOriginal: true } },
          undefined,
          processor(true)
        )?.keepOriginal
      ).toBe(true);
    });

    test('selects no processor for a type none supports, or without one', () => {
      expect(
        selectFileProcessor(
          'application/pdf',
          { image: {}, audio: {} },
          processor(false),
          processor(false)
        )
      ).toBeUndefined();
      expect(
        selectFileProcessor('image/png', { image: {}, audio: {} })
      ).toBeUndefined();
    });

    test('takes the mode of the field over the one of the config', () => {
      configOverrides.IMAGE_PROCESSING = 'background';
      configOverrides.AUDIO_PROCESSING = 'background';

      expect(selectFileProcessor('image/png', {}, processor(true))?.mode).toBe(
        'background'
      );
      expect(
        selectFileProcessor(
          'image/png',
          { image: { processing: 'inline' } },
          processor(true)
        )?.mode
      ).toBe('inline');
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: {} },
          undefined,
          processor(true)
        )?.mode
      ).toBe('background');
      expect(
        selectFileProcessor(
          'audio/mpeg',
          { audio: { processing: 'inline' } },
          undefined,
          processor(true)
        )?.mode
      ).toBe('inline');
    });
  });
});
