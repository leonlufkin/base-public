# Base

Leon Lufkin maintains Base, an independent coding-agent workspace built on
[T3 Code](https://github.com/pingdotgg/t3code).

It supports native Pi and OMP sessions alongside Claude Code, Codex, Cursor, Grok Build,
OpenCode, and Google Antigravity. If they're set up on your computer, Base can control them.

This fork preserves T3 Code attribution and upstream license terms; see [`LICENSE`](./LICENSE).

## Installation

> [!WARNING]
> Base drives provider CLIs on your machine; install and authenticate at least one provider before use:
>
> - Pi: install [Pi](https://github.com/earendil-works/pi) and configure its models and accounts
> - OMP: install [Oh My Pi](https://github.com/can1357/oh-my-pi) and configure its models and accounts
> - Codex: install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`
> - Claude: install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`
> - Cursor: install [Cursor CLI](https://cursor.com/cli) and run `agent login`
> - Grok Build: install [Grok Build CLI](https://x.ai/cli) and run `grok login`
> - OpenCode: install [OpenCode](https://opencode.ai) and run `opencode auth login`
> - Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**. No CLI is required.

### Desktop app

Download the latest installer for your platform from
[GitHub Releases](https://github.com/leonlufkin/base-public/releases/latest):

- **macOS (Apple Silicon)**: `Base-<version>-arm64.dmg`
- **macOS (Intel)**: `Base-<version>-x64.dmg`
- **Linux**: `Base-<version>-x86_64.AppImage` or `Base-<version>-arm64.AppImage`
- **Windows**: `Base-<version>-x64.exe`

On macOS, drag **Base** into Applications and open it. Because public GitHub builds are ad-hoc
signed (not Apple-notarized), macOS will block the first launch: open
**System Settings → Privacy & Security**, click **Open Anyway** for Base, and confirm.
Subsequent updates download and install automatically from GitHub Releases.

### CLI & Server installer (macOS / Linux)

Install the verified `t3-base` CLI into an isolated prefix (`~/.local/share/leon-base/cli`):

```sh
curl -fsSL https://github.com/leonlufkin/base-public/releases/latest/download/install.sh | sh
```

Pass `--desktop` to also download the checksum-verified desktop artifact for your platform,
`--rollback` to revert to the previous version, or `--uninstall` to remove the owned prefix.
For the download-first SHA-256 verification flow, see [Install and first run](./docs/user/install.md).

> [!NOTE]
> The public `t3` npm package, Homebrew cask, and `t3.codes` installer distribute upstream T3 Code,
> not Base.

### Build from source

For day-to-day macOS development, run `vp run dev:desktop` in the same checkout. Its
launcher stays signed while the application code rebuilds. To test an installable build,
use a valid [local signing identity](./docs/user/install.md#build-from-source) and build the archive:

```bash
T3_PRODUCT_PROFILE=base vp run dist:desktop:artifact --platform mac --target zip --arch arm64
```

Providers use the accounts on the machine running the server. Local use and direct
device pairing do not require a cloud account. For [Aperture](./docs/user/aperture.md),
configure your instance and a read-only key in Settings; no account or key ships with the fork.
Do not import another installation’s credential directory.

## Documentation

Full docs live in [docs/](./docs). There's no docs site yet.

- [Install and first run](./docs/user/install.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Appearance preferences](./docs/user/appearance.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- [Run Base as a background service](./docs/user/background-service.md)

Building from source? Start at [docs/internals/overview.md](./docs/internals/overview.md).

## Development

### Install `vp`

Base uses Vite+ so you'll need to install the global `vp` command-line tool.

#### macOS / Linux

```bash
curl -fsSL https://vite.plus | bash
```

#### Windows

```bash
irm https://vite.plus/ps1 | iex
```

Checkout their getting started guide for more information: https://viteplus.dev/guide/

### Install dependencies

```bash
vp i
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before reporting a bug or opening a PR.

Report downstream bugs and feature requests in [Base’s issues](https://github.com/leonlufkin/base-public/issues).
