# Base Release Checklist

Use [Base](https://github.com/leonlufkin/base) (`origin`, `base-v1`) for private development
and releases. [Base public](https://github.com/leonlufkin/base-public) (`public`, `main`) is
a source mirror with separate history. Never push the private branch, tags, or private-feed
installers to the mirror. The former Code repository is retired.

## Base release

1. From the repository’s **Release** Actions workflow, dispatch `product_profile=base`.
   Stable dispatches require an explicit version. Scheduled and tag-driven publication and the
   `upstream` publication profile are reserved for `pingdotgg/t3code`.
2. The release repository defaults to the current workflow repository and must match it. Leave
   `updater_repository` and `T3CODE_DESKTOP_UPDATE_REPOSITORY` empty: Electron cannot download
   private GitHub releases anonymously. Never ship an access token in an app or update URL.
3. Verify the build, CI evidence, platform signatures and checksums before sharing the private
   release link. The CLI is attached as a tarball, not published to npm from a private repository.
   Users [download releases while signed in or build locally](../user/install.md).
   Private artifact attestations require a supporting GitHub plan and explicit
   `BASE_ENABLE_PRIVATE_ATTESTATIONS=true`. Otherwise the build produces checksums, not an attestation.
   The workflow also needs access to its configured runner labels. Mobile EAS publication is
   separate: set your own `EXPO_OWNER` and `EAS_PROJECT_ID`, supply your own EAS credentials,
   and configure your own App Store Connect / Play submission targets before dispatch.
4. Base uses `base-v` tags, `t3-base` CLI packaging, `com.leonlufkin.baseapp`
   for desktop identity and `leon-base` / `leon-base-dev` for URL handling.
   It does not use the upstream production environment or its passkey domains. Signing credentials
   and any hosted services must be provisioned for this downstream.

### Appearance version 2 migration note

The first release containing appearance version 2 must include these user-facing
notes:

- Existing version 1 palettes and saved preferences normalize into the version 2
  profile on load; built-in light and dark defaults remain the fallback.
- Browser and desktop can install local appearance packages, package-contained
  WOFF2 fonts and images, and explicitly enabled CSS snippets. Packages do not
  execute JavaScript or load remote assets.
- Mobile accepts the portable profile only. Package CSS, snippets, browser font
  assets, and web motion effects are intentionally excluded.
- Browser package state is client-local in IndexedDB. Desktop package state and
  quarantine data are client-local in the desktop appearance directory. Neither
  is synchronized through a connected environment.
- Recovery entries are `?t3-appearance=safe` and
  `?t3-appearance=reset` in the browser, `--safe-appearance` and
  `--reset-appearance` on desktop, and `t3code://appearance/safe` and
  `t3code://appearance/reset` on mobile. Reset requires confirmation and retains
  recoverable quarantine data.

Before publication, attach current-artifact evidence for every client in the
appearance release matrix: both macOS architectures, Windows x64, Linux x64 and
arm64, supported Chromium browser modes, iOS, and Android. Build success alone
is not appearance smoke evidence. Missing client, visual, accessibility,
recovery, or performance evidence blocks release rather than becoming an
exclusion.

### Paging-enabled OMP

The private [OMP patch](../../packaging/omp/history.patch) builds `19.1.0+history.7` from
upstream `v19.1.0` (`a7135b8f31826c878734388b648f52bed8da436e`). Revision 7 bounds
snapcompact memory on long chats. Installations on `+history.6` or earlier are offered
the new recipe even when the upstream version is unchanged. Use Bun 1.4.4, Git, npm and OpenSSL:

```sh
packaging/omp/build.sh darwin-arm64 /tmp/omp-paged
python3 packaging/omp/check-history.py /path/to/stock-omp /tmp/omp-paged
python3 packaging/omp/install.py /tmp/omp-paged "$expected_sha256"
```

Use `linux-x64` for Linux x86-64. Test on the target architecture. The offline check inspects the
candidate's heap after resume, full-history reads, live compaction, a turn against a loopback
model that runs one shell command, and a compaction that replaces that turn. The outbound request
must include the kept suffix, but OMP must not retain its payload, or a finished run's messages,
when idle. The second compaction must commit with the shell result on the branch: a tool result
carries process-local handles that a paging change can fail on. Saved entries must survive
restart. To check the provider-switch improvement introduced in revision 6, run
`python3 packaging/omp/check-history.py --stress HISTORY_5_BINARY PAGED_BINARY`. It switches
a synthetic journal from a Responses model to Anthropic without compacting first. The messages
sent to the loopback model must match, and both the post-GC heap and first-turn peak RSS must fall.
Use the SHA-256 from the verified build, not one supplied by the destination.
The installer atomically replaces the user's default executable and retains the previous binary
for rollback. It does not restart or alter sessions.

For subsequent stable releases, Code's provider Update action starts the
environment's authenticated OMP agent to port the recipe in a disposable clone.
Keep a private Code checkout on each build host. Set
`T3CODE_OMP_HISTORY_REPO` to its absolute path if the installer has not registered
it and it is not at `$HOME/GitHub/base`. The checkout must contain
`packaging/omp/update.py`; the helper verifies the candidate against same-version
stock before invoking the installer. It saves each verified port in that checkout
at `refs/omp-history/<patched-version>` as the starting point for the next update.
Back up those refs before replacing the checkout; a fresh clone does not include
them. To preview an offer without starting an agent or installing anything, run
`python3 packaging/omp/update.py --target "$(command -v omp)" --check`.

### Optional Pi/OMP runtime bundles

The private release repository may set `T3_BASE_RUNTIME_BUNDLES_JSON` as a repository variable.
It must contain:

```json
{
  "bundles": [
    {
      "provider": "pi",
      "platform": "darwin",
      "arch": "arm64",
      "url": "https://downloads.example.test/pi-runtime-darwin-arm64.tar.gz",
      "sha256": "<64 lowercase hexadecimal characters>"
    }
  ]
}
```

Provide both `pi` and `omp` entries for every shipped macOS/Linux architecture when the release is
intended to be self-contained. Each supplied bundle requires an HTTPS URL, exact SHA-256 digest,
deterministic archive name, duplicate-free provider identity, a 512 MiB per-archive limit, and
checksum verification before upload. Partial and unset configurations remain valid because native
runtimes are optional and may be managed by the user. This keeps native provider installation
opt-in and prevents replacing user-managed `pi` or `omp` binaries.

After publishing, verify the generated manifest contains `kind: "runtime"` entries with matching
`runtime`, `platform`, `arch`, and SHA-256 fields. Configure the emitted `PI_BINARY_PATH` and
`OMP_BINARY_PATH` values explicitly in the Pi/OMP provider settings; the installer never mutates
native configuration.

## Failure-loop policy

CI failures are classified before any fix:

1. Classify the failure as infrastructure, code, fixture/protocol, release/configuration, or
   evidence drift. Reproduce with the narrowest focused command.
2. Rerun infrastructure failures once. A second failure is evidence of an unresolved issue, not
   permission to loop indefinitely.
3. Review at most three fix rounds for one head. Invalidate prior review and release evidence after
   every functional commit or changed artifact.
4. Verify producer and consumer commit heads, artifact names, sizes, SHA-256 values, and manifest
   membership before accepting downloaded output.
5. Never publish production artifacts automatically from a failed or stale gate. Release publication
   requires an explicit stable/nightly tag or manual dispatch with the selected profile.
6. Record the exact command, exit status, revision, artifact path/URL, and redacted failure output in
   the release evidence index. Do not upload databases, credentials, raw native captures, or model
   output.

`vp run classify-ci-change` is the path classifier used by CI. Provider, decoder, projector,
fixture, and transfer-report changes enable replay/budget gates; distribution changes enable release
checks; documentation-only changes cannot enable publication.

## Upstream release infrastructure reference

The remainder documents the upstream release infrastructure and public-feed assumptions. These
are not available to Leon’s private downstream; use the private dispatch and manual install
procedure above instead. No verification or signing results are inherited.

### Pull request macOS previews

Labeling a PR `preview:mac` publishes a signed, notarized Apple Silicon DMG with T3 Connect enabled
to the rolling `desktop-preview` prerelease, and works for fork PRs. The label is a one-shot request
for the commit it is applied to: the trusted workflow removes it once the build is in hand, and later
pushes do not build until a maintainer applies it again. Every signed preview is therefore a
per-commit maintainer decision, which matters because the result carries the Developer ID signature.
Vouching a contributor lets their labeled commits be signed; it is not a standing grant. The build is
split so the Developer ID certificate never shares a job with PR code:

- `.github/workflows/desktop-macos-preview.yml` runs on `pull_request` with no secrets and builds
  only the JS bundle from the PR (the same `js-bundle` artifact `release.yml` produces).
- `.github/workflows/desktop-macos-preview-publish.yml` runs on `workflow_run` from `main`. It
  refuses unless the PR is open, still labeled, its head is the built commit, and the author is a
  bot, a collaborator, or listed in `.github/VOUCHED.td` (read from the default branch, so a PR cannot vouch
  for itself). It then packages and signs the bundle through `release-desktop.yml` checked out at
  `main`, so packaging, native helpers, and the Electron/desktop dependencies come from `main`, not
  the PR. Only the version and the public T3 Connect identifiers in `.env.example` are read from the
  PR commit, as data, so the signed app's passkey entitlement matches the bundle. A PR that changes
  packaging must use the `channel=preview` release train above instead.

Before handing the bundle to the signing runner, the trusted workflow validates its ZIP entries
and accepts only regular files under `server/dist` and `desktop/dist-electron`, plus the directory
entries that lead to those roots. The artifact cannot
overwrite packaging code or installed dependencies. The bundle is copied into the app, never executed,
on the signing runner. The
`pull_request_target` cleanup job in the publish workflow removes the download when the PR closes, or
when the label is removed by hand before a build consumed it, and never checks out PR code.

## Required release credentials

Upstream stable releases require these GitHub Actions secrets in addition to the platform and
deployment credentials documented below:

- `RELEASE_APP_ID`
- `RELEASE_APP_PRIVATE_KEY`

The upstream finalize job uses them to commit and push aligned package versions to `main` as the
Release App. Fork releases skip this upstream-only finalization; update the versioned package files
in the release-preparation commit. GitHub Release publication uses the repository-scoped workflow
token.

## T3 Connect relay deployment (upstream only)

The relay is a shared upstream control plane versioned separately from client releases. Stable and
nightly upstream clients use the same relay so linked environments remain available across channels.

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` for upstream `main`. In the
owner-controlled fork it skips unless `T3_ENABLE_RELAY_DEPLOY=true`. Upstream releases read relay
and Clerk client configuration from the `production` environment. Fork releases use the isolated
`fork-release` environment, leave those values blank, and do not deploy relay or hosted-web
infrastructure.

Required repository variables shared by relay deployments:

- `CLOUDFLARE_ACCOUNT_ID`
- `PLANETSCALE_ORGANIZATION`
- `AXIOM_ORG_ID`

Required repository secrets shared by relay deployments:

- `CLOUDFLARE_API_TOKEN`
- `PLANETSCALE_API_TOKEN_ID`
- `PLANETSCALE_API_TOKEN`
- `AXIOM_TOKEN`

Required `production` environment variables:

- `RELAY_API_ZONE_NAME`
- `RELAY_TUNNEL_ZONE_NAME`
- `CLERK_PUBLISHABLE_KEY`
- `CLERK_JWT_AUDIENCE`
- `CLERK_JWT_TEMPLATE`
- `CLERK_CLI_OAUTH_CLIENT_ID`
- `APNS_ENVIRONMENT`
- `APNS_TEAM_ID`
- `APNS_KEY_ID`
- `APNS_BUNDLE_ID`

Optional `production` environment variables:

- `RELAY_DOMAIN` when overriding the derived `relay.<RELAY_API_ZONE_NAME>` domain
- `RELAY_TUNNEL_CLEANUP_MODE` with `off`, `dry-run`, or `enabled`. Missing and blank values use
  `off`.
- `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` with the same values, for tunnels whose host never registered
  recovery. Missing and blank values use `off`.

Required `production` environment secrets:

- `CLERK_SECRET_KEY`
- `APNS_PRIVATE_KEY`

After changing a variable or secret, run the **Deploy T3 Connect relay** workflow manually from
`main` with **force** unchecked. Alchemy compares the values the Worker reads and redeploys it when
one changed. Check **force** only to redeploy resources with no detected change: a forced run also
replaces the Postgres runtime role and its password
([alchemy-run/alchemy#1832](https://github.com/alchemy-run/alchemy/issues/1832)).

The account-scoped repository credentials are consumed by Alchemy while provisioning relay stages; they
are not bound into the relay Worker. The production deployment uses an Axiom personal access token,
so `AXIOM_ORG_ID` must accompany `AXIOM_TOKEN`. The `prod` stage owns the retained PlanetScale
database. Local personal stages provision isolated branches from it and are never deployed by CI.
Production adopts the configured relay API and tunnel DNS zones as retained Cloudflare resources.
Personal stages reference the production-owned zones.

Developers deploy personal stages locally rather than through pull-request automation:

```sh
vp run --filter t3code-relay deploy -- --stage "$USER" --env-file .env.local
```

### Managed tunnel cleanup rollout

Keep `RELAY_TUNNEL_CLEANUP_MODE=off` for the first production deploy. That deploy applies the
nullable allocation migration and adds the recovery endpoints. Web and mobile clients need no
coordinated release. CLI and desktop server builds must reach users before cleanup is enabled,
because those builds register recovery and replace a deleted tunnel after wake.

1. Deploy the relay and migration with cleanup `off`.
2. Release the server build and confirm current hosts register recovery. Older hosts stay marked
   legacy and are only candidates under the legacy switch below.
3. Set `dry-run`, run a relay deploy, and read the sweep counters (`scanned`, `wouldDelete`,
   `skippedLegacy`, `skippedOrphan`, `failed`, `truncated`) across several sweeps. Each sweep records
   them, and the active `mode`, as `relay.managed_endpoint_reaper.*` attributes on its
   `relay.managed_endpoint_reaper.sweep` span in Axiom.
4. Run the disposable-host canary below.
5. Set `enabled` only after the canary recovers without a server restart.

The job runs every five minutes with a five-minute grace period for tunnels that lost their
connector, so a candidate is usually removed five to ten minutes after it goes down. Tunnels that
never connected wait an hour. One sweep attempts at most 100 deletions, so a backlog takes longer.
Changing `RELAY_TUNNEL_CLEANUP_MODE`, including turning cleanup off during an incident, needs a relay
deploy without force. Confirm the new `mode` on the next sweep span.

To roll back, set cleanup to `off` and run a relay deploy before downgrading any host. Keep the
recovery endpoints deployed while current server builds are in use. The nullable columns can stay.

### Legacy tunnel cleanup

A legacy tunnel belongs to a host that never registered recovery, usually one that went offline
before the recovery build shipped. `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` deletes these once Cloudflare
reports them down, or never connected, for more than 7 days. It is independent of
`RELAY_TUNNEL_CLEANUP_MODE`, and every other check still applies.

A deleted legacy tunnel keeps its allocation, so its hostname is kept. When the host comes back:

- On a build with recovery, the connector is rejected and the host requests a replacement tunnel at
  the same hostname.
- On an older build with a CLI link, startup provisions a new tunnel.
- On an older build linked from web or mobile, the host stays offline until T3 Code on that computer
  is updated.

Ship the web and mobile builds that show the offline reason before enabling legacy cleanup, so a
user whose host is affected sees what to do. The relay adds the `tunnel_released_at` allocation
column in its first deploy with this change; the legacy switch stays `off` until you set it.

1. Run `vp run --filter t3code-relay tunnels:census` with a read-only Cloudflare token. It counts
   tunnels in every relay stage. The reaper only sees its own stage's tunnels, so clean up the rest
   by hand.
2. Set the legacy mode to `dry-run`, deploy, and read `wouldDeleteLegacy`, `legacyOver30Days`,
   `totalDown`, and `totalInactive` on the sweep spans for a day. `wouldDeleteLegacy` counts only the
   tunnels a sweep inspected, at most 500 per status. `totalDown` and `totalInactive` are Cloudflare's
   counts of this stage's tunnels down for over five minutes and never connected for over an hour.
   They include ones the reaper skips, so they are an upper bound on the backlog. The share of `wouldDeleteLegacy` in each sweep's `scanned` estimates how
   much of that total is eligible.
3. Run the legacy steps of the disposable-host canary below.
4. Before enabling, confirm the web and mobile builds that show the "update T3 Code on that computer"
   message are live. Without them, a user whose older host lost its tunnel only sees it as offline.
5. Set the legacy mode to `enabled`. One sweep deletes at most 100 tunnels, four at a time, and
   stops starting new deletions after 90 seconds. A backlog of 20,000 takes about 17 hours if each
   sweep finishes its 100. Watch `deletedLegacy`, `attempted`, `failed`, and `truncated`. An
   `attempted` well under 100 with `truncated` set means the sweep stopped early: either the time
   budget ran out or Cloudflare rate-limited a deletion. The counters don't say which; the relay
   logs a warning with the Cloudflare error for each failed deletion.

In Axiom, filter the relay traces dataset on `name == "relay.managed_endpoint_reaper.sweep"` and
chart the `attributes.custom.relay.managed_endpoint_reaper.*` fields over time.

Set the legacy mode back to `off` and deploy if any of these happen:

- `failed` stays above a few per sweep. Read the warning log for the Cloudflare error.
- Users report an environment that is offline with the update message after they have updated T3
  Code on that computer and restarted it.
- Relay request errors rise while sweeps run. Deletions share the Postgres connection pool with
  request handlers.

Turning the legacy mode off stops new legacy deletions; `RELAY_TUNNEL_CLEANUP_MODE` keeps deleting
tunnels of hosts with recovery while it is `enabled`. Deleted tunnels stay deleted; their hosts
recover as described above.

### Disposable-host canary

This test has not been run against a real Cloudflare account. Run it against a disposable relay
stage, test Cloudflare account, disposable host, and disposable T3 home. Keep production cleanup at
`off` or `dry-run` until it passes. Do not stop a daily-use T3 server.

1. Deploy the disposable stage with cleanup `dry-run`. Link a first disposable environment through
   web or mobile settings and confirm its tunnel is healthy and recovery is registered.
2. Stop that host and restart the same T3 home on a different local port. Confirm the public
   hostname reaches the new port and sends nothing to the old one.
3. Link a second disposable environment with a server build that predates recovery registration.
   Capture its managed `cloudflared` child PID, confirm it belongs to that host, and pause only that
   child with `kill -STOP <legacy-pid>`. Wait until Cloudflare reports it down for over five minutes.
4. Capture the first environment's `cloudflared` child PID from its server logs, confirm ownership,
   and pause it with `kill -STOP <first-pid>`. Wait until Cloudflare reports it down for over five
   minutes.
5. Confirm dry-run counts the first tunnel in `wouldDelete` and the second in `skippedLegacy`.
6. Set cleanup `enabled` on the disposable stage and deploy. Confirm in the test Cloudflare account
   that the first tunnel is deleted and the legacy tunnel still exists.
7. Resume the first child with `kill -CONT <first-pid>`. Confirm the running server detects the
   repeated rejection, requests recovery, and becomes reachable at the same hostname without a
   restart.
8. Resume the legacy child with `kill -CONT <legacy-pid>` and confirm its tunnel reconnects.
9. Repeat with a physical sleep and wake cycle on a disposable laptop before broad rollout.

Legacy cleanup, on the same disposable stage:

10. Set `RELAY_LEGACY_TUNNEL_GRACE_MINUTES=10` and the legacy mode to `dry-run`, then deploy. The
    override shortens the 7-day grace period and is ignored on `prod`. Pause the legacy child again
    and wait until Cloudflare reports it down for over ten minutes.
11. Confirm the sweep counts it in `wouldDeleteLegacy`, then set the legacy mode to `enabled` and
    deploy. Confirm the legacy tunnel is deleted and its allocation row remains.
12. With the legacy host still on its old build, resume the child. A CLI-linked host provisions a
    new tunnel on its next restart; a web- or mobile-linked host stays offline.
13. Update that host to the current build and start it. Confirm it requests recovery and is
    reachable at the same hostname.
14. Remove `RELAY_LEGACY_TUNNEL_GRACE_MINUTES` from the disposable stage.

## Marketing site deployment (upstream only)

On nightly releases, the release workflow builds the same commit as a staged
production deployment of the marketing site's Vercel project while the desktop
jobs run, and promotes it with `vercel promote` after the release is published.
Stable releases do not deploy the marketing site because they can promote an
older nightly commit. Fork releases skip this job.

The job looks up the `t3code-marketing` project using the existing `VERCEL_TOKEN`
and `VERCEL_ORG_ID` secrets. It also respects the optional `VERCEL_TEAM_SLUG`
variable. The Vercel project's root directory must be `apps/marketing`.
Git deployments remain disabled in `apps/marketing/vercel.ts`.

## Hosted web app release deployment (upstream only)

The hosted app is intentionally not deployed by Vercel's Git integration. The
web project disables automatic Git deployments in `apps/web/vercel.ts` via
`git.deploymentEnabled: false`. `.github/workflows/release.yml` builds the web
app with Vercel CLI as a staged production deployment (`--skip-domain`) while
the desktop jobs run, and aliases the channel domains to it after the GitHub
Release succeeds. Fork releases skip this job.

Required GitHub Actions secrets:

- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_PROJECT_ID`

Optional GitHub Actions variables:

- `VERCEL_TEAM_SLUG` (set when `VERCEL_ORG_ID` belongs to a Vercel team)

The release job updates these domains based on release type:

- Stable releases:
  - `app.t3.codes`
  - `latest.app.t3.codes`
- Nightly releases:
  - `nightly.app.t3.codes`

One-time Vercel dashboard setup:

1. Confirm the web project root directory remains `apps/web`.
2. Add the three domains above to the web project.
3. Disable automatic Git deployments in the dashboard if desired; the committed
   `vercel.ts` setting is the source-of-truth, but disconnecting Git in the dashboard is also safe.
4. Run one stable release deployment, or manually alias the current stable deployment, so
   `app.t3.codes` points at a deployment containing the router rules in `apps/web/vercel.ts`.
   Future stable releases keep this alias current.

## Nightly builds

Nightly builds are scheduled every 30 minutes when `main` has changed since the previous nightly,
or can be started manually with `workflow_dispatch`.

- Workflow: `.github/workflows/release.yml`
- Triggers:
  - scheduled check every 30 minutes
  - manual `workflow_dispatch` with `channel=nightly`
- Automatic nightlies require new commits and at least six hours since the last nightly was published, including manual nightlies.
- Manual nightlies bypass the time and change checks. Nightly runs remain serialized. Scheduled runs wait for an active nightly to finish, then check the publication gap before building.
- Runs the same desktop quality gates and artifact matrix as the tagged release flow.
- Publishes a GitHub prerelease only:
  - current tag format: `vX.Y.Z-nightly.YYYYMMDD.<run_number>` (or `base-vX.Y.Z-nightly.DATE.RUN` for fork)
  - `nightly-v...` is accepted only as a legacy previous-nightly tag
  - release name includes the short commit SHA
  - `make_latest` is always `false`
- Uses the next stable patch version as the nightly base. For example, `0.0.17` produces nightlies on `0.0.18-nightly.*`.
- Publishes Electron auto-update metadata to the dedicated `nightly` updater channel, so desktop users can opt into that track independently from stable.
- Publishes the CLI npm packages (`t3` and `@t3code/t3-<platform>-<arch>`) to the `nightly` npm dist-tag using the same nightly version for upstream. Fork nightlies publish `t3-base` to npm only when `T3_BASE_PUBLISH_NPM=true`; otherwise they attach the exact profile-specific tarball to the GitHub Release.
- Does not commit version bumps back to `main`.

## Server self-update release invariant

Connected servers update to the client's exact version, not to a moving dist-tag. Every released
client version must therefore expose the matching profile-selected package through its configured
distribution channel before users can receive that client:

- upstream and npm-enabled fork releases use the exact npm package version;
- default fork releases use the exact `t3-base` tarball in the matching GitHub Release, verified
  against `RELEASE-MANIFEST.json` and `SHA256SUMS`.

The workflow enforces this ordering:

1. `publish_cli` publishes the exact release version to npm, on every channel (or packs the fork tarball locally when fork npm publishing is disabled).
2. `release` depends on `publish_cli`, verifies and publishes the tarball plus release metadata, then exposes desktop artifacts in GitHub Releases.
3. The upstream-only `deploy_web` job depends on `release` before moving the hosted channel to the new client. `build_web` builds that client earlier with `vercel deploy --prod --skip-domain`, which leaves the custom domains alone but moves the project's own `*.vercel.app` production hostname. That hostname is behind Vercel SSO, so users only get the client through the custom domains. Fork releases skip `deploy_web`.

Preserve these dependencies when changing the release graph. Publishing a client before its exact
server package would leave **Update server** without a verifiable target.

For an upstream or npm-enabled fork smoke test, confirm
`npm view <package>@<version> version` returns the expected version. For a default fork release,
download the matching tarball, `RELEASE-MANIFEST.json`, and `SHA256SUMS`; verify both recorded
digests, then exercise installation from the verified local archive. Connect the new client to a
server on the previous version and verify that the update action reconnects to the exact server.
When the release adds database migrations, verify that the remote update applies them and reconnects;
a failed trial must restore the database snapshot and restart the previous server. If the installed
launcher does not support the target protocol, verify that the update stops before restart and shows
the exact local package command. Also test the manual or desktop-managed guidance when those
environments are available.

## Desktop auto-update notes

- Updater runtime: `apps/desktop/src/updates/DesktopUpdates.ts`.
- `electron-updater` adapter: `apps/desktop/src/electron/ElectronUpdater.ts`.
- `apps/desktop/src/main.ts` only wires the updater layers into the desktop runtime.
- Base source builds have no default feed. [Private Mac updates](./base-builds.md) use a
  separately configured feed, download automatically and install on quit. Neither the private
  repository nor the public source mirror supplies a default release-history link.
- For upstream GitHub Releases builds, set `T3CODE_DESKTOP_UPDATE_REPOSITORY` (`owner/repo`).
  The desktop UI offers download, then restart and install. Do not use a private repository:
  the updater does not authenticate to GitHub.
- Required release assets for updater:
  - platform installers (`.exe`, `.dmg`, `.AppImage`, `.deb`, plus macOS `.zip` for Squirrel.Mac update payloads)
  - channel metadata: `latest*.yml` for stable releases, `nightly*.yml` for nightly releases
  - `*.blockmap` files (used for differential downloads)
- macOS metadata note:
  - `electron-updater` reads `latest-mac.yml` on stable and `nightly-mac.yml` on nightly, for both Intel and Apple Silicon.
  - The workflow merges the per-arch mac manifests into one channel-specific mac manifest before publishing the GitHub Release.

### Windows payload topology and update validation

Windows packages the bundled server and only its runtime-external/native
dependency closure in `resources/server.asar`. Native modules and helper
executables declared as unpacked by that archive must be present at the matching
paths below `resources/server.asar.unpacked`. The Windows-native backend reads
the archive in place through Electron. Packaged Windows builds also ship
`resources/wsl-runtime.tar.gz` plus its SHA-256 sidecar: the Linux CLI archive
(`t3-<version>-linux-<arch>.tar.gz`, the same arch as the Windows host) built
by the Linux desktop job and handed to the Windows desktop build as
`--wsl-runtime`, copied in verbatim so WSL runs the exact bytes a Linux user
downloads. WSL verifies and extracts that archive
into `~/.t3/wsl-runtime/sha256-<archive-digest>` inside the selected distro,
then reuses it for later launches of the same update.

Windows keeps JavaScript and package metadata inside `app.asar` and unpacks only
native libraries and helper executables. Avoid enabling whole-package smart
unpacking: each loose file adds work to NSIS installation and counts against
the payload limit.

The artifact builder rejects a Windows package when any of these invariants
break:

- `resources/server.asar` is absent or does not contain the server entry.
- Any file marked unpacked in the ASAR header is absent from
  `resources/server.asar.unpacked`.
- On same-architecture Windows builds, the packaged primary cannot load the fff
  native library from inside `server.asar` through its `.unpacked` sibling.
- The isolated, extracted sidecar cannot load the server entry with plain Node.
- A Windows build given `--wsl-runtime` omits the WSL archive or SHA-256
  sidecar, or the sidecar digest does not match the emitted archive.
- The emitted WSL archive is not a Linux CLI release archive: it must unpack to
  a single `t3-<version>-linux-<arch>` directory holding `t3`, `client/`, and
  `node_modules/` with the Linux node-pty binary, and must not carry a loose
  server bundle (`bin.mjs`).
- The external Windows resource monitor is absent.
- The unpacked Windows application contains more than 80 files.

Cross-architecture Windows builds retain every structural and extracted-sidecar
check, but skip executing the target Electron binary. A same-architecture build
for each release target must exercise the primary native-load probe.

NSIS differential packaging remains enabled. A sidecar layout transition can
produce a larger one-time download; subsequent small releases retain their
blockmaps, with a 60 MB maximum for a representative sidecar-to-sidecar update.

## 0) npm OIDC trusted publishing setup (CLI)

The workflow runs `node scripts/build-npm-platform-packages.ts` on the downloaded CLI archives, then
`node apps/server/scripts/cli.ts publish --packages-dir npm-packages`, which runs `npm publish` on
each `@t3code/t3-<platform>-<arch>.tgz` and finally on `t3.tgz`, the launcher. The script publishes
tarballs it built itself rather than directories: `npm publish <dir>` strips `node_modules/` from the
tarball no matter what `files` says, and the executable loads its native addons from there. Seven
packages are published per release: `t3`, `@t3code/t3-darwin-arm64`, `@t3code/t3-darwin-x64`,
`@t3code/t3-linux-arm64`, `@t3code/t3-linux-x64`, `@t3code/t3-win32-arm64`,
`@t3code/t3-win32-x64`.

Checklist:

1. Confirm the npm org owns package `t3` and the `@t3code` scope exists on npm (create the org if
   it does not), and confirm ownership of `t3-base` when fork npm publication is enabled.
2. For `t3` and each `@t3code/t3-<platform>-<arch>` package, configure a Trusted Publisher in the
   npm package settings (a package that has never been published needs a first publish or a
   placeholder before the setting exists; the `--dry-run` step in `publish_cli` reports which
   names are still rejected):
   - Provider: GitHub Actions
   - Workflow file: `.github/workflows/release.yml`
   - Environment (if used): match your npm trusted publishing config
3. Ensure npm account and org policies allow trusted publishing for every package.
4. For opt-in publication from a **public** fork only, set repository variable `T3_BASE_PUBLISH_NPM=true`. Leave it unset
   until the package and trusted publisher exist; the workflow still publishes a checksummed GitHub
   Release tarball.
5. Create release tag `vX.Y.Z` or `base-vX.Y.Z` and push; workflow will:
   - build and smoke-test the five CLI archives
   - build the npm packages from those archives
   - publish them with npm dist-tag `latest` (or pack the fork CLI locally when fork npm publishing is disabled)
6. Nightly runs publish with npm dist-tag `nightly`; preview runs with `preview`. Fork nightlies publish `t3-base` only when npm is enabled.

## 1) Release validation and unsigned builds

There is no dry-run tag path. Pushing any accepted non-nightly tag, including
`v0.0.0-test.1` or `base-v0.0.0-test.1`, classifies the run as stable and creates a real GitHub
Release. Upstream additionally publishes npm, deploys the hosted app, and may commit a version bump.
Fork releases publish a local CLI tarball by default; npm is used only when
`T3_BASE_PUBLISH_NPM=true`. Do not push a test tag to validate the workflow.

The workflow has no non-publishing `workflow_dispatch` mode. Use normal CI or local quality gates to
validate checks and builds without shipping. To exercise the complete release graph at lower stable
risk, manually dispatch `channel=nightly`; this still publishes a real nightly npm package (upstream; fork npm publication remains opt-in), GitHub
prerelease, desktop updater release, hosted nightly alias (upstream only), and marketing site (upstream only), but it does not update stable app aliases or
commit a version bump to `main`. Only run it when a real nightly release is acceptable.

Manual `channel=stable` is also a real stable-channel release. Omitting signing secrets only makes
platform artifacts unsigned; it does not prevent publication.

## 2) Apple signing + notarization setup (macOS)

Required secrets used by the workflow:

- `CSC_LINK`
- `CSC_KEY_PASSWORD`
- `APPLE_API_KEY`
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`
- `MACOS_PROVISIONING_PROFILE` (base64-encoded provisioning profile with Associated Domains)

Required repository variables:

- `APPLE_TEAM_ID`

Optional repository variables:

- `CLERK_PASSKEY_RP_DOMAINS`: comma-separated RP-domain override. By default, the build derives the
  domain from the production Clerk publishable key.

Checklist:

1. Apple Developer account access:
   - Team has rights to create Developer ID certificates.
2. Create an explicit App ID and enable Associated Domains:
   - upstream profile: `com.t3tools.t3code`
   - fork profile: `com.leonlufkin.baseapp`
3. Create a `Developer ID Application` certificate and a compatible provisioning profile for the
   selected profile's App ID with Associated Domains enabled.
4. Export the certificate + private key as `.p12` from Keychain.
5. Base64-encode the `.p12` and store as `CSC_LINK`.
6. Base64-encode the provisioning profile and store it as `MACOS_PROVISIONING_PROFILE`.
7. Store the `.p12` export password as `CSC_KEY_PASSWORD`, and set `APPLE_TEAM_ID` to the
   10-character Apple Developer Team ID.
8. In App Store Connect, create an API key (Team key).
9. Add API key values:
   - `APPLE_API_KEY`: contents of the downloaded `.p8`
   - `APPLE_API_KEY_ID`: Key ID
   - `APPLE_API_ISSUER`: Issuer ID
10. Complete the Clerk Native API and AASA setup in [T3 Connect setup](./connect-setup.md#desktop-passkeys).
11. Re-run a tag release and confirm macOS artifacts are signed/notarized and contain the expected
    `com.apple.developer.associated-domains` entitlement.

Notes:

- `APPLE_API_KEY` is stored as raw key text in secrets.
- The workflow writes it to a temporary `AuthKey_<id>.p8` file at runtime.
- The workflow decodes `MACOS_PROVISIONING_PROFILE`, validates it with `security cms`, and passes it
  to the desktop packager.

## 3) Azure Trusted Signing setup (Windows)

Required secrets used by the workflow:

- `AZURE_TENANT_ID`
- `AZURE_CLIENT_ID`
- `AZURE_CLIENT_SECRET`
- `AZURE_TRUSTED_SIGNING_ENDPOINT`
- `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`
- `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`
- `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`

Checklist:

1. Create Azure Trusted Signing account and certificate profile.
2. Record ATS values:
   - Endpoint
   - Account name
   - Certificate profile name
   - Publisher name
3. Create/choose an Entra app registration (service principal).
4. Grant service principal permissions required by Trusted Signing.
5. Create a client secret for the service principal.
6. Add Azure secrets listed above in GitHub Actions secrets.
7. Re-run a tag release and confirm Windows installer is signed.

## 4) Ongoing release checklist

1. Pick the latest nightly and verify it: run the smoke test above against its artifacts and
   check the nightly channel for regressions.
2. For upstream: Dispatch the Release workflow with `channel=stable`. Leave `version` empty unless the version
   should differ from the one the nightly previewed.
   Alternatively, create and push an explicit profile-specific release tag: `vX.Y.Z` (upstream) or `base-vX.Y.Z` (fork).
3. If dispatching, confirm the `Resolve release commit` notice names the nightly tag and commit you verified. If a
   newer nightly published in between, the run builds that one instead.
4. Verify workflow steps:
   - preflight passes
   - release quality checks pass
   - `build_bundle` and all platform builds pass
   - `publish_cli` produces the exact release version (publishes to npm on upstream, or packs the fork tarball and publishes npm only when configured)
   - release job uploads expected files
5. Smoke test downloaded artifacts.

## 5) Troubleshooting

- macOS build unsigned when expected signed:
  - Check all Apple secrets plus `APPLE_TEAM_ID` are populated and non-empty.
  - Confirm the provisioning profile belongs to the selected profile's App ID
    (`APPLE_TEAM_ID.com.t3tools.t3code` or `APPLE_TEAM_ID.com.leonlufkin.baseapp`) and includes
    Associated Domains.
- Windows build unsigned when expected signed:
  - Check all Azure ATS and auth secrets are populated and non-empty.
- Build fails with signing error:
  - Retry with secrets removed to confirm unsigned path still works.
  - Re-check certificate/profile names and tenant/client credentials.
