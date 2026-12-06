// UI for the Rhino Compute sandbox API, on :3100. The browser talks only to this app's server routes
// (server/api/**), which own Postgres (scripts, templates, runs, batches, timings) and call the stateless
// Hono API with the user's token. Sign-in is Keycloak authorization code + PKCE with the public `rhino-web`
// client (no secret in the browser). Reads ../.env via `--dotenv ../.env`.
const tsHost = process.env.TS_HOST;
const keycloakIssuer = process.env.KEYCLOAK_ISSUER ?? `https://${tsHost}:8443/realms/rhino`;

export default defineNuxtConfig({
  modules: ["@nuxt/ui"],
  css: ["~/assets/css/main.css"],
  ssr: false,
  devtools: { enabled: false },
  // Serve icons from this app (the @iconify-json/lucide set is installed) instead of fetching them from
  // api.iconify.design at runtime, so they also work offline and behind strict proxies.
  icon: {
    provider: "server",
    serverBundle: { collections: ["lucide"] },
    clientBundle: { scan: true },
    fallbackToApi: false,
  },
  compatibilityDate: "2026-11-01",
  runtimeConfig: {
    // Server only. Override at runtime with NUXT_API_BASE, NUXT_DATABASE_URL, NUXT_JWT_JWKS_URL, ...
    apiBase: process.env.API_BASE ?? "http://localhost:3000",
    databaseUrl: process.env.WEB_DATABASE_URL ?? process.env.DATABASE_URL ?? "postgres://postgres:dev@localhost:5432/app",
    jwtJwksUrl: process.env.JWT_JWKS_URL ?? `${keycloakIssuer}/protocol/openid-connect/certs`,
    jwtIssuer: process.env.JWT_ISSUER ?? keycloakIssuer,
    jwtAudience: process.env.JWT_AUDIENCE ?? "rhino-api",
    // Garage (S3) for uploads; the `ui` key from garage/init.sh can write the bucket.
    garageEndpoint: process.env.GARAGE_ENDPOINT ?? "http://localhost:3900",
    garageBucket: process.env.GARAGE_BUCKET ?? "scripts",
    garageKeyId: process.env.GARAGE_UI_KEY_ID ?? "",
    garageSecret: process.env.GARAGE_UI_SECRET ?? "",
    public: {
      keycloakIssuer,
      keycloakClientId: process.env.KEYCLOAK_CLIENT_ID ?? "rhino-web",
    },
  },
});
