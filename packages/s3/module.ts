import { defineModule, Storage } from '@appweaver/common';
import { s3Config } from './config';

/** The S3 storage, keeping the files in a bucket of AWS S3 or of an S3-compatible service. */
export default defineModule({
  name: '@appweaver/s3',
  config: [s3Config],
  loggers: ['storage'],
  providers: [
    {
      contract: Storage,
      name: 's3',
      load: () => import('./s3-storage')
    }
  ]
});
