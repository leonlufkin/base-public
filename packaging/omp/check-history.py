#!/usr/bin/env python3
"""Real-process OMP acceptance gate. Synthetic journals and a loopback-only model; no user state."""
import base64
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import mmap
import os
from pathlib import Path
import random
import secrets
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import zlib


SESSION = "019fda9c-0000-7000-9000-000000000001"
TIME = "2026-01-02T03:04:05.000Z"
ROWS = 2048


def journal(root):
    path = root / "history.jsonl"
    rng = random.Random(42)
    digest = hashlib.sha256()
    with path.open("w") as f:
        def put(obj):
            f.write(json.dumps(obj, separators=(",", ":")) + "\n")
        put(dict(type="session", version=3, id=SESSION, timestamp=TIME, cwd=str(root)))
        for i in range(ROWS + 1):
            text = base64.b64encode(rng.randbytes(48 * 1024)).decode() if i < ROWS else "retained question"
            digest.update(text.encode())
            put(dict(type="message", id=f"{i+1:08x}", parentId=f"{i:08x}" if i else None,
                     timestamp=TIME, message=dict(role="user", content=text, timestamp=i+1)))
        put(dict(type="compaction", id="cccccccc", parentId=f"{ROWS+1:08x}", firstKeptEntryId=f"{ROWS+1:08x}",
                 summary="historical summary", tokensBefore=100000, timestamp=TIME))
    return path, digest.hexdigest()


@contextmanager
def offline_model():
    """Exercise the actual outbound request and post-turn caches, without an account or network service."""
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path.split("?")[0] != "/v1/messages":
                self.send_error(404)
                return
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append(body["messages"])
            usage = dict(input_tokens=20, output_tokens=1)
            last = body["messages"][-1].get("content")
            answered = isinstance(last, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in last)
            if not answered and any(t.get("name") == "bash" for t in body.get("tools") or []):
                # A real shell run: its result carries process-local handles that paging must survive.
                stop = "tool_use"
                blocks = [
                    dict(type="content_block_start", index=0,
                         content_block=dict(type="tool_use", id="toolu_fixture", name="bash", input={})),
                    dict(type="content_block_delta", index=0, delta=dict(
                        type="input_json_delta", partial_json=json.dumps(dict(command="echo offline-verifier-tool")))),
                ]
            else:
                stop = "end_turn"
                blocks = [
                    dict(type="content_block_start", index=0, content_block=dict(type="text", text="")),
                    dict(type="content_block_delta", index=0, delta=dict(type="text_delta", text="Offline reply.")),
                ]
            events = [
                dict(type="message_start", message=dict(id="msg_fixture", type="message", role="assistant",
                     content=[], model=body["model"], stop_reason=None, stop_sequence=None, usage=usage)),
                *blocks,
                dict(type="content_block_stop", index=0),
                dict(type="message_delta", delta=dict(stop_reason=stop, stop_sequence=None), usage=usage),
                dict(type="message_stop"),
            ]
            wire = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(wire)))
            self.end_headers()
            self.wfile.write(wire)

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", requests
        finally:
            server.shutdown()
            worker.join()


@contextmanager
def session(binary, root, path, extension, model_url="http://127.0.0.1:1", tools=(),
            initial_model=("anthropic", "claude-sonnet-4-5")):
    home, tmp = root / "home", root / "tmp"
    home.mkdir(exist_ok=True); tmp.mkdir(exist_ok=True)
    probe = root / "verify.ts"
    probe.write_text(extension)
    result = root / "result"
    env = dict(HOME=str(home), PATH=os.environ["PATH"], TERM="xterm-256color", LANG="en_US.UTF-8",
               TMPDIR=str(tmp), PI_CODING_AGENT_DIR=str(home / "agent"), PROBE_RESULT=str(result),
               ANTHROPIC_API_KEY="offline-fixture-not-a-credential", ANTHROPIC_BASE_URL=model_url,
               NO_PROXY="127.0.0.1", no_proxy="127.0.0.1")
    args = [str(binary), "--mode", "rpc", "--resume", str(path), "--trusted-extension", str(probe),
            "--provider", initial_model[0], "--model", initial_model[1],
            *(["--tools", ",".join(tools), "--auto-approve"] if tools else ["--tools", ""]),
            "--no-lsp", "--no-skills", "--no-rules", "--no-context-files", "--no-extensions",
            "--no-title", "--no-judge", "--no-spotlight", "--offline"]
    with (root / "stderr").open("w+") as err:
        proc = subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=err, text=True, start_new_session=True)
        try:
            def rpc(kind, *, wait_for_turn=False, **params):
                request_id = "offline-model-turn" if wait_for_turn else kind
                proc.stdin.write(json.dumps(dict(id=request_id, type=kind, **params)) + "\n")
                proc.stdin.flush()
                completed = False
                for line in proc.stdout:
                    reply = json.loads(line)
                    if wait_for_turn and reply.get("type") == "session_settled" and completed:
                        return
                    if reply.get("id") != request_id: continue
                    if wait_for_turn and reply.get("type") == "prompt_result":
                        if not reply.get("agentInvoked") or reply.get("status") != "completed":
                            raise RuntimeError(f"offline model turn failed: {reply}")
                        if reply.get("sessionSettled"): return
                        completed = True
                    if "success" in reply:
                        if not reply["success"]: raise RuntimeError(str(reply)[:1000])
                        if not wait_for_turn: return reply.get("data")
                err.seek(0)
                raise RuntimeError(f"OMP exited before {kind}: " + err.read()[-1600:])
            yield rpc, result, proc.pid
        finally:
            proc.stdin.close()
            try: proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try: proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill(); proc.wait()
            proc.stdout.close()


def measure(binary, root, *, check_projections=False):
    root.mkdir()
    path, expected = journal(root)
    extension = '''import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
export default function(pi) {
  pi.on("session_start", (_event, ctx) => {
    const hash = createHash("sha256");
    for (let i=1; i<=2049; i++) {
      const entry = ctx.sessionManager.getEntry(i.toString(16).padStart(8, "0"));
      hash.update(entry.message.content);
    }
    writeFileSync(process.env.PROBE_RESULT, hash.digest("hex"));
  });
}\n'''
    with session(binary, root, path, extension) as (rpc, result, pid):
        context = json.dumps(rpc("get_messages"), sort_keys=True, separators=(",", ":"))
        if "retained question" not in context or "historical summary" not in context or len(context) > 65536:
            raise RuntimeError("unexpected effective model context")
        if result.read_text() != expected: raise RuntimeError("cold history hash differs")
        rss = int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)]))
        if check_projections:
            # Bound the window even when a build ignores projection.
            head = rpc("get_entries", projection="head", since=f"{ROWS:08x}")
            if not isinstance(head, dict) or set(head) != {"leafId"} or not isinstance(head["leafId"], str):
                raise RuntimeError("candidate lost the head history projection")
            leaf_id = head["leafId"]
            if leaf_id != "cccccccc":
                # OMP 19.5+ appends a session_activation bookkeeping entry on resume.
                tail = rpc("get_entries", since=f"{ROWS:08x}")["entries"][-1]
                if tail.get("id") != leaf_id or tail.get("customType") != "session_activation" or tail.get("parentId") != "cccccccc":
                    raise RuntimeError("candidate lost the head history projection")
            if rpc("get_entries", projection="turn_refs", since=f"{ROWS:08x}") != {
                "leafId": leaf_id, "firstUserEntryId": f"{ROWS+1:08x}"
            }:
                raise RuntimeError("candidate lost the turn_refs history projection")
        return rss, hashlib.sha256(context.encode()).hexdigest(), expected


def structured_journal(root):
    # Never put these substrings into the probe's source, argv or environment.
    # A heap hit must come from journal data, even if only a copied string survived.
    cold, recent = (secrets.token_hex(24) for _ in range(2))
    rows = []

    def add(kind, *, parent=None, **fields):
        row_id = f"d{len(rows)+1:07x}"
        rows.append(dict(type=kind, id=row_id, parentId=parent or (rows[-1]["id"] if rows else None),
                         timestamp=TIME, **fields))
        return row_id

    def text(s):
        return dict(type="text", text=s)

    def message(role, content, **fields):
        return dict(role=role, content=content, timestamp=len(rows)+1, **fields)

    def assistant(blocks, stop, tokens=1):
        usage = dict(input=tokens, output=1, cacheRead=0, cacheWrite=0, totalTokens=tokens+1,
                     cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0))
        return message("assistant", blocks, api="anthropic-messages", provider="anthropic",
                       model="claude-sonnet-4-5", usage=usage, stopReason=stop)

    # 1×1 RGBA PNG with an identifying tEXt chunk. Watch the literal base64
    # separately: retaining just image.data does not retain its JS wrapper.
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
           + chunk(b"tEXt", b"probe\0" + cold.encode()) + chunk(b"IDAT", zlib.compress(bytes(5)))
           + chunk(b"IEND", b""))
    image = dict(type="image", data=base64.b64encode(png).decode(), mimeType="image/png")
    start = add("message", message=message("user", [text(cold + " question"), image]))
    fork = add("message", message=message("user", [text(cold + " abandoned branch")]))
    call = dict(type="toolCall", id="fixture-call", name="edit",
                arguments=dict(edits=[dict(path=cold + ".txt", content=cold + " patch")]))
    add("message", parent=start, message=assistant([text(cold + " reasoning"), call], "toolUse"))
    add("message", message=message("toolResult", [text(cold + " result"), image],
                                  toolName="edit", toolCallId=call["id"], isError=False,
                                  details=dict(chunks=[dict(output=cold + " stdout")])))
    add("custom", customType="fixture-data", data=dict(nested=[dict(value=cold + " metadata")]))
    add("custom_message", customType="fixture-message", display=True,
        content=[text(cold + " custom text")], details=dict(nested=[cold + " metadata"]))
    add("compaction", summary=cold + " replaced summary", shortSummary=cold + " replaced short",
        details=dict(segments=[dict(text=cold + " old details")]), firstKeptEntryId=start, tokensBefore=100)
    kept = add("message", message=message("user", [text(cold + " retained question")]))
    boundary = add("compaction", summary=recent + " current summary", firstKeptEntryId=kept, tokensBefore=1000)
    add("message", message=message("user", [text(recent + " new question")]))
    # High observed usage lowers the native manual compactor's estimated cut
    # budget without a huge model context or a provider request.
    add("message", message=assistant([text(recent + " new answer")], "stop", tokens=400_000))
    live_kept = add("message", message=message("user", [text(recent + " newest question")]))
    path = root / "structured.jsonl"
    with path.open("w") as f:
        for value in [dict(type="session", version=3, id=SESSION, timestamp=TIME,
                           cwd=str(root), title="Residency fixture"), *rows]:
            print(json.dumps(value, separators=(",", ":")), file=f)
    return path, rows, cold, recent, fork, boundary, live_kept


# The frozen verifier supplies this code, not a statistic implemented by the
# candidate. Collect on fresh tasks after all history read frames have unwound.
RESIDENCY_PROBE = r'''import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
export default function(pi) {
  const result = process.env.PROBE_RESULT;
  const refs = [];
  const control = randomBytes(32).toString("hex");
  globalThis.__historyVerifierPositiveControl = control;
  function capture(id, value) {
    if (value === null || typeof value !== "object") return;
    refs.push([id, new WeakRef(value)]);
    for (const child of Object.values(value)) capture(id, child);
  }
  const ids = new Set(FIXTURE_IDS);
  function visit(entry) {
    if (ids.has(entry.id)) capture(entry.id, entry);
  }
  function readHistory(manager, fork) {
    const all = manager.getEntries().filter(e => ids.has(e.id));
    const points = all.map(e => manager.getEntry(e.id));
    const abandoned = manager.getBranch(fork);
    for (const rows of [all, points, abandoned]) rows.forEach(visit);
    writeFileSync(result + ".reads", JSON.stringify([all, points, abandoned]));
  }
  pi.on("session_before_compact", event => {
    event.branchEntries.forEach(visit);
    return { compaction: {summary: "offline verifier live summary",
      firstKeptEntryId: event.branchEntries.findLast(row => row.type === "message").id, tokensBefore: 400000} };
  });
  pi.on("input", async (event, ctx) => {
    const [command, fork, cutoff, phase] = event.text.split(" ");
    if (command !== "history-verifier") return;
    try {
      if (phase === "reads") readHistory(ctx.sessionManager, fork);
      for (let i=0; i<5; i++) {
        await new Promise(resolve => setTimeout(() => { Bun.gc(true); resolve(); }, 10));
      }
      const retained = refs.find(([id, ref]) => id < cutoff && ref.deref() !== undefined);
      if (retained) throw new Error(`retained decoded history object: ${retained[0]}`);
      // Also inspect the VM heap for hidden copies, flattened text and old summaries.
      writeFileSync(result + ".heap", Bun.generateHeapSnapshot("v8"));
      writeFileSync(result, JSON.stringify({control}));
    } catch (e) {
      writeFileSync(result, JSON.stringify({error: String(e)}));
    }
    return {handled: true};
  });
}
'''


def prove_residency(binary, root):
    root.mkdir()
    path, rows, cold, recent, fork, boundary, kept = structured_journal(root)
    ids = {r["id"] for r in rows}
    extension = RESIDENCY_PROBE.replace("FIXTURE_IDS", json.dumps(sorted(ids)))
    image = rows[0]["message"]["content"][1]["data"]
    with (offline_model() as (url, requests),
          session(binary, root, path, extension, url, tools=("bash",)) as (rpc, result, _)):
        def checkpoint(live, phase, *extra):
            result.unlink(missing_ok=True)
            cutoff = "e" if live else boundary
            reply = rpc("prompt", message=f"history-verifier {fork} {cutoff} {phase}")
            if reply != {"agentInvoked": False}: raise RuntimeError("residency extension did not handle input")
            evidence = json.loads(result.read_bytes())
            if "error" in evidence: raise RuntimeError(evidence["error"])
            control = evidence["control"]
            if not isinstance(control, str) or len(control) != 64: raise RuntimeError("missing heap control")
            with result.with_suffix(".heap").open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as heap:
                if heap.find(b'"node_fields"', 0, 4096) < 0 or heap.find(control.encode()) < 0:
                    raise RuntimeError("VM snapshot missing live string control")
                for marker in ([cold, image, recent, *extra] if live else [cold, image]):
                    if heap.find(marker.encode()) >= 0:
                        raise RuntimeError(f"historical payload is still reachable in VM heap ({phase}, live={live})")
            result.with_suffix(".heap").unlink()

        checkpoint(False, "resume")
        for live in (False, True):
            if live:
                compact = rpc("compact", customInstructions="offline verifier")
                if compact.get("summary") != "offline verifier live summary" or compact.get("firstKeptEntryId") != kept:
                    raise RuntimeError("extension-provided live compaction did not commit")
            messages = rpc("get_messages")["messages"]
            current = next(r for r in rows if r["id"] == boundary)
            first = kept if live else current["firstKeptEntryId"]
            expected = [r["message"] for r in rows if r["id"] >= first and r["type"] == "message"]
            summary = "offline verifier live summary" if live else current["summary"]
            if not messages or messages[0].get("summary") != summary or messages[1:] != expected:
                raise RuntimeError("incorrect effective context across compaction")
            if [r for r in rpc("get_entries")["entries"] if r["id"] in ids] != rows:
                raise RuntimeError("full RPC history changed")
            checkpoint(live, "reads")
            if json.loads(result.with_suffix(".reads").read_bytes()) != [rows, rows, rows[:2]]:
                raise RuntimeError("extension point, full or branch history changed")

        # Bulky enough that the next compaction has a cut point under the default tail budget.
        # The loopback model answers with one shell call, then text.
        turn = secrets.token_hex(24)
        rpc("prompt", wait_for_turn=True,
            message=turn + " offline history verifier model turn " + base64.b64encode(os.urandom(64 * 1024)).decode())
        wire = json.dumps(requests[:1])
        if (len(requests) != 2 or summary not in wire or recent + " newest question" not in wire
                or cold in wire or recent + " new answer" in wire):
            raise RuntimeError("outbound model request lost kept context or replayed discarded history")
        if '"tool_result"' not in json.dumps(requests[1][-1]) or "offline-verifier-tool" not in json.dumps(requests[1][-1]):
            raise RuntimeError("the shell call of the model turn did not run")
        checkpoint(True, "after-turn")
        # A finished run is history once a later compaction replaces it. That
        # compaction must commit with the run's shell result on the branch, and
        # the run's own record of its messages must not outlive it.
        if rpc("compact", customInstructions="offline verifier").get("summary") != "offline verifier live summary":
            raise RuntimeError("live compaction after a model turn did not commit")
        checkpoint(True, "after-run-compaction", turn)

    # Scratch paging alone must not mask damage to the canonical journal.
    with session(binary, root, path, "export default function() {}") as (rpc, _, _pid):
        full = rpc("get_entries")["entries"]
        if ([r for r in full if r["id"] in ids] != rows or
                not any(r.get("type") == "compaction" and r.get("summary") == summary
                        and r.get("firstKeptEntryId") == kept for r in full)):
            raise RuntimeError("durable history changed after process restart")


def stress_switch(binary, root):
    """A distant portable boundary followed by a provider-only checkpoint. No compaction hook."""
    path = root / "switch.jsonl"
    turns = 12_000
    with path.open("w") as f:
        def put(obj):
            f.write(json.dumps(obj, separators=(",", ":")) + "\n")
        put(dict(type="session", id=SESSION, version=3, timestamp=TIME, cwd=str(root)))
        count = 0

        def append(kind, **fields):
            nonlocal count
            count += 1
            key = f"{count:08x}"
            put(dict(type=kind, id=key, parentId=f"{count-1:08x}" if count > 1 else None,
                     timestamp=TIME, **fields))
            return key

        kept = append("message", message=dict(role="user", content="portable kept turn", timestamp=1))
        append("compaction", summary="portable checkpoint", firstKeptEntryId=kept, tokensBefore=100)
        usage = dict(input=1000, output=10, cacheRead=0, cacheWrite=0, totalTokens=1010,
                     cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0))
        for i in range(turns):
            stamp = 3 + i * 2
            append("message", message=dict(role="user", content=f"Question {i}: " + "long history " * 256,
                                           timestamp=stamp))
            if i == turns - 1:
                usage.update(input=400000, totalTokens=400010)
            append("message", message=dict(role="assistant", content=[dict(type="text", text=f"Answer {i}")],
                                           model="native", provider="fixture", api="openai-responses",
                                           usage=usage, stopReason="stop", timestamp=stamp+1))
        last = append("message", message=dict(role="user", content="latest retained question", timestamp=count+1))
        append("compaction", summary="provider-only checkpoint", firstKeptEntryId=last, tokensBefore=500000,
               preserveData=dict(openaiRemoteCompaction=dict(provider="fixture", replacementHistory=[
                   dict(type="compaction", encrypted_content="fixture-native-only")])))
    extension = '''import {heapStats} from "bun:jsc";
import {writeFileSync} from "node:fs";
export default function(pi) {
  pi.on("input", async (event, ctx) => {
    if (event.text === "measure-turn-peak") {
      writeFileSync(process.env.PROBE_RESULT, String(process.resourceUsage().maxRSS));
      return {handled: true};
    }
    if (event.text !== "measure-history-index") return;
    for (const i of [0, 117, 5999, 11999]) {
      const entry = ctx.sessionManager.getEntry((4 + i*2).toString(16).padStart(8, "0"));
      if (entry?.message?.content[0]?.text !== `Answer ${i}`) throw Error("cold entry lookup failed");
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    Bun.gc(true);
    writeFileSync(process.env.PROBE_RESULT, String(heapStats().heapSize));
    return {handled: true};
  });
}'''
    with offline_model() as (url, requests):
        agent = root / "home/agent"
        agent.mkdir(parents=True)
        (agent / "models.yml").write_text(json.dumps(dict(providers=dict(fixture=dict(
            api="openai-responses", baseUrl=url + "/v1", apiKey="offline", models=[
                dict(id="native", name="Native fixture", contextWindow=200000, maxTokens=8192)])))))
        with session(binary, root, path, extension, url, initial_model=("fixture", "native")) as (rpc, result, _):
            before = json.dumps(rpc("get_messages"))
            if "fixture-native-only" not in before or "Answer 0" in before:
                raise RuntimeError("fixture didn't open at its native checkpoint")
            rpc("prompt", message="measure-history-index")
            heap = int(result.read_text())
            rpc("set_model", provider="anthropic", modelId="claude-sonnet-4-5")
            rpc("prompt", wait_for_turn=True, message="Continue from the retained question.")
            rpc("prompt", message="measure-turn-peak")
            peak = int(result.read_text())
        with path.open() as f:
            if sum(json.loads(line).get("type") == "compaction" for line in f) <= 2:
                raise RuntimeError("first turn did not commit a compaction")
        if not requests or any("fixture-native-only" in json.dumps(r) for r in requests):
            raise RuntimeError("incompatible native replay reached the other provider")
        return heap, peak, [hashlib.sha256(json.dumps(r, sort_keys=True).encode()).hexdigest() for r in requests]


def main():
    stress = sys.argv[1:2] == ["--stress"]
    builds = sys.argv[2:] if stress else sys.argv[1:]
    if len(builds) != 2: raise SystemExit("usage: check-history.py [--stress] BASELINE_BINARY PAGED_BINARY")
    def timeout(*_): raise TimeoutError("history check exceeded deadline")
    signal.signal(signal.SIGALRM, timeout)
    with tempfile.TemporaryDirectory(prefix="omp-history-") as scratch:
        if stress:
            # Each process sees the same cwd (it can appear in an outgoing message), but a fresh home and journal.
            runs = []
            for build in builds:
                root = Path(scratch) / "run"
                root.mkdir()
                signal.alarm(240)
                runs.append(stress_switch(Path(build).resolve(), root))
                signal.alarm(0)
                shutil.rmtree(root)
            (old_heap, old_peak, expected), (new_heap, new_peak, actual) = runs
            if actual != expected: raise SystemExit("provider switch changed outgoing messages")
            print(f"{len(actual)} model requests matched; post-GC heap: {old_heap >> 20} -> {new_heap >> 20} MiB; "
                  f"first-turn peak RSS: {old_peak >> 10} -> {new_peak >> 10} MiB", flush=True)
            if new_heap >= old_heap or new_peak >= old_peak:
                raise SystemExit("cold index and first-turn peak must both improve")
            return
        samples = []
        for name, binary in zip(("stock", "paged"), sys.argv[1:]):
            signal.alarm(180)
            samples.append(measure(Path(binary).resolve(), Path(scratch) / name, check_projections=name == "paged"))
            signal.alarm(0)
            print(name, "RSS KiB", samples[-1][0], flush=True)
        (baseline, *old), (candidate, *new) = samples
        if old != new: raise SystemExit("model context or saved history changed")
        signal.alarm(120)
        prove_residency(Path(sys.argv[2]).resolve(), Path(scratch) / "strict")
        signal.alarm(0)
        if candidate >= baseline: raise SystemExit("candidate did not reduce RSS")
        print(f"Disk-only history checks passed after resume and live compaction; RSS reduction {1-candidate/baseline:.1%}")


if __name__ == "__main__": main()
