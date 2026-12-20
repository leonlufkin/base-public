# Building Base

Base is the `base` product profile of this repository: `T3_PRODUCT_PROFILE=base` at build time.
The desktop app is distributed as a DMG and updates itself from a private feed: a Cloudflare
Worker in front of an R2 bucket ([`scripts/base-update-worker`](../../scripts/base-update-worker/worker.ts)).
`node scripts/publish-base-update.ts` builds both Mac architectures, uploads them, and bakes the
feed URL into the app.

## What keeps it apart from Code and from the Swift Base app

Every value an installed app is known by comes from the profile's identity in
[`productIdentity.ts`](../../packages/contracts/src/productIdentity.ts), and each differs from
Code's and from the Swift app's (`com.leonlufkin.base`, port 8737):

| What               | Base                                         |
| ------------------ | -------------------------------------------- |
| Bundle identifier  | `com.leonlufkin.baseapp`                     |
| App name           | `Base`, `Base (Nightly)`, `Base (Dev)`       |
| Desktop app data   | `~/Library/Application Support/leon-base`    |
| Server home        | `~/.t3/leon-base`                            |
| URL schemes        | `leon-base`, `leon-base-dev`                 |
| Backend port       | first free port from 3973                    |
| Background service | `com.leonlufkin.baseapp.service`             |
| Mobile bundle id   | `com.leonlufkin.baseapp`, `.dev`, `.preview` |

A packaged app trusts the profile it was built with over `T3_PRODUCT_PROFILE` in its environment, so
launching Base from a shell that exports another profile cannot open another product's state.

Two things are shared on purpose: provider logins (the CLIs' own homes) and the projects' folders.
Base has its own threads, settings, and pairings. It starts with none of Code's.

A fresh Base desktop package does not inherit the build machine's HTTP or WebSocket target,
hosted app, Connect sign-in, or trace settings. Pair other computers after installation. Use
`--skip-build` only to reuse bundles from the same clean Base packaging run, not a development
build.

## Desktop release

Run `vp run dist:desktop:base:dmg` to package the stable Apple Silicon app. The release version in
that command is independent of Code's server package version. Publish the DMG as a normal
`base-v<version>` release against the source commit in the same repository as the desktop nightlies.

Quit Base (Nightly) before opening Base: both use the same server home, desktop state, Keychain
identity, and port. Do not copy or remove those directories during the switch. The older Swift
app has separate data; replacing its application bundle does not import or delete that data.

### Sharing Base with someone else

Send them the feed's index page: the feed URL with a trailing `/`. It links the current
`Base-latest-arm64.dmg` and `Base-latest-x64.dmg` and explains the first launch. Their copy then
updates from the same feed as yours. Nothing personal ships in the app: provider logins, GPU hosts,
usage sources, Aperture, vaults and pairings all start empty and live in their own
`~/.t3/leon-base`.

- The secret path segment in the feed URL is the only thing gating downloads. It is baked into every
  installed app, so rotating the Worker's `FEED_TOKEN` stops updates for every copy, yours
  included, until each is reinstalled from the new URL.
- Builds are signed with your Apple Development certificate and not notarized. Each new Mac needs
  one **Open Anyway** in **System Settings → Privacy & Security**; later updates do not. The
  certificate's name is visible to anyone who inspects the signature.
- Scribe dictation appears only on Macs where the Scribe app is installed or running. Council seats
  whose provider is not set up on that Mac are skipped.

### Syncing public source (`leonlufkin/base-public`)

Active development and full history live in the private `leonlufkin/base` repository (`origin`,
branch `base-v1`). `leonlufkin/code` is retired and archived. The public `leonlufkin/base-public`
repository (`public`, branch `main`) receives clean, scrubbed snapshot commits without private
history.

Use the guarded sync script rather than pushing `base-v1` directly:

```sh
# Preview the leak scan without pushing
vp run sync:base-public -- --dry-run

# Sync origin/base-v1 -> public/main as a single zero-history root commit
vp run sync:base-public

# Sync AND trigger a new public GitHub Release build (macOS, Linux, Windows, CLI)
vp run sync:base-public -- --release 2.1.58
```

`vp run sync:base-public` runs `node scripts/sync-base-public.ts --orphan`. It verifies that
`origin` points to `leonlufkin/base` and `public` points to `leonlufkin/base-public`, scans the
tracked tree at `origin/base-v1` for secrets (including values from
`~/.local/share/base-updates/publish-config.json`, tracked `.env` files, non-example
`workers.dev` token URLs, and stray `leonlufkin/code` references), creates a fresh root commit
with zero parents via `git commit-tree`, and force-with-lease updates `public/main` so the public
branch always has a single snapshot commit with no git history. Omit `--orphan` if you ever want an
incremental parented snapshot instead.

### Desktop nightly

```sh
vp run dist:desktop:base:nightly
```

This writes `release/Base-<version>-arm64.dmg` holding `Base (Nightly).app`. The version is
`<package version>-nightly.<YYYYMMDD>.<n>`, which is what makes the app name itself Nightly and use
the nightly state of the updater (which, with no feed, stays off). `--build-version` or
`T3CODE_DESKTOP_VERSION` overrides it.

Signing uses the one valid Apple Development identity in the
Keychain, or `T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY=<fingerprint>` when there are several. A stable
identity with the stable bundle identifier is what keeps one "Always Allow" on the Keychain prompt
valid across rebuilds; `=-` signs ad hoc and the prompt returns after each rebuild.

Run the build from a shell that does not export `ELECTRON_RUN_AS_NODE`. A shell started by the Code
desktop app does.

The build compiles the resource monitor with Cargo, which needs a toolchain that knows the 2024
edition (1.85 or newer). Where rustup's default is older, prefix the command with
`RUSTUP_TOOLCHAIN=stable`.

## iPhone and iPad

The mobile variants are `Base (Dev)`, `Base (Preview)`, and `Base`. Preview is the one to install
beside everything else:

```sh
cd apps/mobile
T3_PRODUCT_PROFILE=base vp run ios:preview
```

With only a Personal Team, add `T3CODE_IOS_PERSONAL_TEAM=1` and
`T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=<an identifier you control>`, as the
[mobile README](../../apps/mobile/README.md) describes. EAS profiles `base:development`,
`base:preview`, and `base:production` set the profile for cloud builds.

The note editor is a native module (`apps/mobile/modules/base-notes`), so an installed binary from
before it existed has to be rebuilt; an over-the-air update cannot add it. The module's Swift
library is a fork of the Swift Base app's `BaseNotes`. Its
[`UPSTREAM.md`](../../apps/mobile/modules/base-notes/UPSTREAM.md) records the commit it was taken
from, every upstream file changed here, and the command that compares it with a later commit.

The library's own tests run on a Mac without a simulator:

```sh
cd apps/mobile/modules/base-notes
CFFIXED_USER_HOME="$(mktemp -d)" swift test --scratch-path .build
```

`CFFIXED_USER_HOME` is needed because PencilKit writes its preferences when it loads and crashes in
a bare command-line process that has nowhere to put them.

### The SideStore release

The iPhone and iPad app that the Riad Apps source lists as **Base** is the production variant built
unsigned, with the bundle identifier `com.leonlufkin.base`. SideStore signs it on the device with
a Personal Team, so the build uses that team's reduced capabilities, and the identifier is the one
the Swift Base app had: an installed Base updates to it in place and keeps its slot among the three
apps a free account may install.

```sh
cd apps/mobile
export APP_VARIANT=production T3_PRODUCT_PROFILE=base EXPO_NO_DOTENV=1 \
  T3CODE_IOS_PERSONAL_TEAM=1 T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.leonlufkin.base
expo prebuild --platform ios --no-install
```

`pod install` cannot build the SSH module's `libssh2-iosx` dependency: that pod compiles libssh2
against the `openssl-iosx` pod, which ships one header. Both projects publish the binaries of the
same versions, so point CocoaPods at those before installing:

1. Download `ssh2.xcframework.zip` and `include.zip` from release `1.11.0.1` of
   `apotocki/libssh2-iosx`, and `ssl.xcframework.zip` and `crypto.xcframework.zip` from release
   `1.1.1w.3` of `apotocki/openssl-iosx`. Unpack each into a directory of its own as
   `frameworks/<name>.xcframework`, with libssh2's headers in `frameworks/Headers`.
2. Give each directory the project's podspec without `prepare_command`. In libssh2's, add
   `s.dependency "openssl-iosx", "1.1.1w.3"` and `s.libraries = "z"`. In OpenSSL's, keep
   `vendored_frameworks` and drop the header and `static_framework` lines: nothing in the app
   includes an OpenSSL header.
3. In `ios/Podfile`, inside `target 'Base'`, add `pod 'libssh2-iosx', :path => '<dir>'` and
   `pod 'openssl-iosx', :path => '<dir>'`, then run `pod install` in `ios`.
4. The SSH module imports libssh2 as the module `ssh2`. Write
   `ios/Pods/Headers/Public/libssh2-iosx/module.modulemap` naming the three headers:
   `module ssh2 [system] { header "libssh2.h" header "libssh2_publickey.h" header "libssh2_sftp.h" export * }`.

Build for a device without signing, with the same variables exported and Node 24 first on `PATH`,
then zip the app as `Payload/Base.app`:

```sh
xcodebuild -workspace ios/Base.xcworkspace -scheme Base -configuration Release \
  -destination generic/platform=iOS -derivedDataPath <dir> ARCHS=arm64 \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

The app's build number comes from `ios.buildNumber` in `app.config.ts`, not from Xcode's
`CURRENT_PROJECT_VERSION`. SideStore offers an update only when the version or build number in
the source changes, so set `CFBundleVersion` in the packaged `Info.plist` to a timestamp
(`yymmddHHMMSS`, as the earlier Base releases used) before zipping. The app is unsigned, so the
edit invalidates nothing.

To see the build start before publishing it, build the same configuration for
`generic/platform=iOS Simulator` with `CODE_SIGN_IDENTITY=-`. Signed ad hoc it reaches the
"No environments connected" screen; with signing off entirely the simulator's keychain refuses it
and the app stays on "Loading environments".

For a **private rollout**, keep the IPA off the public Riad Apps source and its public rolling
release. Send the verified IPA to the owner's devices with Taildrop, or stage it in their
personal iCloud Drive. On each device, download the file before enabling LocalDevVPN, then
install it with **SideStore → My Apps → +**. A successful file transfer is not an install receipt.

Only for a **public rollout**: upload the IPA to `leonlufkin/base-releases` tagged
`v<version>-<build>`, put that version first in the `Base` entry of `apps.json`, and push `main`
after the release is public. The rolling copies are `Base.ipa` in the `current` release of
`leonlufkin/riad-app-updates` and in iCloud Drive.

A device connected by cable installs it from the Mac. SideStore installs only through LocalDevVPN,
and a device runs one VPN at a time, so the install takes Tailscale down on that device for as
long as it lasts:

```sh
launch() { xcrun devicectl device process launch --device <id> --payload-url "$2" "$1"; }
launch com.jkcoxson.LocalDevVPN 'localdevvpn://enable'
launch com.SideStore.SideStore.<team> 'sidestore://install?url=<IPA URL>'
# once `devicectl device info apps` reports the new build:
launch com.jkcoxson.LocalDevVPN 'localdevvpn://disable'
```

Tailscale comes back by itself only where VPN On Demand is set up for it; elsewhere it has to be
switched on again in the Tailscale app.

An iPad that had the Swift Base app open keeps that app's window state, and with it the name of
SwiftUI's scene delegate. iPadOS restores the window with that delegate instead of this app's, so
the screen stays black and the app stops when it leaves the foreground. Deleting
`Library/Saved Application State/<bundle id>.savedState/KnownSceneSessions/data.data` from the
app's container while the app is not running clears it (`pymobiledevice3 apps rm`); the next
launch opens a new window with this app's delegate.

## Development

`T3_PRODUCT_PROFILE=base vp run dev` runs the server and web client as Base. In a worktree its
state goes to `<worktree>/.t3/leon-base`, beside Code's `<worktree>/.t3`, so the two never share a
development database.
