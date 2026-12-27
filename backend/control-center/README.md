# SALLAM Control Center

This is a separate Cloudflare Worker. It does not mount inside the messenger and does not modify the production SALLAM API Worker.

## Local development

```sh
cd backend/control-center
npm install
npm test
npm run dev
```

The Wrangler local Access identity is a development-only fixture. It does not grant production access. Copy `.dev.vars.example` to `.dev.vars` before starting the local Worker; `.dev.vars` must never be committed.

## Required production configuration

Before deployment, configure the Worker secret:

- `OWNER_EMAIL`: the exact owner email is configured as a Worker variable in `wrangler.jsonc`.
- `ACCESS_ISSUER` and `ACCESS_AUD`: the Cloudflare Access team issuer and this application's audience tag. These public identifiers are used to verify the signed `Cf-Access-Jwt-Assertion` header with Cloudflare's published signing keys. The Worker rejects requests if the JWT signature, issuer, audience, or owner email does not match.

After the Worker is deployed:

1. In Cloudflare Dashboard, open **Workers & Pages** and select `sallam-control-center`.
2. Open **Settings → Domains & Routes**.
3. Enable **Cloudflare Access** for the Worker (protect the Worker, not just one URL).
4. In the Access policy, allow only the owner's exact email address and require the desired authentication method.
5. Confirm that the Worker is protected on its `workers.dev` hostname and preview URLs.
6. The exact allowed email is already configured in `wrangler.jsonc` as `OWNER_EMAIL`; the Access allow policy must use the same email.
7. Test both the allowed owner and a different email. The latter must receive HTTP 403 from the API.

Cloudflare Access protects the entire Worker before the request reaches it. Because Cloudflare's Static Assets router does not forward `ctx.access` to the user Worker, the API independently verifies the signed `Cf-Access-Jwt-Assertion` JWT using `jose`, the configured issuer and audience, and Cloudflare's JWKS endpoint. It then checks the verified email against `OWNER_EMAIL`. Both the outer Access policy and the Worker-side verification are required.

The final URL is assigned by Cloudflare after deployment. It will have the form:

`https://sallam-control-center.<account-workers-subdomain>.workers.dev`

Do not share the URL as a production entry point until Access has been enabled and verified.

## Internal aggregate metrics

The Control Center and SALLAM API share the `CONTROL_CENTER_METRICS_SECRET` Worker secret. It is configured independently on both Workers and must never be committed or exposed to browser code. The Control Center signs a short-lived, fixed-path HMAC request over its private Service Binding. The API verifies the signature and returns counts only (users, devices, conversations, messages, bots and calls). This endpoint is read-only and does not return message content, E2EE material, identifiers, credentials or file metadata.

## Current scope

The foundation includes the protected owner identity endpoint, health endpoint, responsive Russian-first UI shell and fail-closed authorization tests. The first read-only observability check calls only the existing public SALLAM `/ready` endpoint and returns a redacted API/database health result. It has no direct production database connection and no mutation endpoints. A separate signed Service Binding request now exposes aggregate counts only; no individual user records or message contents are returned.

See [the architecture and delivery plan](../../docs/control-center/architecture.md).
