<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The FFmpeg driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/ffmpeg" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/ffmpeg.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/ffmpeg.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/ffmpeg" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/ffmpeg.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/ffmpeg.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/ffmpeg` is the audio processor of [Appweaver](https://github.com/lmatosevic/appweaver), a module enabled by
installing it, which provides the `ffmpeg` `AudioProcessor` provider. With `auto`, the default of the `audio.provider`
config key, it is selected whenever the module is installed.

## Installation

```sh
npm install @appweaver/ffmpeg
```

The package carries no binary: it runs the `ffmpeg` and `ffprobe` of [FFmpeg](https://ffmpeg.org) installed on the
machine or in the container image, found in the `PATH` or at the `ffmpeg.path` and `ffmpeg.probePath` config keys.

```sh
apt-get install -y ffmpeg   # Debian, Ubuntu
apk add ffmpeg              # Alpine
brew install ffmpeg         # macOS
```

It transcodes the uploaded audio (MP3, M4A, AAC, Ogg, Opus, WebM, WAV, FLAC) by the `audio` config of their file
field, in the format they are uploaded in. Without it, the audio is stored as uploaded.

```ts
const config = {
  files: {
    voiceNote: {
      mimeType: 'audio/(mpeg|mp4|ogg|webm|wav)',
      maxSize: '20 MB',
      audio: {
        bitrate: '64k',
        channels: 1,
        normalize: true,
        maxDuration: '10m'
      }
    }
  }
};
```

## Documentation

- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
