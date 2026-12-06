import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../db/schema";

let db: ReturnType<typeof create> | undefined;

function create() {
  return drizzle(postgres(useRuntimeConfig().databaseUrl, { max: 5 }), { schema });
}

/** The Drizzle client. Tables are in server/db/schema.ts. */
export function useDb() {
  return (db ??= create());
}

export { schema };
