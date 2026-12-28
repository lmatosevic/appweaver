import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const passwordConfig = defineConfig('security.password', {
  /** Enable password-based authentication. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Minimum password length, 15 recommended when the password is the only factor (NIST SP 800-63B-4). Default: `8`. */
  MIN_LENGTH: Type.Integer({ default: 8 }),
  /** Maximum password length. Default: `100`. */
  MAX_LENGTH: Type.Integer({ default: 100 }),
  /** Require at least one uppercase letter. Default: `true`. */
  UPPERCASE: Type.Boolean({ default: true }),
  /** Require at least one lowercase letter. Default: `true`. */
  LOWERCASE: Type.Boolean({ default: true }),
  /** Require at least one digit. Default: `true`. */
  NUMERIC: Type.Boolean({ default: true }),
  /** Require at least one special character. Default: `true`. */
  SPECIAL: Type.Boolean({ default: true })
});

export const apiKeyConfig = defineConfig('security.apiKey', {
  /** Enable API key authentication. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Request the header name for the API key. Default: `'x-api-key'`. */
  HEADER_NAME: Type.String({ default: 'x-api-key' }),
  /** Maximum API key validity duration, milliseconds or a duration string. */
  MAX_DURATION: Type.Optional(Duration()),
  /** Prefix delimiter between key ID and secret value. Default: `'AK'`. */
  DELIMITER: Type.String({ default: 'AK' })
});

export const systemConfig = defineConfig('system', {
  /**
   * Initial admin account email created on the first run. An address of your own domain, since the
   * password reset of the account is sent to it. Default: `'admin@example.com'`, which receives no mail. */
  ADMIN_INITIAL_EMAIL: Type.String({ default: 'admin@example.com' }),
  /** Initial admin account password. */
  ADMIN_INITIAL_PASSWORD: Type.Optional(Type.String())
});
