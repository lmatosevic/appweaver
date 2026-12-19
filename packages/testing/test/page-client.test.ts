import { createPageClient, PageResponse } from '../page-client';

describe('page-client', () => {
  describe('createPageClient', () => {
    const page = (body: string, cookie?: string | string[]): PageResponse => ({
      statusCode: 200,
      headers: cookie ? { 'set-cookie': cookie } : {},
      body
    });

    test('keeps the cookies the pages set, like a browser', async () => {
      const inject = jest
        .fn()
        .mockResolvedValueOnce(page('', 'auth-page=abc; Path=/; HttpOnly'))
        .mockResolvedValueOnce(page('', ['other=1; Path=/', 'auth-page=def']))
        .mockResolvedValue(page(''));
      const browser = createPageClient(inject);

      await browser.get('/auth/sign-in');
      await browser.get('/auth/sign-in', { 'accept-language': 'de' });
      await browser.get('/auth/sign-in');

      expect(inject.mock.calls[0][0].headers).toEqual({});
      expect(inject.mock.calls[1][0].headers).toEqual({
        cookie: 'auth-page=abc',
        'accept-language': 'de'
      });
      expect(inject.mock.calls[2][0].headers).toEqual({
        cookie: 'auth-page=def; other=1'
      });
    });

    test('submits the form of a page with its state', async () => {
      const inject = jest.fn().mockResolvedValue(page('done'));
      const browser = createPageClient(inject);
      const form = page(
        '<form method="post" action="/auth/sign-in?a&#x3D;1&amp;b=2"><input type="hidden" name="state" value="s1"></form>'
      );

      expect(browser.stateOf(form)).toBe('s1');
      await browser.submit(form, { code: '123456' }, { 'x-test': '1' });
      await browser.submit(form);

      expect(inject).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        url: '/auth/sign-in?a=1&b=2',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-test': '1'
        },
        payload: 'state=s1&code=123456'
      });
      expect(inject.mock.calls[1][0].payload).toBe('state=s1');
    });

    test('fails to submit a page without a form, and posts without a state', async () => {
      const inject = jest.fn().mockResolvedValue(page('done'));
      const browser = createPageClient(inject);

      expect(browser.stateOf(page('<p>Done</p>'))).toBeUndefined();
      expect(() => browser.submit(page('<p>Done</p>'))).toThrow(
        'The page has no form to submit'
      );
      const stateless = page('<form method="post" action="/x"></form>');
      await browser.submit(stateless);
      expect(inject.mock.calls[0][0].payload).toBe('state=');
    });
  });
});
