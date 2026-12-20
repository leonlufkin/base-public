# Base surfaces

The `base` product profile adds three surfaces beside agent threads: handwritten notes, a Markdown
vault, and cluster GPU status. The environment owns all three, like everything else. This page
records the decisions that span the server, the web client, and the Swift note editor.

## Who shows them

Every server carries the services and advertises `notes`, `vault`, `gpuStatus`, and `suCredits`
in its environment descriptor. Clients show the surfaces when their own build profile is `base` and the
environment advertises the capability. The other profiles never show them, and a `base` client
connected to an older server hides them instead of calling methods that do not exist.

## Notes

A note is typed Markdown plus pages. The contract is
[`baseNotes.ts`](../../packages/contracts/src/baseNotes.ts); its encoded form is the JSON the Swift
editor (`BaseNotes`) already reads and writes, snake_case keys included, and the server stores that
JSON unchanged. Page content lives in content-addressed blobs named by SHA-256.

Two devices that edit the same note are told apart by revision. A write names the revision it was
edited from; the server refuses it when it holds another and returns what it holds. Clients keep
the refused edit as a conflict copy. Nothing merges notes.

### Ink has an open form and a PencilKit cache

`PKDrawing` data can only be read where PencilKit exists, and a desktop must be able to edit ink.
So the page's ink of record is `ink_sha256`, a [`base-ink`](#the-base-ink-document) document any
client can draw. `drawing_sha256` is PencilKit's own data for the same strokes, kept because
loading it is faster on an iPad than rebuilding it.

- A PencilKit client writes both on every save, the ink document derived from the drawing.
- A client without PencilKit writes the ink document and clears `drawing_sha256`.
- A PencilKit client that finds ink without a drawing builds the drawing in memory and caches it by
  the ink digest. It does not commit a revision for that: opening a note must never create a
  conflict with a desktop that is still editing it.
- A page with a drawing and no ink was written before ink documents existed. Only a PencilKit client
  can convert it; elsewhere it shows as its rendered image and is not editable until one has.

`image_sha256` is a PNG of the whole page (paper, pictures, ink) from whichever client saved last.
Agents and lists read it, so every client that changes a page writes it.

### Pages from a PDF

A PDF page becomes an ordinary page with two optional fields; no client needs a PDF renderer to show
or annotate it.

- `backdrop_picture_id` names one of the page's `pictures`: a JPEG of the PDF page, at most 2400
  pixels on its longer side, framed over the whole page. Every client draws it under the other
  pictures, never lets the picture tools select, move or delete it, and gives a duplicated page the
  copy's id. The server refuses an id that names no picture of the page.
- `text_lines` are the boxes of the PDF's lines of text in page points, top-left origin, top to
  bottom, at most 600. The server checks each is finite and inside the page. They are found once, at
  import, from PDFKit's line selections; nothing changes them afterwards.

Only the iPhone and iPad app imports PDFs (PDFKit). A page is the PDF page's shown size, its crop
box turned by its rotation, scaled down when its longer side exceeds 2000 points.

A highlighter stroke snaps to a text line by one rule, implemented in
`packages/shared/src/baseInk/textLineSnap.ts` and `NoteTextLineSnap.swift`: the line holding the
stroke's mean height (or the nearest within 0.6 line heights), a stroke at least a line height long
and no taller than 1.5 line heights or 0.35 of its length, with at least half its length over the
line. The stroke is replaced by a straight one along the line's centre, a line height wide, clipped
to the line, as one undo step.

### The base-ink document

UTF-8 JSON:

```json
{
  "format": "base-ink",
  "version": 1,
  "strokes": [
    {
      "id": "8c1f…",
      "ink": "pen",
      "color": [0, 0, 0, 1],
      "created": 1795000000000,
      "points": [120.5, 88.25, 0, 4, 4, 1, 1, 0, 1.5708, "…"]
    }
  ]
}
```

| Field       | Meaning                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | Lowercase UUID, stable while the stroke exists.                                                                                                                     |
| `ink`       | A `PKInkingTool.InkType` name: `pen`, `pencil`, `marker`, `monoline`, `fountainPen`, `watercolor`, `crayon`. A reader draws a name it does not know as `pen`.       |
| `color`     | sRGB red, green, blue, alpha, each 0 to 1.                                                                                                                          |
| `created`   | Milliseconds since 1970 (`PKStrokePath.creationDate`).                                                                                                              |
| `points`    | Control points, nine numbers each: `x`, `y`, `timeOffset` (seconds), `width`, `height`, `opacity`, `force`, `azimuth`, `altitude`. Page points, origin top left.    |
| `transform` | Optional `[a, b, c, d, tx, ty]` applied to the path. Absent is identity.                                                                                            |
| `seed`      | Optional `PKStroke.randomSeed`, which fixes the grain of textured inks.                                                                                             |
| `ranges`    | Optional visible parameter ranges `[[from, to], …]` after part of the stroke was erased, in control-point units (`PKStroke.maskedPathRanges`). Absent is all of it. |

Strokes are in drawing order, bottom first. Numbers are finite; coordinates carry at most two
decimals and the rest at most four.

The control points are those of a uniform cubic B-spline, which is what `PKStrokePath` is: with
control points P₀ … Pₙ the curve passes through (Pᵢ₋₁ + 4Pᵢ + Pᵢ₊₁) / 6 at parameter i and
through P₀ and Pₙ at its ends, where it reflects the control polygon. Every per-point value is
interpolated along the curve the same way. Storing control points instead of points on the curve is
what makes the conversion to and from PencilKit exact.

`width` is PencilKit's point size, not the width of the line on the page. A pen draws
2 × (width − 2) points wide for widths from 2 up and nothing below. A marker draws
0.487 × width − 0.14. These were measured from `PKDrawing.image`; the Swift importer's
`NotabilityInk.pointSize` holds the measurement. A renderer outside PencilKit applies them, and an
editor outside PencilKit inverts them when it creates points, so a line looks the same width on
every device.

### HTTP access

Blobs and the routes the Swift sync engine speaks are HTTP, under a path that carries a short-lived
grant: `notes.createAccessGrant` returns `basePath`, and a blob is at
`<basePath>/v1/notes/<noteId>/blobs/<sha256>`. A grant in the path works where headers cannot be
set: an `<img>`, a React Native image, and a native `URLSession` that cannot produce DPoP proofs.
It is a bearer credential, so clients do not log or share these URLs, and the server keeps the
routes out of its traces and its HTTP log.

A grant is for `read`, `write` or `handoff`, each including the ones before it. What a session may
ask for follows its scopes: `filesystem:read` for any grant, `filesystem:write` to write, and
`orchestration:operate` as well for `handoff`, because handing a note to a thread starts agent
work. Like an asset URL, a grant is not bound to the session that asked for it: revoking that
session does not end a grant already issued, which expires on its own within the hour.

The Swift client uploads a blob with `PUT`. A browser on another origin cannot: the server's CORS
policy for browsers allows only `GET` and `POST`, so the blob route takes `POST` as well.

### Handoff

Handing a note to an agent materialises that revision as a directory the agent can read (`note.md`,
`pages/page-NNN.png`, `manifest.json`), then sends one message to a thread: the owner's
instruction, the directory, the page files, and the typed text. The agent is told to read the page
images. Recognised handwriting is a convenience; the ink is the source.

## Vault

A vault is an ordinary project that the `vaultProjectIds` setting names. Threads, file mentions,
checkpoints and asset URLs therefore work in a vault with no code of their own. `vault.*` adds
only what Markdown notes need: an index of notes and tasks, link resolution and backlinks, and
writes that carry the revision they were edited from so a change made by an agent or by Obsidian is
never overwritten silently.

## GPU status

The server reads GPUs with `nvidia-smi`: on its own machine when that has it, and over SSH on each
host the `gpuMonitorHosts` setting names. It reads only while a client is subscribed, and pushes one
status per read; there is no request that forces a read. A host that could not be read is a node
marked failed beside the others, not a failed read.

One command per machine prints the GPUs and the account behind each compute process. Free, spare
and the node's state are derived on the server from those numbers, and how long a GPU has been free
is kept in memory from the reads the server has made. The SSH command runs with `BatchMode`, so it
fails rather than waits for a prompt nobody can answer. The server validates `[user@]host[:port]`
independently of the client, separating the numeric port from the quoted destination. The full
target identifies the node: one host can expose several machines through forwarded ports.
One connection per target is kept open and shared by the reads that
follow (`ControlMaster`, with its socket in `~/.ssh`): a host reached through a relay or a proxy
command takes seconds to connect to, and reading several such hosts at once every half minute
timed out often enough to show them as failed.

Reading over SSH is for machines that run no server with this feature. The strip shows one
environment's status, the primary one first, so a GPU machine's own server is only seen by a client
whose strip is on that environment; the client does not yet merge several environments' nodes.

## SU credits

`SuCreditsService` follows the same subscriber-gated SSH pattern as `GpuStatusService`, running
`myproject -m` locally on non-macOS hosts that have it and over SSH on each host in
`suCreditHosts`. It polls every five minutes with `ControlPersist=360` so relayed cluster
connections stay warm between polls, and also reacts immediately to `ServerSettings` changes while
a subscriber listens.
