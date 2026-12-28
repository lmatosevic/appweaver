import { createHash } from 'node:crypto';
import { AuthScope, configOverrides } from '@appweaver/common';
import {
  checkAudience,
  checkScopeAccess,
  validateRedirectUrl,
  verifyCodeChallenge
} from '../../security/access-util';

describe('access-util', () => {
  describe('validateRedirectUrl', () => {
    test('accepts the host of the application by default', () => {
      configOverrides.APP_HOSTNAME = 'https://app.example.com';
      try {
        expect(
          validateRedirectUrl('https://app.example.com/callback').valid
        ).toBe(true);
        expect(validateRedirectUrl('https://example.com/callback')).toEqual({
          valid: false,
          message: "The URL hostname 'example.com' is not allowed"
        });
        configOverrides.APP_HOSTNAME = 'not a url';
        expect(validateRedirectUrl('https://example.com/callback').valid).toBe(
          false
        );
      } finally {
        delete configOverrides.APP_HOSTNAME;
      }
    });

    test('rejects a malformed URL', () => {
      const result = validateRedirectUrl('not-a-url');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('Invalid URL format');
    });

    test('rejects an empty URL', () => {
      expect(validateRedirectUrl('').valid).toBe(false);
    });

    test('rejects the schemes running a script or holding a document, whatever their host', () => {
      configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS = ['*'];
      try {
        for (const url of [
          'javascript://localhost/%0aalert(1)',
          'JavaScript://localhost/%0aalert(1)',
          'vbscript://localhost/x',
          'data://localhost/text/html,x',
          'blob:http://localhost/1',
          'file://localhost/etc/passwd'
        ]) {
          expect(validateRedirectUrl(url)).toEqual({
            valid: false,
            message: expect.stringContaining('scheme')
          });
        }
        // The custom scheme of a mobile app is allowed by its host
        expect(validateRedirectUrl('myapp://callback').valid).toBe(true);
      } finally {
        delete configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS;
      }
    });
  });

  describe('checkAudience', () => {
    afterEach(() => {
      delete configOverrides.APP_HOSTNAME;
    });

    test('allows a token for one route on that route only', () => {
      configOverrides.APP_HOSTNAME = 'https://app.example.com/base/';
      const audience = 'https://app.example.com/base/mcp';

      expect(checkAudience('/api/posts')).toBe(true);
      expect(checkAudience('/MCP/', audience)).toBe(true);
      for (const [url, aud] of [
        ['/api/posts', audience],
        ['/auth/refresh', audience],
        ['/mcp', 'https://other.example.com/base/mcp'],
        ['/mcp', ['https://app.example.com/base/mcp'] as never]
      ]) {
        expect(checkAudience(url, aud)).toBe(false);
      }
    });
  });

  describe('checkScopeAccess', () => {
    test('allows a regular route for the auth scope', () => {
      expect(checkScopeAccess('/api/posts', AuthScope.Auth)).toBe(true);
    });

    test('blocks the refresh route for the auth scope', () => {
      expect(checkScopeAccess('/auth/refresh', AuthScope.Auth)).toBe(false);
    });

    test('compares the paths without their query string, case and extra slashes', () => {
      for (const url of [
        '/auth/refresh?x=1',
        '/AUTH/Refresh',
        '/auth//refresh',
        '/auth/refresh/',
        '/auth/account/two-factor/VERIFY?code=1'
      ]) {
        expect(checkScopeAccess(url, AuthScope.Auth)).toBe(false);
      }
      expect(checkScopeAccess('/AUTH/refresh?x=1', AuthScope.Refresh)).toBe(
        true
      );
      expect(checkScopeAccess('/', AuthScope.Auth)).toBe(true);
    });

    test('allows only the refresh route for the refresh scope', () => {
      expect(checkScopeAccess('/auth/refresh', AuthScope.Refresh)).toBe(true);
      expect(checkScopeAccess('/api/posts', AuthScope.Refresh)).toBe(false);
      expect(checkScopeAccess('/auth/me', AuthScope.Refresh)).toBe(false);
    });

    test('allows only the 2FA setup and the verification routes for the enroll scope', () => {
      for (const url of [
        '/auth/account/two-factor/methods',
        '/auth/account/two-factor/totp/setup',
        '/auth/account/two-factor/totp/confirm',
        '/auth/account/verify-email',
        '/auth/account/send-verify-phone',
        '/auth/logout',
        '/auth/me'
      ]) {
        expect(checkScopeAccess(url, AuthScope.Enroll)).toBe(true);
      }
      for (const url of [
        '/api/posts',
        '/auth/account/two-factor/verify',
        '/auth/refresh',
        '/auth/change-password'
      ]) {
        expect(checkScopeAccess(url, AuthScope.Enroll)).toBe(false);
      }
    });

    test('allows the 2FA verification route only for the 2FA scope', () => {
      expect(
        checkScopeAccess('/auth/account/two-factor/verify', AuthScope.TwoFactor)
      ).toBe(true);
      expect(
        checkScopeAccess('/auth/account/two-factor/verify', AuthScope.Auth)
      ).toBe(false);
      expect(checkScopeAccess('/api/posts', AuthScope.TwoFactor)).toBe(false);
    });

    test('allows the 2FA challenge route only for the 2FA scope', () => {
      expect(
        checkScopeAccess(
          '/auth/account/two-factor/challenge',
          AuthScope.TwoFactor
        )
      ).toBe(true);
      expect(
        checkScopeAccess('/auth/account/two-factor/challenge', AuthScope.Auth)
      ).toBe(false);
      expect(
        checkScopeAccess(
          '/auth/account/two-factor/challenge',
          AuthScope.Refresh
        )
      ).toBe(false);
    });

    test('allows the 2FA method routes only for the auth scope', () => {
      expect(
        checkScopeAccess('/auth/account/two-factor/methods', AuthScope.Auth)
      ).toBe(true);
      expect(
        checkScopeAccess(
          '/auth/account/two-factor/methods',
          AuthScope.TwoFactor
        )
      ).toBe(false);
    });

    test('denies access for an unknown scope', () => {
      expect(checkScopeAccess('/api/posts', 'unknown' as AuthScope)).toBe(
        false
      );
    });
  });

  describe('verifyCodeChallenge', () => {
    test('checks the S256 challenge of a verifier', () => {
      const verifier = 'a'.repeat(43);
      const challenge = createHash('sha256')
        .update(verifier)
        .digest('base64url');

      expect(verifyCodeChallenge(verifier, challenge)).toBe(true);
      expect(verifyCodeChallenge('b'.repeat(43), challenge)).toBe(false);
      expect(verifyCodeChallenge('short', challenge)).toBe(false);
      expect(verifyCodeChallenge(undefined, challenge)).toBe(false);
      expect(verifyCodeChallenge(verifier, 'x')).toBe(false);
    });
  });
});
