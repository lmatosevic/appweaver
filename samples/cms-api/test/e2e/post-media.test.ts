import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthSource, Database } from '@appweaver/common';
import { Application, createApp, inject, injectService } from '@appweaver/core';
import { AuthService } from '@appweaver/web';
import { resetTestData } from './support/reset';

type Upload = { field: string; fileName: string; type: string; data: Buffer };

/**
 * Exercises the media of a post against the real database, file storage and FFmpeg: the narration transcoded in its
 * upload with the recording served beside it, the video transcoded by a job of the queue, and the uploads the cover
 * image and the video keep without serving them.
 */
describe('Post media', () => {
  let app: Application;
  let posts: any;
  let files: any;
  let auth: Record<string, string>;
  let authorId: number;
  let tempDir: string;
  let slugs = 0;

  // A clip made by FFmpeg, i.e. two seconds of a 440 Hz tone
  const fixture = (name: string, args: string[]) => {
    const file = path.join(tempDir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file]);
    return fs.readFileSync(file);
  };

  const probe = (data: Buffer, entries: string) => {
    const file = path.join(tempDir, 'probed');
    fs.writeFileSync(file, data);
    return JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', entries, '-of', 'json', file],
        { encoding: 'utf8' }
      )
    );
  };

  // Written by the signed-in user, who may only change their own posts, and
  // published, as the public routes serve the published posts only
  const createPost = async () => {
    const slug = `media-${++slugs}`;
    const post = await posts.create({
      title: `Media ${slugs}`,
      slug,
      status: 'Published'
    });
    await posts.client.update({ where: { id: post.id }, data: { authorId } });
    return post;
  };

  const upload = async (postId: number, file: Upload) => {
    const boundary = '----AppweaverPostMediaBoundary';
    const response = await app.server.inject({
      method: 'POST',
      url: `/api/posts/${postId}/files`,
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${file.field}"; filename="${file.fileName}"\r\n` +
            `Content-Type: ${file.type}\r\n\r\n`
        ),
        file.data,
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ]),
      headers: {
        ...auth,
        'content-type': `multipart/form-data; boundary=${boundary}`
      }
    });
    expect(response.statusCode).toBe(200);
    return response.json()[file.field];
  };

  const download = (url: string) =>
    app.server.inject({
      method: 'GET',
      url: url.replace(/^https?:\/\/[^/]+/, '')
    });

  const findPost = async (postId: number) =>
    (
      await app.server.inject({
        method: 'GET',
        url: `/api/posts/${postId}`,
        headers: auth
      })
    ).json();

  // The job of the in-memory queue runs right after the upload
  const untilProcessed = async (postId: number) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const { video } = await findPost(postId);
      if (!['pending', 'processing'].includes(video.processingStatus)) {
        return video;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The video was not processed in 30 seconds');
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-api-post-media-'));
    app = await createApp();
    posts = injectService('Post');
    files = inject<any>(Database).client().file;

    // The registration data of the sample connects the User role
    await inject<any>(Database)
      .client()
      .role.upsert({
        where: { name: 'User' },
        update: {},
        create: { name: 'User' }
      });

    // Registered without a password, so signed in with tokens of its own,
    // signed by the server once its plugins are loaded
    await app.server.ready();
    const user = await inject(AuthService).registerAuthUser(
      AuthSource.OAuth2Google,
      'post-media@example.com',
      undefined,
      { firstName: 'Post', lastName: 'Media' }
    );
    const { accessToken } = await inject(AuthService).generateAuthTokens(user);
    auth = { authorization: `Bearer ${accessToken}` };
    authorId = user.id as number;
  }, 30_000);

  afterAll(async () => {
    await app.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  afterAll(resetTestData, 10_000);

  describe('narration', () => {
    test('transcodes the recording in its upload and serves it beside the result', async () => {
      const recording = fixture('recording.mp3', [
        ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'],
        ...['-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k']
      ]);
      const post = await createPost();

      const narration = await upload(post.id, {
        field: 'narration',
        fileName: 'trail.mp3',
        type: 'audio/mpeg',
        data: recording
      });

      // Transcoded in the request, so not a file waiting for a job
      expect(narration.name).toMatch(/^narrations\/trail-.+\.mp3$/);
      expect(narration.processingStatus).toBeNull();
      expect(narration.sizeBytes).toBeLessThan(recording.length);
      expect(narration).toMatchObject({
        originalUrl: expect.stringMatching(/\.original\.mp3$/),
        originalMimeType: 'audio/mpeg',
        originalSizeBytes: recording.length,
        originalChecksum: expect.any(String)
      });

      // Mono, as the field asks for
      const stored = await download(narration.url);
      expect(stored.statusCode).toBe(200);
      const { streams } = probe(stored.rawPayload, 'stream=channels');
      expect(streams[0].channels).toBe(1);

      // The recording as it was uploaded, public like the narration
      const original = await download(narration.originalUrl);
      expect(original.statusCode).toBe(200);
      expect(original.rawPayload.equals(recording)).toBe(true);
    });
  });

  describe('video', () => {
    test('stores the upload at once and transcodes it by a job', async () => {
      const clip = fixture('clip.mov', [
        ...['-f', 'lavfi', '-i', 'testsrc=duration=1:size=1920x1080:rate=30'],
        ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1'],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
        ...['-c:a', 'aac', '-shortest']
      ]);
      const post = await createPost();

      const pending = await upload(post.id, {
        field: 'video',
        fileName: 'summit.mov',
        type: 'video/quicktime',
        data: clip
      });

      // Named after the format it will have, and not served before it has it
      expect(pending.name).toMatch(/^videos\/summit-.+\.mp4$/);
      expect(pending.processingStatus).toBe('pending');
      expect(pending.mimeType).toBe('video/quicktime');
      const early = await download(pending.url);
      expect(early.statusCode).toBe(409);
      expect(early.json().code).toBe('FILE_NOT_READY');

      const video = await untilProcessed(post.id);
      expect(video).toMatchObject({
        name: pending.name,
        url: pending.url,
        processingStatus: 'ready',
        processingError: null,
        mimeType: 'video/mp4',
        // The upload is kept without being exposed
        originalUrl: null,
        originalSizeBytes: null
      });

      // Scaled down to the 720 lines of the field
      const stored = await download(video.url);
      expect(stored.statusCode).toBe(200);
      const { streams } = probe(stored.rawPayload, 'stream=codec_name,height');
      expect(streams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ codec_name: 'h264', height: 720 }),
          expect.objectContaining({ codec_name: 'aac' })
        ])
      );

      // The upload is a file of its own, which its URL does not serve
      const original = await files.findFirst({
        where: { originalOf: video.name }
      });
      expect(original).toMatchObject({
        name: video.name.replace(/\.mp4$/, '.original.mov'),
        mimeType: 'video/quicktime',
        sizeBytes: clip.length
      });
      const served = await download(
        video.url.replace(/\.mp4$/, '.original.mov')
      );
      expect(served.statusCode).toBe(404);
    }, 60_000);
  });

  describe('cover image', () => {
    test('keeps the upload without returning it', async () => {
      // A 4x4 PNG
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWM4IScHRwzEcQCxYxBB16puEAAAAABJRU5ErkJggg==',
        'base64'
      );
      const post = await createPost();

      const cover = await upload(post.id, {
        field: 'coverImage',
        fileName: 'ridge.png',
        type: 'image/png',
        data: image
      });

      expect(cover.originalUrl).toBeNull();
      expect(cover.originalChecksum).toBeNull();

      const original = await files.findFirst({
        where: { originalOf: cover.name }
      });
      expect(original).toMatchObject({
        name: cover.name.replace(/\.png$/, '.original.png'),
        sizeBytes: image.length
      });
    });
  });
});
