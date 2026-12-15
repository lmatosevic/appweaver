import { FastifyRequest } from 'fastify';
import { appConfig, isLocaleTag } from '@appweaver/common';
import { securityConfig } from '../security-config';

/** Joins the path of a config to the root, i.e. `/auth` of `security.routePrefix`. */
export function routePath(prefix: string): string {
  return `/${prefix.replace(/^\/+|\/+$/g, '')}`;
}

/** The path of a page, under `security.routePrefix`. */
export function authPagePath(page: string): string {
  return `${routePath(securityConfig.ROUTE_PREFIX).replace(/\/$/, '')}/${page}`;
}

/**
 * The locale a page is asked in by its `locale` query, i.e. `?locale=de`, which wins over the language of the
 * browser. A value that is no locale tag is ignored.
 *
 * @param {FastifyRequest} request - The request of the page.
 * @return {string | undefined} The locale, undefined without a valid one.
 */
export function queryLocale(request: FastifyRequest): string | undefined {
  const { locale } = (request.query ?? {}) as { locale?: unknown };
  return typeof locale === 'string' && isLocaleTag(locale.replace(/_/g, '-'))
    ? locale
    : undefined;
}

/**
 * The URL of a page for its links and the forms posting to it, keeping the locale the current page was asked in, so
 * every step of a sign-in stays in it.
 *
 * @param {string} page - The page, i.e. `sign-in`.
 * @param {FastifyRequest} request - The request of the current page.
 * @return {string} The path of the page, with the `locale` query of the request.
 */
export function authPageUrl(page: string, request: FastifyRequest): string {
  const locale = queryLocale(request);
  return `${authPagePath(page)}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`;
}

/** The origin of the application, the one its own links lead to. */
export function appOrigin(): string {
  return appConfig.HOSTNAME.replace(/\/+$/, '');
}
