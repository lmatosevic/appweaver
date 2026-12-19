import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { AudioConfig, configOverrides, ErrorCode } from '@appweaver/common';
import { FfmpegAudioProcessor } from '../ffmpeg-audio-processor';
import { isBinaryAvailable } from '../utils/ffmpeg-util';

const available = isBinaryAvailable('ffmpeg') && isBinaryAvailable('ffprobe');
// The transcoding runs the binaries of FFmpeg, installed in the CI
const describeWithFfmpeg = available ? describe : describe.skip;

type Probe = {
  streams: {
    codec_name: string;
    codec_type: string;
    sample_rate: string;
    channels: number;
    bit_rate?: string;
  }[];
  format: { duration?: string; tags?: Record<string, string> };
};

let tempDir: string;

/** Reads a stream into a buffer, failing when it neither ends nor fails in time. */
function read(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => reject(new Error('Not finished')), 20000);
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

/** A tone of a few seconds, written by the arguments of its format. */
function audio(args: string[], seconds = 2): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${seconds}:sample_rate=44100`,
      ...args,
      'pipe:1'
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );
}

/** A tone in a format that is only written to a file. */
function audioFile(args: string[], extension: string): Buffer {
  const file = path.join(
    os.tmpdir(),
    `appweaver-fixture-${process.pid}.${extension}`
  );
  try {
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2:sample_rate=44100',
      ...args,
      file
    ]);
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const mp3 = (args: string[] = [], seconds = 2) =>
  audio(
    ['-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', ...args, '-f', 'mp3'],
    seconds
  );

/** The streams, the duration and the tags of an audio content. */
function probe(content: Buffer): Probe {
  const file = path.join(os.tmpdir(), `appweaver-probe-${process.pid}`);
  try {
    fs.writeFileSync(file, content);
    return JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,sample_rate,channels,bit_rate:format=duration:format_tags',
        '-of',
        'json',
        file
      ]).toString()
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
}

describe('ffmpeg-audio-processor', () => {
  test('runs the transcoding tests in the CI', () => {
    expect(available || !process.env.CI).toBe(true);
  });

  describe('assertAvailable', () => {
    afterEach(() => {
      delete configOverrides.FFMPEG_PATH;
    });

    test('fails for a binary that cannot be run, which an instance not transcoding does without', () => {
      configOverrides.FFMPEG_PATH = '/missing/ffmpeg';

      const processor = new FfmpegAudioProcessor();

      expect(processor.supports('audio/mpeg')).toBe(true);
      expect(() => processor.assertAvailable()).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('FFMPEG_PATH')
        })
      );
    });
  });
});

describeWithFfmpeg('ffmpeg-audio-processor', () => {
  let processor: FfmpegAudioProcessor;

  const transcode = (content: Buffer, mimeType: string, config?: AudioConfig) =>
    read(processor.process(Readable.from([content]), mimeType, config));

  beforeAll(() => {
    processor = new FfmpegAudioProcessor();
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-ffmpeg-test-'));
    configOverrides.FFMPEG_TEMP_DIR = tempDir;
  });

  afterEach(() => {
    // Every upload removes its temporary files, whether it is transcoded or fails
    const left = fs.readdirSync(tempDir);
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(`Temporary files left: ${left.join(', ')}`);
    }

    delete configOverrides.FFMPEG_TEMP_DIR;
    delete configOverrides.FFMPEG_PATH;
  });

  describe('supports', () => {
    test('supports the audio types it writes', () => {
      expect(processor.supports('audio/mpeg')).toBe(true);
      expect(processor.supports('audio/webm')).toBe(true);
      expect(processor.supports('audio/midi')).toBe(false);
      expect(processor.supports('video/mp4')).toBe(false);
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

    test('lowers the bitrate, the channels and the rate by its config', async () => {
      const output = await transcode(mp3(), 'audio/mpeg', {
        bitrate: '64k',
        channels: 1,
        sampleRate: 22050
      });

      const { streams, format } = probe(output);
      expect(streams).toHaveLength(1);
      expect(streams[0]).toMatchObject({
        codec_name: 'mp3',
        sample_rate: '22050',
        channels: 1
      });
      expect(Number(streams[0].bit_rate)).toBeCloseTo(64000, -3);
      expect(Number(format.duration)).toBeCloseTo(2, 0);
    });

    test('never raises the bitrate of an upload', async () => {
      const output = await transcode(mp3(['-b:a', '64k']), 'audio/mpeg', {
        bitrate: '320k'
      });

      expect(Number(probe(output).streams[0].bit_rate)).toBeCloseTo(64000, -3);
    });

    test('removes the tags unless they are kept', async () => {
      const input = mp3(['-metadata', 'title=Song', '-write_id3v2', '1']);
      expect(probe(input).format.tags?.title).toBe('Song');

      const stripped = await transcode(input, 'audio/mpeg', {});
      expect(probe(stripped).format.tags?.title).toBeUndefined();

      const kept = await transcode(input, 'audio/mpeg', { keepMetadata: true });
      expect(probe(kept).format.tags?.title).toBe('Song');
    });

    test('normalizes the loudness at the rate of the upload', async () => {
      const output = await transcode(mp3(), 'audio/mpeg', { normalize: true });

      expect(probe(output).streams[0]).toMatchObject({
        codec_name: 'mp3',
        sample_rate: '44100',
        channels: 2
      });
    });

    test('writes an M4A that plays from its start', async () => {
      const input = audioFile(['-c:a', 'aac'], 'm4a');
      // The index of the upload is at its end
      expect(input.indexOf('moov')).toBeGreaterThan(input.indexOf('mdat'));

      const output = await transcode(input, 'audio/mp4', { bitrate: '48k' });

      expect(probe(output).streams[0].codec_name).toBe('aac');
      expect(output.indexOf('moov')).toBeLessThan(output.indexOf('mdat'));
    });

    test('keeps the codec of an Ogg and the samples of a WAV', async () => {
      const vorbis = audio(['-c:a', 'libvorbis', '-f', 'ogg']);
      const opus = audio(['-c:a', 'libopus', '-f', 'ogg']);
      const wav = audio(['-c:a', 'pcm_s24le', '-f', 'wav']);

      expect(
        probe(await transcode(vorbis, 'audio/ogg', {})).streams[0].codec_name
      ).toBe('vorbis');
      expect(
        probe(await transcode(opus, 'audio/ogg', {})).streams[0].codec_name
      ).toBe('opus');
      expect(
        probe(await transcode(wav, 'audio/wav', { channels: 1 })).streams[0]
          .codec_name
      ).toBe('pcm_s24le');
    });

    test('gives a recording of a browser its duration', async () => {
      // Written to a pipe as a recording is, so without its duration
      const recording = audio(['-c:a', 'libopus', '-f', 'webm']);
      expect(probe(recording).format.duration).toBeUndefined();

      const output = await transcode(recording, 'audio/webm', {
        maxDuration: '10s'
      });

      const { streams, format } = probe(output);
      expect(streams[0].codec_name).toBe('opus');
      expect(Number(format.duration)).toBeCloseTo(2, 0);
    });

    test('fails for a recording longer than the limit', async () => {
      const recording = audio(['-c:a', 'libopus', '-f', 'webm'], 4);

      await expect(
        transcode(recording, 'audio/webm', { maxDuration: '1s' })
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: {
          mimeType: 'audio/webm',
          reason: 'duration',
          maxDurationMs: 1000
        }
      });
    });

    test('fails for an audio longer than the limit', async () => {
      await expect(
        transcode(mp3(), 'audio/mpeg', { maxDuration: 1000 })
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: { reason: 'duration', maxDurationMs: 1000 }
      });
    });

    // Each content is made in its test: the table is read even when the tests are skipped for lack of FFmpeg
    test.each<[string, () => Buffer, string]>([
      ['a file that is not audio', () => Buffer.from('not audio'), 'audio/wav'],
      ['an empty file', () => Buffer.alloc(0), 'audio/mpeg'],
      [
        'an audio of another format',
        () => audio(['-c:a', 'pcm_s16le', '-f', 'wav']),
        'audio/mpeg'
      ]
    ])('fails for %s', async (_name, content, mimeType) => {
      await expect(transcode(content(), mimeType, {})).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: { mimeType, reason: 'content' }
      });
    });

    test('fails for an invalid config', async () => {
      await expect(
        transcode(mp3(), 'audio/mpeg', { bitrate: 'fast' })
      ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
    });

    test('fails when the transcoding fails', async () => {
      // Node rejects the arguments of ffmpeg
      configOverrides.FFMPEG_PATH = process.execPath;

      await expect(transcode(mp3(), 'audio/mpeg', {})).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('failed to transcode the audio')
      });
    });

    test('fails when the upload fails', async () => {
      const upload = new PassThrough();
      const output = processor.process(upload, 'audio/mpeg', {});
      const result = read(output);

      upload.write(mp3().subarray(0, 100));
      upload.destroy(new Error('Upload aborted'));

      await expect(result).rejects.toThrow('Upload aborted');
    });

    test('stops when its output is no longer read', async () => {
      const output = processor.process(
        Readable.from([mp3([], 30)]),
        'audio/mpeg',
        { normalize: true }
      );
      const closed = new Promise((resolve) => output.once('close', resolve));

      output.once('data', () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
      output.destroy();
      await closed;

      // The run is stopped and its files are removed shortly after
      for (let i = 0; i < 50 && fs.readdirSync(tempDir).length > 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });
  });
});
