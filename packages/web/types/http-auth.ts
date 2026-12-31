import { FastifyRequest } from 'fastify';
import {
  AuthScope,
  AuthSource,
  ResourceId,
  TwoFactorChallengeMethod,
  TwoFactorMethodType
} from '@appweaver/common';

export type JwtPayload = {
  scope: AuthScope;
  source: AuthSource;
  username: string;
  sub: ResourceId;
  iat: number;
  /** The expiration, in seconds */
  exp?: number;
  /** The ID of a refresh token, used once */
  jti?: string;
  /** The session of the tokens of the `auth` scope, whose current refresh token ID the `SessionStore` keeps */
  sid?: string;
  /** Set on a refresh token issued while the user had to pass 2FA, so a refresh keeps the session out of a challenge */
  tfa?: boolean;
  /** The URL of the only route the token is for, i.e. the MCP endpoint, any route without one */
  aud?: string;
  /** The time the token was issued, in milliseconds, compared with the last logout of the user */
  iatMs?: number;
  /** The CSRF token of the tokens, with `security.cookies`: a changing request authenticated by a cookie sends it */
  csrf?: string;
};

export type AuthTokens = {
  accessToken: string;
  /** Empty without refresh tokens (`security.jwt.refreshEnabled`) */
  refreshToken: string;
  expiresIn: number;
  /** `0` without refresh tokens */
  refreshExpiresIn: number;
  /** The 2FA methods the user verifies with, the first being the default, set on the tokens of the `twoFactor` scope. */
  twoFactorMethods?: `${TwoFactorMethodType}`[];
  /** Set on the tokens of the `enroll` scope: 2FA is forced for the user, who must enrol a method first. */
  twoFactorEnroll?: boolean;
  /** The end of the grace period of a user 2FA is forced for, who has no method yet. */
  enrollBy?: string;
  /** The token of a trusted device, sent with the next sign-ins to skip 2FA on it (`rememberDevice`). */
  deviceToken?: string;
  /** The time the device token stays valid, in seconds. */
  deviceTokenExpiresIn?: number;
  /** The CSRF token of the tokens set as cookies (`security.cookies`), which then come as empty strings. */
  csrfToken?: string;
};

export type OneTimeTokenData = {
  authUserId: ResourceId;
  authSource: AuthSource;
  providerAccountId?: string;
  scope?: string;
  passwordRequired?: boolean;
  /** Whether the OAuth2 provider verified the email address, which its exchange then marks as verified. */
  emailVerified?: boolean;
  /** Set on the token issued by a passed 2FA challenge, so its exchange is not challenged again. */
  twoFactorVerified?: boolean;
  /** Set by a passed 2FA challenge asking to trust the device, so its exchange issues a device token. */
  rememberDevice?: boolean;
  /** The email address of the user the token was issued for, which a change of spends the token. */
  email?: string;
  /** The PKCE challenge of a sign-in of the pages, whose exchange must come with its code verifier. */
  codeChallenge?: string;
};

/** The data of a one-time token challenging a user for a code, counting the wrong ones. */
export type CodeChallengeData = {
  authUserId: ResourceId;
  /** The hash of the code sent by email or SMS, missing for a code of an authenticator app or a recovery code. */
  codeHash?: string;
  /** The wrong codes entered so far. */
  attempts?: number;
};

export type TwoFactorChallengeData = CodeChallengeData & {
  method: TwoFactorChallengeMethod;
  /** The purpose of the one-time token issued when the challenge is passed. */
  purpose: string;
  /** The source the user signed in with, kept by the tokens exchanged after the challenge. */
  authSource: AuthSource;
  /** The email address or the phone number the code was sent to, which a change of spends the challenge. */
  destination?: string;
};

export type PhoneVerificationData = CodeChallengeData & {
  phone: string;
  /** The phone number of the user when the code was sent, which a change of spends the challenge. */
  currentPhone?: string | null;
};

export type OAuth2StateData = {
  redirectToUrl: string;
};

export type OAuth2TokenSet = {
  access_token: string;
  token_type?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  [key: string]: unknown;
};

export type OAuth2UserInfoContext = {
  token: OAuth2TokenSet;
  request: FastifyRequest;
};
