// Calls the stateless Hono API with the signed-in user's token.
import type { User } from "./auth";

export async function computeApiRaw(user: User, path: string, init: RequestInit = {}) {
  return fetch(`${useRuntimeConfig().apiBase}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${user.token}`, ...(init.headers as Record<string, string>) },
  });
}

/** JSON call; API errors are passed through with their status and body (error, detail). */
export async function computeApi<T>(user: User, path: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const res = await computeApiRaw(user, path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) {
    throw createError({ statusCode: res.status, statusMessage: data.error ?? `API returned ${res.status}`, data });
  }
  return { status: res.status, data: data as T };
}
