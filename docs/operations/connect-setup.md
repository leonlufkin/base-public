# T3 Connect setup

Deployment and client configuration for T3 Connect. The [architecture note](../internals/t3-connect.md)
explains the trust boundaries; the [relay README](../../infra/relay/README.md#deployment) owns relay
provisioning instructions.

## Public application configuration

**Code does not ship a Connect account or relay.** Local use and direct/LAN pairing
need neither. Copying the repository-root `.env.example` leaves Connect disabled. If you
previously copied the upstream example, remove its values from `.env`, `.env.local`, and
your build environment and rebuild: changing the example does not change an installed app.

To opt in, configure **your own** Clerk tenant and relay. In the repository-root `.env.local`
or build environment, set the public values for that deployment:

```dotenv
T3CODE_CLERK_PUBLISHABLE_KEY=<publishable key>
T3CODE_CLERK_JWT_TEMPLATE=<JWT template name>
T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=<public OAuth application client ID>
T3CODE_RELAY_URL=https://relay.example.com
T3CODE_HOSTED_APP_URL=https://app.example.com
```

Process variables take precedence over `.env.local`, then `.env`. Use these canonical names;
the build loader supplies framework-specific aliases. These values are public identifiers.
`CLERK_SECRET_KEY` belongs only in the relay's secrets, never in client configuration.
The HTTPS origins above are examples, not services. The hosted URL is your deployment of
`apps/web` with matching Clerk configuration. Browser-based CLI login uses its `/connect`
route; without it, the CLI has no default browser login site and pairing uses direct links.
Headless device authorization goes directly to your Clerk tenant.

Client and bundled-server builds embed the public values, so set them before building.
EAS preview and production environments need the publishable key, JWT template name, and relay URL.
Bundled servers also accept runtime overrides for operator-managed deployments.

Copy `infra/relay/.env.example` to `infra/relay/.env` for relay deployment settings.
Deploy `prod` before personal stages because it owns the retained database that their branches
depend on. The stack's `PublishClientConfig` action writes the resulting relay URL back to the root `.env`.
The supplied relay stack needs operator-controlled Cloudflare DNS, Workers and tunnels,
PlanetScale, and Axiom. Configure push credentials separately if you use notifications;
never copy server credentials into the root client environment. Fork relay deployment CI
is off unless the repository enables `T3_ENABLE_RELAY_DEPLOY=true`. The `base` release
workflow builds without Clerk or relay config; it does not read upstream production state.

## CLI OAuth application

In Clerk's OAuth applications settings:

1. Create a public OAuth application for the T3 CLI, using authorization-code exchange with PKCE.
2. Allow the redirect URI `http://127.0.0.1:34338/callback`.
3. Enable the `openid`, `profile`, `email`, and `offline_access` scopes.
4. Enable **Device authorization grant** on the application. Headless and SSH authorization use
   it, and Clerk only advertises the device endpoint once it is on. The feature is in beta and
   Clerk enables it per account on request.
5. Set `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID` to the generated public client ID in local and release
   build environments.

## JWT template

Create a Clerk JWT template named `t3-relay` with claims:

```json
{ "aud": "t3-code-relay" }
```

Set `T3CODE_CLERK_JWT_TEMPLATE=t3-relay` for clients and
`CLERK_JWT_AUDIENCE=t3-code-relay` for the relay. The production relay deployment environment
also defines `CLERK_JWT_TEMPLATE`. The audience stays the same across relay stages; the relay
URL selects the deployment.

## Desktop OAuth redirects

Enable the Native API in your Clerk tenant. Add `<desktop-scheme>://app/` to its SSO
redirect allowlist and `<desktop-scheme>://app` to the Backend API `allowed_origins`.
Use the production and development schemes from the selected
[desktop product identity](../../packages/contracts/src/productIdentity.ts); preserve existing entries.
The Clerk Electron integration handles token persistence and system-browser callback delivery.

## Android native sign-in redirects

Clerk's Android SDK uses `clerk://<applicationId>.callback`. For each variant you ship, use
its actual `android.package` from the [Expo configuration](../../apps/mobile/app.config.ts).
Add the resulting callback under **Native applications → Allowlist for mobile SSO redirect**
in the tenant selected by the app's publishable key. This callback is separate from the
navigation scheme. For native Google sign-in, register your own app IDs/signing certificate
with Google and supply the corresponding public OAuth client IDs in the mobile build environment.

## Desktop passkeys

For a signed production macOS app, use the bundle ID of your selected product profile:

1. Create an explicit macOS App ID in the Apple Developer portal with **Associated Domains**.
2. Create a provisioning profile for that App ID and the distribution signing certificate.
3. In Clerk's Native API settings, add an iOS app with the same Apple Team ID and bundle ID.
   This setting also configures Electron/macOS passkeys.
4. Check `https://<frontend-api>/.well-known/apple-app-site-association`. Its
   `webcredentials.apps` must include `<YOUR_TEAM_ID>.<YOUR_BUNDLE_ID>`.
5. Configure signing as described in the [release runbook](./release.md#2-apple-signing--notarization-setup-macos).

Local signed builds additionally use:

```dotenv
T3CODE_APPLE_TEAM_ID=<your Apple Team ID>
T3CODE_MACOS_PROVISIONING_PROFILE=<path to your provisioning profile>
# Override only when the RP domain differs from the Clerk Frontend API hostname.
T3CODE_CLERK_PASSKEY_RP_DOMAINS=example.clerk.accounts.dev,clerk.example.com
```

Without the override, the build derives the RP domain from the Clerk publishable key.
After changing Associated Domains, bump the build version before rebuilding. macOS can otherwise
reuse stale Shared Web Credentials metadata for the same app/version pair.

The ordinary `dev:desktop` launcher is unsigned and cannot exercise macOS passkeys. For renderer
HMR, install a signed build, start `vp run dev:web`, and launch the executable in your installed
app bundle with `VITE_DEV_SERVER_URL` and `T3CODE_PORT` set to the actual ports. Rebuild after
native dependency, main-process, preload, entitlement, provisioning, or signing changes.
Check the installed bundle with `codesign --verify --deep --strict` and `codesign -d --entitlements :-`.

## Restricting sign-ups

Use Clerk's allowlist for permitted email addresses or domains, or Restricted mode for invitation-only
sign-up. An enabled empty allowlist blocks all new sign-ups.

Sign-up restrictions do not revoke an existing account's access. Ban the account in Clerk when
its active sessions and future sign-ins must be disabled.
