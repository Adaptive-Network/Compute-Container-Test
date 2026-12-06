// Verifies the browser's Keycloak token (same issuer/audience the API checks) so rows can be owned by `sub`.
// The token is then forwarded to the API, which verifies it again and runs the provider access checks.
import type { H3Event } from "h3";
import { createRemoteJWKSet, jwtVerify } from "jose";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

export async function requireUser(event: H3Event) {
  const { jwtJwksUrl, jwtIssuer, jwtAudience } = useRuntimeConfig();
  const token = getHeader(event, "authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw createError({ statusCode: 401, statusMessage: "Sign in first" });
  jwks ??= createRemoteJWKSet(new URL(jwtJwksUrl));
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer: jwtIssuer || undefined, audience: jwtAudience || undefined });
    if (!payload.sub) throw new Error("token has no sub");
    return { sub: payload.sub, token };
  } catch (e) {
    throw createError({ statusCode: 401, statusMessage: `Invalid token: ${(e as Error).message}` });
  }
}

export type User = Awaited<ReturnType<typeof requireUser>>;
