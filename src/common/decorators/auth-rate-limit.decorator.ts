import { ExecutionContext, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

const AUTH_RATE_LIMITED = 'authRateLimited';
const reflector = new Reflector();

/**
 * Puts a route under the strict `auth` throttler (THROTTLE_AUTH_LIMIT per minute
 * per IP), meant for endpoints that check a password. Every other route only
 * has the `default` throttler.
 */
export const AuthRateLimit = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTH_RATE_LIMITED, true);

export function isAuthRateLimited(context: ExecutionContext): boolean {
  return (
    reflector.getAllAndOverride<boolean>(AUTH_RATE_LIMITED, [
      context.getHandler(),
      context.getClass(),
    ]) === true
  );
}
