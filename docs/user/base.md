# Base: Library, Lab, and agents

**Library** puts handwritten **Notes** and the Markdown **Vault** under one heading. They still
use the same stores and detail views; nothing is moved, merged, or copied. Each needs a connected
environment that supports it.

**Lab → Aperture** shows runs from a configured training project without opening a thread. It reads
through your paired Base server; it does not give agents access to Aperture. See
[Aperture setup](aperture.md#browse-runs-in-lab).

Desktop **Home** keeps agent threads in view with Library previews when the window is wide enough.
On iPhone and iPad, switch between Code, Library, and Lab on Home.

## Keep a thread link beside a file

On desktop or web, right-click a web link in a message and choose **Pin to thread links**.
Open the right panel and choose **Links**. Selecting a pin opens it in a browser tab beside
your file tabs; selecting the same URL again switches to its open tab. Pinning alone does not
load the page or move anything in the conversation.

Pins belong to this thread and environment on this device. Closing a tab keeps its pin;
**Unpin** removes the pin without closing the tab. If the environment doesn't allow browser
preview, the list offers to open the link in your external browser instead.

For a black code background with VS Code's high-contrast syntax colours, choose
**Settings → Appearance → Code theme → VS Code Default High Contrast**. This changes the
code palette without changing the app's theme. Choose **Follow app theme** to switch back.

## Notes

A note has pages you write on and a pane of typed Markdown. Write on iPhone or iPad with a finger
or Apple Pencil; on desktop or web, with a mouse, trackpad, or pen tablet. A note written on one
device opens and can be edited on the others.

- **Tools** are in the top bar: pen, pencil, highlighter, eraser, lasso, and pan. Keys `P`, `N`,
  `H`, `E`, and `L` pick them; hold Space to pan. The eraser removes whole strokes or just what it
  touches. Lasso a selection to move, recolour, duplicate, or delete it.
- **Pages** can be added, duplicated, reordered, and given their own paper and line spacing.
  Pictures can be dropped, pasted, or picked onto a page and then moved and resized.
- **Saving is automatic.** The top bar says when a note is saved, saving, or waiting for a
  connection. Ink you draw while offline is kept on the device and sent when the connection returns.
- **Two devices, one note.** If a note was changed elsewhere while you were editing it, your version
  is kept as a second note named _(conflict copy)_. Nothing is merged and nothing is discarded.
- A page written on an iPhone or iPad before ink could be edited elsewhere shows as an image on
  desktop. Open that note once in the iPhone or iPad app and its pages become editable everywhere.

**Write on a PDF.** On an iPhone or iPad, **Import PDF or Notability** in the notes library also
takes a PDF. Each of its pages becomes a page of a new note, at the PDF page's size, with the PDF
drawn under the ink. The PDF image is part of the page: it cannot be moved or removed on its own,
and it goes only when the page is deleted. A note holds at most 200 pages; a longer PDF is cut there
and the library says so. Desktop and web show and annotate these notes but do not import PDFs.

The highlighter knows where the PDF's lines of text are. A highlighter stroke drawn along a line
becomes a straight band over exactly that line, cut to where the line starts and ends; a stroke that
is slanted, vertical, or mostly beside the text stays as drawn. A scanned PDF has no text to find,
so its highlighting stays freehand.

**Hand a note to an agent** with **Hand off**: write what you want done, then pick an existing
thread or a project to start a new one in. The agent gets your instruction, the typed text, and an
image of each page, and is told to read the images: recognised handwriting is only a hint.

**Export to vault** writes the note into a vault as a Markdown file with an image of each page.
Exporting the same note again replaces that file.

Agents can list notes, read one, and replace a note's typed text through the `notes_*` tools. A
thread that is only allowed to plan, or that needs approval for edits, cannot replace the text. An
outside agent you approved as read-only cannot use these tools at all.

Handing a note off from an iPhone or iPad needs a device that may operate threads. A device paired
without that still syncs its notes and is offered no thread to hand them to.

## Vault

A vault is a project that holds Markdown notes, such as an Obsidian vault. Open **Vault** and mark a
project as a vault, or add the folder. It stays an ordinary project: threads, file mentions, and
checkpoints work in it as anywhere else. Obsidian can keep using the same folder.

- The editor edits the file's exact text, so front matter, LaTeX, wiki links, and callouts are never
  rewritten. Switch between source, split, and preview with `mod+E`. `mod+P` opens a note by title.
  The vault saves a moment after you stop typing. By default `mod+S` toggles Base’s main sidebar;
  rebind it under **Settings → Keybindings**.
- `[[` completes note titles. In the preview, wiki links and links to other notes open them. The
  right pane lists what links here, what this note links to, and its tasks.
- If a file changes on disk while you have unsaved edits, because an agent or Obsidian wrote it, a
  banner lets you compare, keep yours, take theirs, or save yours as a copy.
- Deleting moves the file to the vault's `.trash` folder. Renaming does not rewrite links in other
  notes.
- **Ask an agent about this note** starts a thread in the vault's project with the note attached.

Agents can list, search, read, and write vault notes through the `vault_*` tools. A thread that is
only allowed to plan, or that needs approval for edits, cannot write, and only a full-access thread
can write to a vault that is not its own project. An outside agent you approved as read-only cannot
use these tools at all.

## GPU status and usage in the sidebar

The top of the sidebar shows each GPU machine's free and total GPUs, and each provider account's
tightest weekly limit (or its tightest other limit if it has no weekly one). Hover a
machine for its mean power draw, how long it has had a free GPU, who is running on it, and each
GPU's use, memory, and power. On an iPhone or iPad, tap a machine for the same facts without the
line per GPU. Select a limit to open **Usage**.

Base estimates whether a GPU is free from the measurements the card reports. Look for under 5%
utilization, under 1 GiB of memory and under 100 W. On smaller cards, memory must also be below
one eighth of capacity and power below one quarter of the card's power limit when available.
A machine is green when it has had a free GPU for at least half an hour, red when one is free right
now, and yellow when none is free but one has memory or power to spare. The half hour is counted
from when the server first saw the GPU free, so it starts over when the server restarts.

The numbers come from `nvidia-smi`, read about twice a minute while a client is showing the strip.
A server on a machine with GPUs shows that machine with nothing to set. To show other machines,
open **Settings → General → Base → GPU hosts** on the environment that will make the SSH
connections. Enter SSH aliases or destinations separated by commas, for example
`workstation, alex@trainer, gpu.example.org:2222, alex@lab:2201`. Omit the user or port to use
the server account's SSH defaults. For IPv6, jump hosts, or a different key, set up an SSH alias.
First connect once from that environment's terminal to verify the host key. Base runs
`nvidia-smi` without prompting for passwords. Clear the field to stop remote monitoring. With no
local NVIDIA GPUs or listed hosts, the strip is hidden.

To show HPC Service Unit balances and Slurm queue status (such as TAMU ACES / ACCESS allocations)
under the token bars, open **Settings → General → Base → SU credit hosts** and enter SSH aliases or
destinations like `aces` or `user@host:2222`, separated by commas or spaces. Base reads `myproject -m`
and `squeue` every minute over SSH without prompting for passwords, shows the rounded SU balance
beside running/queued job counts and expected wait time (using your queued jobs or the general GPU
queue when none are queued), and automatically runs `~/.ssh/<host>_cert.sh renew` when present,
flagging `re-auth` only on authentication failure. Clear the field to hide the strip.

On desktop, Base checks the primary environment first, then the other connected environments.
It displays the first one that actually monitors GPUs (and independently, the first one monitoring
SU credit hosts). If your laptop is paired to a Mac mini
that monitors the cluster, leave the laptop's GPU hosts empty to use the mini's readings and SSH
configuration. On mobile, select **All environments** to find the first connected computer with
GPU or SU credit readings, or select one computer to see only its status and subscription accounts.

## Seeing Code's threads in Base

Base starts with no threads of its own. To read the threads you have in Code without copying
them, add Code's server to Base as a second environment that may only read:

```sh
t3 pair --label "Base, read-only" \
  --scope orchestration:read --scope filesystem:read \
  --scope terminal:read --scope diagnostics:read
```

The command prints an app link for Code. Change its scheme from `t3code` to `leon-base`, open
it, and confirm in Base. Code's projects and threads then appear in Base's sidebar and on Home, and
follow Code live. Base cannot send, stop, or edit anything there: Code's server refuses it. Code
has to be running; remove the environment in **Settings → Connections** on either side to undo it.

A Code server on another machine is added the same way. Run `pair` with the same scopes on that
machine, with the server's own state directory, and put the address your Code app already uses
for it in the link in place of the loopback one the command prints:

```
leon-base://pair?pairingUrl=<URL-encoded https://HOST:PORT/pair#token=TOKEN>
```

## Working in Base and leaving Code read-only

The threads stay on Code's server, and Code still has to run to serve them. What changes is which
app may write to them. The switch has three parts, and each is undone on its own.

1. **Base may write.** Pair Base again with no `--scope`, which grants what a client normally gets:
   sending, stopping, approvals, files, terminals. The new pairing replaces the read-only one in
   Base. The old session stays valid on the server until it is revoked: find it with
   `t3 auth session list` and remove it with `t3 auth session revoke <id>`.
2. **Code's own window may only read.** Add this to `desktop-settings.json` in Code's state
   directory (`~/.t3/userdata`), then quit and reopen Code:

   ```json
   { "localEnvironmentAccess": "read-only" }
   ```

   Code's server then gives the window a session that can read and nothing else, so it shows every
   thread and refuses to send, stop, rename, or change settings. Reopening Code restarts its
   server, which stops the chats that are running: do it when none is. Any other value, or a Code
   build from before this setting, leaves the window with full access and says nothing.

3. **Code's other servers.** A server Code reaches by pairing keeps the access it was paired with.
   Pair Code with it again using the four read scopes above, and revoke the earlier session there.

To go back, remove the line from `desktop-settings.json` and reopen Code. That needs neither app
to be working, only a text editor.

## Base on an iPhone or iPad

The app on a device runs no server. Notes, the vault, and the GPU strip come from the Base server
on the Mac, so the device pairs with that one first. Publish it to the tailnet and get a link:

```sh
~/.t3/leon-base/bin/t3-base pair --tailscale --tailscale-serve-port 8444 --label "Base (iPhone)"
```

Port 8444 is given in case T3 Code's server on the same Mac already holds 8443, the default;
without Code, leave `--tailscale-serve-port` out. The mapping is reachable from the tailnet only and outlasts restarts; `tailscale serve --https=8444 off`
removes it. The command needs `tailscale` on its `PATH`.

Open the printed app link on the device. The app asks to review the request, fills in the host and
code, and pairs on **Add environment**. A link works once, so each device needs its own, and the
device must be on the tailnet.

Code's servers are added to the device the same way, with the read-only scopes above and the
`leon-base://pair?pairingUrl=` link.
