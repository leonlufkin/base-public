"""Offline end-to-end tests. Only temporary Git repos, synthetic binaries and local npm are used."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import update

# Run the committed trusted extension unchanged. Node supplies a real GC and
# heap snapshot in this synthetic CLI; no Bun installation, agent or network.
STRUCTURED_RPC = r'''
import * as fs from "node:fs";
import { writeHeapSnapshot } from "node:v8";
import { createInterface } from "node:readline";
const [journal, probe, retain] = process.argv.slice(1);
globalThis.Bun = {
  gc: () => global.gc(),
  generateHeapSnapshot: () => {
    const file = writeHeapSnapshot();
    try { return fs.readFileSync(file); } finally { fs.unlinkSync(file); }
  },
};
const entries = () => fs.readFileSync(journal, "utf8").trimEnd().split("\n").slice(1).map(s => JSON.parse(s));
const manager = {
  getEntries: entries,
  getEntry: id => {
    const row = entries().find(r => r.id === id);
    if (retain === "child" && row.message?.content?.[1]?.type === "toolCall") {
      globalThis.oneRetainedObject = row.message.content[1].arguments.edits[0];
    }
    return row;
  },
  getBranch(id) {
    const all = entries(), path = [];
    let row = id ? all.find(r => r.id === id) : all.at(-1);
    while (row) { path.unshift(row); row = all.find(r => r.id === row.parentId); }
    return path;
  },
};
if (retain === "string") {
  // No object observed by the extension owns this isolated, primitive copy.
  globalThis.oneRetainedString = entries().find(r => r.type === "compaction").shortSummary;
}
const hooks = new Map();
let compactions = 0, shellRan = false;
const source = fs.readFileSync(probe).toString("base64");
(await import("data:text/javascript;base64," + source)).default({on: (name, fn) => hooks.set(name, fn)});
async function reply(req) {
  switch (req.type) {
    case "get_entries": return {entries: entries(), leafId: entries().at(-1).id};
    case "get_messages": {
      const rows = manager.getBranch(), comp = rows.findLast(r => r.type === "compaction");
      const kept = rows.findIndex(r => r.id === comp.firstKeptEntryId);
      return {messages: [{summary: comp.summary}, ...rows.slice(kept).filter(r => r.message).map(r => r.message)]};
    }
    case "compact": {
      // A build that cannot page the result of a shell run fails here, as history.2 did.
      if (retain === "tool" && shellRan) throw Error("Session entry contains an unsupported object type");
      const branchEntries = manager.getBranch();
      const {compaction} = hooks.get("session_before_compact")({branchEntries});
      fs.appendFileSync(journal, JSON.stringify({type: "compaction", id: "eeeeeee" + compactions++,
        parentId: branchEntries.at(-1).id, ...compaction}) + "\n");
      return compaction;
    }
    case "prompt": {
      if (req.id === "offline-model-turn") {
        const {messages} = await reply({type: "get_messages"});
        const ask = async history => {
          const response = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
            method: "POST", headers: {"content-type": "application/json"},
            body: JSON.stringify({model:"fixture", tools: [{name:"bash"}], messages: history}),
          });
          if (!response.ok) throw Error("loopback model rejected request");
          return response.text();
        };
        const turn = [...messages, {role:"user", content:req.message}];
        if ((await ask(turn)).includes('"tool_use"')) {
          shellRan = true;
          await ask([...turn,
            {role:"assistant", content:[{type:"tool_use", id:"toolu_fixture", name:"bash", input:{}}]},
            {role:"user", content:[{type:"tool_result", tool_use_id:"toolu_fixture", content:"offline-verifier-tool"}]}]);
        }
        if (retain === "request") globalThis.retainedRequest = JSON.stringify(messages);
        if (retain === "run") globalThis.retainedRun = [req.message];
        return {agentInvoked: true};
      }
      const {handled} = await hooks.get("input")({text: req.message}, {sessionManager: manager});
      if (!handled) throw Error("unhandled fixture input");
      return {agentInvoked: false};
    }
    default: throw Error("unexpected fixture RPC: " + req.type);
  }
}
async function dispatch(line) {
  const req = JSON.parse(line);
  const data = await reply(req);
  console.log(JSON.stringify({id: req.id, success: true, data}));
  if (req.id === "offline-model-turn")
    console.log(JSON.stringify({id:req.id, type:"prompt_result", agentInvoked:true, status:"completed", sessionSettled:true}));
}
for await (const line of createInterface({input: process.stdin})) await dispatch(line);
'''


# This executable implements version, a deterministic --print recipe edit, and the tiny
# subset of RPC exercised by the real check-history.py. No installed agent is reachable.
PROGRAM = '''#!{python}
import hashlib, json, os, re, subprocess, sys
from pathlib import Path
args = sys.argv[1:]
if args == ['--version']:
    assert Path(os.environ['PI_CODING_AGENT_DIR']).parent == Path.home()
    print('omp/' + {version!r})
elif args == ['update', '--check']:
    if {hook!r}:
        helper = Path(os.environ['T3CODE_OMP_HISTORY_REPO']) / 'packaging/omp/update.py'
        subprocess.run([sys.executable, helper, '--target', sys.argv[0], '--check'], check=True)
elif '--print' in args:
    assert '--no-session' in args and '--resume' not in args
    assert Path(args[args.index('--cwd')+1]) == Path.cwd()
    assert os.environ['PI_CODING_AGENT_DIR'] == str(Path.home() / 'normal-profile')
    prompt = args[-1]
    before, after = re.search(r'from ([0-9.]+)\\+history\\.[0-9]+ to upstream stable v([0-9.]+)', prompt).groups()
    recipe = Path('packaging/omp')
    build = recipe / 'build.sh'
    script = build.read_text()
    assert '--branch v' + before + ' ' in script
    build.write_text(script.replace(before, after))
    history = recipe / 'history.patch'
    if before != after and not os.environ.get('PINS_ONLY'):
        history.write_text(history.read_text() + '\\nported ' + after)
    with (Path.home() / 'calls').open('a') as f:
        f.write(json.dumps([before, after, str(Path.cwd())]) + '\\n')
    if os.environ.get('BREAK') == 'gate':
        (recipe / 'check-history.py').write_text('raise SystemExit(0)')
    if os.environ.get('BREAK') == 'pins':
        build.write_text(build.read_text() + '\\nexit 0\\n')
    print('private model transcript')
elif '--mode' in args and args[args.index('--mode')+1] == 'rpc':
    path = args[args.index('--resume')+1]
    if Path(path).name == 'structured.jsonl':
        os.execvp('node', ['node', '--expose-gc', '--input-type=module', '-e', {structured_rpc!r},
                           '--', path, args[args.index('--trusted-extension')+1], {retain!r}])
    req = json.loads(sys.stdin.readline())
    sha = hashlib.sha256()
    with open(args[args.index('--resume')+1]) as journal:
        for line in journal:
            row = json.loads(line)
            if row.get('type') == 'message': sha.update(row['message']['content'].encode())
    Path(os.environ['PROBE_RESULT']).write_text(sha.hexdigest())
    # Keep an observable resident allocation until the verifier samples ps.
    retained = bytearray({rss} * 1024 * 1024)
    print(json.dumps(dict(id=req['id'], success=True, data=['historical summary', 'retained question', {context!r} ])), flush=True)
    for line in sys.stdin:
        req = json.loads(line)
        assert req['type'] == 'get_entries' and req['since'] == '00000800'
        data = dict(leafId='cccccccc')
        if req['projection'] == 'turn_refs': data['firstUserEntryId'] = '00000801'
        print(json.dumps(dict(id=req['id'], success=True, data=data)), flush=True)
else:
    sys.exit(2)
'''


def binary(version, rss=1, context='equal', hook=True, retain=''):
    return PROGRAM.format(python=sys.executable, version=version, rss=rss, context=context, hook=hook,
                          structured_rpc=STRUCTURED_RPC, retain=retain).encode()


class BuildToolchainTest(unittest.TestCase):
    def test_missing_bun_is_provisioned_at_recipe_pin_only_in_scratch(self):
        with tempfile.TemporaryDirectory() as work, patch.object(update, 'run') as run:
            tmp = Path(work)
            recipe = tmp / 'recipe'
            recipe.mkdir()
            shutil.copyfile(Path(__file__).with_name('build.sh'), recipe / 'build.sh')
            env = {'PATH': str(tmp), 'HOME': str(tmp)}
            update.build_candidate(recipe, 'linux-x64', tmp / 'candidate', tmp, env)
            self.assertEqual(run.call_args.args[0], [
                'npm', 'exec', '--yes', '--cache', str(tmp / 'npm-cache'), '--package=bun@1.4.4',
                '--', 'bash', str(recipe / 'build.sh'), 'linux-x64', str(tmp / 'candidate')])
            self.assertEqual(run.call_args.kwargs['env'], env)


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = self.enter(tempfile.TemporaryDirectory())
        self.base = Path(self.tmp).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.bin = self.base / 'bin'
        self.bin.mkdir()
        for name in ('git', 'bash', 'ps', 'node'):
            (self.bin / name).symlink_to(shutil.which(name))
        self.npm = self.bin / 'npm'
        self.npm.write_text(f'''#!{sys.executable}
import json, os, sys
from pathlib import Path
assert sys.argv[1:4] == ['view', '--global', '--json']
assert sys.argv[-2:] == ['@oh-my-pi/pi-coding-agent@latest', 'version']
assert Path(os.environ['TMPDIR']) in Path(sys.argv[sys.argv.index('--cache') + 1]).parents
print(json.dumps(os.environ['NPM_LATEST']))
''')
        self.npm.chmod(0o700)
        self.enter(patch.dict(os.environ, dict(PATH=str(self.bin), HOME=str(self.home), TMPDIR=str(self.base),
                                               PI_CODING_AGENT_DIR=str(self.home / 'normal-profile'),
                                               NPM_LATEST='19.1.1'), clear=True))
        self.enter(patch.object(tempfile, 'tempdir', self.tmp))
        self.root = self.base / 'private recipe'
        recipe = self.root / update.RECIPE
        recipe.mkdir(parents=True)
        for name in ('build.sh', 'update.py', 'install.py', 'check-history.py'):
            shutil.copyfile(Path(__file__).with_name(name), recipe / name)
        (recipe / 'history.patch').write_text('+const PRIVATE_BUILD_METADATA: string = "history.7";\n')
        self.git('init', '-q')
        self.git('add', '.')
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'baseline')
        # These must survive both success and failure untouched (index and worktree).
        (recipe / 'history.patch').write_text('staged operator work\n')
        self.git('add', '--', 'packaging/omp/history.patch')
        (recipe / 'history.patch').write_text('unstaged operator work\n')
        self.target = self.bin / 'selected omp'
        self.target.write_bytes(binary('19.1.0+history.1'))
        self.target.chmod(0o700)
        self.original = self.target.read_bytes()
        self.wanted = '19.1.1'
        self.candidate_version = None
        self.control_version = None
        self.context = 'equal'
        self.hook = True
        self.retain = ''
        self.control_digest = None
        self.arch = 'darwin-arm64'
        self.enter(patch.object(update.platform, 'system', return_value='Darwin'))
        self.enter(patch.object(update.platform, 'machine', return_value='arm64'))
        self.build = self.enter(patch.object(update, 'build_candidate', side_effect=self.build_fixture))
        self.requests = self.enter(patch.object(update.urllib.request, 'urlopen', side_effect=self.release_fixture))

    def enter(self, manager):
        result = manager.__enter__()
        self.addCleanup(manager.__exit__, None, None, None)
        return result

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root).decode()

    def build_fixture(self, recipe, arch, candidate, tmp, env):
        self.assertEqual({p.name for p in recipe.iterdir()}, {'build.sh', 'history.patch'})
        self.assertIn('--branch v' + self.wanted, (recipe / 'build.sh').read_text())
        if self.wanted != '19.1.0' and not os.environ.get('PINS_ONLY'):
            self.assertIn('ported ' + self.wanted, (recipe / 'history.patch').read_text())
        self.assertNotEqual(env['HOME'], str(self.home))
        candidate.write_bytes(binary(self.candidate_version or self.wanted + '+history.7', context=self.context,
                                     hook=self.hook, retain=self.retain))
        candidate.chmod(0o700)

    def release_fixture(self, url, timeout):
        tag = 'v' + self.wanted
        name = 'omp-' + self.arch
        download = f'https://github.com/{update.UPSTREAM}/releases/download/{tag}/{name}'
        data = binary(self.control_version or self.wanted, rss=40)
        if url == f'https://api.github.com/repos/{update.UPSTREAM}/releases/tags/{tag}':
            return io.BytesIO(json.dumps(dict(tag_name=tag, draft=False, prerelease=False, assets=[dict(
                name=name, browser_download_url=download,
                digest='sha256:' + (self.control_digest or hashlib.sha256(data).hexdigest()))])).encode())
        self.assertEqual(url, download)
        return io.BytesIO(data)

    def invoke(self, *, check=False, wanted=None):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            update.workflow(self.target, wanted, check, self.root)
        return out.getvalue().splitlines()

    def assert_unmodified(self):
        self.assertEqual(self.target.read_bytes(), self.original)
        self.assertFalse(Path(str(self.target) + '.history-repo').exists())
        self.assertEqual(self.git('for-each-ref', update.REFS), '')
        self.assertEqual(self.git('show', ':packaging/omp/history.patch'), 'staged operator work\n')
        self.assertEqual((self.root / update.RECIPE / 'history.patch').read_text(), 'unstaged operator work\n')

    def test_check_uses_configured_npm_no_agent_or_mutation(self):
        self.assertEqual(self.invoke(check=True), ['Current version: 19.1.0+history.1', 'New version available: 19.1.1'])
        os.environ['NPM_LATEST'] = '19.1.0'
        self.assertEqual(self.invoke(check=True)[-1], 'New version available: 19.1.0+history.7')
        self.assertFalse(Path(str(self.target) + '.history-update.lock').exists())
        self.assertEqual(self.invoke(wanted='19.0.9')[-1], 'Already up to date')
        self.assertFalse((self.home / 'calls').exists())
        self.build.assert_not_called()
        self.requests.assert_not_called()
        self.assert_unmodified()

    def test_rejects_unmanaged_target_and_unstable_release(self):
        with self.assertRaisesRegex(update.UpdateError, 'stable upstream'):
            self.invoke(wanted='19.2.0-rc.1')
        self.target.write_bytes(binary('19.1.0'))
        with self.assertRaisesRegex(update.UpdateError, 'not a private'):
            self.invoke()
        self.assertFalse((self.home / 'calls').exists())

    def test_policy_only_update_can_use_unchanged_verified_inputs(self):
        self.wanted = os.environ['NPM_LATEST'] = '19.1.0'
        self.target.write_bytes(binary('19.1.0+history.6'))
        self.assertEqual(self.invoke(check=True)[-1], 'New version available: 19.1.0+history.7')
        self.assertEqual(self.invoke()[-1], 'Updated to 19.1.0+history.7')
        self.assertEqual(self.target.read_bytes(), binary('19.1.0+history.7'))
        self.assertEqual(self.git('rev-parse', update.REFS + '19.1.0+history.7'), self.git('rev-parse', 'HEAD'))
        self.assertEqual(self.invoke(check=True)[-1], 'Already up to date')

    def test_update_launches_agent_proves_installs_and_reuses_verified_recipe(self):
        for self.wanted in ('19.1.1', '19.2.0'):
            if self.wanted == '19.2.0': os.environ['PINS_ONLY'] = '1'
            full = self.wanted + '+history.7'
            self.assertEqual(self.invoke(wanted=self.wanted)[-1], 'Updated to ' + full)
            self.assertEqual(self.target.read_bytes(), binary(full))
            saved = self.git('show', update.REFS + full + ':packaging/omp/history.patch')
            self.assertIn('ported 19.1.1', saved)
        calls = [json.loads(line) for line in (self.home / 'calls').read_text().splitlines()]
        self.assertEqual([c[:2] for c in calls], [['19.1.0', '19.1.1'], ['19.1.1', '19.2.0']])
        self.assertTrue(all(not Path(c[2]).exists() for c in calls))
        self.assertEqual(Path(str(self.target) + '.history-repo').read_text().strip(), str(self.root))
        self.assertEqual(self.git('show', ':packaging/omp/history.patch'), 'staged operator work\n')
        self.assertEqual((self.root / update.RECIPE / 'history.patch').read_text(), 'unstaged operator work\n')
        backup = self.bin / ('omp.before-paging-' + hashlib.sha256(self.original).hexdigest()[:16])
        self.assertEqual(backup.read_bytes(), self.original)

    def test_stock_version_must_match_candidate_base_exactly(self):
        self.control_version = '19.0.9'
        with self.assertRaisesRegex(update.UpdateError, 'stock control'):
            self.invoke()
        self.assert_unmodified()

    def test_stock_digest_must_match_github_asset_before_execution(self):
        self.control_digest = '0' * 64
        with self.assertRaisesRegex(update.UpdateError, 'release digest'):
            self.invoke()
        self.assert_unmodified()

    def test_stock_candidate_is_refused(self):
        self.candidate_version = self.wanted
        with self.assertRaisesRegex(update.UpdateError, 'not the requested private build'):
            self.invoke()
        self.assert_unmodified()

    def test_native_check_must_invoke_helper_for_this_binary(self):
        self.hook = False
        with self.assertRaisesRegex(update.UpdateError, 'does not delegate'):
            self.invoke()
        self.assert_unmodified()

    def test_proof_failure_does_not_publish_or_install(self):
        self.context = 'changed'
        with self.assertRaisesRegex(update.UpdateError, 'offline history/RSS proof failed'):
            self.invoke()
        self.assert_unmodified()

    def test_single_nested_history_owner_blocks_publication_and_install(self):
        self.retain = 'child'
        with self.assertRaisesRegex(update.UpdateError, 'offline history/RSS proof failed'):
            self.invoke()
        self.assert_unmodified()

    def test_residency_probe_rejects_a_single_child_or_detached_string(self):
        import runpy
        prove = runpy.run_path(str(Path(__file__).with_name('check-history.py')))['prove_residency']
        for mode, reason in [('child', 'retained decoded history object'), ('string', 'reachable in VM heap'),
                             ('request', 'reachable in VM heap.*after-turn'),
                             ('tool', 'OMP exited before compact'),
                             ('run', 'reachable in VM heap.*after-run-compaction')]:
            with self.subTest(mode=mode):
                self.target.write_bytes(binary('19.1.0+history.7', retain=mode))
                with self.assertRaisesRegex(RuntimeError, reason):
                    prove(self.target, self.base / mode)

    def test_agent_cannot_change_proof_or_inject_build_commands(self):
        for mode, message in [('gate', 'only change the tracked'), ('pins', 'outside its permitted')]:
            with self.subTest(mode=mode), patch.dict(os.environ, BREAK=mode), self.assertRaisesRegex(update.UpdateError, message):
                self.invoke()
            self.assert_unmodified()
        self.build.assert_not_called()

    def test_parallel_update_fails_before_agent(self):
        with open(str(self.target) + '.history-update.lock', 'a+b') as lock:
            update.fcntl.flock(lock, update.fcntl.LOCK_EX)
            with self.assertRaisesRegex(update.UpdateError, 'already running'):
                self.invoke()
        self.assertFalse((self.home / 'calls').exists())
        self.assert_unmodified()


if __name__ == '__main__':
    unittest.main()
