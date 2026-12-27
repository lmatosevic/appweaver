# Storage

The storage module handles file persistence: storing, streaming, and deleting binary content. The default implementation
(`FilesystemStorage`, provider `local`) writes files to a local directory using a configurable name pattern; a module
of another driver (i.e. a cloud storage, see [modules](./modules.md)) replaces it once enabled. The module supports
range-based streaming for efficient large-file delivery (e.g., video, audio).

## Injecting Storage

```ts
import { inject } from '@appweaver/core';
import { Storage } from '@appweaver/common';

const storage = inject(Storage);
```

---

#### `storage.store(fileName, data, options?)`

Persists a readable stream under the given file name. Returns the stored file's path/ID (derived from
`STORAGE_NAME_PATTERN`), or `null` on failure.

| Parameter  | Type           | Description                                                                                     |
| ---------- | -------------- | ----------------------------------------------------------------------------------------------- |
| `fileName` | `string`       | Original file name (used for name pattern)                                                      |
| `data`     | `Readable`     | Node.js readable stream with the content                                                        |
| `options`  | `StoreOptions` | `{ contentType?, size? }`, the MIME type and the byte size, kept as metadata by a cloud storage |

```ts
import { createReadStream } from 'node:fs';

const fileId = await storage.store(
  'avatar.png',
  createReadStream('/tmp/upload.png')
);
// fileId e.g. "avatar-a3f8bc12.png"
```

**From a multipart upload (Fastify example):**

```ts
const upload = await req.file();
const fileId = await storage.store(upload.filename, upload.file, {
  contentType: upload.mimetype
});
```

#### `storage.url(fileName, options?)`

Returns a URL the clients download the file from directly, i.e. a signed URL of a cloud storage valid for
`options.expiresIn` milliseconds, or `null` (the default, and the `local` storage) to stream the file through the
server. The files route redirects (`302`) to the URL when there is one.

---

#### `storage.stream(fileName, start, end?)`

Returns a `ContentStream` for the stored file, or `null` if the file does not exist. Supports range requests.

| Parameter  | Type     | Description                                |
| ---------- | -------- | ------------------------------------------ |
| `fileName` | `string` | File ID returned by `store`                |
| `start`    | `number` | Byte offset to start reading from          |
| `end`      | `number` | Byte offset to stop reading at (inclusive) |

```ts
type ContentStream = {
  stream: Readable;
  size: number; // total file size in bytes
};
```

**Full file download:**

```ts
const result = await storage.stream('avatar-a3f8bc12.png', 0);
if (!result) throw new Error('File not found');

reply.header('Content-Length', result.size);
reply.send(result.stream);
```

**Range request (e.g., video seeking):**

```ts
const { start, end } = parseRangeHeader(req.headers.range, fileSize);
const result = await storage.stream(fileId, start, end);

reply
  .status(206)
  .header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
  .send(result.stream);
```

---

#### `storage.exists(fileName)`

Returns `true` if the file exists in storage.

```ts
if (await storage.exists('avatar-a3f8bc12.png')) {
  // safe to stream
}
```

---

#### `storage.delete(fileName)`

Deletes the stored file. Returns `true` if the file existed and was removed.

```ts
await storage.delete('avatar-a3f8bc12.png');
```

---

#### `storage.checkHealth()`

Verifies that the storage directory is readable and writable. Returns a `HealthCheckResult`.

---

## File name pattern

Stored files are renamed according to `STORAGE_NAME_PATTERN`. The default pattern is `{name}-{hash}.{extension}`, which
produces collision-resistant names while preserving the original extension.

Available placeholders:

| Placeholder   | Resolved to                 |
| ------------- | --------------------------- |
| `{name}`      | Base name without extension |
| `{hash}`      | Short content hash          |
| `{extension}` | Original file extension     |

Example: storing `photo.jpg` produces `photo-c7d3a1f2.jpg`.

Only the pattern itself may contain directory separators (e.g. `photos/{resourceId}/{name}.{extension}`). Every value
substituted into it — including the uploaded file name — is reduced to a single path segment, so an upload can never
introduce a subdirectory, a `..` traversal or a hidden file.

---

## Serving the files

The file routes (`GET /files/public/*` and `/files/protected/*`) answer the stored type, which is the one the upload
declared, inline, so every file but a PDF is served with a sandboxing content security policy (`default-src 'none'`,
`sandbox`): an HTML page or an SVG image opened directly runs no script on the origin of the API. The file name is
sent as RFC 6266 `filename` and, outside ASCII, `filename*`.

## Reserved paths

`STORAGE_RESERVED_PATHS` (default `['__keys__']`, protecting the default JWT key location) lists paths inside
`STORAGE_PATH` that files can never use. An entry is a directory (blocking everything inside it) or a full file name,
relative to the storage root, and whole segments are matched case-insensitively.

Configured `namePattern`s are validated on startup and abort the start; file paths resolved at upload, stream, or delete
time are rejected with a `400` error.

---

## Configuration

| Key                          | Type       | Default                       | Description                                                                                    |
| ---------------------------- | ---------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `STORAGE_PATH`               | `string`   | `'./storage'`                 | Root directory where files are stored                                                          |
| `STORAGE_RESERVED_PATHS`     | `string[]` | `['__keys__']`                | Paths inside the storage root that files cannot use                                            |
| `STORAGE_NAME_PATTERN`       | `string`   | `'{name}-{hash}.{extension}'` | Template for deriving the stored file name                                                     |
| `STORAGE_CACHE_TTL`          | duration   | `86400000`                    | Cache TTL for storage responses, milliseconds or a duration string (24h)                       |
| `STORAGE_FILES_ROUTE_PREFIX` | `string`   | `/files`                      | URL prefix for file access routes.                                                             |
| `STORAGE_PROVIDER`           | `string`   | `'auto'`                      | `auto` (`local` unless another storage driver is enabled), `local`, `none`, or a module path   |
| `IMAGE_PROVIDER`             | `string`   | `'auto'`                      | `auto` (`sharp` with `@appweaver/sharp`, otherwise none), `sharp`, `none`, or a module path    |
| `AUDIO_PROVIDER`             | `string`   | `'auto'`                      | `auto` (`ffmpeg` with `@appweaver/ffmpeg`, otherwise none), `ffmpeg`, `none`, or a module path |
| `VIDEO_PROVIDER`             | `string`   | `'auto'`                      | `auto` (`ffmpeg` with `@appweaver/ffmpeg`, otherwise none), `ffmpeg`, `none`, or a module path |

**`appweaver.json` example:**

```json
{
  "config": {
    "storage": {
      "path": "./uploads",
      "reservedPaths": ["__keys__"],
      "namePattern": "{name}-{hash}.{extension}"
    }
  }
}
```

---

## Real-world example

```ts
import { inject } from '@appweaver/core';
import { Storage } from '@appweaver/common';

export class AvatarService {
  private readonly _storage = inject(Storage);

  async upload(
    userId: number,
    stream: Readable,
    originalName: string
  ): Promise<string> {
    const fileId = await this._storage.store(originalName, stream);
    if (!fileId) throw new Error('Upload failed');

    await saveAvatarRecord(userId, fileId);
    return fileId;
  }

  async download(fileId: string): Promise<{ stream: Readable; size: number }> {
    const result = await this._storage.stream(fileId, 0);
    if (!result) throw new Error('File not found');
    return result;
  }

  async remove(fileId: string): Promise<void> {
    await this._storage.delete(fileId);
    await deleteAvatarRecord(fileId);
  }
}
```

---

## FileService usage

The `FileService` provides higher-level file management specifically for **Resource Models**. Unlike the raw `Storage`
module, it automatically manages the database records (`File` entries) and enforces security policies defined on your
models. It is defined with a database and a storage. The `File` model, and the files routes, exist only when a model
declares `files`.

### Image processing

The `image` options of a file field (dimensions, fit, quality) are applied by the `ImageProcessor` contract of
`@appweaver/common`, `supports(mimeType)` and `process(stream, mimeType, config?)`. Its `sharp` driver
(`SharpImageProcessor` of `@appweaver/sharp`, installed by the `data` module of a scaffolded project) is selected when
the package is installed. It processes the JPEG, PNG, WebP, AVIF and TIFF uploads: it applies their EXIF orientation,
strips their metadata (EXIF, GPS), and writes them in the format of their MIME type (the first frame of an animated
WebP), so a file that is not an image of a supported format fails the upload. An image of more pixels than `image.maxPixels` (`64000000`, overridden by the option of the field) fails it too, since a file of a few kilobytes may take gigabytes once decoded. Without a processor (`IMAGE_PROVIDER=none`, or no `@appweaver/sharp`), the images are stored
as they are uploaded, and the application warns at startup naming the file fields whose `image` options are not applied.

### Audio processing

The `audio` options of a file field (bitrate, channels, sample rate, loudness, the longest duration, see
[resources.md](./resources.md#audio-transcoding)) are applied by the `AudioProcessor` contract of `@appweaver/common`,
`supports(mimeType)`, `process(stream, mimeType, config?)` and an optional `assertAvailable()` checking at startup
that it can run. Its `ffmpeg` driver (`FfmpegAudioProcessor` of `@appweaver/ffmpeg`) is selected when the package is
installed:

```bash
npm install @appweaver/ffmpeg
```

The package carries no binary: it runs the `ffmpeg` and `ffprobe` of the machine (`apt-get install -y ffmpeg` in a
Debian or Ubuntu image, `apk add ffmpeg` in Alpine, `brew install ffmpeg` on macOS), found in the `PATH` or at
`FFMPEG_PATH` and `FFMPEG_PROBE_PATH`. An application with an `audio` or a `video` file field fails to start with
`CONFIGURATION_INVALID` when one of them cannot be run, so set `AUDIO_PROVIDER=none` in an environment without FFmpeg,
i.e. `environments.test`. Only an instance leaving every such field to a worker instance starts without the binaries
([Background processing](#background-processing)).

- Only the uploads of a field with `audio` are transcoded, and only the MP3, M4A, AAC, Ogg (Vorbis and Opus), WebM, WAV
  and FLAC ones. An image processor, unlike it, processes every image it supports.
- The audio is written in the format of its MIME type, its first audio stream only, without its tags (unless
  `keepMetadata`) and its cover image. A recording of a browser (`MediaRecorder`, a WebM without a duration) gets its
  duration, so it can be seeked.
- The upload is kept in a temporary file (`FFMPEG_TEMP_DIR`) while it is transcoded, removed whether it is stored or
  fails. At most `FFMPEG_CONCURRENCY` uploads are transcoded at once, the others waiting, and a run longer than
  `FFMPEG_TIMEOUT` is stopped.
- An upload that is not audio of its type, or longer than its `maxDuration`, fails with `FILE_PROCESSING_FAILED` (its
  `details.reason` is `content` or `duration`), and a run of FFmpeg that fails or times out with
  `FILE_PROCESSOR_ERROR`. An upload over the `maxSize` of its field still fails with `FILE_TOO_LARGE`. The upload
  route reports them in the `errors` of its `FILE_UPLOAD_FAILED`, as every error of a file.
- Without a processor (`AUDIO_PROVIDER=none`, or no `@appweaver/ffmpeg`), the audio is stored as it is uploaded, and
  the application warns at startup naming the file fields whose `audio` options are not applied.

### Video processing

The `video` options of a file field (format, size, frame rate, bitrate, the longest duration, see
[resources.md](./resources.md#video-transcoding)) are applied by the `VideoProcessor` contract of `@appweaver/common`:
`supports(mimeType)`, `output(mimeType, config?)` telling the MIME type and the extension a video is stored with,
`process(stream, mimeType, config?)` and the optional `assertAvailable()`. Its `ffmpeg` driver (`FfmpegVideoProcessor` of `@appweaver/ffmpeg`) comes with
the same package and binaries as the audio one, selected by `VIDEO_PROVIDER` (`none` in an environment without FFmpeg).

- Only the uploads of a field with `video` are transcoded: MP4, MOV, M4V, 3GP, WebM, MKV, AVI and MPEG.
- Every video is stored in the one `format` of the field, `mp4` (H.264 and AAC) by default or `webm` (VP9 and Opus).
  The stored name gets the extension of the format and the `mimeType` of the file is the one of the format, while
  `originalName` stays the uploaded name. The FFmpeg of the machine needs the encoders of the format (`libx264` and
  `aac`, or `libvpx-vp9` and `libopus`), which the packages of Debian, Ubuntu, Alpine and Homebrew have.
- The video is turned the way it is shown, scaled down to `maxWidth` and `maxHeight` with even numbers, written with
  8 bit 4:2:0 pixels (an HDR video is not tone mapped), stereo sound and its index first, without its tags (unless
  `keepMetadata`), subtitles and chapters.
- **In the background by default** (`VIDEO_PROCESSING=background`), since a video takes about as long to transcode as
  it plays: see [Background processing](#background-processing). A pending file already has its final name and URL,
  and keeps the `mimeType` of its upload until it is `ready`.
- A run longer than `FFMPEG_VIDEO_TIMEOUT` (30 minutes) is stopped, and at most `FFMPEG_CONCURRENCY` videos are
  transcoded at once in an instance. A video uses every core of the machine while it is transcoded, so run the
  processing in a worker instance (`STORAGE_PROCESSING_WORKER=false` on the API ones) for more than occasional uploads.
- An upload that is not a video of its type, or longer than its `maxDuration`, fails with `FILE_PROCESSING_FAILED`
  (`details.reason` `content` or `duration`), a run of FFmpeg that fails or times out with `FILE_PROCESSOR_ERROR`: in
  the upload for an inline field, on the `processingError` of the `failed` file in the background.
- Only one file is stored for a video: no poster image, and no other sizes or adaptive streaming (HLS, DASH).
- Without a processor (`VIDEO_PROVIDER=none`, or no `@appweaver/ffmpeg`), the videos are stored as they are uploaded,
  and the application warns at startup naming the file fields whose `video` options are not applied.

### Background processing

By default a file is processed in its upload, whose response waits for it. With `processing: 'background'` the upload
stores the file as it is uploaded and answers at once, and a job of the `fileProcessing` queue processes it afterwards.
It needs a queue (`QUEUE_PROVIDER`, the in-memory one or `@appweaver/bullmq`): without one the files are processed in
their upload, with a warning.

```ts
const config = {
  files: {
    // This field only
    cover: {
      mimeType: 'image/*',
      image: { maxWidth: 1600, processing: 'background' }
    },
    voiceNote: {
      mimeType: 'audio/*',
      audio: { bitrate: '64k', processing: 'background' }
    }
  }
};
```

`IMAGE_PROCESSING=background` and `AUDIO_PROCESSING=background` set it for every field without its own `processing`.
The videos are processed in the background by default (`VIDEO_PROCESSING`), `processing: 'inline'` on the `video` of a
field transcoding them in the upload.

The `File` of the field tells where its processing is:

| Field                                                       | Description                                                                                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `processingStatus`                                          | `pending` (stored, waiting for its job), `processing`, `ready`, `failed`, or `null` for a file not processed in the background.                                          |
| `originalUrl`                                               | The URL of the kept upload, for a field with `keepOriginal` and `exposeOriginal` ([Keeping the original](#keeping-the-original)), otherwise `null`.                      |
| `originalMimeType`, `originalSizeBytes`, `originalChecksum` | The MIME type, the size and the SHA-256 checksum of the kept upload, beside the `mimeType`, `sizeBytes` and `checksum` of the processed file. `null` like `originalUrl`. |
| `processingError`                                           | The error of the last attempt, kept on a `failed` file.                                                                                                                  |

- **Upload**: the response holds the file with `processingStatus: 'pending'` and the size and checksum of the upload.
  The type, the `maxSize` and the upload check of the field are still applied in the request, the options of `image`,
  `audio` and `video` (a `maxDuration`, a file that is not an image) only by the job.
- **Processing**: the job replaces the content under the same name, so the URL of the file stays the same, sets its
  `sizeBytes` and `checksum` to those of the processed content, its `mimeType` to the one of its `format` for a video,
  and its status to `ready`. It emits the
  `update` resource event of `File` (`events.onResourceEvent('File', 'update', ...)`, and the realtime channels of the
  model) and invalidates the cache of the owning resource.
- **Serving**: a file that is `pending`, `processing` or `failed` is not served, as it is not resized, transcoded or
  stripped of its metadata yet: `GET /files/...`, `FileService.stream` and `download` fail with `FILE_NOT_READY` (409,
  `details.processingStatus`). A client shows a placeholder until the file is `ready`.
- **Failures**: a file that is not of its type (`FILE_PROCESSING_FAILED`) is marked `failed` at once, any other failure
  is tried again `STORAGE_PROCESSING_ATTEMPTS` times, with a growing wait. A `failed` file keeps its uploaded content
  in storage until it is deleted or uploaded again, and `inject(FileProcessingService).retry(file.id)` sends it to the
  queue again.
- **Recovery**: the `fileProcessing` [maintenance job](./modules.md#maintenance-jobs) sends the files left `pending`
  or `processing` for longer than `STORAGE_PROCESSING_STALE_AFTER` to the queue again every 5 minutes, i.e. after a
  restart lost the jobs of the in-memory queue. A file whose attempts all ended without an outcome is marked `failed`.
- **Workers**: every instance processes the files, `STORAGE_PROCESSING_CONCURRENCY` at once. With
  `STORAGE_PROCESSING_WORKER=false` an instance only sends them, for a worker instance sharing its queue
  (`@appweaver/bullmq`), database and storage to process: an API instance then needs neither FFmpeg nor the CPU of the
  processing. It keeps `@appweaver/ffmpeg` and its providers, which tell it the uploads to send, but checks the
  binaries at its start only for an `audio` or a `video` field it transcodes itself: one processed `inline` (the audio
  by default, so set `AUDIO_PROCESSING=background`), or any of them without a queue. The processed content is kept in
  a temporary file (`STORAGE_PROCESSING_TEMP_DIR`) while it is stored.

### Keeping the original

A processed file replaces its upload. With `keepOriginal: true` on the `image`, `audio` or `video` of a file field, the
upload is kept as a `File` of its own beside the processed one, to process it again later or for reference:

```ts
const config = {
  files: {
    // Kept, never served
    cover: {
      mimeType: 'image/*',
      image: { maxWidth: 1600, keepOriginal: true }
    },
    // Kept, returned as `originalUrl` and served
    photo: {
      mimeType: 'image/*',
      image: { maxWidth: 1600, keepOriginal: true, exposeOriginal: true }
    }
  }
};
```

- **Storage**: the upload is stored under the name of its file with `.original` before the extension it was uploaded
  with (`covers/cat-1f.png` keeps `covers/cat-1f.original.png`, `clips/intro-1f.mp4` its `clips/intro-1f.original.mov`),
  with its own type, size and checksum. Processed in the
  upload, it is stored first and the file processed from it. In the background, the job keeps it before it replaces
  the content of the file, and every later attempt reads the kept upload.
- **Private by default**: a kept upload still has what its processing removes (EXIF and GPS data, tags, a cover
  image). Its URL answers `FILE_NOT_FOUND` and the file has `originalUrl: null`, while the application reads it with
  `FileService.stream(name)` in `runAsSystem`. With `exposeOriginal: true` the file returns its `originalUrl`, with the
  `originalMimeType`, `originalSizeBytes` and `originalChecksum` of the upload (a `clip.mov` of 80 MB behind a
  `video/mp4` of 12 MB), and the
  URL is served under the same access rules as the file (`accessType`, `canAccess`).
- **Lifetime**: a kept upload is deleted with its file (`delete-files`, a replaced file, a pruned version, the deleted
  resource), is not counted in `maxCount`, is not listed as a version, and cannot be deleted or replaced on its own.
  Every version of a file keeps its own upload.
- **Processing again**: `inject(FileProcessingService).reprocess(file.id)` sends a file with a kept upload to the
  queue again, i.e. after the `image`, `audio` or `video` options of its field changed. The file is `pending`, so not served,
  until the job replaced its content. It needs a queue, and returns `false` for a file without a kept upload.
- A field without a processor for a file (no `@appweaver/sharp`, a PDF in the field) keeps nothing: the stored file is
  the upload.

### Injecting FileService

```ts
import { inject } from '@appweaver/core';
import { FileService } from '@appweaver/data';

const fileService = inject(FileService);
```

### Saving a file

When saving a file via `FileService`, you must provide the multipart data, the resource instance it belongs to, and its
`ResourceClient`.

```ts
import { inject, injectService } from '@appweaver/core';
import { FileService } from '@appweaver/data';

export class PostService {
  private readonly _fileService = inject(FileService);
  private readonly _postService = injectService('Post');

  async uploadImage(postId: number, data: MultipartFile) {
    const post = await this._postService.find(postId);

    // saveFile stores the file in Storage AND creates a File record in the DB
    // linked to the file field named by the multipart field of the 'post' resource.
    const file = await this._fileService.saveFile(
      data,
      post,
      this._postService.client
    );

    return file;
  }
}
```

### Saving an in-memory file

`saveBuffer()` stores a file that did not arrive as a multipart upload — a downloaded avatar, a generated report, a
thumbnail. It behaves exactly like `saveFile()` (media type check, size limit, name pattern, image processing,
checksum, `File` record), except the content comes from a buffer and the target file field is named explicitly:

```ts
import { inject, injectService } from '@appweaver/core';
import { FileService } from '@appweaver/data';

const users = injectService('User');
const user = await users.find(userId);

const file = await inject(FileService).saveBuffer(
  'avatar', // the file field of the User model
  { name: 'avatar.png', mimeType: 'image/png', data: buffer },
  user,
  users.client
);
```

The optional `size` (defaults to the buffer length) is what the size limit is checked against, and `encoding` defaults
to `7bit`. The owning resource must already exist — to attach files while a user is registering, use the
[`registrationFiles`](./security.md) callback of `createAuthService`.

### File integrity (checksum)

When a file is uploaded through `FileService.saveFile()` (or the resource file upload routes), a **SHA-256 checksum**
(hex-encoded) of the stored content is calculated during the upload and persisted on the `File` record in the
`checksum` field. The checksum is calculated over the exact bytes written to storage (i.e., after any configured image
processing), so it can be used at any later point to verify that the file on disk has not been modified or corrupted.

The checksum is included in file API responses, so clients can verify downloaded content against it.

To verify a file's integrity, recalculate the checksum with the `makeHash` utility from `@appweaver/common` and compare
it with the stored value:

```ts
import { createReadStream } from 'node:fs';
import { makeHash } from '@appweaver/common';

// From a readable stream (no memory buffering, works for large files) — returns a promise
const checksum = await makeHash(createReadStream('/path/to/stored/file'));

// Or from a Buffer / string — returns the hash synchronously
// const checksum = makeHash(downloadedBuffer);

if (checksum !== file.checksum) {
  throw new Error(`File ${file.name} has been modified or corrupted`);
}
```

Stored file checksums always use the defaults: **`sha256` + `hex`**.

### Streaming a file

`FileService.stream()` handles authorization checks (public, private, or protected) and range-based requests
automatically. `FileService.download()` authorizes the same way and returns the `{ url, fileName, mimeType }` of the
storage URL when `storage.url()` gives one, otherwise the stream, which the files route answers with a `302` redirect
or the content.

```ts
// Streams a file while checking if the current user has access
const fileStream = await fileService.stream(
  'photo-c7d3a1f2.jpg',
  req.headers.range
);

reply
  .status(fileStream.start > 0 ? 206 : 200)
  .header('Content-Type', fileStream.mimeType)
  .header(
    'Content-Disposition',
    `attachment; filename="${fileStream.fileName}"`
  )
  .send(fileStream.content.stream);
```

### Deleting a file

Deleting a file via `FileService` removes it from both the storage backend and the database.

```ts
await fileService.deleteFile(
  'photo-c7d3a1f2.jpg',
  'image', // resource field name
  post, // resource instance
  postClient // ResourceClient
);
```

### Deleting all files on resource deletion

When a resource is deleted, its stored files are cleaned up automatically, as configured per file field:

| Option                  | Applies to                                   | Default    |
| ----------------------- | -------------------------------------------- | ---------- |
| `onResourceDeleted`     | A resource removed from the database         | `'delete'` |
| `onResourceSoftDeleted` | A soft deleted resource (model `softDelete`) | `'keep'`   |

Both options behave the same way:

- `'delete'` removes the file from the storage and its `File` row from the database.
- `'keep'` retains the file in the storage and its `File` row in the database, e.g. for audit, but never serves it
  again: the row is soft deleted with the same `deletedAt` and `deletedById` values as its resource, and downloads
  respond with 404 whatever the file access type is.

The resource service `delete` method removes them once the delete commits, whether it is called by the delete route or
directly from code, together with the files of every record deleted with it through an `onDelete: 'cascade'` relation.
The same happens to the orphans an `update` deletes through a relation with `orphanRemoval: true`.

The kept files are marked in the same transaction as the delete, while the removed ones leave the storage once it
commits. A model with `softDelete` enabled keeps the files of its deleted records by default, so a manual restore loses
nothing; set `onResourceSoftDeleted: 'delete'` on a field to remove its files on a soft delete too.

The framework never removes kept files by itself. Purging them after a retention period is up to the application, e.g.
with a scheduled job removing the `File` rows with an old `deletedAt` and their stored files.

```ts
const config = {
  files: {
    coverImage: {
      mimeType: 'image/*',
      onResourceDeleted: 'delete' // default: files removed when resource is deleted
    },
    documents: {
      array: true,
      onResourceDeleted: 'keep' // opt out: files are retained, but no longer served
    },
    idScan: {
      onResourceSoftDeleted: 'delete' // also removed when the resource is soft deleted
    }
  }
};
```

You can also call `deleteResourceFiles` manually if needed, or `deleteResourcesFiles` for many records of one model:

```ts
await fileService.deleteResourceFiles('Post', postId);
await fileService.deleteResourcesFiles('Post', [firstId, secondId]);
```

### File versions

With `storage.versions.enabled` (off by default, see the `STORAGE_VERSIONS_*` keys of
[configuration.md](./configuration.md)), uploading a file again keeps the replaced file as a previous version instead of
deleting it. Each version is a `File` row and a stored object of its own: `version` numbers them from 1, `supersededAt`
is set on the previous ones, and `lineageId` refers every later version to the first one. The current version is always
the newest one, the one linked to the resource.

```ts
const config = {
  files: {
    contract: { mimeType: 'application/pdf' }, // the config: 10 versions, kept forever
    gallery: { array: true, versions: { maxCount: 3, maxAge: '30d' } },
    avatar: { versions: false } // replaced and deleted as without versions
  }
};
```

- **Upload**: a single file field always creates a new version. An array field creates one only for a file named by a
  `<field>:replace` text part sent before the file (`{ file, replace }` in `uploadFiles` of the client), any other
  file being a new file of its own. A replace naming no current file of the field fails with
  `FILE_REPLACE_TARGET_INVALID`, and with `FILE_VERSIONING_DISABLED` on a field without versions. A replace does not
  count against `maxCount` of an array field. A failed upload restores the files it replaced.

  ```
  --boundary
  Content-Disposition: form-data; name="gallery:replace"

  gallery/a-1f2e.png
  --boundary
  Content-Disposition: form-data; name="gallery"; filename="a.png"
  ```

- **Download**: a previous version is served only by the name of the current file and its number,
  `GET /files/public/<current name>?version=2`. The name of a previous version answers `FILE_NOT_FOUND`, so an old URL
  stops working once its file is replaced, as without versions. The file policy applies to every version. A version
  that does not exist answers `FILE_VERSION_NOT_FOUND`, and a version of a field without versions
  `FILE_VERSIONING_DISABLED`.
- **List**: `GET /<resource>/:id/file-versions?name=<current name>` lists the versions newest first, the `url` of a
  previous version being the URL of the current file with its `version`.
- **Delete a version**: `POST /<resource>/:id/delete-file-versions` with
  `{ "<field>": { "name": "<current name>", "version": 2 } }` (or a list of them). Deleting the current version
  (`"latest"`, or its number) makes the previous version current again, linked to the resource, or deletes the file
  without one. The route inherits the config of `fileDelete`, and runs the `canDelete` of the file policy on the version.
- **Delete the file**: `delete-files`, `deleteFile` and the deletion of the resource delete the file with all its
  versions.
- **Retention**: `maxCount` (default `10`, the current version included, `0` for no limit) is applied after every
  upload, and `maxAge` (a duration since the version was replaced, unlimited by default) hides the older versions and
  deletes them after an upload and by the `fileVersionsPrune` maintenance job, every hour by default, in batches
  (`FileService.pruneExpiredVersions`, see the [maintenance jobs](./modules.md#maintenance-jobs)).

The resource file routes (`/:id/files`, `delete-files`, `file-versions`, `delete-file-versions`) are registered only
when the `actions` of `createRoutes` list them, or the `files` group (`actions: ['crud', 'files']`), never by `crud`
alone (see [resources.md](./resources.md#file-and-series-routes)).

Without `storage.versions.enabled` the routes listing and deleting the versions are not registered, the `version` query
parameter is rejected with `FILE_VERSIONING_DISABLED`, and replacing a file deletes it as before, with any version it
kept. The columns stay in the database.

```ts
const current = await fileService.findByName('gallery/a-9c8d.png');
const previous = await fileService.findVersion(current, 2);
const versions = await fileService.listVersions(current.name, post, postClient);
await fileService.saveBuffer('gallery', buffer, post, postClient, current.name); // a new version of the file
await fileService.deleteVersions(
  { gallery: { name: current.name, version: 'latest' } },
  post,
  postClient
);
```

### Owning resource reference

The `File` model records its owner through the `resourceName`, `resourceField` and `resourceId` columns. `resourceId`
is a text column holding the owning record ID, so files attach to models with either an integer or a string primary
key, and `deleteResourceFiles` accepts an ID of either type.
