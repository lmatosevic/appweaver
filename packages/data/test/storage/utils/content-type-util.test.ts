import { Readable } from 'node:stream';
import {
  peekStream,
  resolveContentType,
  sniffContentType
} from '../../../storage/utils/content-type-util';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const ftyp = (brand: string, ...compatible: string[]) => {
  const brands = Buffer.from(`ftyp${brand}\0\0\0\0${compatible.join('')}`);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(brands.length + 4);
  return Buffer.concat([size, brands]);
};
// A BMP file header and the size of its DIB header
const bmp = Buffer.concat([
  Buffer.from('BM'),
  Buffer.from([0x36, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0, 40, 0, 0, 0])
]);
// A DOS header whose offset 0x3c points to the PE header
const exe = Buffer.alloc(0x48);
exe.write('MZ', 0, 'latin1');
exe.writeUInt32LE(0x40, 0x3c);
exe.write('PE\0\0', 0x40, 'latin1');
const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
const ebml = (docType: string) =>
  Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from(docType)
  ]);

describe('content-type-util', () => {
  describe('sniffContentType', () => {
    test.each([
      ['image/png', png],
      ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
      ['image/gif', Buffer.from('GIF89a...')],
      ['image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')],
      ['image/avif', ftyp('avif')],
      ['image/avif', ftyp('mif1', 'mif1', 'avif', 'miaf')],
      ['image/avif', ftyp('avis', 'msf1')],
      ['image/heic', ftyp('heic')],
      ['image/heif', ftyp('mif1', 'miaf')],
      ['image/bmp', bmp],
      ['image/tiff', Buffer.from([0x49, 0x49, 0x2a, 0x00])],
      ['video/mp4', ftyp('isom')],
      ['audio/mp4', ftyp('M4A ')],
      ['video/quicktime', ftyp('qt  ')],
      ['video/webm', ebml('webm')],
      ['video/x-matroska', ebml('matroska')],
      ['application/pdf', Buffer.from('%PDF-1.7')],
      ['application/zip', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
      ['application/gzip', Buffer.from([0x1f, 0x8b, 8])],
      ['audio/wav', Buffer.from('RIFF\0\0\0\0WAVEfmt ')],
      ['audio/ogg', Buffer.from('OggS\0')],
      ['audio/mpeg', Buffer.from('ID3\x04')],
      ['audio/mpeg', Buffer.from([0xff, 0xfb, 0x90, 0x64])],
      ['audio/mpeg', Buffer.from([0xff, 0xf3, 0x90, 0x64])],
      ['audio/mpeg', Buffer.from([0xff, 0xf2, 0x90, 0x64])],
      ['application/x-msdownload', exe],
      ['application/x-executable', elf],
      ['text/html', Buffer.from('\uFEFF  <!DOCTYPE html><html>')],
      ['text/html', Buffer.from('<?xml version="1.0"?><html xmlns="">')],
      ['text/html', Buffer.from('<!-- page -->\n<script>alert(1)</script>')],
      ['image/svg+xml', Buffer.from('<?xml version="1.0"?>\n<svg xmlns="">')]
    ])('tells %s', (type, head) => {
      expect(sniffContentType(head)).toBe(type);
    });

    test.each([
      ['a text', Buffer.from('name,email\n')],
      [
        'a text starting with BM',
        Buffer.from('BMI,height,weight\n24.1,180,78\n')
      ],
      [
        'a text starting with MZ',
        Buffer.from('MZ,Mozambique\nZA,South Africa\n')
      ],
      ['an ADTS frame', Buffer.from([0xff, 0xf1, 0x50, 0x80])],
      ['a tag starting with html', Buffer.from('<htmlish>')]
    ])('tells nothing of %s', (_, head) => {
      expect(sniffContentType(head)).toBeUndefined();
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
      expect(
        resolveContentType('text/html; charset=utf-8', Buffer.from('<html>'))
      ).toEqual({ type: 'text/html', mismatch: false });
      expect(resolveContentType('image/svg+xml', Buffer.from('<svg>'))).toEqual(
        { type: 'image/svg+xml', mismatch: false }
      );
      expect(
        resolveContentType('application/vnd.microsoft.portable-executable', exe)
      ).toEqual({
        type: 'application/vnd.microsoft.portable-executable',
        mismatch: false
      });
    });

    test.each([
      ['audio/webm', ebml('webm'), 'audio/webm'],
      ['video/webm', ebml('webm'), 'video/webm'],
      ['image/jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
      ['image/pjpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
      ['audio/x-wav', Buffer.from('RIFF\0\0\0\0WAVEfmt '), 'audio/wav'],
      ['audio/mpeg', Buffer.from([0xff, 0xfb, 0x90, 0x64]), 'audio/mpeg'],
      ['audio/mp3', Buffer.from([0xff, 0xf3, 0x90, 0x64]), 'audio/mpeg'],
      ['image/avif', ftyp('mif1', 'avif', 'miaf'), 'image/avif'],
      ['image/avif', ftyp('miaf', 'avif'), 'image/avif'],
      ['image/avif', ftyp('avis', 'avif', 'msf1'), 'image/avif'],
      ['text/csv', Buffer.from('BMI,height,weight\n24.1,180,78\n'), 'text/csv'],
      ['text/csv', bmp, 'text/csv'],
      ['text/plain', Buffer.from('MZ is the code of Mozambique'), 'text/plain'],
      ['text/plain', exe, 'text/plain'],
      [
        'application/json',
        Buffer.from('%PDF-1.7 as a string'),
        'application/json'
      ],
      ['application/pdf', Buffer.from('%PDF-1.7'), 'application/pdf'],
      // A content showing no signature, or another harmless one, keeps its declared type
      ['audio/mpeg', Buffer.from([0, 0, 0, 0]), 'audio/mpeg'],
      ['image/png', Buffer.from('plain'), 'image/png'],
      ['application/pdf', png, 'application/pdf']
    ])('accepts %s for its content', (declared, head, type) => {
      expect(resolveContentType(declared, head)).toEqual({
        type,
        mismatch: false
      });
    });

    test('takes the type of the content for a declared octet stream, or none', () => {
      expect(resolveContentType('application/octet-stream', png)).toEqual({
        type: 'image/png',
        mismatch: false
      });
      expect(resolveContentType('', Buffer.from('<svg>'))).toEqual({
        type: 'image/svg+xml',
        mismatch: false
      });
      expect(
        resolveContentType('application/octet-stream', Buffer.from('a,b'))
      ).toEqual({ type: 'application/octet-stream', mismatch: false });
    });

    test.each([
      ['image/png', Buffer.from('<html><script>'), 'text/html'],
      ['image/png', Buffer.from('<svg onload="alert(1)">'), 'image/svg+xml'],
      ['text/plain', Buffer.from('<!doctype html><p>'), 'text/html'],
      ['text/csv', Buffer.from('<script>alert(1)</script>'), 'text/html'],
      ['application/xml', Buffer.from('<?xml?><svg>'), 'image/svg+xml'],
      ['text/html', Buffer.from('<svg>'), 'image/svg+xml'],
      ['image/svg+xml', Buffer.from('<html>'), 'text/html'],
      ['image/jpg', Buffer.from('<iframe src="x">'), 'text/html'],
      ['application/pdf', exe, 'application/x-msdownload'],
      ['image/png', elf, 'application/x-executable'],
      ['application/x-msdownload', elf, 'application/x-executable']
    ])('rejects %s holding %s', (declared, head, type) => {
      expect(resolveContentType(declared, head)).toEqual({
        type,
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
