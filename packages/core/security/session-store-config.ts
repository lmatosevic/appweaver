import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const sessionStoreConfig = defineConfig('security.sessionStore', {
  /** Session store provider, keeping the sessions of the refresh tokens: `auto` (`memory` with a `Memory` provider
   * the instances share, i.e. `redis`, otherwise `database` with a database, otherwise `memory`), `memory` (stores
   * the sessions in the `Memory` provider), `database`, `none` (the refresh tokens are not tracked, so keep
   * `security.jwt.expiresIn` and `security.jwt.refreshExpiresIn` around 5 minutes), or the module path of an
   * implementation. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});
