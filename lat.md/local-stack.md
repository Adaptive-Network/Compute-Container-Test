# Local stack

Docker Compose runs local stand-ins for the services around the API. Setup steps are in `INSTRUCTIONS.md`; this page covers why the parts are wired this way.

The services are defined in [[docker-compose.yml]]. The API and UI run on the host, and sandboxes always run on Vercel.

## Keycloak

Keycloak issues the tokens. Its issuer is pinned to the public Tailscale URL, so a token verifies the same way whether it was requested locally or through that URL.

[[keycloak/realm.json]] defines two clients: `rhino-api`, a confidential client for testing and service accounts, and `rhino-web`, the public client the browser uses. The API only depends on the `JWT_*` settings, so another OIDC provider is a configuration change.

## Garage

Garage is the S3-compatible store for uploaded definitions. The UI holds a read and write key, while the API and provider get a read-only one.

[[garage/init.sh]] creates the bucket and both keys, and writes them to `.env`. [[src/garage.ts#getDefinition]] is how the API reads a definition.

## Script provider

The mock in [[provider/index.ts]] answers one question: may this caller use this script? It says yes to any valid token if the script exists in Garage.

A real provider would check ownership here, which is why the API asks on every use. See [[api#API#Access control]].

## Tailscale Funnel

Funnel gives the provider and Keycloak public HTTPS URLs, so an API deployed on Vercel can reach them. [[tailscale/serve.json]] maps the ports.

Garage is not published, so a deployed API needs another way to reach it. The URLs work only while the stack is running.
