import { TObject, TSchema, Type } from 'typebox';
import {
  AuthType,
  CaptchaConfig,
  ErrorCode,
  RecaptchaConfig,
  RouteSchema,
  StringEnum,
  TurnstileConfig,
  TwoFactorMethodType
} from '@appweaver/common';
import {
  authCookiesConfig,
  basicAuthConfig,
  recaptchaConfig,
  turnstileConfig
} from './security-config';
import { apiKeyConfig } from '@appweaver/data';
import { errorResponses } from '../errors';
import { createSchemaModel } from '@appweaver/core';

export const LoginRequest = Type.Object(
  {
    username: Type.String({ example: 'john.doe@example.com' }),
    password: Type.String({ example: 'yourPassword123!' }),
    deviceToken: Type.Optional(
      Type.String({
        description:
          'The token of a device the user passed 2FA on and asked to trust, skipping 2FA on it (rememberDevice)',
        example: 'q9X2b7Zr0k4M1nS8wT3vY6aC5dE0fG2hJ4kL7mN9pQ1'
      })
    )
  },
  { $id: 'LoginRequest' }
);

export const AuthenticationResponse = Type.Object(
  {
    accessToken: Type.String({
      example: 'eyJhbGciOiJSUzI1NiIsInR5cCIgOiAiSldUIiwia2lkIiA6ICJuYk92'
    }),
    refreshToken: Type.String({
      description:
        'Empty without refresh tokens (security.jwt.refreshEnabled), or when the tokens are answered as cookies',
      example: 'eyJhbGciOiJIUzI1NiIsInR5cCIgOiAiSldUIiwia2lkIiA6ICJkNTBl'
    }),
    expiresIn: Type.Number({ example: 900 }),
    refreshExpiresIn: Type.Number({
      description: '0 without refresh tokens (security.jwt.refreshEnabled)',
      example: 2592000
    }),
    twoFactorMethods: Type.Optional(
      Type.Array(StringEnum(TwoFactorMethodType), {
        description:
          'The 2FA methods of the user, the first being the default, set on the tokens of the twoFactor scope',
        example: ['Totp', 'Email']
      })
    ),
    twoFactorEnroll: Type.Optional(
      Type.Boolean({
        description:
          'Set on the tokens of the enroll scope: 2FA is forced for the user, who must enable a 2FA method first, ' +
          'then sign in again'
      })
    ),
    enrollBy: Type.Optional(
      Type.String({
        format: 'date-time',
        description:
          'The end of the grace period of a user 2FA is forced for, who has no 2FA method yet and signs in fully ' +
          'until then'
      })
    ),
    deviceToken: Type.Optional(
      Type.String({
        description:
          'The token of the trusted device, sent with the next sign-ins to skip 2FA on it, replacing the one sent',
        example: 'q9X2b7Zr0k4M1nS8wT3vY6aC5dE0fG2hJ4kL7mN9pQ1'
      })
    ),
    deviceTokenExpiresIn: Type.Optional(
      Type.Number({
        description: 'The seconds the device token stays valid',
        example: 2592000
      })
    ),
    csrfToken: Type.Optional(
      Type.String({
        description:
          'Set when the tokens are answered as cookies (security.cookies), their accessToken and refreshToken being ' +
          'empty: the token a changing request sends in its x-csrf-token header',
        example: 'p3Xw9c1Zk7Qe5Tn2Rb8Yd0Lm'
      })
    )
  },
  { $id: 'AuthenticationResponse' }
);

export const ChangePasswordRequest = Type.Object(
  {
    currentPassword: Type.String({ example: 'oldPassword123!' }),
    newPassword: Type.String({ example: 'newPassword321!' })
  },
  { $id: 'ChangePasswordRequest' }
);

export const LogoutResponse = Type.Object(
  {
    success: Type.Boolean({ example: true })
  },
  { $id: 'LogoutResponse' }
);

export const ExchangeTokenRequest = Type.Object(
  {
    token: Type.String({ example: 'aBcDeFgHijkLMnO123456789' }),
    password: Type.Optional(
      Type.String({
        description:
          'Account password, required when the OAuth2 redirect returned `passwordRequired=true`',
        example: 'yourPassword123!'
      })
    ),
    deviceToken: Type.Optional(
      Type.String({
        description:
          'The token of a device the user passed 2FA on and asked to trust, skipping 2FA on it (rememberDevice)',
        example: 'q9X2b7Zr0k4M1nS8wT3vY6aC5dE0fG2hJ4kL7mN9pQ1'
      })
    ),
    codeVerifier: Type.Optional(
      Type.String({
        description:
          'The PKCE code verifier, required when the sign-in page was opened with its `codeChallenge`',
        example: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
      })
    )
  },
  { $id: 'ExchangeTokenRequest' }
);

export const loginSchema = {
  tags: ['Authentication'],
  summary: 'Login identity',
  description: 'Login identity',
  response: {
    200: createSchemaModel(AuthenticationResponse),
    ...errorResponses(
      ErrorCode.AuthInvalidCredentials,
      ErrorCode.AuthPasswordDisabled,
      ErrorCode.MemoryUnavailable
    )
  },
  body: createSchemaModel(LoginRequest)
};

export const refreshSchema = {
  tags: ['Authentication'],
  security: [{ bearer: [] }],
  summary: 'Refresh identity token',
  description:
    'Refresh identity token. A refresh token is used once: using it again, besides a concurrent refresh within 15 ' +
    'seconds, signs the user out of every session. The tokens have the scope a sign-in would have: a user who has ' +
    'to pass 2FA or to enrol a method gets the tokens of that scope',
  response: {
    200: createSchemaModel(AuthenticationResponse),
    ...errorResponses(
      ...authErrorCodes([AuthType.Jwt]),
      ErrorCode.AuthRefreshTokenReused,
      ErrorCode.LockNotAcquired,
      ErrorCode.MemoryUnavailable
    )
  }
};

export const logoutSchema = {
  tags: ['Authentication'],
  security: [{ bearer: [] }],
  summary: 'Logout identity',
  description: 'Logout identity',
  response: {
    200: createSchemaModel(LogoutResponse),
    ...errorResponses(...authErrorCodes([AuthType.Jwt]))
  }
};

export const changePasswordSchema = {
  tags: ['Authentication'],
  security: authSchema(),
  summary: 'Change identity password',
  description: 'Change identity password',
  response: {
    200: createSchemaModel(AuthenticationResponse),
    ...errorResponses(
      ...authErrorCodes(),
      ErrorCode.AuthPasswordDisabled,
      ErrorCode.AuthPasswordInvalid,
      ErrorCode.AuthPasswordWeak,
      ErrorCode.MemoryUnavailable
    )
  },
  body: createSchemaModel(ChangePasswordRequest)
};

export const exchangeTokenSchema = {
  tags: ['Authentication'],
  summary: 'Exchange one time token for access token',
  description: 'Exchange one time token for access token',
  response: {
    200: createSchemaModel(AuthenticationResponse),
    ...errorResponses(
      ErrorCode.AuthInvalidToken,
      ErrorCode.AuthUserNotFound,
      ErrorCode.AuthPasswordRequired,
      ErrorCode.AuthInvalidCredentials,
      ErrorCode.OAuth2AccountConflict,
      // The session of the tokens is kept in the Memory, which the rate limit uses too
      ErrorCode.MemoryUnavailable
    )
  },
  body: createSchemaModel(ExchangeTokenRequest)
};

/**
 * Returns the OpenAPI security requirements of a route authenticated with the given types, skipping the disabled ones.
 *
 * @param {AuthType[]} [authTypes] - The accepted authentication types, all of them by default.
 * @return {Object[]} The security requirements of the route.
 */
export function authSchema(authTypes?: AuthType[]): any[] {
  const authSchemas: any[] = [];

  for (const authType of authTypes ?? Object.values(AuthType)) {
    switch (authType) {
      case AuthType.Basic:
        if (basicAuthConfig.ENABLED) {
          authSchemas.push({ basicAuth: [] });
        }
        break;
      case AuthType.ApiKey:
        if (apiKeyConfig.ENABLED) {
          authSchemas.push({ apiKeyAuth: [] });
        }
        break;
      case AuthType.Jwt:
        authSchemas.push({ bearer: [] });
        break;
    }
  }

  return authSchemas;
}

/**
 * Returns the error codes a route authenticated with the given types can
 * respond with, none for a public route.
 *
 * @param {AuthType[]} [authTypes] The accepted authentication types, all of the
 * enabled ones by default.
 */
export function authErrorCodes(authTypes?: AuthType[]): ErrorCode[] {
  const types = (authTypes ?? Object.values(AuthType)).filter(
    (type) =>
      type === AuthType.Jwt ||
      (type === AuthType.ApiKey && apiKeyConfig.ENABLED) ||
      (type === AuthType.Basic && basicAuthConfig.ENABLED)
  );
  if (types.length === 0) {
    return [];
  }

  const codes = [
    ErrorCode.AuthUnauthorized,
    ErrorCode.AuthInvalidHeader,
    ErrorCode.AuthForbidden
  ];
  if (types.includes(AuthType.Jwt)) {
    codes.push(
      ErrorCode.AuthInvalidToken,
      ErrorCode.AuthTokenExpired,
      ErrorCode.AuthScopeForbidden
    );
    if (authCookiesConfig.ENABLED) {
      codes.push(ErrorCode.AuthCsrfInvalid);
    }
  }
  if (types.includes(AuthType.ApiKey)) {
    codes.push(
      ErrorCode.AuthApiKeyMissing,
      ErrorCode.AuthApiKeyInvalid,
      ErrorCode.AuthApiKeyExpired
    );
  }
  if (types.includes(AuthType.Basic)) {
    codes.push(
      basicAuthConfig.PROXY_MODE
        ? ErrorCode.AuthProxyAuthenticationRequired
        : ErrorCode.AuthInvalidCredentials
    );
  }
  return codes;
}

/**
 * Returns the error codes a route verifying a reCAPTCHA token can respond
 * with, none when the route verifies none.
 */
export function recaptchaErrorCodes(config: RecaptchaConfig): ErrorCode[] {
  return recaptchaConfig.ENABLED && (config.recaptcha || config.recaptchaAction)
    ? [
        ErrorCode.RecaptchaMissing,
        ErrorCode.RecaptchaInvalid,
        ErrorCode.RecaptchaActionMismatch,
        ErrorCode.RecaptchaLowScore,
        ErrorCode.RecaptchaUnavailable
      ]
    : [];
}

/**
 * Returns the header schema of the reCAPTCHA token a route verifies, empty when the route verifies none.
 *
 * @param {RecaptchaConfig} config - The reCAPTCHA config of the route.
 * @return {TObject} The header schema.
 */
export function recaptchaHeaderSchema(config: RecaptchaConfig): TObject {
  return Type.Object(
    recaptchaConfig.ENABLED && (config.recaptcha || config.recaptchaAction)
      ? {
          [recaptchaConfig.HEADER_NAME.toLowerCase()]: Type.String({
            minLength: 1,
            description: `reCAPTCHA token for ${config.recaptchaAction ?? 'any'} action`
          })
        }
      : {},
    { additionalProperties: true }
  );
}

/**
 * Returns the error codes a route verifying a Cloudflare Turnstile token can
 * respond with, none when the route verifies none.
 */
export function turnstileErrorCodes(config: TurnstileConfig): ErrorCode[] {
  return turnstileConfig.ENABLED && (config.turnstile || config.turnstileAction)
    ? [
        ErrorCode.TurnstileMissing,
        ErrorCode.TurnstileInvalid,
        ErrorCode.TurnstileActionMismatch,
        ErrorCode.TurnstileUnavailable
      ]
    : [];
}

/**
 * Returns the header schema of the Cloudflare Turnstile token a route verifies, empty when the route verifies none.
 *
 * @param {TurnstileConfig} config - The Turnstile config of the route.
 * @return {TObject} The header schema.
 */
export function turnstileHeaderSchema(config: TurnstileConfig): TObject {
  return Type.Object(
    turnstileConfig.ENABLED && (config.turnstile || config.turnstileAction)
      ? {
          [turnstileConfig.HEADER_NAME.toLowerCase()]: Type.String({
            minLength: 1,
            maxLength: 2048,
            description: `Turnstile token for ${config.turnstileAction ?? 'any'} action`
          })
        }
      : {},
    { additionalProperties: true }
  );
}

/**
 * Returns the error codes of all the bot checks (reCAPTCHA and Turnstile) a
 * route verifies.
 */
export function captchaErrorCodes(captchaConfig: CaptchaConfig): ErrorCode[] {
  return [
    ...recaptchaErrorCodes(captchaConfig),
    ...turnstileErrorCodes(captchaConfig)
  ];
}

/** Returns the headers of all the bot checks (reCAPTCHA and Turnstile) a route verifies. */
export function captchaHeaderSchema(captchaConfig: CaptchaConfig): TObject {
  return Type.Object(
    {
      ...recaptchaHeaderSchema(captchaConfig).properties,
      ...turnstileHeaderSchema(captchaConfig).properties
    },
    { additionalProperties: true }
  );
}

/**
 * Builds the route schema responding with the currently authenticated identity.
 *
 * @param {TSchema} modelSchema - The response schema of the auth model.
 * @return {RouteSchema} The route schema.
 */
export function createCurrentAuthUserSchema(modelSchema: TSchema): RouteSchema {
  return {
    tags: ['Authentication'],
    security: authSchema(),
    summary: 'Return currently authenticated identity',
    description: 'Return currently authenticated identity',
    response: {
      200: modelSchema,
      ...errorResponses(...authErrorCodes())
    }
  };
}
