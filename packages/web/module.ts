import { Database, defineModule } from '@appweaver/common';
import { auditRequestConfig } from './audit/audit-config';
import {
  healthCheckConfig,
  healthMetricsAccessConfig
} from './health/health-check-config';
import {
  accountConfig,
  authCookiesConfig,
  authPagesConfig,
  basicAuthConfig,
  jwtConfig,
  oauth2Config,
  oauth2GoogleConfig,
  oauth2FacebookConfig,
  oauth2XConfig,
  oauth2GithubConfig,
  oauth2GitlabConfig,
  oauth2LinkedinConfig,
  oauth2AppleConfig,
  oauth2MicrosoftConfig,
  oauth2CustomConfig,
  recaptchaConfig,
  securityConfig,
  turnstileConfig,
  apiKeyRoutesConfig,
  recoveryCodesConfig,
  rememberDeviceConfig,
  totpConfig,
  twoFactorConfig
} from './security/security-config';
import {
  compressionConfig,
  corsConfig,
  rateLimitConfig,
  serverConfig,
  swaggerConfig
} from './server/server-config';
import { templatePreviewConfig } from './template/template-preview-config';
import { httpTelemetryConfig } from './telemetry/http-telemetry-config';

/** The HTTP server with the authentication. */
export default defineModule({
  name: '@appweaver/web',
  requires: ['@appweaver/data'],
  config: [
    serverConfig,
    compressionConfig,
    rateLimitConfig,
    swaggerConfig,
    corsConfig,
    healthCheckConfig,
    healthMetricsAccessConfig,
    securityConfig,
    authPagesConfig,
    accountConfig,
    twoFactorConfig,
    totpConfig,
    recoveryCodesConfig,
    rememberDeviceConfig,
    recaptchaConfig,
    turnstileConfig,
    apiKeyRoutesConfig,
    basicAuthConfig,
    jwtConfig,
    authCookiesConfig,
    oauth2Config,
    oauth2GoogleConfig,
    oauth2FacebookConfig,
    oauth2XConfig,
    oauth2GithubConfig,
    oauth2GitlabConfig,
    oauth2LinkedinConfig,
    oauth2AppleConfig,
    oauth2MicrosoftConfig,
    oauth2CustomConfig,
    templatePreviewConfig,
    httpTelemetryConfig,
    auditRequestConfig
  ],
  loggers: ['resource', 'security', 'server', 'template'],
  services: [
    {
      load: () => import('./security/two-factor/trusted-device-service'),
      requires: [Database]
    },
    { load: () => import('./security/session/session-service') },
    { load: () => import('./security/auth-service'), requires: [Database] },
    {
      load: () => import('./security/two-factor/two-factor-service'),
      requires: [Database]
    },
    {
      load: () => import('./security/account/account-service'),
      requires: [Database]
    },
    {
      load: () => import('./security/oauth2/oauth2-service'),
      requires: [Database]
    },
    // Defined last, so its server is created once every other service is
    { load: () => import('./server/http-server') }
  ],
  setup: async (context) =>
    (await import('./resource/route-loader')).loadWebParts(context),
  web: () => import('./web-resources')
});
