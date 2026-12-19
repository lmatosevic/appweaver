export enum AuthType {
  Jwt = 'jwt',
  ApiKey = 'apiKey',
  Basic = 'basic'
}

export enum AuthSource {
  Password = 'password',
  ApiKey = 'apiKey',
  OAuth2Custom = 'oauth2Custom',
  OAuth2Google = 'oauth2Google',
  OAuth2Facebook = 'oauth2Facebook',
  OAuth2X = 'oauth2X',
  OAuth2Github = 'oauth2Github',
  OAuth2Gitlab = 'oauth2Gitlab',
  OAuth2Linkedin = 'oauth2Linkedin',
  OAuth2Apple = 'oauth2Apple',
  OAuth2Microsoft = 'oauth2Microsoft',
  /** A sign-in with the signature of a blockchain wallet (`@appweaver/blockchain`) */
  Wallet = 'wallet'
}

export enum OneTimeTokenPurpose {
  Authentication = 'authentication',
  OAuth2State = 'oauth2state',
  TwoFactorVerification = 'twoFactorVerification',
  PhoneVerification = 'phoneVerification',
  EmailVerification = 'emailVerification',
  PasswordReset = 'passwordReset',
  WalletSignIn = 'walletSignIn',
  /** A sign-in of the pages waiting for its user to come back from an OAuth2 provider */
  SignInRequest = 'signInRequest',
  /** The single-use state of a form of the authentication pages */
  AuthPageForm = 'authPageForm'
}

export enum TwoFactorMethodType {
  Email = 'Email',
  Sms = 'Sms',
  Totp = 'Totp' // RFC 6238
}

export enum AuthScope {
  Auth = 'auth',
  TwoFactor = 'twoFactor',
  /** A user who must enrol a 2FA method before anything else, allowed only on the 2FA setup routes */
  Enroll = 'enroll',
  Refresh = 'refresh'
}
