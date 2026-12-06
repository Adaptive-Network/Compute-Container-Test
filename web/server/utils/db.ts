import postgres from "postgres";

let client: postgres.Sql | undefined;

export function useDb() {
  client ??= postgres(useRuntimeConfig().databaseUrl, { max: 5 });
  return client;
}
