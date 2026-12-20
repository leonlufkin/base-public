import { NOTE_LIMITS, type NoteId } from "@t3tools/contracts";

/**
 * Reading and writing a note's content-addressed blobs over HTTP. The URLs
 * carry a short-lived credential: nothing here logs or stores one.
 */

/** A blob request the environment answered with an error, or that never reached it. */
export class NoteBlobError extends Error {
  override readonly name = "NoteBlobError";
  /** HTTP status, or null when the environment could not be reached. */
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

export type NoteBlobBytes = Uint8Array<ArrayBuffer>;

export async function sha256Hex(bytes: NoteBlobBytes): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The current grant of one kind for an environment. `baseUrl` is null until a
 * grant has arrived; `renew` asks for a new one and resolves with its URL, or
 * null when none came.
 */
export interface NoteBlobGrant {
  readonly baseUrl: () => string | null;
  readonly renew: () => Promise<string | null>;
}

function blobUrl(baseUrl: string, noteId: NoteId, digest: string): string {
  return `${baseUrl}/v1/notes/${noteId}/blobs/${digest}`;
}

/** One request under a grant; a refusal of the grant renews it once and tries again. */
async function withGrant(
  grant: NoteBlobGrant,
  request: (baseUrl: string) => Promise<Response>,
): Promise<Response> {
  const send = async (baseUrl: string) => {
    try {
      return await request(baseUrl);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
      throw new NoteBlobError("The environment could not be reached.", null);
    }
  };
  const first = grant.baseUrl() ?? (await grant.renew());
  if (first === null) throw new NoteBlobError("The environment has not granted access yet.", null);
  const response = await send(first);
  if (response.status !== 401) return response;
  const renewed = await grant.renew();
  if (renewed === null) throw new NoteBlobError("The environment refused access.", 401);
  return send(renewed);
}

/**
 * Stores a blob under its digest. Writing bytes the environment already holds
 * succeeds. The request is a POST: the environment answers browsers'
 * cross-origin GET and POST only, and takes a blob by either POST or PUT.
 */
export async function putNoteBlob(
  grant: NoteBlobGrant,
  noteId: NoteId,
  digest: string,
  bytes: NoteBlobBytes,
  signal?: AbortSignal,
): Promise<void> {
  if (bytes.byteLength > NOTE_LIMITS.maximumBlobBytes) {
    throw new NoteBlobError("The file is larger than a note can hold.", 413);
  }
  const response = await withGrant(grant, (baseUrl) =>
    fetch(blobUrl(baseUrl, noteId, digest), {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
      credentials: "omit",
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  if (!response.ok) {
    throw new NoteBlobError(
      `The environment did not store the file (${response.status}).`,
      response.status,
    );
  }
}

/** A blob's bytes, refused when larger than `maximumBytes` however the response describes itself. */
export async function getNoteBlob(
  grant: NoteBlobGrant,
  noteId: NoteId,
  digest: string,
  maximumBytes: number,
  signal?: AbortSignal,
): Promise<NoteBlobBytes> {
  const response = await withGrant(grant, (baseUrl) =>
    fetch(blobUrl(baseUrl, noteId, digest), {
      credentials: "omit",
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  if (!response.ok) {
    throw new NoteBlobError(
      response.status === 404
        ? "The environment does not hold this file."
        : `The environment did not return the file (${response.status}).`,
      response.status,
    );
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maximumBytes) {
    throw new NoteBlobError("The file is larger than this editor reads.", 413);
  }
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maximumBytes) {
      throw new NoteBlobError("The file is larger than this editor reads.", 413);
    }
    return new Uint8Array(buffer);
  }
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel();
      throw new NoteBlobError("The file is larger than this editor reads.", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type NotePictureType = "png" | "jpeg" | "heic";

export interface SniffedPicture {
  readonly type: NotePictureType;
  /** Pixel size from the file's header, null when this reader does not find it. */
  readonly size: { readonly width: number; readonly height: number } | null;
}

/** Pixels a picture may decode to; a larger one is refused before the browser allocates it. */
const NOTE_PICTURE_MAXIMUM_PIXELS = 64_000_000;

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function jpegSize(bytes: Uint8Array): SniffedPicture["size"] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  // Each segment is a marker and a big-endian length that counts itself; the
  // frame header (SOF0-SOF15, except the three that are not frames) has the size.
  while (offset + 9 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    const length = view.getUint16(offset + 2);
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

/**
 * What kind of picture these bytes are, by their signature: a file's name and
 * declared type are whatever the sender chose. Null for anything that is not
 * a PNG, JPEG or HEIC.
 */
export function sniffPicture(bytes: Uint8Array): SniffedPicture | null {
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    ascii(bytes, 1, 3) === "PNG" &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    if (ascii(bytes, 12, 4) !== "IHDR") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { type: "png", size: { width: view.getUint32(16), height: view.getUint32(20) } };
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { type: "jpeg", size: jpegSize(bytes) };
  }
  if (
    bytes.byteLength >= 12 &&
    ascii(bytes, 4, 4) === "ftyp" &&
    HEIC_BRANDS.has(ascii(bytes, 8, 4))
  ) {
    return { type: "heic", size: null };
  }
  return null;
}

export const PICTURE_TOO_LARGE_MESSAGE = `Pictures can be at most ${Math.floor(
  NOTE_LIMITS.maximumBlobBytes / (1024 * 1024),
)} MB.`;

/** Why a picture cannot be put on a page, or null when it can. */
export function pictureRefusal(bytes: Uint8Array): string | null {
  if (bytes.byteLength > NOTE_LIMITS.maximumBlobBytes) return PICTURE_TOO_LARGE_MESSAGE;
  const sniffed = sniffPicture(bytes);
  if (sniffed === null) return "Only PNG, JPEG and HEIC pictures can be added.";
  if (
    sniffed.size !== null &&
    (sniffed.size.width === 0 ||
      sniffed.size.height === 0 ||
      sniffed.size.width * sniffed.size.height > NOTE_PICTURE_MAXIMUM_PIXELS)
  ) {
    return "The picture's dimensions are too large to show.";
  }
  return null;
}
