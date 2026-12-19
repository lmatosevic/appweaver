import type { Translations } from './locale-service';

/** The English translations of the framework's own templates, used when no translation file of the application
 * defines a key. */
export const defaultTranslations: Translations = {
  emails: {
    greeting: 'Hello,',
    linkHint:
      'If the button does not work, copy and paste the following link into your browser:',
    footer: 'This email was sent by {appName}.',
    verifyEmail: {
      subject: 'Verify your email address',
      message: 'Please verify your email address by following the link below.',
      action: 'Verify email address'
    },
    passwordReset: {
      subject: 'Password reset request',
      message:
        'We received a request to reset the password of your account. Follow the link below to choose a new one.',
      action: 'Reset password',
      ignore:
        'If you did not request a password reset, you can safely ignore this email.'
    },
    twoFactorCode: {
      subject: 'Your verification code',
      message: 'Please enter the following code to continue:',
      expires:
        'The code expires in {count, plural, one {# minute} other {# minutes}}.'
    },
    recoveryCodeUsed: {
      subject: 'A recovery code was used',
      message:
        'A recovery code was just used to sign in to your account, and cannot be used again.',
      advice:
        'If it was not you, change your password and generate new recovery codes.'
    }
  },
  auth: {
    signIn: {
      title: 'Sign in',
      continue: 'Continue with {provider}',
      or: 'or',
      username: 'Email',
      password: 'Password',
      submit: 'Sign in',
      forgotPassword: 'Forgot your password?',
      invalid: 'The email or the password is not valid.',
      failed: 'The sign-in failed. Try again.',
      rateLimited: 'Too many sign-in attempts. Try again in a minute.',
      unavailable: 'The sign-in is unavailable at the moment. Try again later.',
      providers: {
        apple: 'Apple',
        custom: 'single sign-on',
        facebook: 'Facebook',
        github: 'GitHub',
        gitlab: 'GitLab',
        google: 'Google',
        linkedin: 'LinkedIn',
        microsoft: 'Microsoft',
        x: 'X'
      }
    },
    password: {
      title: 'Confirm your password',
      message:
        'An account with your email address already exists. Enter its password to link this sign-in to it.',
      label: 'Password',
      submit: 'Continue'
    },
    twoFactor: {
      title: 'Two-factor authentication',
      sent: 'Enter the code we sent to {destination}.',
      app: 'Enter the code of your authenticator app.',
      recovery: 'Enter one of your recovery codes.',
      label: 'Code',
      submit: 'Verify',
      method: 'Verify with',
      resend: 'Send a new code',
      invalid: 'The code is not valid, try again.',
      unavailable: 'This method is not available to you, choose another one.',
      methods: {
        Email: 'Email',
        Sms: 'Text message',
        Totp: 'Authenticator app',
        Recovery: 'Recovery code'
      }
    },
    forgotPassword: {
      title: 'Reset your password',
      message:
        'Enter your email address and we will send you a link to choose a new password.',
      label: 'Email',
      submit: 'Send the link',
      sent: 'If an account with this email address exists, we sent it a link to choose a new password.'
    },
    resetPassword: {
      title: 'Choose a new password',
      label: 'New password',
      confirm: 'Repeat the new password',
      submit: 'Change the password',
      mismatch: 'The passwords do not match.',
      weak: 'The password is not strong enough: {reason}',
      expired: 'The link expired or was already used. Ask for a new one.',
      done: 'Your password was changed. You can sign in with it now.'
    },
    verifyEmail: {
      title: 'Email verification',
      verified: 'Your email address is verified.',
      failed:
        'The link expired, was already used, or the address is already verified.'
    },
    captcha: {
      failed: 'We could not verify that you are not a robot. Try again.'
    },
    error: {
      title: 'Something went wrong',
      invalid: 'The link of the sign-in is not valid.',
      expired: 'The page expired or was already used. Start again.',
      unavailable: 'This is unavailable at the moment. Try again later.'
    }
  },
  mcp: {
    signIn: {
      client: 'An MCP client',
      message: '{client} of {host} asks to act as you.'
    },
    error: {
      invalid: 'The client is unknown, or its redirect URI is not registered.'
    }
  },
  sms: {
    twoFactorCode:
      '{code} is your {appName} verification code. It expires in {count, plural, one {# minute} other {# minutes}}.',
    verifyPhone:
      '{code} is your {appName} phone verification code. It expires in {count, plural, one {# minute} other {# minutes}}.'
  }
};
