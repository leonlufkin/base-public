"""Exercise the standalone installer using disposable shell executables only."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


INSTALL = Path(__file__).resolve().with_name('install.py')


class InstallerTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.target = self.root / 'bin/omp'
        self.sidecar = Path(str(self.target) + '.history-repo')
        self.repo = self.root / 'recipe checkout'
        recipe = self.repo / 'packaging/omp'
        recipe.mkdir(parents=True)
        (self.repo / '.git').mkdir()
        (recipe / 'update.py').touch()
        self.script = recipe / 'install.py'
        shutil.copyfile(INSTALL, self.script)
        self.env = {'HOME': str(self.root), 'PATH': os.defpath}

    def install(self, reported, *args, checksum=None):
        candidate = self.root / 'candidate'
        content = f'#!/bin/sh\n[ "$1" = --version ] || exit 99\necho omp/{reported}\n'.encode()
        candidate.write_bytes(content)
        return subprocess.run([sys.executable, self.script, candidate,
                               checksum or hashlib.sha256(content).hexdigest(),
                               '--target', self.target, *args], capture_output=True, env=self.env)

    def test_upgrade_backup_and_checkout_registration(self):
        self.assertEqual(self.install('19.1.0+history.7').returncode, 0)
        old = self.target.read_bytes()
        self.assertEqual(self.sidecar.read_text().strip(), str(self.repo))
        version = '20.1.0+history.2'
        self.assertNotEqual(self.install(version, '--expected-version', version,
                                         '--expected-current-sha256', '0' * 64).returncode, 0)
        self.assertEqual(self.target.read_bytes(), old)
        self.assertEqual(self.install(version, '--expected-version', version,
                                      '--expected-current-sha256', hashlib.sha256(old).hexdigest()).returncode, 0)
        backup = self.target.parent / ('omp.before-paging-' + hashlib.sha256(old).hexdigest()[:16])
        self.assertEqual(backup.read_bytes(), old)
        self.assertNotEqual(self.target.read_bytes(), old)

    def test_rejects_stock_mismatched_and_corrupt_candidates(self):
        for candidate, expected, checksum in [('20.1.0', '20.1.0', None),
                                              ('20.1.0', '20.1.0+history.2', None),
                                              ('20.1.0+history.2', '20.1.0+history.2', '0' * 64)]:
            with self.subTest(candidate=candidate, expected=expected, checksum=checksum):
                self.assertNotEqual(self.install(candidate, '--expected-version', expected,
                                                 checksum=checksum).returncode, 0)
                self.assertFalse(self.target.exists())
                self.assertFalse(self.sidecar.exists())

    def test_archive_does_not_register_itself_and_honors_explicit_checkout(self):
        self.script = self.root / 'install.py'
        shutil.copyfile(INSTALL, self.script)
        self.assertEqual(self.install('19.1.0+history.7').returncode, 0)
        self.assertFalse(self.sidecar.exists())
        self.env['T3CODE_OMP_HISTORY_REPO'] = str(self.repo)
        self.assertEqual(self.install('19.1.0+history.7').returncode, 0)
        self.assertEqual(self.sidecar.read_text().strip(), str(self.repo))


if __name__ == '__main__':
    unittest.main()
