// Small UI for the Rhino Compute sandbox API. Runs on :3100 and proxies /api/** to the Hono API,
// so the API needs no CORS. Sign-in is Keycloak authorization code + PKCE with the public
// `rhino-web` client (no secret in the browser). Reads ../.env (TS_HOST) via `--dotenv ../.env`.
const apiBase = process.env.API_BASE ?? "http://localhost:3000";
const keycloakIssuer = process.env.KEYCLOAK_ISSUER ?? `https://${process.env.TS_HOST}:8443/realms/rhino`;

export default defineNuxtConfig({
  modules: ["@nuxt/ui"],
  css: ["~/assets/css/main.css"],
  ssr: false,
  devtools: { enabled: false },
  compatibilityDate: "2026-11-01",
  runtimeConfig: {
    public: {
      keycloakIssuer,
      keycloakClientId: process.env.KEYCLOAK_CLIENT_ID ?? "rhino-web",
      defaultScriptId: "11111111-1111-4111-8111-111111111111",
    },
  },
  routeRules: {
    "/api/**": { proxy: `${apiBase}/**` },
  },
});
