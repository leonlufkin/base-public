#!/usr/bin/env python3
"""Replace a user's OMP executable atomically. Never stop processes or open sessions."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

VERSION = '19.1.0+history.7'
NUMBER = r'(?:0|[1-9][0-9]*)'


def recipe_checkout():
    override = os.environ.get('T3CODE_OMP_HISTORY_REPO')
    if override:
        root = Path(override).resolve()
    else:
        script = Path(__file__).resolve()
        if script.parent.parts[-2:] != ('packaging', 'omp'):
            return None
        root = script.parents[2]
    if (root / '.git').exists() and (root / 'packaging/omp/update.py').is_file():
        return root
    return None


def digest(path):
    with path.open('rb') as file:
        h = hashlib.sha256()
        for chunk in iter(lambda: file.read(1 << 20), b''):
            h.update(chunk)
        return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('sha256', help='expected SHA-256 from the build machine')
    parser.add_argument('--target', type=Path, default=Path.home() / '.local/bin/omp')
    parser.add_argument('--expected-version', default=VERSION, help='required X.Y.Z+history.N version')
    parser.add_argument('--expected-current-sha256', help='replace only this installed executable')
    args = parser.parse_args()
    if not re.fullmatch(rf'{NUMBER}\.{NUMBER}\.{NUMBER}\+history\.{NUMBER}', args.expected_version):
        parser.error('expected-version must be X.Y.Z+history.N')
    version = 'omp/' + args.expected_version
    target = args.target.absolute()
    target.parent.mkdir(parents=True, exist_ok=True)
    with open(str(target) + '.lock', 'a+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if target.is_symlink():
            parser.error('refusing a package-manager symlink; install to a separate path and configure the provider explicitly')
        with tempfile.TemporaryDirectory(prefix='.omp-install-', dir=target.parent) as tmp:
            stage = Path(tmp) / 'omp'
            shutil.copyfile(args.binary, stage)
            if digest(stage) != args.sha256:
                parser.error('candidate does not match expected SHA-256')
            stage.chmod(0o755)
            env = {'HOME': tmp, 'PI_CODING_AGENT_DIR': tmp + '/agent', 'PATH': os.environ['PATH']}
            if subprocess.check_output([str(stage), '--version'], env=env, text=True, timeout=15).strip() != version:
                parser.error('candidate is not the expected paging build for this machine')
            checkout = recipe_checkout()
            if checkout:
                registration = Path(tmp) / 'recipe'
                registration.write_text(str(checkout) + '\n', encoding='utf-8')
            old = digest(target) if target.exists() else None
            if args.expected_current_sha256 is not None and old != args.expected_current_sha256:
                parser.error('installed executable changed since the update started')
            if old is not None:
                if old == args.sha256:
                    if checkout: os.replace(registration, str(target) + '.history-repo')
                    print(f'already installed: {target} {version}'); return
                backup = target.parent / ('omp.before-paging-' + old[:16])
                if not backup.exists(): os.link(target, backup)
                if digest(backup) != old: parser.error('rollback copy differs from current executable')
                print(f'rollback: {backup}')
            os.replace(stage, target)
            if checkout: os.replace(registration, str(target) + '.history-repo')
            print(f'installed: {target} {version} sha256:{args.sha256}')


if __name__ == '__main__': main()
