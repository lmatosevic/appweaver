import { Readable } from 'node:stream';
import {
  peekStream,
  resolveContentType,
  sniffContentType
} from '../../../storage/utils/content-type-util';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const ftyp = (brand: string) =>
  Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`)]);

describe('content-type-util', () => {
  describe('sniffContentType', () => {
    test.each([
      ['image/png', png],
      ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
      ['image/gif', Buffer.from('GIF89a...')],
      ['image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')],
      ['image/avif', ftyp('avif')],
      ['image/heic', ftyp('heic')],
      ['video/mp4', ftyp('isom')],
      ['video/quicktime', ftyp('qt  ')],
      ['application/pdf', Buffer.from('%PDF-1.7')],
      ['application/zip', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
      ['application/gzip', Buffer.from([0x1f, 0x8b, 8])],
      ['audio/wav', Buffer.from('RIFF\0\0\0\0WAVEfmt ')],
      ['application/x-msdownload', Buffer.from('MZ\x90\0')],
      ['text/html', Buffer.from('\uFEFF  <!DOCTYPE html><html>')],
      ['image/svg+xml', Buffer.from('<?xml version="1.0"?>\n<svg xmlns="">')]
    ])('tells %s', (type, head) => {
      expect(sniffContentType(head)).toBe(type);
    });

    test('tells nothing of a text without a signature', () => {
      expect(sniffContentType(Buffer.from('name,email\n'))).toBeUndefined();
    });
  });

  describe('resolveContentType', () => {
    test('keeps the declared type the content shows, or holds', () => {
      expect(resolveContentType('image/png', png)).toEqual({
        type: 'image/png',
        mismatch: false
      });
      expect(
        resolveContentType(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          Buffer.from([0x50, 0x4b, 0x03, 0x04])
        )
      ).toEqual({
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        mismatch: false
      });
      expect(resolveContentType('text/csv', Buffer.from('a,b\n'))).toEqual({
        type: 'text/csv',
        mismatch: false
      });
    });

    test('takes the type of the content for a declared octet stream', () => {
      expect(resolveContentType('application/octet-stream', png)).toEqual({
        type: 'image/png',
        mismatch: false
      });
    });

    test('tells a content contradicting its declared type', () => {
      expect(
        resolveContentType('image/png', Buffer.from('<html><script>'))
      ).toEqual({ type: 'text/html', mismatch: true });
      expect(resolveContentType('image/png', Buffer.from('plain'))).toEqual({
        type: 'image/png',
        mismatch: true
      });
      expect(resolveContentType('application/pdf', png)).toEqual({
        type: 'image/png',
        mismatch: true
      });
    });
  });

  describe('peekStream', () => {
    const read = async (stream: Readable) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString();
    };

    test('reads the first bytes and gives back every byte', async () => {
      const source = Readable.from(
        ['abc', 'defgh', 'ijklmnop'].map((text) => Buffer.from(text))
      );

      const { head, stream } = await peekStream(source, 6);

      expect(head.toString()).toBe('abcdef');
      await expect(read(stream)).resolves.toBe('abcdefghijklmnop');
    });

    test('gives back a content shorter than the bytes read', async () => {
      const { head, stream } = await peekStream(
        Readable.from([Buffer.from('ab')]),
        6
      );

      expect(head.toString()).toBe('ab');
      await expect(read(stream)).resolves.toBe('ab');
    });

    test('rejects with the error of the stream', async () => {
      const source = new Readable({
        read() {
          this.destroy(new Error('aborted'));
        }
      });

      await expect(peekStream(source)).rejects.toThrow('aborted');
    });
  });
});
