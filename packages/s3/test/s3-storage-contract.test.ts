import { configOverrides } from '@appweaver/common';
import { testStorageContract } from '@appweaver/testing';
import { S3Storage } from '../s3-storage';
import { FakeS3 } from './fixtures/fake-s3';

const s3 = new FakeS3('contract-files');

beforeAll(async () => {
  Object.assign(configOverrides, {
    STORAGE_S3_BUCKET: s3.bucket,
    STORAGE_S3_ENDPOINT: await s3.start(),
    STORAGE_S3_ACCESS_KEY_ID: 'key',
    STORAGE_S3_SECRET_ACCESS_KEY: 'secret',
    STORAGE_S3_FORCE_PATH_STYLE: true
  });
});

afterAll(async () => {
  for (const key of Object.keys(configOverrides)) {
    delete configOverrides[key];
  }
  await s3.stop();
});

testStorageContract('S3Storage', () => new S3Storage());
