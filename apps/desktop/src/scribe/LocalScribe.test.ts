// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeFS from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { checkScribeReady, transcribeScribeAudio } from "./LocalScribe.ts";

// Only the loopback wire is real. No tests consult the user's Applications
// folder or LaunchServices, launch an app, or connect to Scribe's port.
const wire = vi.hoisted(() => ({ port: 0, calls: 0 }));
const launch = vi.hoisted(() => ({
  execute:
    vi.fn<
      (
        file: string,
        args: string[],
        options: { signal: AbortSignal },
        done: (err: Error | null, stdout: string) => void,
      ) => void
    >(),
  access: vi.fn<typeof NodeFS.access>(),
}));

vi.mock("node:child_process", () => ({ execFile: launch.execute }));
vi.mock(import("node:fs/promises"), async (original) => ({
  ...(await original()),
  access: launch.access,
}));
vi.mock(import("node:http"), async (original) => {
  const http = await original();
  return {
    ...http,
    request: (
      options: NodeHttp.RequestOptions,
      callback: (response: NodeHttp.IncomingMessage) => void,
    ) => {
      expect(options.hostname).toBe("127.0.0.1");
      expect(options.port).toBe(8739);
      wire.calls++;
      return http.request({ ...options, port: wire.port }, callback);
    },
  } as typeof http;
});

let reply: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => void;
const server = NodeHttp.createServer((req, res) => reply(req, res));
const minimum = new ArrayBuffer(9_600);
const signal = new AbortController().signal;
const health = "Scribe mobile transcription ready.\n";

async function listen() {
  const ready = Promise.withResolvers<void>();
  server.once("error", ready.reject);
  server.listen(0, "127.0.0.1", ready.resolve);
  try {
    await ready.promise;
  } finally {
    server.off("error", ready.reject);
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  wire.port = address.port;
}

async function stop() {
  if (!server.listening) return;
  const closed = Promise.withResolvers<void>();
  server.close((error) => (error ? closed.reject(error) : closed.resolve()));
  server.closeAllConnections();
  await closed.promise;
}

describe("local Scribe", () => {
  beforeEach(async () => {
    wire.calls = 0;
    launch.execute.mockReset().mockImplementation((_file, _args, _options, done) => {
      done(new Error("Unexpected LaunchServices call"), "");
    });
    launch.access.mockReset().mockResolvedValue(undefined);
    reply = (req, res) => {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(req.method === "GET" ? health : "Montréal.");
    };
    await listen();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await stop();
  });

  it("shares Scribe without launching anything and sends only the original PCM bytes", async () => {
    const expected = new Uint8Array(minimum.slice(0));
    expected.set([0x80, 0xff, 0x34, 0x12]);
    const requests: {
      method: string | undefined;
      path: string | undefined;
      headers: NodeHttp.IncomingMessage["headers"];
      body: Buffer;
    }[] = [];
    reply = (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push({
          method: req.method,
          path: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(req.method === "GET" ? health : " Montréal. \n");
      });
    };
    await checkScribeReady();
    await expect(transcribeScribeAudio(expected.buffer, signal)).resolves.toBe("Montréal.");
    expect(requests).toMatchObject([
      { method: "GET", path: "/v1/health", body: Buffer.alloc(0) },
      { method: "GET", path: "/v1/health", body: Buffer.alloc(0) },
      {
        method: "POST",
        path: "/v1/transcriptions",
        headers: { "content-type": "audio/L16; rate=16000; channels=1", "content-length": "9600" },
        body: Buffer.from(expected),
      },
    ]);
    expect(requests[2]?.headers["transfer-encoding"]).toBeUndefined();
    expect(launch.execute).not.toHaveBeenCalled();
  });

  it("rejects invalid samples before opening a socket", async () => {
    await expect(transcribeScribeAudio(new ArrayBuffer(9_598), signal)).rejects.toThrow(
      /too short/i,
    );
    await expect(transcribeScribeAudio(new ArrayBuffer(9_601), signal)).rejects.toThrow(
      /complete PCM16/,
    );
    await expect(transcribeScribeAudio(new ArrayBuffer(2_880_002), signal)).rejects.toThrow(
      /too long/i,
    );
    expect(wire.calls).toBe(0);
  });

  it("aborts a stalled health response at its deadline", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    try {
      reply = () => deadline.abort();
      await expect(checkScribeReady()).rejects.toThrow(/timed out/i);
      expect(timeout).toHaveBeenCalledWith(3_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it("coalesces cold starts and launches Scribe without an open or activate command", async () => {
    await stop();
    launch.execute.mockImplementation((file, _args, _options, done) => {
      if (file === "/usr/bin/lsappinfo") done(null, "");
      else
        void listen().then(
          () => done(null, ""),
          (error: Error) => done(error, ""),
        );
    });
    await Promise.all([checkScribeReady(), checkScribeReady()]);
    expect(launch.execute.mock.calls.map(([file, args]) => [file, args])).toEqual([
      ["/usr/bin/lsappinfo", ["find", "bundleID=com.leonlufkin.scribe"]],
      [
        "/usr/bin/osascript",
        [
          "-e",
          "on run argv\nlaunch application (item 1 of argv)\nend run",
          NodePath.join(NodeOS.homedir(), "Applications/Scribe.app"),
        ],
      ],
    ]);
    expect(wire.calls).toBe(2);
  });

  it("does not reopen a running app whose service is still starting", async () => {
    await stop();
    const lookedUp = Promise.withResolvers<void>();
    launch.execute.mockImplementation((_file, _args, _options, done) => {
      done(null, "ASN:0x0-0x1234-Scribe:");
      lookedUp.resolve();
    });
    const cancel = new AbortController();
    const keepWaiting = checkScribeReady();
    const cancelled = checkScribeReady(cancel.signal);
    await lookedUp.promise;
    cancel.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await listen();
    await keepWaiting;
    expect(launch.execute.mock.calls.map(([file]) => file)).toEqual(["/usr/bin/lsappinfo"]);
    expect(launch.access).not.toHaveBeenCalled();
  });

  it("distinguishes missing installation from unavailable model without sending audio", async () => {
    reply = (_, res) => {
      res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("Scribe model unavailable: private-path");
    };
    await expect(transcribeScribeAudio(minimum, signal)).rejects.toThrow(
      /local speech model is unavailable/i,
    );
    expect(wire.calls).toBe(1);
    expect(launch.execute).not.toHaveBeenCalled();
    await stop();
    launch.access.mockRejectedValue(new Error("Missing"));
    launch.execute.mockImplementation((_file, _args, _options, done) => done(null, ""));
    await expect(checkScribeReady()).rejects.toThrow(/install Scribe in your Applications folder/i);
    expect(launch.execute.mock.calls.map(([file]) => file)).toEqual(["/usr/bin/lsappinfo"]);
  });

  it("bounds startup even when LaunchServices reports a running app with no listener", async () => {
    await stop();
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 15_000 ? deadline.signal : timeout(ms),
    );
    launch.execute.mockImplementation((_file, _args, _options, done) => {
      done(null, "ASN:0x0-0x1234-Scribe:");
      deadline.abort();
    });
    await expect(checkScribeReady()).rejects.toThrow(
      /did not start its local transcription service/i,
    );
  });

  it("waits for a loading model instead of reporting a port conflict", async () => {
    let posts = 0;
    reply = (req, res) => {
      if (wire.calls === 1) {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Scribe is still preparing its speech model.\n");
        return;
      }
      if (req.method === "POST") posts++;
      res.setHeader("Content-Type", "text/plain");
      res.end(req.method === "GET" ? health : "Warm");
    };
    await expect(transcribeScribeAudio(minimum, signal)).resolves.toBe("Warm");
    expect(posts).toBe(1);
    expect(wire.calls).toBe(3);
    expect(launch.execute).not.toHaveBeenCalled();
  });

  it("bounds the wait for a model that never loads, without sending audio", async () => {
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 120_000 ? deadline.signal : timeout(ms),
    );
    reply = (req, res) => {
      expect(req.method).toBe("GET");
      if (wire.calls === 2) deadline.abort();
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Scribe is still preparing its speech model.\n");
    };
    await expect(transcribeScribeAudio(minimum, signal)).rejects.toThrow(
      /^Scribe is still preparing its speech model\. Try again in a moment\.$/,
    );
    expect(wire.calls).toBe(2);
    expect(launch.execute).not.toHaveBeenCalled();
  });

  it("recovers if Scribe quits after the probe but before accepting the POST", async () => {
    let posts = 0;
    reply = (req, res) => {
      if (req.method === "GET" && wire.calls === 1) server.close();
      if (req.method === "POST") posts++;
      res.setHeader("Content-Type", "text/plain");
      res.end(req.method === "GET" ? health : "Recovered");
    };
    launch.execute.mockImplementation((file, _args, _options, done) => {
      if (file === "/usr/bin/lsappinfo") done(null, "");
      else
        void listen().then(
          () => done(null, ""),
          (error: Error) => done(error, ""),
        );
    });
    await expect(transcribeScribeAudio(minimum, signal)).resolves.toBe("Recovered");
    expect(posts).toBe(1);
  });

  it.each(["disconnect", "cancel"] as const)(
    "does not replay a submitted POST on %s",
    async (mode) => {
      const cancel = new AbortController();
      let posts = 0;
      reply = (req, res) => {
        if (req.method === "GET") {
          res.setHeader("Content-Type", "text/plain");
          res.end(health);
        } else {
          posts++;
          if (mode === "disconnect") req.socket.destroy();
          else cancel.abort();
        }
      };
      await expect(transcribeScribeAudio(minimum, cancel.signal)).rejects.toThrow(
        mode === "disconnect" ? /interrupted/i : /abort/i,
      );
      expect(posts).toBe(1);
      expect(wire.calls).toBe(2);
      expect(launch.execute).not.toHaveBeenCalled();
    },
  );

  it("points to saved dictation without exposing job details or resending audio", async () => {
    const methods: Array<string | undefined> = [];
    reply = (req, res) => {
      methods.push(req.method);
      const probe = req.method === "GET";
      res.writeHead(probe ? 200 : 500, { "Content-Type": "text/plain" });
      res.end(
        probe
          ? health
          : "All 3 isolated decoder attempts failed for saved dictation private-id. Decoder chunk 1 contained speech but returned no transcript.",
      );
    };
    const failure = transcribeScribeAudio(minimum, signal);
    await expect(failure).rejects.toThrow(/saved your recording.*retry saved dictation/i);
    await expect(failure).rejects.not.toThrow(/private-id|microphone/i);
    expect(methods).toEqual(["GET", "POST"]);
  });

  it.each([
    [422, "server detail", /no speech/i],
    [
      500,
      "Decoder chunk 1 contained speech but returned no transcript.",
      /model returned no words/i,
    ],
    [500, "private-path", /local decoder failed/i],
    [500, "No complete local WhisperKit model is installed on this Mac.", /local speech model/i],
    [200, "  \n", /no speech/i],
    [307, "", /did not respond as Scribe/i],
    [503, "Scribe is still preparing its speech model.", /still preparing/i],
    [200, Buffer.alloc(65_537), /too much text/i],
    [200, Buffer.from([0xff]), /valid UTF-8/i],
  ] as const)(
    "handles response case %# without redirecting or relaunching",
    async (status, body, error) => {
      reply = (req, res) => {
        if (req.method === "GET") {
          res.setHeader("Content-Type", "text/plain");
          res.end(health);
        } else {
          res.writeHead(status, { "Content-Type": "text/plain", Location: "/unexpected" });
          res.end(body);
        }
      };
      await expect(transcribeScribeAudio(minimum, signal)).rejects.toThrow(error);
      expect(wire.calls).toBe(2);
      expect(launch.execute).not.toHaveBeenCalled();
    },
  );

  it("refuses to send audio to an unexpected listener", async () => {
    reply = (_, res) => {
      res.setHeader("Content-Type", "text/plain");
      res.end("Some other local service");
    };
    await expect(transcribeScribeAudio(minimum, signal)).rejects.toThrow(/port conflict/i);
    expect(wire.calls).toBe(1);
    expect(launch.execute).not.toHaveBeenCalled();
  });
});
