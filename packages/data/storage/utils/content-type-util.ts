import { PassThrough, Readable } from 'node:stream';

/** The bytes read from the start of an upload to tell its type. */
export const SNIFF_LENGTH = 512;

type Signature = { type: string; test: (head: Buffer) => boolean };

const ascii = (head: Buffer, offset: number, text: string) =>
  head.subarray(offset, offset + text.length).toString('latin1') === text;
const bytes = (head: Buffer, values: number[], offset = 0) =>
  values.every((value, index) => head[offset + index] === value);

// The major brand and the compatible brands of an ISO media file (MP4, HEIF, AVIF)
function ftypBrands(head: Buffer): string[] {
  if (!ascii(head, 4, 'ftyp')) {
    return [];
  }
  const end = Math.min(head.readUInt32BE(0), head.length);
  const brands = [head.subarray(8, 12).toString('latin1')];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(head.subarray(offset, offset + 4).toString('latin1'));
  }
  return brands;
}
const ftyp = (head: Buffer, brands: string[]) =>
  ftypBrands(head).some((brand) => brands.includes(brand));

// The sizes of the DIB headers a BMP starts with, which a text starting with "BM" lacks
const BMP_HEADER_SIZES = [12, 40, 52, 56, 64, 108, 124];

// The signatures of the types an upload is told by, the more specific first
const SIGNATURES: Signature[] = [
  { type: 'image/jpeg', test: (h) => bytes(h, [0xff, 0xd8, 0xff]) },
  {
    type: 'image/png',
    test: (h) => bytes(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  },
  {
    type: 'image/gif',
    test: (h) => ascii(h, 0, 'GIF87a') || ascii(h, 0, 'GIF89a')
  },
  {
    type: 'image/webp',
    test: (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WEBP')
  },
  { type: 'image/avif', test: (h) => ftyp(h, ['avif', 'avis']) },
  {
    type: 'image/heic',
    test: (h) => ftyp(h, ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'])
  },
  { type: 'image/heif', test: (h) => ftyp(h, ['mif1', 'msf1', 'miaf']) },
  {
    type: 'image/bmp',
    test: (h) =>
      ascii(h, 0, 'BM') &&
      h.length >= 18 &&
      h.readUInt32LE(6) === 0 &&
      BMP_HEADER_SIZES.includes(h.readUInt32LE(14))
  },
  {
    type: 'image/tiff',
    test: (h) =>
      bytes(h, [0x49, 0x49, 0x2a, 0x00]) || bytes(h, [0x4d, 0x4d, 0x00, 0x2a])
  },
  { type: 'application/pdf', test: (h) => ascii(h, 0, '%PDF-') },
  { type: 'application/zip', test: (h) => bytes(h, [0x50, 0x4b, 0x03, 0x04]) },
  { type: 'application/gzip', test: (h) => bytes(h, [0x1f, 0x8b]) },
  { type: 'video/quicktime', test: (h) => ftyp(h, ['qt  ']) },
  { type: 'audio/mp4', test: (h) => ftyp(h, ['M4A ', 'M4B ']) },
  { type: 'video/mp4', test: (h) => ascii(h, 4, 'ftyp') },
  {
    type: 'video/webm',
    test: (h) =>
      bytes(h, [0x1a, 0x45, 0xdf, 0xa3]) && h.includes('webm', 4, 'latin1')
  },
  {
    type: 'video/x-matroska',
    test: (h) => bytes(h, [0x1a, 0x45, 0xdf, 0xa3])
  },
  {
    type: 'audio/wav',
    test: (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WAVE')
  },
  { type: 'audio/ogg', test: (h) => ascii(h, 0, 'OggS') },
  {
    // An ID3 tag, or the sync word of an MPEG audio frame of a layer (FF FB, FF F3, FF F2, ...)
    type: 'audio/mpeg',
    test: (h) =>
      ascii(h, 0, 'ID3') ||
      (h[0] === 0xff &&
        (h[1] & 0xe0) === 0xe0 &&
        (h[1] & 0x18) !== 0x08 &&
        (h[1] & 0x06) !== 0)
  },
  {
    // A DOS header pointing to the header of a Windows executable
    type: 'application/x-msdownload',
    test: (h) =>
      ascii(h, 0, 'MZ') &&
      h.length >= 0x40 &&
      ascii(h, h.readUInt32LE(0x3c), 'PE\0\0')
  },
  {
    type: 'application/x-executable',
    test: (h) => bytes(h, [0x7f, 0x45, 0x4c, 0x46])
  }
];

// The optional XML declaration and comments markup may start with
const PROLOG = String.raw`^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*`;

// The markup a browser renders, told from the text at the start of a file
const MARKUP: Signature[] = [
  {
    type: 'text/html',
    test: (h) =>
      new RegExp(
        `${PROLOG}<(!doctype html|html|head|body|script|iframe)\\b`
      ).test(text(h))
  },
  {
    type: 'image/svg+xml',
    test: (h) => new RegExp(`${PROLOG}<svg\\b`).test(text(h))
  }
];

// The contents a browser could run, and the declared types each may come with
const DANGEROUS: Record<string, RegExp> = {
  'text/html': /^(text\/html|application\/xhtml\+xml)$/,
  'image/svg+xml': /^image\/svg\+xml$/,
  'application/x-msdownload':
    /^application\/(x-msdownload|vnd\.microsoft\.portable-executable|x-msdos-program|x-dosexec)$/,
  'application/x-executable':
    /^application\/(x-executable|x-elf|x-sharedlib|x-pie-executable)$/
};

// The other names a client may declare a type with
const ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/x-ms-bmp': 'image/bmp',
  'image/x-bmp': 'image/bmp',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'application/x-pdf': 'application/pdf',
  'application/x-zip-compressed': 'application/zip',
  'application/x-gzip': 'application/gzip'
};

// The text types, whose first bytes may look like a binary signature (a CSV starting with "BM")
const TEXT =
  /^(text\/|application\/(json|xml|csv|ndjson|x-ndjson|yaml|x-yaml|javascript|sql)$|application\/[\w.-]+\+(json|xml)$)/;

function text(head: Buffer): string {
  return head
    .subarray(0, SNIFF_LENGTH)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
}

/**
 * Tells the type of a file from its first bytes: a binary signature (images, documents, archives, media, executables),
 * or the markup a browser renders (HTML, SVG).
 *
 * @param {Buffer} head - The first bytes of the file.
 * @return {string | undefined} The type, or `undefined` for a content without a known signature, i.e. a text.
 */
export function sniffContentType(head: Buffer): string | undefined {
  return [...SIGNATURES, ...MARKUP].find(({ test }) => test(head))?.type;
}

/**
 * The type an upload is stored with: its declared type under its usual name (`image/jpg` as `image/jpeg`), or the
 * content's type for a declared `application/octet-stream`. Only a content a browser could run under another declared
 * type is a mismatch: markup (HTML, SVG) or an executable. A text type is checked for markup only, so its first bytes
 * looking like a binary signature never reject it.
 *
 * @param {string} declared - The type the client declared.
 * @param {Buffer} head - The first bytes of the file.
 * @return {{ type: string; mismatch: boolean }} The type to store, and whether the content contradicts the declared one.
 */
export function resolveContentType(
  declared: string,
  head: Buffer
): { type: string; mismatch: boolean } {
  const base = declared.split(';')[0].trim().toLowerCase();
  const normalized = ALIASES[base] ?? base;
  const sniffed = TEXT.test(normalized)
    ? MARKUP.find(({ test }) => test(head))?.type
    : sniffContentType(head);
  // A client declaring no type in particular gets the one of the content
  if (!normalized || normalized === 'application/octet-stream') {
    return { type: sniffed ?? normalized, mismatch: false };
  }
  if (sniffed && DANGEROUS[sniffed]?.test(normalized) === false) {
    return { type: sniffed, mismatch: true };
  }
  return { type: normalized, mismatch: false };
}

/**
 * Reads the first bytes of a stream, giving back a stream of the whole content.
 *
 * @param {Readable} stream - The stream of the content.
 * @param {number} [length] - The bytes to read.
 * @return {Promise<{ head: Buffer; stream: Readable }>} The first bytes, and the stream of every byte.
 */
export function peekStream(
  stream: Readable,
  length: number = SNIFF_LENGTH
): Promise<{ head: Buffer; stream: Readable }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    const finish = (ended: boolean) => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.pause();
      const head = Buffer.concat(chunks);
      const whole = new PassThrough();
      whole.write(head);
      if (ended) {
        whole.end();
      } else {
        stream.on('error', (error) => whole.destroy(error));
        stream.pipe(whole);
      }
      resolve({ head: head.subarray(0, length), stream: whole });
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buffer);
      size += buffer.length;
      if (size >= length) {
        finish(false);
      }
    };
    const onEnd = () => finish(true);
    const onError = (error: Error) => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      reject(error);
    };

    if (stream.readableEnded) {
      finish(true);
      return;
    }
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
  });
}
