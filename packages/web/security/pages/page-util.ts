import { appConfig } from '@appweaver/common';
import { securityConfig } from '../security-config';

/** Joins the path of a config to the root, i.e. `/auth` of `security.routePrefix`. */
export function routePath(prefix: string): string {
  return `/${prefix.replace(/^\/+|\/+$/g, '')}`;
}

/** The path of a page, under `security.routePrefix`. */
export function authPagePath(page: string): string {
  return `${routePath(securityConfig.ROUTE_PREFIX).replace(/\/$/, '')}/${page}`;
}

/** The origin of the application, the one its own links lead to. */
export function appOrigin(): string {
  return appConfig.HOSTNAME.replace(/\/+$/, '');
}
