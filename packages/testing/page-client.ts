/** A response of a page, i.e. of `app.server.inject` of Fastify. */
export type PageResponse = {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
};

/** Injects an HTTP request of a browser into a server, i.e. `app.server.inject` of Fastify. */
export type InjectPageRequest = (request: {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  payload?: string;
}) => Promise<PageResponse>;

/** A test client of the authentication pages of `@appweaver/web`, keeping the cookies like a browser. */
export type PageTestClient = {
  /** Opens a page. */
  get(url: string, headers?: Record<string, string>): Promise<PageResponse>;
  /** Posts the fields of a form to a URL. */
  post(
    url: string,
    fields: Record<string, string>,
    headers?: Record<string, string>
  ): Promise<PageResponse>;
  /** Sends the form of a page: its `state` and the given fields, to its `action`. */
  submit(
    page: PageResponse,
    fields?: Record<string, string>,
    headers?: Record<string, string>
  ): Promise<PageResponse>;
  /** The single-use state of the form of a page, undefined for a page without a form. */
  stateOf(page: PageResponse): string | undefined;
};

/**
 * Creates a client of the authentication pages of an application (`security.pages`, the sign-in of the MCP clients),
 * sending the requests through `inject` of its server and keeping the cookies the pages set, which their forms are
 * bound to.
 *
 * @example
 * const browser = createPageClient((request) => app.server.inject(request));
 * const page = await browser.get('/auth/sign-in?redirectToUrl=http://localhost:3000/done');
 * const back = await browser.submit(page, { username: 'user@test.com', password: 'secret' });
 * const token = new URL(back.headers.location as string).searchParams.get('token');
 *
 * @param {InjectPageRequest} inject - Injects a request into the server.
 * @return {PageTestClient} The client.
 */
export function createPageClient(inject: InjectPageRequest): PageTestClient {
  const cookies = new Map<string, string>();
  const send = async (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string> = {},
    payload?: string
  ): Promise<PageResponse> => {
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`);
    const response = await inject({
      method,
      url,
      headers: {
        ...(cookie.length ? { cookie: cookie.join('; ') } : {}),
        ...headers
      },
      ...(payload === undefined ? {} : { payload })
    });
    const setCookie = response.headers['set-cookie'] as
      | string
      | string[]
      | undefined;
    for (const header of [setCookie ?? []].flat()) {
      const [pair] = header.split(';');
      const index = pair.indexOf('=');
      cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
    return response;
  };
  // The characters a template engine escapes in a URL
  const attribute = (page: PageResponse, pattern: RegExp) =>
    pattern
      .exec(page.body)?.[1]
      .replaceAll('&#x3D;', '=')
      .replaceAll('&amp;', '&');
  const stateOf = (page: PageResponse) =>
    attribute(page, /name="state" value="([^"]*)"/);
  const post: PageTestClient['post'] = (url, fields, headers) =>
    send(
      'POST',
      url,
      { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      new URLSearchParams(fields).toString()
    );

  return {
    get: (url, headers) => send('GET', url, headers),
    post,
    stateOf,
    submit: (page, fields = {}, headers) => {
      const action = attribute(page, /<form[^>]* action="([^"]*)"/);
      if (!action) {
        throw new Error('The page has no form to submit');
      }
      return post(action, { state: stateOf(page) ?? '', ...fields }, headers);
    }
  };
}
