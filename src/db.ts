import postgres from "postgres";

// Connects lazily on first query.
export const sql = postgres(process.env.DATABASE_URL ?? "", { max: 5 });
