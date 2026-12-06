import { and, eq } from "drizzle-orm";
import { batches } from "../db/schema";

// The only payload check left: it must be a JSON object. The definition's inputs are no longer known up front
// (no /io), so Compute itself reports bad inputs when the solve runs.
export const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;

export function payloadOf(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw createError({ statusCode: 400, statusMessage: "payload must be a JSON object, e.g. { \"values\": [...] }" });
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_PAYLOAD_BYTES) throw createError({ statusCode: 413, statusMessage: "payload over 5 MB" });
  return value as Record<string, unknown>;
}

export async function ownedBatch(sub: string, id: string | undefined) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 404, statusMessage: "batch not found" });
  const batch = await useDb().query.batches.findFirst({ where: and(eq(batches.id, id), eq(batches.sub, sub)) });
  if (!batch) throw createError({ statusCode: 404, statusMessage: "batch not found" });
  return batch;
}
