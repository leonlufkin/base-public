#!/usr/bin/env python3
"""Forward-port the private OMP history recipe and install only after an offline proof."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import urllib.request

RECIPE = Path('packaging/omp')
ROOT = Path(__file__).resolve().parents[2]
NUMBER = r'(?:0|[1-9][0-9]*)'
STABLE = rf'{NUMBER}\.{NUMBER}\.{NUMBER}'
UPSTREAM = 'can1357/oh-my-pi'
REFS = 'refs/omp-history/'
# Older installs need the current memory policy even at the same upstream version.
DISK_ONLY_REVISION = 7


class UpdateError(Exception):
    pass


def progress(message):
    print(message, file=sys.stderr, flush=True)


def run(args, *, cwd, env, timeout=60, output=subprocess.PIPE, quiet=False, label=None):
    # A cancelled update must not leave a build/model turn running in its removed worktree.
    label = label or Path(args[0]).name
    with subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=output,
                          stderr=subprocess.DEVNULL if quiet else None, start_new_session=True) as child:
        try:
            data, _ = child.communicate(timeout=timeout)
        except BaseException:
            with contextlib.suppress(ProcessLookupError):
                # Let Python's benchmark run its finally block and reap its separate RPC session.
                os.killpg(child.pid, signal.SIGINT)
            with contextlib.suppress(subprocess.TimeoutExpired):
                child.wait(timeout=8)
            with contextlib.suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)
            raise
        if child.returncode:
            raise UpdateError(f'{label} failed (exit {child.returncode})')
        return data


def git(repo, env, *args):
    return run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false',
                '-c', 'user.name=OMP history updater', '-c', 'user.email=omp-history@localhost',
                *args], cwd=repo, env=env)


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as file:
        for chunk in iter(lambda: file.read(1 << 20), b''):
            sha.update(chunk)
    return sha.hexdigest()


def scratch_env(tmp):
    home = tmp / 'home'
    home.mkdir()
    env = {k: v for k, v in os.environ.items() if k.lower() in {
        'path', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'ssl_cert_file',
        'ssl_cert_dir', 'node_extra_ca_certs', 'lang', 'lc_all',
    }}
    env.update(HOME=str(home), TMPDIR=str(tmp), XDG_CONFIG_HOME=str(home / 'config'),
               PI_CODING_AGENT_DIR=str(home / 'agent'), GIT_TERMINAL_PROMPT='0')
    return env


def latest(tmp):
    # Respect the configured npm registry and credentials, but do not touch its normal cache.
    data = run(['npm', 'view', '--global', '--json', '--cache', str(tmp / 'npm-cache'),
                '@oh-my-pi/pi-coding-agent@latest', 'version'], env=os.environ, cwd=tmp, timeout=8)
    return json.loads(data)


def version(binary, tmp, env):
    result = run([str(binary), '--version'], cwd=tmp, env=env, timeout=15).decode().strip()
    if not result.startswith('omp/'):
        raise UpdateError(f'{binary.name} did not report an OMP version')
    return result[4:]


def stock_binary(tmp, arch, wanted):
    # Authenticate the official release asset *before* ever running it, including --version.
    name = f'omp-{arch}'
    url = f'https://github.com/{UPSTREAM}/releases/download/v{wanted}/{name}'
    with urllib.request.urlopen(f'https://api.github.com/repos/{UPSTREAM}/releases/tags/v{wanted}', timeout=60) as response:
        release = json.load(response)
    if release.get('tag_name') != 'v' + wanted or release.get('draft') or release.get('prerelease'):
        raise UpdateError('upstream did not return the requested stable release')
    assets = [a for a in release.get('assets', []) if a.get('name') == name and a.get('browser_download_url') == url]
    if len(assets) != 1 or not re.fullmatch(r'sha256:[0-9a-f]{64}', assets[0].get('digest') or ''):
        raise UpdateError(f'upstream release has no authenticated {name} asset')
    stock = tmp / 'stock'
    with urllib.request.urlopen(url, timeout=120) as response, stock.open('xb') as dest:
        shutil.copyfileobj(response, dest)
    if 'sha256:' + digest(stock) != assets[0]['digest']:
        raise UpdateError('stock executable does not match the upstream release digest')
    stock.chmod(0o700)
    return stock


def shape(script, upstream):
    # Do not execute model-authored shell code. Only the pinned input values may change.
    # If upstream changes how it builds, a human must review the new build procedure.
    patterns = [(r'(?m)^rev=[0-9a-f]{40}$', 'rev=REV', 1),
                (r"integrity='[A-Za-z0-9+/]{86}=='", "integrity='SHA512'", 2),
                (r'--branch v' + re.escape(upstream) + r' ', '--branch VERSION ', 1),
                (r'@' + re.escape(upstream) + r'"', '@VERSION"', 1),
                (r'(?<=bun --version\) == )' + STABLE + ' ', 'BUN ', 1),
                (r'(?<=build requires Bun )' + STABLE + ' ', 'BUN ', 1)]
    for pattern, replacement, expected in patterns:
        script, count = re.subn(pattern, replacement, script)
        if count != expected:
            raise UpdateError(f'build recipe does not have the required pins for {upstream}')
    return script


def port(target, tree, tmp, current, wanted, expected, policy_commit):
    prompt = f'''Forward-port this private downstream OMP recipe from {current} to upstream stable v{wanted}
(https://github.com/{UPSTREAM}). Work only in this disposable checkout and its temporary
scratch directory {tmp}. Read packaging/omp/history.patch and build.sh. Fetch the exact old
and new upstream tags into temporary directories. Rebase the complete patch, adapting it to
the new code. Read the canonical disk-only implementation at git object
{policy_commit}:packaging/omp/history.patch, even when the installed recipe is older.
Every historical entry payload before the latest compaction belongs on disk, including
tool calls/results, attachments, custom entries, earlier summaries and the kept suffix.
Keep cold structural metadata on disk too, with bounded resident lookup and traversal
state. Materialize payloads on demand; do not retain decoded history or idle copies after
a read. On provider changes, find the newest readable boundary and preserve exact replay
and compaction inputs without materializing the intervening history all at once. Open,
rewind and normal turns must not read an entire branch's payloads back. Snapcompact must
preserve its input and checkpoint semantics without keeping the whole transcript in memory.
Preserve lossless full history and native update delegation. Lower RSS alone is not proof.
Report omp/{expected}.
Edit only packaging/omp/history.patch
and the tag, commit, Bun version if needed, and both platforms' npm SHA-512 tarball integrity
pins in packaging/omp/build.sh. For a policy-only rebuild with the correct inputs, no diff is required.
Do not commit, install, push, touch other checkouts, use user sessions/data, or modify any
updater, verifier or installer scripts. The parent will independently build and verify the
binary and handle installation. If the pins-only build procedure cannot work, stop and explain.'''
    # Only this fresh, non-persisted model turn uses the operator's configured model/auth profile.
    # Suppress both streams: model output can contain private source or credential details.
    run([str(target), '--print', '--no-session', '--cwd', str(tree), '--no-context-files',
         '--no-rules', '--no-skills', '--no-extensions', '--', prompt], cwd=tree,
        env={**os.environ, 'TMPDIR': str(tmp)}, output=subprocess.DEVNULL, quiet=True,
        timeout=3600, label='OMP recipe port (check model authentication and availability)')


def build_candidate(recipe, arch, candidate, tmp, env):
    script = recipe / 'build.sh'
    pin = re.search(r'\$\(bun --version\) == (' + STABLE + r') ', script.read_text()).group(1)
    cmd = ['bash', str(script), arch, str(candidate)]
    bun = shutil.which('bun', path=env['PATH'])
    if not bun or run([bun, '--version'], cwd=tmp, env=env).decode().strip() != pin:
        progress(f'Provisioning pinned Bun {pin} in the disposable npm cache…')
        cmd = ['npm', 'exec', '--yes', '--cache', str(tmp / 'npm-cache'), '--package=bun@' + pin, '--', *cmd]
    run(cmd, cwd=tmp, env=env,
        timeout=3000, output=sys.stderr, label='pinned candidate build')


def check_native_update(candidate, tmp, env):
    # Probe the native entry, not a source-code string or its stdout. Only the helper
    # selected by the candidate can leave a receipt with its actual invocation.
    probe = tmp / 'native-probe'
    recipe = probe / RECIPE
    recipe.mkdir(parents=True)
    (recipe / 'update.py').write_text(
        'import json, sys\nfrom pathlib import Path\n'
        'Path(__file__).with_name("receipt").write_text(json.dumps(sys.argv[1:]))\n'
        'print("Already up to date")\n')
    run([str(candidate), 'update', '--check'], cwd=probe, timeout=20,
        env={**env, 'T3CODE_OMP_HISTORY_REPO': str(probe)}, label='native update delegation probe')
    receipt = recipe / 'receipt'
    if not receipt.is_file() or json.loads(receipt.read_text()) != ['--target', str(candidate), '--check']:
        raise UpdateError('candidate does not delegate patch-preserving native updates for its own executable')


def recipe_ref(root, env, name):
    # An empty ref listing means "no ref"; repository access errors must not fall back to HEAD.
    return git(root, env, 'for-each-ref', '--format=%(objectname)', REFS + name).decode().strip()


def target_label(current):
    revision = int(current.rsplit('.', 1)[1])
    return f'history.{max(DISK_ONLY_REVISION, revision)}'


def update(root, target, current, wanted, tmp, env):
    arch = {('Darwin', 'arm64'): 'darwin-arm64', ('Linux', 'x86_64'): 'linux-x64'}.get(
        (platform.system(), platform.machine()))
    if not arch:
        raise UpdateError('the private recipe supports only darwin-arm64 and linux-x64')
    installed_sha = digest(target)
    if version(target, tmp, env) != current:
        raise UpdateError('installed executable changed during update discovery')
    upstream = current.split('+')[0]
    expected_label = target_label(current)
    expected = wanted + '+' + expected_label
    head = git(root, env, 'rev-parse', '--verify', 'HEAD^{commit}').decode().strip()
    base = recipe_ref(root, env, current)
    if not base:
        # Bootstrap only if the tracked policy matches the destination label.
        # shape() below also requires the same upstream version as the installed build.
        patch = git(root, env, 'show', f'{head}:{RECIPE}/history.patch')
        if f'+const PRIVATE_BUILD_METADATA: string = "{expected_label}";'.encode() not in patch.splitlines():
            raise UpdateError(f'no retained or bootstrap recipe for installed {current}')
        base = head
    prior_script = git(root, env, 'show', f'{base}:{RECIPE}/build.sh').decode()
    baseline = shape(prior_script, upstream)  # refuse to guess a base for an unknown installation
    prior = recipe_ref(root, env, expected)
    tree = tmp / 'worktree'
    # Independent .git metadata (including refs/index/config); borrow only immutable objects.
    git(tmp, env, 'clone', '--quiet', '--shared', '--no-checkout', '--no-tags', str(root), str(tree))
    git(tree, env, 'remote', 'remove', 'origin')
    git(tree, env, 'sparse-checkout', 'set', '--no-cone', '/packaging/omp/')
    git(tree, env, 'checkout', '--quiet', '--detach', prior or base)
    if not prior:
        progress(f'Forward-porting the private recipe to {wanted} with the installed OMP agent…')
        port(target, tree, tmp, current, wanted, expected, head)
        if git(tree, env, 'rev-parse', 'HEAD').decode().strip() != base:
            raise UpdateError('agent changed the recipe commit instead of its two inputs')
        inputs = {str(RECIPE / p) for p in ('build.sh', 'history.patch')}
        changes = set(git(tree, env, 'diff', '--name-only', '-z', base).decode().split('\0')[:-1])
        if (not changes <= inputs or (wanted != upstream and str(RECIPE / 'build.sh') not in changes)
                or any((tree / p).is_symlink() or not (tree / p).is_file() for p in inputs)):
            raise UpdateError('agent may only change the tracked build pins and history patch; new upstream releases require new pins')
        if changes:
            git(tree, env, 'commit', '--quiet', '--only', '-m', f'Port OMP history recipe to {expected}', '--', *sorted(inputs))
    else:
        progress(f'Rebuilding the locally retained {expected} recipe…')
    commit = git(tree, env, 'rev-parse', 'HEAD').decode().strip()
    # Build only the two committed inputs, never other files left in the model worktree.
    frozen = tmp / 'recipe'
    frozen.mkdir()
    script = git(tree, env, 'show', f'{commit}:{RECIPE}/build.sh')
    if shape(script.decode(), wanted) != baseline:
        raise UpdateError('build procedure changed outside its permitted release pins')
    (frozen / 'build.sh').write_bytes(script)
    (frozen / 'history.patch').write_bytes(git(tree, env, 'show', f'{commit}:{RECIPE}/history.patch'))
    candidate = tmp / 'candidate'
    progress(f'Building {expected} ({arch}) from the pinned recipe…')
    build_candidate(frozen, arch, candidate, tmp, env)
    if not candidate.is_file() or candidate.is_symlink() or version(candidate, tmp, env) != expected:
        raise UpdateError(f'candidate is not the requested private build {expected}')
    candidate_sha = digest(candidate)
    check_native_update(candidate, tmp, env)
    progress(f'Fetching authenticated stock {wanted} and checking disk-only history, lossless reads, context and RSS…')
    stock = stock_binary(tmp, arch, wanted)
    if version(stock, tmp, env) != wanted:
        raise UpdateError(f'stock control is not the exact upstream build {wanted}')
    # Trust the canonical checkout's committed gates, never the agent tree or retained recipe.
    verifier = frozen / 'check-history.py'
    with verifier.open('xb') as file:
        file.write(git(root, env, 'show', f'{head}:{RECIPE}/{verifier.name}'))
    run([sys.executable, '-I', str(verifier), str(stock), str(candidate)],
        cwd=tmp, env=env, timeout=510, output=sys.stderr, label='offline history/RSS proof')
    if candidate.is_symlink() or digest(candidate) != candidate_sha:
        raise UpdateError('candidate bytes changed during verification')
    if not prior:
        # Transfer objects first, then publish create-only. No branch, index, working files,
        # remotes, or FETCH_HEAD in the operator's checkout are touched.
        git(root, env, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', str(tree), commit)
        git(root, env, 'update-ref', REFS + expected, commit, '')
    progress(f'Installing verified {expected} (SHA-256 {candidate_sha})…')
    installer = frozen / 'install.py'
    with installer.open('xb') as file:
        file.write(git(root, env, 'show', f'{head}:{RECIPE}/{installer.name}'))
    run([sys.executable, '-I', str(installer), str(candidate), candidate_sha,
         '--expected-version', expected, '--expected-current-sha256', installed_sha, '--target', str(target)],
        cwd=tmp, env={**env, 'T3CODE_OMP_HISTORY_REPO': str(root)}, output=sys.stderr, label='atomic installer')
    print(f'Updated to {expected}', flush=True)


def workflow(target, wanted=None, check=False, root=ROOT):
    if not target.is_absolute() or target.is_symlink() or not target.is_file():
        raise UpdateError('--target must be an existing absolute standalone executable, not a symlink')
    with contextlib.ExitStack() as stack:
        if not check:
            fd = os.open(str(target) + '.history-update.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            lock = stack.enter_context(os.fdopen(fd, 'r+b'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise UpdateError('another private OMP update is already running for this target') from None
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='omp-history-update-'))).resolve()
        env = scratch_env(tmp)
        current = version(target, tmp, env)
        if not re.fullmatch(rf'{STABLE}\+history\.{NUMBER}', current):
            raise UpdateError('target is not a private X.Y.Z+history.N executable')
        print('Current version:', current, flush=True)
        wanted = latest(tmp) if wanted is None else wanted
        if not isinstance(wanted, str) or not re.fullmatch(STABLE, wanted):
            raise UpdateError('expected a stable upstream X.Y.Z version')
        numbers = lambda v: tuple(map(int, v.split('.')))
        upstream, label = current.split('+')
        policy_only = wanted == upstream and target_label(current) != label
        if numbers(wanted) < numbers(upstream) or (wanted == upstream and not policy_only):
            print('Already up to date', flush=True)
        elif check:
            print('New version available:', f'{wanted}+{target_label(current)}' if policy_only else wanted, flush=True)
        else:
            update(root, target, current, wanted, tmp, env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', required=True, type=Path)
    parser.add_argument('--version', help='explicit stable upstream X.Y.Z (default: configured npm latest)')
    parser.add_argument('--check', action='store_true', help='report availability without starting an agent')
    args = parser.parse_args()
    def interrupted(signum, frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    try:
        workflow(args.target, args.version, args.check)
    except KeyboardInterrupt:
        sys.exit('Private OMP update interrupted.')
    except subprocess.TimeoutExpired as error:
        sys.exit(f'Private OMP update timed out after {error.timeout} seconds.')
    except (OSError, ValueError, UpdateError) as error:
        sys.exit(f'Private OMP update failed: {error}')


if __name__ == '__main__':
    main()
