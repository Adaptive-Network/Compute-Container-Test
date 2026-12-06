// Keycloak sign-in: authorization code + PKCE with the public `rhino-web` client.
// Tokens live in sessionStorage (cleared when the tab closes) and refresh shortly before expiry.
type Tokens = { access: string; refresh?: string; expiresAt: number };

const STORE = "rhino-auth";
const PKCE = "rhino-pkce";

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomString = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

export function useAuth() {
  const config = useRuntimeConfig().public;
  const issuer = config.keycloakIssuer as string;
  const clientId = config.keycloakClientId as string;
  const tokens = useState<Tokens | null>("auth", () => {
    try {
      return JSON.parse(sessionStorage.getItem(STORE) ?? "null");
    } catch {
      return null;
    }
  });

  const save = (t: Tokens | null) => {
    tokens.value = t;
    if (t) sessionStorage.setItem(STORE, JSON.stringify(t));
    else sessionStorage.removeItem(STORE);
  };

  const fromResponse = (j: { access_token: string; refresh_token?: string; expires_in: number }): Tokens => ({
    access: j.access_token,
    refresh: j.refresh_token,
    expiresAt: Date.now() + j.expires_in * 1000,
  });

  const tokenRequest = async (body: Record<string, string>) => {
    const r = await fetch(`${issuer}/protocol/openid-connect/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, ...body }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error_description ?? j.error ?? `token request failed (${r.status})`);
    return fromResponse(j);
  };

  const user = computed(() => {
    if (!tokens.value) return null;
    try {
      const p = JSON.parse(atob(tokens.value.access.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
      return (p.preferred_username ?? p.sub) as string;
    } catch {
      return null;
    }
  });

  async function login() {
    const verifier = randomString();
    const state = randomString();
    const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    sessionStorage.setItem(PKCE, JSON.stringify({ verifier, state }));
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      scope: "openid",
      redirect_uri: `${location.origin}/callback`,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    });
    location.href = `${issuer}/protocol/openid-connect/auth?${params}`;
  }

  async function handleCallback(code: string, state: string) {
    const pkce = JSON.parse(sessionStorage.getItem(PKCE) ?? "null");
    sessionStorage.removeItem(PKCE);
    if (!pkce || pkce.state !== state) throw new Error("Sign-in state didn't match. Try signing in again.");
    save(await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: `${location.origin}/callback`, code_verifier: pkce.verifier }));
  }

  /** A valid access token, refreshed if it expires within 30 s. */
  async function accessToken() {
    const t = tokens.value;
    if (!t) throw new Error("Not signed in");
    if (t.expiresAt - Date.now() > 30_000) return t.access;
    if (!t.refresh) {
      save(null);
      throw new Error("Session expired. Sign in again.");
    }
    try {
      save(await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh }));
      return tokens.value!.access;
    } catch (e) {
      save(null);
      throw e;
    }
  }

  function logout() {
    save(null);
    const params = new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: `${location.origin}/` });
    location.href = `${issuer}/protocol/openid-connect/logout?${params}`;
  }

  return { signedIn: computed(() => !!tokens.value), user, login, handleCallback, accessToken, logout };
}
