import { PassThrough, Readable } from 'node:stream';
import Sharp from 'sharp';
import { SharpImageProcessor } from '../sharp-image-processor';

/** Reads a stream into a buffer, failing when it neither ends nor fails in time. */
function read(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => reject(new Error('Not finished')), 3000);
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      clearTimeout(timeout);
      resolve(Buffer.concat(chunks));
    });
    stream.on('error', (e) => {
      clearTimeout(timeout);
      reject(e);
    });
  });
}

const image = (format: 'jpeg' | 'png' | 'gif', width = 40, height = 20) =>
  Sharp({
    create: { width, height, channels: 3, background: '#336699' }
  })
    .toFormat(format)
    .toBuffer();

describe('sharp-image-processor', () => {
  const processor = new SharpImageProcessor();

  describe('supports', () => {
    test('supports the image types it writes', () => {
      expect(processor.supports('image/jpeg')).toBe(true);
      expect(processor.supports('image/webp')).toBe(true);
      expect(processor.supports('image/gif')).toBe(false);
    });

    test.each(['constructor', 'toString', '__proto__'])(
      'does not support the type %s',
      (mimeType) => {
        expect(processor.supports(mimeType)).toBe(false);
      }
    );
  });

  describe('process', () => {
    test('leaves an unsupported type as it is', () => {
      const stream = Readable.from([Buffer.from('text')]);

      expect(processor.process(stream, 'text/plain')).toBe(stream);
    });

    test('rejects an image above its most pixels', async () => {
      const upload = await image('png', 100, 100);
      const limited = (maxPixels: number) =>
        read(
          processor.process(Readable.from([upload]), 'image/png', { maxPixels })
        );

      await expect(limited(9_999)).rejects.toThrow('pixel limit');
      await expect(limited(10_000)).resolves.toBeInstanceOf(Buffer);
      // Without a config too: 1 KB decoded into 80 megapixels
      await expect(
        read(
          processor.process(
            Readable.from([await image('png', 10_000, 8_000)]),
            'image/png'
          )
        )
      ).rejects.toThrow('pixel limit');
    });

    test('resizes and compresses an image by its config', async () => {
      const output = await read(
        processor.process(
          Readable.from([await image('png', 800, 600)]),
          'image/webp',
          { maxWidth: 200, quality: 50 }
        )
      );

      const metadata = await Sharp(output).metadata();
      expect(metadata).toMatchObject({
        format: 'webp',
        width: 200,
        height: 150
      });
    });

    test('applies the orientation and strips the metadata', async () => {
      const input = await Sharp(await image('jpeg'))
        .withMetadata({ orientation: 6 })
        .toBuffer();

      const output = await read(
        processor.process(Readable.from([input]), 'image/jpeg')
      );

      const metadata = await Sharp(output).metadata();
      expect(metadata).toMatchObject({ width: 20, height: 40 });
      expect(metadata.exif).toBeUndefined();
    });

    test('writes an image in the format of its MIME type', async () => {
      const output = await read(
        processor.process(Readable.from([await image('gif')]), 'image/jpeg')
      );

      expect((await Sharp(output).metadata()).format).toBe('jpeg');
    });

    test('fails for a file that is not an image', async () => {
      await expect(
        read(
          processor.process(
            Readable.from([Buffer.from('not an image')]),
            'image/png'
          )
        )
      ).rejects.toThrow(/unsupported image format/);
    });

    test('fails when the upload fails', async () => {
      const upload = new PassThrough();
      const output = processor.process(upload, 'image/jpeg', { maxWidth: 10 });

      upload.write((await image('jpeg')).subarray(0, 100));
      upload.destroy(new Error('Upload aborted'));

      await expect(read(output)).rejects.toThrow('Upload aborted');
    });
  });
});
