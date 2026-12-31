import { Type } from 'typebox';
import {
  appConfig,
  defineConfig,
  Duration,
  isDevelopmentEnvironment,
  TwoFactorMethodType
} from '@appweaver/common';

/** The authentication routes a bot check can be required on, opted in by `authRoutes` of reCAPTCHA or Turnstile. */
export enum CaptchaAuthRoute {
  /** `POST /auth/login`, the action `login` */
  Login = 'login',
  /** `POST /auth/refresh`, the action `refresh` */
  Refresh = 'refresh',
  /** `POST /auth/change-password`, the action `change-password` */
  ChangePassword = 'changePassword'
}

export const securityConfig = defineConfig('security', {
  /** Base path for authentication routes. Default: `'/auth'`. */
  ROUTE_PREFIX: Type.String({ default: '/auth' }),
  /** Security cache TTL, milliseconds or a duration string. Default: `300000` (5 min). */
  CACHE_TTL: Duration({ default: 300000 }),
  /** One-time token TTL for authentication, milliseconds or a duration string. Default: `120000` (2 min). */
  EXCHANGE_TOKEN_TTL: Duration({ default: 120000 }),
  /** The hosts the redirects of the authentication and account routes may lead to, `['*']` for any. Default: the
   * host of `app.hostname`. */
  ALLOWED_REDIRECT_HOSTS: Type.Optional(Type.Array(Type.String()))
});

export const authPagesConfig = defineConfig('security.pages', {
  /** Serve the pages signing the users in: the sign-in with a password or an OAuth2 provider, the 2FA code, the
   * password reset and the result of the email verification, each the `auth/<page>.html` template when the
   * application has one. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** The OAuth2 providers offered on the sign-in page, by name (`google`, `github`, ...). Default: every enabled
   * one. */
  PROVIDERS: Type.Array(Type.String(), { default: [] }),
  /** Offer the email and password form on the sign-in page, counted with the logins of the API. Default: `true`. */
  PASSWORD_ENABLED: Type.Boolean({ default: true }),
  /** The `Content-Security-Policy` header of the pages, `{nonce}` replaced with the nonce of the scripts of the bot
   * checks. Default: only the styles, images and fonts of the application, and the scripts of the bot checks. */
  CONTENT_SECURITY_POLICY: Type.Optional(Type.String())
});

export const accountConfig = defineConfig('security.account', {
  /** Base path for account management routes. Default: `'/auth/account'`. */
  ROUTE_PREFIX: Type.String({ default: '/auth/account' }),
  /** Enable email verification flow. Default: `true`. */
  VERIFY_EMAIL_ENABLED: Type.Boolean({ default: true }),
  /** Email verification token TTL, milliseconds or a duration string. Default: `7200000` (2 hours). */
  VERIFY_EMAIL_TOKEN_TTL: Duration({ default: 7200000 }),
  /** Enable password reset flow. Default: `true`. */
  RESET_PASSWORD_ENABLED: Type.Boolean({ default: true }),
  /** Password reset token TTL, milliseconds or a duration string. Default: `1800000` (30 min). */
  RESET_PASSWORD_TOKEN_TTL: Duration({ default: 1800000 }),
  /** Enable phone number verification by an SMS code, which needs an SMS sender. Default: `true`. */
  VERIFY_PHONE_ENABLED: Type.Boolean({ default: true }),
  /** Phone verification code TTL, milliseconds or a duration string. Default: `600000` (10 min). */
  VERIFY_PHONE_CODE_TTL: Duration({ default: 600000 })
});

export const twoFactorConfig = defineConfig('security.account.twoFactor', {
  /** Enable two-factor authentication, its routes and its models. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Force 2FA for every user (or for the `forcedRoles`): a user without a method of their own verifies with the
   * `defaultMethod` when they have its verified address or number, otherwise they must enrol a method first, their
   * tokens of the `enroll` scope only reaching the 2FA setup and the verification routes. Default: `false`. */
  FORCED: Type.Boolean({ default: false }),
  /** The roles 2FA is forced for, empty for every user. Default: `[]`. */
  FORCED_ROLES: Type.Array(Type.String(), { default: [] }),
  /** How long a forced user without a method still signs in fully, told to enrol by the `enrollBy` of the tokens,
   * counted from the creation of the account or `forcedSince`, the later, milliseconds or a duration string; none
   * without it. */
  GRACE_PERIOD: Type.Optional(Duration({ minimum: 1 })),
  /** When 2FA was forced, an ISO date, so the existing users get the `gracePeriod` from it. */
  FORCED_SINCE: Type.Optional(Type.String()),
  /** The roles allowed to reset the 2FA of a user (`DELETE /two-factor/users/:id`), who lost every method. Default:
   * `['Admin']`. */
  RESET_ROLES: Type.Array(Type.String(), { default: ['Admin'] }),
  /** 2FA challenge TTL, milliseconds or a duration string. Default: `300000` (5 min). */
  CHALLENGE_TTL: Duration({ default: 300000 }),
  /** The methods users may enable, of `Email`, `Sms` and `Totp`. A method is available only with its service: a
   * mailer for `Email`, an SMS sender for `Sms`, and the `totp.encryptionKey` for `Totp`. Default:
   * `['Email', 'Sms', 'Totp']`. */
  METHODS: Type.Array(Type.Enum(TwoFactorMethodType), {
    default: Object.values(TwoFactorMethodType)
  }),
  /** The method of a user without one of their own when 2FA is forced, used only with its verified address or
   * number (never `Totp`, which needs a setup). Default: `'Email'`. */
  DEFAULT_METHOD: Type.Enum(TwoFactorMethodType, {
    default: TwoFactorMethodType.Email
  }),
  /** Digits of the codes sent by email and SMS. Default: `6`. */
  CODE_LENGTH: Type.Integer({ default: 6, minimum: 4, maximum: 10 }),
  /** Wrong codes accepted for a challenge, which is revoked on the last one. Default: `5`. */
  MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 })
});

export const recoveryCodesConfig = defineConfig(
  'security.account.twoFactor.recoveryCodes',
  {
    /** Enable the recovery codes, used once each instead of a 2FA code. Default: `true`. */
    ENABLED: Type.Boolean({ default: true }),
    /** Number of recovery codes generated at once. Default: `10`. */
    COUNT: Type.Integer({ default: 10, minimum: 1, maximum: 100 }),
    /** Characters of a recovery code, shown in groups of four. Default: `16`. */
    LENGTH: Type.Integer({ default: 16, minimum: 8, maximum: 128 }),
    /** Email the user when one of their recovery codes is used. Default: `true`. */
    NOTIFY_ON_USE: Type.Boolean({ default: true })
  }
);

export const rememberDeviceConfig = defineConfig(
  'security.account.twoFactor.rememberDevice',
  {
    /** Let a user who passed 2FA on a device skip it there on the next sign-ins, with a device token. Default:
     * `false`. */
    ENABLED: Type.Boolean({ default: false }),
    /** How long a device stays trusted, milliseconds or a duration string. Default: `'30d'`. */
    TTL: Duration({ default: '30d', minimum: 1000 }),
    /** The most trusted devices of a user, the oldest forgotten beyond it. Default: `10`. */
    MAX_DEVICES: Type.Integer({ default: 10, minimum: 1 }),
    /** Replace the device token on every sign-in it skips 2FA for, so a stolen copy stops working once the device
     * signs in again. Default: `true`. */
    ROTATE: Type.Boolean({ default: true })
  }
);

export const totpConfig = defineConfig('security.account.twoFactor.totp', {
  /** Issuer the authenticator apps show the account under. Defaults to the `app.name` config. */
  ISSUER: Type.Optional(Type.String()),
  /** Secret the TOTP secrets are encrypted with in the database, required by the `Totp` method. Changing it makes
   * the enabled TOTP methods unusable. */
  ENCRYPTION_KEY: Type.Optional(Type.String({ secret: true })),
  /** Digits of a TOTP code, `6` being the only one every authenticator app supports. Default: `6`. */
  DIGITS: Type.Integer({ default: 6, minimum: 6, maximum: 8 }),
  /** Seconds of a TOTP time step, `30` being the only one every authenticator app supports. Default: `30`. */
  PERIOD: Type.Integer({ default: 30, minimum: 1 }),
  /** Time steps before and after the current one whose codes are accepted, for a clock drift. Default: `1`. */
  WINDOW: Type.Integer({ default: 1, minimum: 0 }),
  /** Time to confirm a TOTP setup with its first code, milliseconds or a duration string. Default: `600000` (10 min). */
  SETUP_TTL: Duration({ default: 600000 })
});

export const recaptchaConfig = defineConfig('security.recaptcha', {
  /** Enable Google reCAPTCHA verification. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Google reCAPTCHA secret key. */
  SECRET: Type.Optional(Type.String()),
  /** Google reCAPTCHA v3 site key, which the forms of the authentication pages (`security.pages`) get their tokens
   * with. */
  SITE_KEY: Type.Optional(Type.String()),
  /** Request the header name for the reCAPTCHA token. Default: `'x-recaptcha-token'`. */
  HEADER_NAME: Type.String({ default: 'x-recaptcha-token' }),
  /** Minimum reCAPTCHA v3 score threshold (0–1). Default: `0.4`. */
  MIN_SCORE: Type.Number({ default: 0.4 }),
  /** The authentication routes requiring a reCAPTCHA token (`login`, `refresh`, `changePassword`), each for the
   * action of its name in kebab-case. Default: `[]`. */
  AUTH_ROUTES: Type.Array(Type.Enum(CaptchaAuthRoute), { default: [] }),
  /** Google reCAPTCHA verification endpoint URL. Default: `'https://www.google.com/recaptcha/api/siteverify'`. */
  VERIFY_URL: Type.String({
    default: 'https://www.google.com/recaptcha/api/siteverify'
  })
});

export const turnstileConfig = defineConfig('security.turnstile', {
  /** Enable Cloudflare Turnstile verification. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Cloudflare Turnstile secret key. */
  SECRET: Type.Optional(Type.String()),
  /** Cloudflare Turnstile site key, which the forms of the authentication pages (`security.pages`) show the widget
   * with. */
  SITE_KEY: Type.Optional(Type.String()),
  /** Request header name for the Turnstile token. Default: `'x-turnstile-token'`. */
  HEADER_NAME: Type.String({ default: 'x-turnstile-token' }),
  /** The authentication routes requiring a Turnstile token (`login`, `refresh`, `changePassword`), each for the
   * action of its name in kebab-case. Default: `[]`. */
  AUTH_ROUTES: Type.Array(Type.Enum(CaptchaAuthRoute), { default: [] }),
  /** Cloudflare Turnstile verification endpoint URL. Default: `'https://challenges.cloudflare.com/turnstile/v0/siteverify'`. */
  VERIFY_URL: Type.String({
    default: 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
  })
});

export const apiKeyRoutesConfig = defineConfig('security.apiKey', {
  /** Register the built-in API key routes (`/api-keys`), which only a JWT session uses, so an API key never manages
   * the keys. Default: `true`. */
  ROUTES_ENABLED: Type.Boolean({ default: true })
});

export const basicAuthConfig = defineConfig('security.basic', {
  /** Enable HTTP Basic authentication. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** HTTP Basic auth realm name. */
  REALM: Type.Optional(Type.String()),
  /** Enable proxy mode for Basic auth. Default: `false`. */
  PROXY_MODE: Type.Boolean({ default: false })
});

export const jwtConfig = defineConfig(
  'security.jwt',
  {
    /** HMAC secret for symmetric JWT signing (HS256), at least 32 characters. If set, RSA keys are not used. */
    SECRET: Type.Optional(Type.String({ minLength: 32, secret: true })),
    /** Path to an RSA public key for JWT verification (RS256). Default: `'./storage/__keys__/public.key'`. */
    PUBLIC_KEY_PATH: Type.String({
      default: './storage/__keys__/public.key'
    }),
    /** Path to an RSA private key for JWT signing (RS256). Default: `'./storage/__keys__/private.key'`. */
    PRIVATE_KEY_PATH: Type.String({
      default: './storage/__keys__/private.key'
    }),
    /** Generate an RSA 2048-bit key pair when the key files are missing, which makes every instance sign with keys of
     * its own: without it and without a `secret`, the application fails to start. Default: `true` in the `dev`,
     * `local` and `test` environments, `false` otherwise. */
    AUTO_GENERATE_KEYS: Type.Optional(Type.Boolean()),
    /** Access token lifetime, milliseconds or a duration string of whole seconds. Default: `'15m'`. */
    EXPIRES_IN: Duration({ default: '15m', minimum: 1000 }),
    /** Issue refresh tokens. Without them a sign-in answers the access token alone (an empty `refreshToken`, a
     * `refreshExpiresIn` of `0`), the refresh route and the session routes are left out and no session is kept, so
     * a user signs in again when the access token expires. Default: `true`. */
    REFRESH_ENABLED: Type.Boolean({ default: true }),
    /** Refresh token lifetime, milliseconds or a duration string of whole seconds. A refresh token is used once: the
     * refresh answers a new one, and a refresh token used again (beyond `refreshReuseGrace`) signs the user out
     * (`refreshReuseSignOut`). Without a session store (`security.sessionStore.provider: none`) keep it around 5
     * minutes. Default: `'30d'`. */
    REFRESH_EXPIRES_IN: Duration({ default: '30d', minimum: 1000 }),
    /** How long the refresh token a refresh replaced is still accepted, for the refreshes concurrent with its own
     * (the tabs of a browser, a retry after a lost answer). Longer forgives slower clients and leaves a copied token
     * usable for as long; `0` refuses a replaced token at once. Default: `'15s'`. */
    REFRESH_REUSE_GRACE: Duration({ default: '15s' }),
    /** What a replaced refresh token used again signs out: `all` for every session of the user, whose every token
     * is refused at once, or `session` for the session of the token alone, whose access token is still accepted
     * until it expires (`expiresIn`). Default: `'all'`. */
    REFRESH_REUSE_SIGN_OUT: Type.Union(
      [Type.Literal('all'), Type.Literal('session')],
      { default: 'all' }
    )
  },
  {
    transform: (values) => ({
      ...values,
      AUTO_GENERATE_KEYS:
        values.AUTO_GENERATE_KEYS ?? isDevelopmentEnvironment(appConfig.ENV)
    })
  }
);

export const authCookiesConfig = defineConfig('security.cookies', {
  /** Let a browser keep the tokens in `HttpOnly` cookies instead of reading them: a request with the `x-auth-cookies`
   * header gets the tokens it is answered as cookies, which authenticate the next requests, a changing one only with
   * the CSRF token in its `x-csrf-token` header. The bearer tokens keep working. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** The `SameSite` attribute of the cookies: `lax` or `strict` for a frontend on the site of the API, `none` for one
   * on another site, which takes `app.hostname` on HTTPS and its origin in `cors.origin`. Default: `'lax'`. */
  SAME_SITE: Type.Union(
    [Type.Literal('lax'), Type.Literal('strict'), Type.Literal('none')],
    { default: 'lax' }
  ),
  /** The `Domain` attribute of the cookies, i.e. `example.com` to send them to every subdomain. Default: none, the
   * cookies being sent to the host of the API only. */
  DOMAIN: Type.Optional(Type.String())
});

export const oauth2Config = defineConfig('security.oauth2', {
  /** OAuth2 state parameter TTL, milliseconds or a duration string. Default: `600000` (10 min). */
  STATE_TTL: Duration({ default: 600000 }),
  /** Allow registering new users via OAuth2 login. When `false`, only already existing users (matched by email) can
   * log in via OAuth2. Default: `true`. */
  REGISTRATION_ENABLED: Type.Boolean({ default: true }),
  /** Download the user's avatar image from the OAuth2 provider during registration and pass it as `avatarFile` to the
   * `registrationData` and `registrationFiles` callbacks. When disabled, only `avatarUrl` is passed on and
   * `avatarFile` stays `undefined`. Default: `true`. */
  FETCH_AVATAR_ENABLED: Type.Boolean({ default: true })
});

export const oauth2GoogleConfig = defineConfig('security.oauth2.google', {
  /** Enable Google OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Google OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** Google OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** Google user info endpoint. Default: `'https://www.googleapis.com/oauth2/v2/userinfo'`. */
  USER_INFO_URL: Type.String({
    default: 'https://www.googleapis.com/oauth2/v2/userinfo'
  }),
  /** Extra query parameters of the Google authorization request, i.e. `{ "prompt": "select_account" }`.
   * Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2FacebookConfig = defineConfig('security.oauth2.facebook', {
  /** Enable Facebook OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Facebook OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** Facebook OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** Facebook user info endpoint. Default: `'https://graph.facebook.com/me'`. */
  USER_INFO_URL: Type.String({
    default: 'https://graph.facebook.com/me'
  }),
  /** Extra query parameters of the Facebook authorization request, i.e. `{ "auth_type": "reauthenticate" }`.
   * Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2XConfig = defineConfig('security.oauth2.x', {
  /** Enable X (Twitter) OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** X OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** X OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** X user info endpoint. Default: `'https://api.x.com/2/users/me'`. */
  USER_INFO_URL: Type.String({
    default: 'https://api.x.com/2/users/me'
  }),
  /** Extra query parameters of the X authorization request. Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2GithubConfig = defineConfig('security.oauth2.github', {
  /** Enable GitHub OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** GitHub OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** GitHub OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** GitHub user info endpoint. Default: `'https://api.github.com/user'`. */
  USER_INFO_URL: Type.String({
    default: 'https://api.github.com/user'
  }),
  /** Extra query parameters of the GitHub authorization request, i.e. `{ "prompt": "select_account" }`.
   * Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2GitlabConfig = defineConfig('security.oauth2.gitlab', {
  /** Enable GitLab OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** GitLab OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** GitLab OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** GitLab instance base URL, used for the authorize and token endpoints. Set it to your own host when using a
   * self-managed GitLab. Default: `'https://gitlab.com'`. */
  BASE_URL: Type.String({
    default: 'https://gitlab.com'
  }),
  /** GitLab user info endpoint. Default: `'https://gitlab.com/api/v4/user'`. */
  USER_INFO_URL: Type.String({
    default: 'https://gitlab.com/api/v4/user'
  }),
  /** Extra query parameters of the GitLab authorization request. Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2LinkedinConfig = defineConfig('security.oauth2.linkedin', {
  /** Enable LinkedIn OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** LinkedIn OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** LinkedIn OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** LinkedIn user info endpoint. Default: `'https://api.linkedin.com/v2/userinfo'`. */
  USER_INFO_URL: Type.String({
    default: 'https://api.linkedin.com/v2/userinfo'
  }),
  /** Extra query parameters of the LinkedIn authorization request. Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2AppleConfig = defineConfig('security.oauth2.apple', {
  /** Enable Apple OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Apple OAuth2 client ID (the Services ID identifier). */
  CLIENT_ID: Type.Optional(Type.String()),
  /** Apple OAuth2 client secret. Apple expects a signed ES256 JWT here; when omitted, one is generated from
   * `SECURITY_OAUTH2_APPLE_TEAM_ID`, `SECURITY_OAUTH2_APPLE_KEY_ID` and the private key. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** Apple developer team ID, used to generate the client secret. */
  TEAM_ID: Type.Optional(Type.String()),
  /** Identifier of the Apple `.p8` signing key, used to generate the client secret. */
  KEY_ID: Type.Optional(Type.String()),
  /** Contents of the Apple `.p8` private key (PEM), used to generate the client secret. Takes precedence over
   * `SECURITY_OAUTH2_APPLE_PRIVATE_KEY_PATH`. */
  PRIVATE_KEY: Type.Optional(Type.String()),
  /** Path to the Apple `.p8` private key file, used to generate the client secret. */
  PRIVATE_KEY_PATH: Type.Optional(Type.String()),
  /** Lifetime of the generated Apple client secret, milliseconds or a duration string. Apple rejects anything above
   * six months (`15777000000`). Default: `'180d'`. */
  CLIENT_SECRET_EXPIRES_IN: Duration({ default: '180d', minimum: 1000 }),
  /** Extra query parameters of the Apple authorization request. Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2MicrosoftConfig = defineConfig('security.oauth2.microsoft', {
  /** Enable Microsoft OAuth2 provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Microsoft OAuth2 client ID (the Entra ID application ID). */
  CLIENT_ID: Type.Optional(Type.String()),
  /** Microsoft OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** Microsoft tenant used in the authorize and token endpoints. Values: a tenant ID, `common`, `organizations` or
   * `consumers`. Default: `'common'`. */
  TENANT: Type.String({ default: 'common' }),
  /** Microsoft user info endpoint. Default: `'https://graph.microsoft.com/v1.0/me'`. */
  USER_INFO_URL: Type.String({
    default: 'https://graph.microsoft.com/v1.0/me'
  }),
  /** Extra query parameters of the Microsoft authorization request, i.e. `{ "prompt": "select_account" }`.
   * Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});

export const oauth2CustomConfig = defineConfig('security.oauth2.custom', {
  /** Enable a custom OpenID Connect provider. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Custom OAuth2 client ID. */
  CLIENT_ID: Type.Optional(Type.String()),
  /** Custom OAuth2 client secret. */
  CLIENT_SECRET: Type.Optional(Type.String()),
  /** OpenID Connect issuer URL (used for discovery). */
  ISSUER: Type.Optional(Type.String()),
  /** Extra query parameters of the custom OpenID Connect authorization request, i.e. `{ "prompt": "login" }`.
   * Default: `{}`. */
  AUTHORIZATION_PARAMS: Type.Record(Type.String(), Type.String(), {
    default: {}
  })
});
