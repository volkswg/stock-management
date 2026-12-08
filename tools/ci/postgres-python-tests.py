"""Run the pinned Python regression suite without the retired Sheets-only tests."""
from pathlib import Path
import sys
import unittest

# Keep mixed snapshot, archive, permissions and recovery checks required.
SHEETS_ONLY = frozenset({
    'test_acceptance', 'test_export', 'test_extraction', 'test_migration', 'test_profile',
})


def main():
    directory = Path.cwd() / 'tools/migration'
    discovered = {path.stem for path in directory.glob('test_*.py')}
    if not SHEETS_ONLY <= discovered:
        raise ValueError(f'Missing archived Sheets tests: {sorted(SHEETS_ONLY - discovered)}')
    selected = sorted(discovered - SHEETS_ONLY)
    if not selected:
        raise ValueError('No PostgreSQL and recovery tests selected')
    sys.path.insert(0, str(directory))
    print('Required PostgreSQL and recovery Python suites: ' + ', '.join(selected), flush=True)
    suite = unittest.defaultTestLoader.loadTestsFromNames(selected)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == '__main__':
    raise SystemExit(main())
