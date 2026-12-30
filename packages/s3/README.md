<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The S3 storage driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/s3" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/s3.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/s3.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/s3" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/s3.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/s3.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/s3` is the S3 file storage of [Appweaver](https://github.com/lmatosevic/appweaver): it keeps the uploaded
files in a bucket of [AWS S3](https://aws.amazon.com/s3/) or of any service with its API (Cloudflare R2, SeaweedFS, Google
Cloud Storage, DigitalOcean Spaces, Backblaze B2, Wasabi, Ceph) instead of the disk of one machine, so an application
running on several servers or Kubernetes nodes reads the same files everywhere. It is a module enabled by installing
it, which provides the `s3` `Storage` provider. With `auto`, the default of the `storage.provider` config key, it is
selected whenever the module is installed, in place of the `local` storage of `@appweaver/core`.

## Installation

```sh
npm install @appweaver/s3
```

In a project created with `@appweaver/create`, `weaver module add s3` installs it and keeps the `local` storage in the
`dev` and `test` environments.

## Usage

Set the bucket, and the keys of an account that reads and writes its objects:

```json
{
  "config": {
    "storage": {
      "s3": {
        "bucket": "app-files",
        "region": "eu-central-1",
        "accessKeyId": "${S3_ACCESS_KEY_ID}",
        "secretAccessKey": "${S3_SECRET_ACCESS_KEY}"
      }
    }
  }
}
```

The same as environment variables: `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`, `STORAGE_S3_ACCESS_KEY_ID` and
`STORAGE_S3_SECRET_ACCESS_KEY`. Without the keys the driver uses the credentials of the AWS environment, i.e. the IAM
role of a pod (EKS IRSA, Pod Identity) or an instance. Nothing else changes: the file fields of the models,
`FileService`, the file routes and `inject(Storage)` work as with the local disk, and a file keeps the name the `local`
storage stores it by.

| Service              | Config                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------- |
| AWS S3               | `bucket`, `region`                                                                           |
| Cloudflare R2        | `endpoint: 'https://<account-id>.r2.cloudflarestorage.com'`, `region: 'auto'`                |
| SeaweedFS            | `endpoint` of the server, `forcePathStyle: true`                                             |
| Versity Gateway      | `endpoint` of the server, `forcePathStyle: true`                                             |
| Google Cloud Storage | `endpoint: 'https://storage.googleapis.com'`, `region: 'auto'`, HMAC keys (interoperability) |
| Other S3 services    | `endpoint` and `region` of the service                                                       |

Of the servers hosted beside the application, [SeaweedFS](https://github.com/seaweedfs/seaweedfs) replicates the files
over several servers, and [Versity Gateway](https://github.com/versity/versitygw) is the simpler one for a single
server: it serves a directory of the disk as S3, keeping every object a normal file.

| Key               | Default       | Description                                                                          |
| ----------------- | ------------- | ------------------------------------------------------------------------------------ |
| `bucket`          | -             | The bucket of the files, required. The application never creates it                  |
| `region`          | `'us-east-1'` | The region of the bucket                                                             |
| `endpoint`        | -             | The URL of an S3-compatible service, AWS S3 when unset                               |
| `accessKeyId`     | -             | The access key ID, the credentials of the AWS environment when unset with its secret |
| `secretAccessKey` | -             | The secret access key of the access key ID                                           |
| `forcePathStyle`  | `false`       | Address the bucket as a path of the endpoint, as a self-hosted server needs          |
| `prefix`          | -             | A prefix of the object keys, for a bucket shared by applications or environments     |
| `signedUrls`      | `true`        | Redirect the downloads to a signed URL of the bucket instead of streaming the files  |
| `timeout`         | `10000`       | How long connecting and the answer to a request may take, milliseconds or a duration |

The uploads are streamed into the bucket in parts, never held in memory. The file routes check the access, then
redirect to a signed URL valid for `storage.urlTtl` (15 minutes), so the downloads do not pass through the servers;
`signedUrls: false` streams them through the server instead, for a bucket the clients cannot reach. The `storage`
health check asks for the bucket.

On several servers the JWT signing key must not stay in the key files of the local `./storage/__keys__` directory
either: set `SECURITY_JWT_SECRET` from a secret of the platform, or mount the same key pair into every instance.

## Documentation

- [Storage reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/storage.md#s3-storage) – the S3 storage, the services, the permissions, the signed URLs and running on several servers
- [Configuration reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/configuration.md) – every `STORAGE_S3_*` key
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
