# Install Base

Base is published at [leonlufkin/base-public](https://github.com/leonlufkin/base-public).
The `t3.codes` installers, `npx t3`, public package-manager packages, and upstream mobile stores
install **T3 Code**, not Base.

## Desktop App

Download the latest release from
[GitHub Releases](https://github.com/leonlufkin/base-public/releases/latest):

- **macOS (Apple Silicon)**: `Base-<version>-arm64.dmg`
- **macOS (Intel)**: `Base-<version>-x64.dmg`
- **Linux**: `Base-<version>-x86_64.AppImage` or `Base-<version>-arm64.AppImage`
- **Windows**: `Base-<version>-x64.exe`

On macOS, drag **Base** to Applications and open it. Public GitHub builds are ad-hoc signed rather
than Apple-notarized, so macOS blocks the first launch: open
**System Settings → Privacy & Security**, choose **Open Anyway** for Base, and confirm.
Later updates download and install automatically from GitHub Releases.

Base starts empty and uses only your own accounts and machines:

- **Agents**: the setup flow checks for Claude Code and Codex. Sign in to each with your own
  subscription or API key; other agents are under **Settings → Providers**. Usage limits in the
  sidebar come from the accounts you sign in with.
- **GPU machines**: list your SSH hosts under **Settings → General → Base → GPU hosts**. See
  [GPU status](./base.md#gpu-status-and-usage-in-the-sidebar).
- **Other devices**: pair a phone or another computer from **Settings → Connections**. See
  [Remote access](./remote-access.md).
- **Optional integrations** such as [Aperture](./aperture.md) stay off until you configure them.

## CLI Installer (macOS / Linux)

Every release publishes a POSIX installer (`install.sh`) alongside `RELEASE-MANIFEST.json`,
`SHA256SUMS`, and GitHub build provenance attestations. The installer downloads only HTTPS release
assets and verifies `RELEASE-MANIFEST.json` and `SHA256SUMS` before atomically updating its
isolated prefix (`~/.local/share/leon-base/cli`, exposing `t3-base`).

### Quick install

```sh
curl -fsSL https://github.com/leonlufkin/base-public/releases/latest/download/install.sh | sh
```

### Verified download-first install

Because `curl | sh` executes the script before its own digest is checked, download and verify the
installer against `SHA256SUMS` first when provenance matters:

```sh
base=https://github.com/leonlufkin/base-public/releases/latest/download
curl -fsSLO "$base/install.sh"
curl -fsSLO "$base/RELEASE-MANIFEST.json"
curl -fsSLO "$base/SHA256SUMS"
expected=$(awk '$2 == "./install.sh" || $2 == "install.sh" { print $1 }' SHA256SUMS)
actual=$(shasum -a 256 install.sh | awk '{ print $1 }') # use sha256sum on Linux
test "$actual" = "$expected"
sh install.sh
```

Useful installer flags:

- `--version X.Y.Z`: install an exact release tag (`base-vX.Y.Z`).
- `--channel nightly`: install the newest `base-v*-nightly.*` prerelease.
- `--desktop`: also download and verify the matching desktop installer into the owned prefix.
- `--prefix PATH`: install into a custom isolated directory.
- `--dry-run`: print resolved URLs and actions without writing to disk.
- `--rollback [VERSION]`: atomically switch back to the previous installed version.
- `--uninstall`: remove the owned installation prefix.

The installer requires Node.js (`^22.16 || ^23.11 || >=24.10`) and `npm` to unpack the CLI
tarball. It never modifies existing `t3`, `pi`, or `omp` binaries on your `PATH`.

## Build from source

Install the pinned toolchain (`vp`, see the [root README](../../README.md)), then clone the repo:

```sh
git clone https://github.com/leonlufkin/base-public.git base
cd base
vp install
vp run build:desktop
vp run start:desktop
```

`start:desktop` opens Base in its own Electron window. After quitting the app,
rerun just that command from the checkout to reopen it. For the browser interface
instead, run `node apps/server/dist/bin.mjs`.

For day-to-day changes on macOS, use `vp run dev:desktop` from the same checkout. It reloads
your changes without replacing the signed launcher. No signing certificate or reinstall is needed.
Base (Dev) has its own permissions: approve the folders you use and choose **Always Allow** for
the expected Base Keychain item on first access. Rebuilding the Electron runtime itself, switching
checkouts or changing signers can require fresh approval.

When you need an installable Apple Silicon desktop archive, run:

```sh
vp run dist:desktop:artifact --platform mac --target zip --arch arm64
```

On macOS, install the packaged **Base** app in Applications and replace that copy when updating.
Keep backups as archives, not extra unpacked apps: macOS can register two copies with the same
bundle identifier even when they have different names. Checkout launchers appear in macOS as
**Base (Preview)** (`start:desktop`) or **Base (Dev)** and have separate privacy grants. If an old
checkout still has a stale launcher bundle, quit its launchers and remove the generated
`apps/desktop/.electron-runtime` directory from that checkout. It is recreated on the next launch.

Local macOS packages automatically use a single valid **Apple Development** identity. If none
is available, create one in **Xcode → Settings → Accounts → Manage Certificates → + → Apple
Development**. If several are available, export `T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY` with
the exact certificate fingerprint from `security find-identity -v -p codesigning`. Use the same
identity for subsequent builds.

The first launch after switching signers asks for your login keychain password. Choose
**Always Allow**. **Allow** covers that launch only, so the prompt returns on every restart
until you choose **Always Allow** once. Privacy permissions granted to an older ad-hoc build,
such as Accessibility or Input Monitoring, can stay listed in **System Settings → Privacy &
Security** but stop working. Remove Base from that list and add it again.

For a disposable package only, set `T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY=-` on the build
command to opt into ad-hoc signing. Its permissions can be lost on rebuild. Local packages
are not notarized; signing for distribution requires owner-controlled Developer ID credentials.

## Providers

Base drives provider CLIs; it does not ship them. Open **Settings → Providers** in the web
or desktop app, select the environment, and enable the provider you want. Installation, login,
and configuration belong to that environment's machine, even when you connect from a phone or
another computer.

| Provider    | Install and authenticate                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi          | Install [Pi coding agent](https://github.com/earendil-works/pi) (`pi`), then configure in the runtime.                                                    |
| OMP         | Install [Oh My Pi](https://github.com/can1357/oh-my-pi) (`omp`), then configure in the runtime.                                                           |
| Codex       | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude      | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor      | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build  | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| OpenCode    | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity | Install and sign in with Google from Base's provider settings.                                                                                            |

Pi and OMP are separate provider kinds with separate settings and processes. Configuring Pi never
launches OMP, and configuring OMP never launches Pi. Their native runtimes own model, account,
tool, task, and checkpoint behavior; Base negotiates the advertised RPC capabilities and
projects the resulting events.

For long OMP chats, use the [paging-enabled OMP build](../operations/release.md#paging-enabled-omp)
on each environment that runs OMP. It keeps older entries on disk without deleting them or changing
the model's active context. Point **Settings → Providers → OMP → Binary path** at that executable
if it isn't the environment's default `omp`. An already-running chat keeps its old executable
until its provider process exits; reconnecting a browser or phone doesn't replace it.

### Pi and OMP support

Base requires a minimum release of each runtime, then validates the native RPC contract before
marking the provider ready:

- Pi `>=0.80.5`; `0.84.4` is the latest validated release.
- OMP `>=18.8.3`; `18.8.4` is the latest validated release.

Pi must complete RPC model and state discovery. OMP must emit its `ready` frame, negotiate RPC v2,
and complete chunked model discovery. Older releases fail before launch with an update prompt.

For an isolated OMP profile, use OMP's native authentication broker rather than copying its
SQLite state:

```sh
omp auth-broker serve --bind=127.0.0.1:39871
export OMP_AUTH_BROKER_URL=http://127.0.0.1:39871
export OMP_AUTH_BROKER_TOKEN="$(cat ~/.omp/auth-broker.token)"
```

Start the OMP process and the Base server from an environment containing those variables. The
broker token stays in the protected token file; never copy or symlink `agent.db`, its `-wal` or
`-shm` file, or native session history into Base state. If a broker URL is configured but the broker
is unavailable, OMP fails with an actionable error instead of silently falling back to local
credentials.

Provider CLIs must be on the server's `PATH`. If Base cannot find one, set its
**Binary path** in provider settings, especially when using a version manager.
Cursor's executable is `cursor-agent`, although its login command is
`agent login`. Codex connected through ChatGPT and Antigravity can use their
managed runtimes without a `PATH` entry.

Base warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or the
CLI's own update command when Base cannot tell. Update a CLI installed with
mise through mise. Cursor and Antigravity update with Base. Homebrew installs
compare against the version Homebrew offers, which can trail the npm release by
a few hours.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, Base does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), and [Pi](./providers-pi.md).

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a Linux or macOS host available.
- [Updating Base](./updating.md): update the app and connected servers.
