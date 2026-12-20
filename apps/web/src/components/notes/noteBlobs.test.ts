import { NOTE_LIMITS, NoteId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  NoteBlobError,
  getNoteBlob,
  pictureRefusal,
  putNoteBlob,
  sha256Hex,
  sniffPicture,
  type NoteBlobGrant,
} from "./noteBlobs";

const noteId = NoteId.make("11111111-1111-4111-8111-111111111111");
const digest = "a".repeat(64);

function png(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
  // SOI, an APP0 segment of 16 bytes, then a baseline frame header.
  const bytes = new Uint8Array(2 + 18 + 19);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], 20);
  const view = new DataView(bytes.buffer);
  view.setUint16(25, height);
  view.setUint16(27, width);
  return bytes;
}

function heic(brand: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(16);
  bytes.set([0, 0, 0, 0x18, ...Array.from(`ftyp${brand}`, (letter) => letter.charCodeAt(0))]);
  return bytes;
}

function grantOf(urls: Array<string | null>): NoteBlobGrant & { renewals: number } {
  const state = {
    renewals: 0,
    baseUrl: () => urls[0] ?? null,
    renew: async () => {
      state.renewals += 1;
      urls.shift();
      return urls[0] ?? null;
    },
  };
  return state;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sha256Hex", () => {
  it("is the lowercase hex digest", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("sniffPicture", () => {
  it("reads a PNG's size from its header", () => {
    expect(sniffPicture(png(640, 480))).toEqual({ type: "png", size: { width: 640, height: 480 } });
  });

  it("reads a JPEG's size from its frame header", () => {
    expect(sniffPicture(jpeg(1024, 768))).toEqual({
      type: "jpeg",
      size: { width: 1024, height: 768 },
    });
  });

  it("recognises HEIC by its brand and other containers as nothing", () => {
    expect(sniffPicture(heic("heic"))).toEqual({ type: "heic", size: null });
    expect(sniffPicture(heic("isom"))).toBeNull();
  });

  it("goes by content, not by what a file claims to be", () => {
    expect(sniffPicture(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffPicture(new Uint8Array(0))).toBeNull();
    const truncated = jpeg(10, 10).slice(0, 22);
    expect(sniffPicture(truncated)).toEqual({ type: "jpeg", size: null });
  });
});

describe("pictureRefusal", () => {
  it("accepts an ordinary picture", () => {
    expect(pictureRefusal(png(640, 480))).toBeNull();
    expect(pictureRefusal(heic("mif1"))).toBeNull();
  });

  it("refuses other files, empty pictures and ones too large to decode or store", () => {
    expect(pictureRefusal(new Uint8Array(64))).toMatch(/PNG, JPEG and HEIC/);
    expect(pictureRefusal(png(0, 10))).toMatch(/dimensions/);
    expect(pictureRefusal(png(100_000, 100_000))).toMatch(/dimensions/);
    expect(pictureRefusal(new Uint8Array(NOTE_LIMITS.maximumBlobBytes + 1))).toMatch(/at most/);
  });
});

describe("blob requests", () => {
  it("posts bytes to the blob's address under the grant", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await putNoteBlob(grantOf(["https://env/grant-1"]), noteId, digest, png(1, 1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://env/grant-1/v1/notes/${noteId}/blobs/${digest}`);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/octet-stream");
  });

  it("renews a refused grant once and tries again", async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const grant = grantOf(["https://env/old", "https://env/new"]);
    await putNoteBlob(grant, noteId, digest, png(1, 1));
    expect(grant.renewals).toBe(1);
    expect(fetchMock.mock.calls[1]![0]).toContain("https://env/new/");
  });

  it("fails when the renewed grant is refused too, without a third request", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const grant = grantOf(["https://env/old", "https://env/new"]);
    await expect(putNoteBlob(grant, noteId, digest, png(1, 1))).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports an unreachable environment without a status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const failure = await putNoteBlob(grantOf(["https://env/g"]), noteId, digest, png(1, 1)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(NoteBlobError);
    expect(failure).toMatchObject({ status: null });
  });

  it("waits for a grant that has not arrived", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", fetchMock);
    const bytes = await getNoteBlob(grantOf([null, "https://env/g"]), noteId, digest, 10);
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });

  it("refuses a body larger than the caller reads, whatever its declared length", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array(64))),
    );
    await expect(getNoteBlob(grantOf(["https://env/g"]), noteId, digest, 16)).rejects.toMatchObject(
      { status: 413 },
    );
  });

  it("names a blob the environment does not hold", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    await expect(getNoteBlob(grantOf(["https://env/g"]), noteId, digest, 16)).rejects.toMatchObject(
      { status: 404 },
    );
  });

  it("never sends a file larger than a note can hold", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      putNoteBlob(
        grantOf(["https://env/g"]),
        noteId,
        digest,
        new Uint8Array(NOTE_LIMITS.maximumBlobBytes + 1),
      ),
    ).rejects.toBeInstanceOf(NoteBlobError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
