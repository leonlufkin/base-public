import { NOTE_LIMITS } from "@t3tools/contracts";

import { pictureRefusal, sniffPicture, type NoteBlobBytes } from "./noteBlobs";

/** Decoded pictures kept at once; more than one page can hold, so drawing a page never evicts its own. */
const MAXIMUM_DECODED = NOTE_LIMITS.maximumPicturesPerPage + 32;
/** Bytes of added pictures that may wait for an upload at once. */
const MAXIMUM_HELD_BYTES = 160 * 1024 * 1024;

const MIME_TYPES = { png: "image/png", jpeg: "image/jpeg", heic: "image/heic" } as const;

type Entry =
  | { readonly status: "loading"; readonly settled: Promise<void> }
  | { readonly status: "ready"; readonly image: ImageBitmap }
  /** The bytes are not a picture this browser can show (HEIC outside Safari, a damaged file). */
  | { readonly status: "failed" };

/**
 * The decoded pictures and page renders of the open note, by digest. Bytes
 * from the environment are checked before the browser decodes them. Pictures
 * the owner adds also keep their bytes until a save has uploaded them.
 */
export class NotePictureCache {
  readonly #entries = new Map<string, Entry>();
  readonly #held = new Map<string, NoteBlobBytes>();
  readonly #listeners = new Set<() => void>();
  readonly #fetch: (digest: string) => Promise<NoteBlobBytes>;
  #disposed = false;

  /** `fetch` reads a blob of the open note from the environment. */
  constructor(fetch: (digest: string) => Promise<NoteBlobBytes>) {
    this.#fetch = fetch;
  }

  /** Called whenever a picture finishes loading, so canvases that drew its placeholder redraw. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** The decoded picture, or null while it loads or when it cannot be shown. Starts loading it. */
  get(digest: string): ImageBitmap | null {
    const entry = this.#entries.get(digest);
    if (entry === undefined) {
      void this.ensure(digest);
      return null;
    }
    if (entry.status !== "ready") return null;
    // Re-insert so the map's order is least recently used first.
    this.#entries.delete(digest);
    this.#entries.set(digest, entry);
    return entry.image;
  }

  /** True when the picture was loaded and this browser cannot show it. */
  failed(digest: string): boolean {
    return this.#entries.get(digest)?.status === "failed";
  }

  /** Resolves once the picture is decoded or known not to be showable. Never rejects. */
  ensure(digest: string): Promise<void> {
    const entry = this.#entries.get(digest);
    if (entry?.status === "loading") return entry.settled;
    if (entry !== undefined || digest.length === 0 || this.#disposed) return Promise.resolve();
    const held = this.#held.get(digest);
    const settled = (async () => {
      let image: ImageBitmap | null = null;
      try {
        image = await decodePicture(held ?? (await this.#fetch(digest)));
      } catch {
        image = null;
      }
      if (this.#disposed) {
        image?.close();
        return;
      }
      this.#entries.delete(digest);
      this.#entries.set(digest, image === null ? { status: "failed" } : { status: "ready", image });
      this.#evict();
      for (const listener of this.#listeners) listener();
    })();
    this.#entries.set(digest, { status: "loading", settled });
    return settled;
  }

  /** Forgets every failed load, so pictures are fetched again once the environment is back in reach. */
  retryFailed(): void {
    let forgot = false;
    for (const [digest, entry] of this.#entries) {
      if (entry.status !== "failed") continue;
      this.#entries.delete(digest);
      forgot = true;
    }
    if (forgot) for (const listener of this.#listeners) listener();
  }

  /**
   * Keeps the bytes of a picture the owner just added, until `release` after
   * its upload. False when too much is already waiting to be uploaded.
   */
  hold(digest: string, bytes: NoteBlobBytes): boolean {
    if (this.#held.has(digest)) return true;
    let total = bytes.byteLength;
    for (const value of this.#held.values()) total += value.byteLength;
    if (total > MAXIMUM_HELD_BYTES) return false;
    this.#held.set(digest, bytes);
    return true;
  }

  held(digest: string): NoteBlobBytes | undefined {
    return this.#held.get(digest);
  }

  /** Digests of added pictures no save has uploaded yet. */
  heldDigests(): ReadonlyArray<string> {
    return [...this.#held.keys()];
  }

  release(digest: string): void {
    this.#held.delete(digest);
  }

  /**
   * The picture as PNG bytes drawn from its decoded form, for when its
   * original bytes can no longer be had. Null when it was never decoded.
   */
  async reencode(digest: string): Promise<NoteBlobBytes | null> {
    await this.ensure(digest);
    const entry = this.#entries.get(digest);
    if (entry?.status !== "ready") return null;
    const canvas = document.createElement("canvas");
    canvas.width = entry.image.width;
    canvas.height = entry.image.height;
    canvas.getContext("2d")?.drawImage(entry.image, 0, 0);
    return canvasPngBytes(canvas);
  }

  dispose(): void {
    this.#disposed = true;
    for (const entry of this.#entries.values()) {
      if (entry.status === "ready") entry.image.close();
    }
    this.#entries.clear();
    this.#held.clear();
    this.#listeners.clear();
  }

  #evict(): void {
    let decoded = 0;
    for (const entry of this.#entries.values()) if (entry.status === "ready") decoded += 1;
    for (const [digest, entry] of this.#entries) {
      if (decoded <= MAXIMUM_DECODED) return;
      if (entry.status !== "ready") continue;
      entry.image.close();
      this.#entries.delete(digest);
      decoded -= 1;
    }
  }
}

/** Decodes checked picture bytes. Throws when they are refused or the browser cannot decode them. */
async function decodePicture(bytes: NoteBlobBytes): Promise<ImageBitmap> {
  const refusal = pictureRefusal(bytes);
  const sniffed = sniffPicture(bytes);
  if (refusal !== null || sniffed === null) throw new Error(refusal ?? "Not a picture.");
  return createImageBitmap(new Blob([bytes], { type: MIME_TYPES[sniffed.type] }));
}

/** A canvas as PNG bytes, null when the browser cannot encode it. */
export async function canvasPngBytes(canvas: HTMLCanvasElement): Promise<NoteBlobBytes | null> {
  const { promise, resolve } = Promise.withResolvers<Blob | null>();
  canvas.toBlob(resolve, "image/png");
  const blob = await promise;
  return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
}
