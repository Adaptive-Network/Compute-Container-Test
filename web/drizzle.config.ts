// drizzle-kit config. Reads DATABASE_URL from ../.env (same as the UI server).
import { defineConfig } from "drizzle-kit";

try {
  process.loadEnvFile("../.env");
} catch {
  // no ../.env: use the environment as is
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./server/db/schema.ts",
  out: "./server/db/migrations",
  dbCredentials: { url: process.env.WEB_DATABASE_URL ?? process.env.DATABASE_URL ?? "postgres://postgres:dev@localhost:5432/app" },
});
