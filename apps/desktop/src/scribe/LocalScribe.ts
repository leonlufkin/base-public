// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// A private agent with no proxyEnv: dictated audio must never follow the system proxy.
const direct = new NodeHttp.Agent({ keepAlive: false });
const readyMessage = "Scribe mobile transcription ready.";
const modelUnavailable =
  "Scribe’s local speech model is unavailable. Check the model in Scribe or reinstall Scribe with its bundled model.";
const incompatible =
  "The local service on port 8739 did not respond as Scribe. Check for a port conflict or update Scribe.";
const noSpeech = "No speech was recognized. Check your microphone and try again.";
const preparing = "Scribe is still preparing its speech model. Try again in a moment.";
const notStarted =
  "Scribe did not start its local transcription service. Check for a port conflict or update Scribe.";
const maxResponseBytes = 64 * 1024;

// Only ECONNREFUSED means the TCP connection was never established: a POST
// with any other failure may already be decoding and must not be replayed.
class ListenerAbsent extends Error {}

// Scribe answers health with a 503 while its model loads: alive, not yet usable.
class ModelPreparing extends Error {}

function responseError(status: number | undefined, body: string, transcription: boolean): Error {
  // Match Scribe's known diagnostics, never echo an untrusted body (it can
  // include private filenames, job IDs, model internals, or transcript text).
  if (
    (status === 503 && body.startsWith("Scribe model unavailable:")) ||
    (status === 500 && /no complete local whisperkit model/i.test(body))
  ) {
    return new Error(modelUnavailable);
  }
  if (status === 503 && body.startsWith("Scribe is still preparing")) {
    return new ModelPreparing(preparing);
  }
  if (transcription && status === 422) return new Error(noSpeech);
  if (
    transcription &&
    status === 500 &&
    /^All \d+ isolated decoder attempts failed for saved dictation /i.test(body)
  ) {
    // Scribe journals accepted audio before decoding; reposting it would create a second job.
    return new Error(
      "Scribe saved your recording but couldn’t transcribe it. Open Scribe’s menu bar icon and choose the option to retry saved dictation.",
    );
  }
  if (
    transcription &&
    status === 500 &&
    /contained speech but returned no transcript/i.test(body)
  ) {
    return new Error("Scribe detected audio, but its speech model returned no words.");
  }
  if (
    transcription &&
    (status === 413 || (status === 500 && /transcript exceeded the response limit/i.test(body)))
  ) {
    return new Error("The recording or transcript was too long. Try a shorter recording.");
  }
  if (transcription && status === 500) {
    return new Error(
      "Scribe’s local decoder failed. Try a shorter recording or check the model in Scribe.",
    );
  }
  if (status === 408) return new Error("Scribe timed out receiving the recording. Try again.");
  return new Error(incompatible);
}

async function requestScribe(signal: AbortSignal, pcm?: ArrayBuffer): Promise<string> {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const deadline = AbortSignal.timeout(pcm ? 120_000 : 3_000);
  const onNetworkError = (error: NodeJS.ErrnoException) => {
    if (signal.aborted) reject(signal.reason);
    else if (deadline.aborted)
      reject(new Error("Scribe timed out. Try again or use a shorter recording."));
    else if (error.code === "ECONNREFUSED" && error.syscall === "connect")
      reject(new ListenerAbsent("Scribe’s local service is not listening."));
    else reject(new Error("The connection to local Scribe was interrupted. Try again."));
  };
  const req = NodeHttp.request(
    {
      agent: direct,
      hostname: "127.0.0.1",
      port: 8739,
      method: pcm ? "POST" : "GET",
      path: pcm ? "/v1/transcriptions" : "/v1/health",
      headers: pcm
        ? { "Content-Length": pcm.byteLength, "Content-Type": "audio/L16; rate=16000; channels=1" }
        : undefined,
      signal: AbortSignal.any([signal, deadline]),
    },
    (res) => {
      const fail = (message: string) => {
        reject(new Error(message));
        res.destroy();
      };
      res.on("error", onNetworkError);
      if (res.headers["content-type"]?.split(";", 1)[0]?.toLowerCase() !== "text/plain") {
        fail(incompatible);
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      res.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > maxResponseBytes) {
          fail("Scribe returned too much text. Try a shorter recording.");
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        try {
          const utf8 = new TextDecoder("utf-8", { fatal: true });
          const body = utf8.decode(Buffer.concat(chunks, length)).trim();
          if (res.statusCode !== 200)
            reject(responseError(res.statusCode, body, pcm !== undefined));
          else resolve(body);
        } catch {
          reject(new Error("Scribe did not return valid UTF-8 text."));
        }
      });
    },
  );
  req.on("error", onNetworkError);
  req.end(pcm ? Buffer.from(pcm) : undefined);
  return promise;
}

function launchServices(file: string, args: string[], signal: AbortSignal): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  NodeChildProcess.execFile(
    file,
    args,
    { signal, timeout: 3_000, maxBuffer: 4_096 },
    (err, stdout) => {
      if (err) {
        reject(
          signal.aborted
            ? signal.reason
            : new Error(
                "macOS could not locate or start Scribe in the background. Check the installation.",
              ),
        );
      } else resolve(stdout.trim());
    },
  );
  return promise;
}

const SCRIBE_BUNDLE_ID = "com.leonlufkin.scribe";

async function findInstalledScribeBundle(): Promise<string | null> {
  for (const apps of [NodePath.join(NodeOS.homedir(), "Applications"), "/Applications"]) {
    const bundle = NodePath.join(apps, "Scribe.app");
    try {
      await NodeFS.access(NodePath.join(bundle, "Contents/MacOS/Scribe"), NodeFS.constants.X_OK);
      return bundle;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Whether this Mac has Scribe, the separate local dictation app, installed or
 * running. Base only offers Scribe dictation where it is, so a Mac without it
 * never shows a dictation control that can only fail.
 */
export async function isScribeAvailable(): Promise<boolean> {
  if ((await findInstalledScribeBundle()) !== null) return true;
  try {
    return (
      (await launchServices(
        "/usr/bin/lsappinfo",
        ["find", `bundleID=${SCRIBE_BUNDLE_ID}`],
        AbortSignal.timeout(3_000),
      )) !== ""
    );
  } catch {
    return false;
  }
}

async function startIfStopped(signal: AbortSignal) {
  // Sending an open event to an already-running Scribe can open its setup
  // window, even with -g. Query LaunchServices without activating the app.
  if (await launchServices("/usr/bin/lsappinfo", ["find", `bundleID=${SCRIBE_BUNDLE_ID}`], signal))
    return;
  const bundle = await findInstalledScribeBundle();
  if (bundle !== null) {
    signal.throwIfAborted();
    // `open -gj` still delivers an open event, which Scribe handles by showing
    // Setup. AppleScript's launch starts the app without asking it to open a window.
    await launchServices(
      "/usr/bin/osascript",
      ["-e", "on run argv\nlaunch application (item 1 of argv)\nend run", bundle],
      signal,
    );
    return;
  }
  throw new Error("Install Scribe in your Applications folder to use local dictation.");
}

async function health(signal: AbortSignal) {
  try {
    if ((await requestScribe(signal)) !== readyMessage) throw new Error(incompatible);
    return "ready";
  } catch (error) {
    if (error instanceof ListenerAbsent) return "absent";
    if (error instanceof ModelPreparing) return "preparing";
    throw error;
  }
}

// Polls health until Scribe leaves `state`, failing with `expired` after `ms`.
async function waitWhile(
  state: "absent" | "preparing",
  ms: number,
  expired: string,
  signal: AbortSignal,
  begin?: (signal: AbortSignal) => Promise<void>,
) {
  const deadline = AbortSignal.timeout(ms);
  const waiting = AbortSignal.any([signal, deadline]);
  try {
    await begin?.(waiting);
    for (let backoff = 100; ; backoff = Math.min(1_000, backoff * 2)) {
      const next = await health(waiting);
      if (next !== state) return next;
      await delay(backoff, undefined, { signal: waiting });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error(expired, { cause: error });
    throw error;
  }
}

async function ensureService(signal: AbortSignal) {
  let state = await health(signal);
  while (state !== "ready") {
    // Launching is quick; a cold Core ML model load can take a minute on a busy Mac.
    state =
      state === "absent"
        ? await waitWhile("absent", 15_000, notStarted, signal, startIfStopped)
        : await waitWhile("preparing", 120_000, preparing, signal);
  }
}

// Share concurrent probes/cold starts, not successful results: Scribe can
// quit or change models during a recording. Cancel when the last caller leaves.
let readiness: { controller: AbortController; promise: Promise<void>; callers: number } | undefined;

export async function checkScribeReady(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!readiness) {
    const controller = new AbortController();
    readiness = { controller, promise: ensureService(controller.signal), callers: 0 };
  }
  const flight = readiness;
  flight.callers++;
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([flight.promise, promise]);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (--flight.callers === 0) {
      readiness = undefined;
      flight.controller.abort();
    }
  }
}

export async function transcribeScribeAudio(pcm: unknown, signal: AbortSignal): Promise<string> {
  if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % 2 !== 0) {
    throw new Error("Scribe requires complete PCM16 audio samples.");
  }
  if (pcm.byteLength < 4_800 * 2) {
    throw new Error("Recording too short. Speak for at least 0.3 seconds.");
  }
  if (pcm.byteLength > 1_440_000 * 2) {
    throw new Error("Recording too long. Record at most 90 seconds.");
  }
  await checkScribeReady(signal);
  let transcript: string;
  try {
    transcript = await requestScribe(signal, pcm);
  } catch (error) {
    if (!(error instanceof ListenerAbsent)) throw error;
    // The service quit between the health probe and TCP connect.
    await checkScribeReady(signal);
    transcript = await requestScribe(signal, pcm);
  }
  if (!transcript) throw new Error(noSpeech);
  return transcript;
}
