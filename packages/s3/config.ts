import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const s3Config = defineConfig('storage.s3', {
  /** Bucket the files are stored in, required by the `s3` storage. It is never created by the application. */
  BUCKET: Type.Optional(Type.String()),
  /** Region of the bucket, `auto` for Cloudflare R2. Default: `'us-east-1'`. */
  REGION: Type.String({ default: 'us-east-1' }),
  /** URL of an S3-compatible service, i.e. `https://<account>.r2.cloudflarestorage.com`, a SeaweedFS server or
   * `https://storage.googleapis.com`, AWS S3 when unset. */
  ENDPOINT: Type.Optional(Type.String()),
  /** Access key ID of the account, the credentials of the AWS environment when unset (the role of the pod or the
   * instance, `AWS_ACCESS_KEY_ID`). */
  ACCESS_KEY_ID: Type.Optional(Type.String()),
  /** Secret access key of the access key ID. */
  SECRET_ACCESS_KEY: Type.Optional(Type.String({ secret: true })),
  /** Address the bucket as a path of the endpoint instead of a subdomain of it, as a self-hosted server needs.
   * Default: `false`. */
  FORCE_PATH_STYLE: Type.Boolean({ default: false }),
  /** Prefix of the object keys, i.e. `my-app/production`, for a bucket shared by several applications or
   * environments. */
  PREFIX: Type.Optional(Type.String()),
  /** Redirect the downloads to a signed URL of the bucket, valid for `storage.urlTtl`, instead of streaming the files
   * through the server. `false` when the clients cannot reach the endpoint. Default: `true`. */
  SIGNED_URLS: Type.Boolean({ default: true }),
  /** How long connecting to the service and the answer to a request may take before they fail, milliseconds or a
   * duration string. The transfer of a file is not limited by it. Default: `10000`. */
  TIMEOUT: Duration({ default: 10000 })
});
