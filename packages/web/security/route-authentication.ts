import { AuthType, RouteConfig } from '@appweaver/common';
import { Server } from '../types/server';

/**
 * The hook authenticating the requests of a route. A public route serves anyone, and still knows the user of a request
 * sending valid credentials, so its policies tell that user from an anonymous one. A public route taking no
 * authentication type at all (`auth: []`) reads no credentials, i.e. one reading the `Authorization` header itself.
 *
 * @param {Server} server - The server the route is registered on.
 * @param {RouteConfig} [config] - The config of the route.
 * @return {Function | undefined} The `onRequest` hook, or undefined for a route reading no credentials.
 */
export function routeAuthentication(server: Server, config?: RouteConfig) {
  const authTypes = config?.auth as AuthType[] | undefined;
  if (!config?.public) {
    return server.authenticate(authTypes);
  }
  // Without a database there are no users to know, nor the plugin authenticating them
  return authTypes?.length === 0 || !server.hasDecorator('authenticateOptional')
    ? undefined
    : server.authenticateOptional(authTypes);
}
