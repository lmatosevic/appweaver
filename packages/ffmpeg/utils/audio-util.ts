import {
  AudioConfig,
  ConfigurationError,
  ErrorCode,
  parseDurationMs
} from '@appweaver/common';

/** How the audio of a MIME type is read and written. */
export type AudioFormat = {
  /** The demuxer the upload is read with, never guessed from its content. */
  demuxer: string;
  /** The muxer the output is written with. */
  muxer: string;
  /** The encoder of the output, chosen by the codec of the upload. */
  encoder: (codec: string) => string;
  /** A format without a bitrate to set (PCM, FLAC). */
  lossless?: boolean;
  /** The arguments of the muxer. */
  muxerArgs?: string[];
};

/** The audio stream of an upload, read by `ffprobe`. */
export type AudioSource = {
  codec: string;
  sampleRate: number;
  channels: number;
  /** Bits per second, when the format tells it. */
  bitrate?: number;
  /** Unknown for a recording streamed while it was made, i.e. a WebM of a browser. */
  durationMs?: number;
};

/** The audio config of a file field, with its units parsed. */
export type AudioOptions = {
  normalize: boolean;
  keepMetadata: boolean;
  bitrate?: number;
  channels?: number;
  sampleRate?: number;
  maxDurationMs?: number;
};

const MP3: AudioFormat = {
  demuxer: 'mp3',
  muxer: 'mp3',
  encoder: () => 'libmp3lame'
};

const M4A: AudioFormat = {
  demuxer: 'mov',
  muxer: 'ipod',
  encoder: () => 'aac',
  // The index at the start of the file, so it plays before it is downloaded
  muxerArgs: ['-movflags', '+faststart']
};

const AAC: AudioFormat = {
  demuxer: 'aac',
  muxer: 'adts',
  encoder: () => 'aac'
};

const OGG: AudioFormat = {
  demuxer: 'ogg',
  muxer: 'ogg',
  encoder: (codec) => (codec === 'opus' ? 'libopus' : 'libvorbis')
};

const OPUS: AudioFormat = {
  demuxer: 'ogg',
  muxer: 'ogg',
  encoder: () => 'libopus'
};

const WEBM: AudioFormat = {
  demuxer: 'matroska',
  muxer: 'webm',
  encoder: () => 'libopus'
};

const WAV: AudioFormat = {
  demuxer: 'wav',
  muxer: 'wav',
  // The sample format of the upload, i.e. 24 bits
  encoder: (codec) => (codec.startsWith('pcm_') ? codec : 'pcm_s16le'),
  lossless: true
};

const FLAC: AudioFormat = {
  demuxer: 'flac',
  muxer: 'flac',
  encoder: () => 'flac',
  lossless: true
};

const AUDIO_FORMATS: Record<string, AudioFormat> = {
  'audio/mpeg': MP3,
  'audio/mp3': MP3,
  'audio/mp4': M4A,
  'audio/m4a': M4A,
  'audio/x-m4a': M4A,
  'audio/aac': AAC,
  'audio/ogg': OGG,
  'audio/opus': OPUS,
  'audio/webm': WEBM,
  'audio/wav': WAV,
  'audio/x-wav': WAV,
  'audio/wave': WAV,
  'audio/flac': FLAC,
  'audio/x-flac': FLAC
};

// The sample rates of the encoders accepting only some
const ENCODER_SAMPLE_RATES: Record<string, number[]> = {
  libmp3lame: [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000],
  libopus: [8000, 12000, 16000, 24000, 48000],
  aac: [
    7350, 8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000,
    88200, 96000
  ]
};

const BITRATE = /^\s*(\d+(?:\.\d+)?)\s*([km])?\s*$/i;
const BITRATE_UNITS: Record<string, number> = { k: 1000, m: 1_000_000 };

/**
 * The format the audio of a MIME type is read and written in.
 *
 * @param {string} mimeType - The MIME type, i.e. `audio/mpeg`.
 * @return {AudioFormat | undefined} The format, `undefined` for a type that is not transcoded.
 */
export function audioFormat(mimeType: string): AudioFormat | undefined {
  return Object.hasOwn(AUDIO_FORMATS, mimeType)
    ? AUDIO_FORMATS[mimeType]
    : undefined;
}

/**
 * Parses a bitrate into bits per second: a number of them, or a string with a unit (`'64k'`, `'1.5m'`).
 *
 * @param {unknown} value - The bitrate.
 * @return {number | undefined} The bits per second, `undefined` for a value that is not a bitrate.
 */
export function parseBitrate(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
  }
  const match = typeof value === 'string' ? BITRATE.exec(value) : null;
  if (!match) {
    return undefined;
  }
  const bitrate = Math.round(
    Number(match[1]) * (BITRATE_UNITS[match[2]?.toLowerCase()] ?? 1)
  );
  return bitrate > 0 ? bitrate : undefined;
}

/**
 * Parses the audio config of a file field.
 *
 * @param {AudioConfig} config - The audio config.
 * @return {AudioOptions} The options, with the bitrate in bits per second and the duration in milliseconds.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a value that is not of its kind.
 */
export function parseAudioConfig(config: AudioConfig): AudioOptions {
  const invalid = (key: keyof AudioConfig, expected: string) =>
    new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The \`audio.${key}\` of a file field is ${expected}, not ${JSON.stringify(config[key])}`
    );

  const bitrate = parseBitrate(config.bitrate);
  if (config.bitrate !== undefined && bitrate === undefined) {
    throw invalid('bitrate', "bits per second or a string as '64k'");
  }

  const maxDurationMs = parseDurationMs(config.maxDuration);
  if (config.maxDuration !== undefined && !maxDurationMs) {
    throw invalid('maxDuration', "milliseconds or a duration string as '10m'");
  }

  for (const key of ['channels', 'sampleRate'] as const) {
    const value = config[key];
    if (value !== undefined && !(Number.isInteger(value) && value > 0)) {
      throw invalid(key, 'a positive integer');
    }
  }

  return {
    bitrate,
    maxDurationMs,
    channels: config.channels,
    sampleRate: config.sampleRate,
    normalize: config.normalize === true,
    keepMetadata: config.keepMetadata === true
  };
}

/**
 * The arguments of `ffprobe` reading the first audio stream of a file as JSON.
 *
 * @param {AudioFormat} format - The format the file is read in.
 * @param {string} filePath - The path of the file.
 * @return {string[]} The arguments.
 */
export function probeArguments(
  format: AudioFormat,
  filePath: string
): string[] {
  return [
    '-v',
    'error',
    // The file only, never a URL its content refers to
    '-protocol_whitelist',
    'file',
    '-f',
    format.demuxer,
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=codec_name,sample_rate,channels,bit_rate:format=duration,bit_rate',
    '-of',
    'json',
    '-i',
    filePath
  ];
}

/**
 * Reads the audio stream from the JSON output of `ffprobe`.
 *
 * @param {string} output - The JSON written by `ffprobe`.
 * @return {AudioSource | undefined} The audio stream, `undefined` for a file without one.
 */
export function parseAudioSource(output: string): AudioSource | undefined {
  let probe: {
    streams?: Record<string, unknown>[];
    format?: Record<string, unknown>;
  };
  try {
    probe = JSON.parse(output);
  } catch {
    return undefined;
  }

  const stream = probe.streams?.[0];
  const sampleRate = positive(stream?.sample_rate);
  const channels = positive(stream?.channels);
  // A file read as another format still has a stream, of no channel at no rate
  if (typeof stream?.codec_name !== 'string' || !sampleRate || !channels) {
    return undefined;
  }

  const duration = positive(probe.format?.duration);
  return {
    codec: stream.codec_name,
    sampleRate,
    channels,
    bitrate: positive(stream.bit_rate) ?? positive(probe.format?.bit_rate),
    durationMs: duration === undefined ? undefined : Math.round(duration * 1000)
  };
}

/**
 * The arguments of `ffmpeg` transcoding the audio of an upload in its own format. The bitrate, the channels and the
 * sample rate of the config only lower those of the upload.
 *
 * @param {AudioFormat} format - The format of the upload and of the output.
 * @param {AudioSource} source - The audio stream of the upload.
 * @param {AudioOptions} options - The parsed audio config of the file field.
 * @param {string} inputPath - The path of the upload.
 * @param {string} outputPath - The path the output is written to.
 * @return {string[]} The arguments.
 */
export function transcodeArguments(
  format: AudioFormat,
  source: AudioSource,
  options: AudioOptions,
  inputPath: string,
  outputPath: string
): string[] {
  const encoder = format.encoder(source.codec);
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-protocol_whitelist',
    'file',
    '-f',
    format.demuxer,
    '-i',
    inputPath,
    // The first audio stream only, without a cover image, subtitles or data
    '-map',
    '0:a:0',
    '-map_metadata',
    options.keepMetadata ? '0' : '-1',
    '-map_chapters',
    '-1'
  ];

  if (options.normalize) {
    args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
  }

  args.push('-c:a', encoder);

  const bitrate = Math.min(
    options.bitrate ?? Infinity,
    source.bitrate ?? Infinity
  );
  if (!format.lossless && Number.isFinite(bitrate)) {
    args.push('-b:a', String(bitrate));
  }

  if (options.channels !== undefined && options.channels < source.channels) {
    args.push('-ac', String(options.channels));
  }

  // The loudness is measured at a higher rate, which the output would keep
  const sampleRate = Math.min(
    options.sampleRate ?? Infinity,
    source.sampleRate
  );
  if (sampleRate < source.sampleRate || options.normalize) {
    args.push('-ar', String(encoderSampleRate(encoder, sampleRate)));
  }

  // An upload of an unknown duration is cut right after the limit, then rejected by the duration of its output
  if (options.maxDurationMs !== undefined && source.durationMs === undefined) {
    args.push('-t', String(options.maxDurationMs / 1000 + 1));
  }

  args.push(...(format.muxerArgs ?? []), '-f', format.muxer, outputPath);
  return args;
}

// The rate an encoder accepts, the next higher one when it is not the wanted one
function encoderSampleRate(encoder: string, sampleRate: number): number {
  const supported = ENCODER_SAMPLE_RATES[encoder];
  if (!supported) {
    return sampleRate;
  }
  return supported.find((rate) => rate >= sampleRate) ?? supported.at(-1)!;
}

function positive(value: unknown): number | undefined {
  const number =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0
    ? number
    : undefined;
}
