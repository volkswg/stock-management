"""List only new migrations. Changed released SQL requires a new reviewed checkpoint."""
import hashlib
import json
from pathlib import Path
import re
import sys


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def plan(root):
    fixture = root / 'tools/native-postgres/fixtures'
    manifest = json.loads((fixture / 'released-schema.json').read_text())
    if digest(fixture / 'released-schema.sql') != manifest['schemaSha256']:
        raise ValueError('Schema checkpoint digest changed')
    if not re.fullmatch(r'[a-f0-9]{40}', manifest['source']):
        raise ValueError('Missing exact released schema source')
    versioned = sorted((root / 'supabase/migrations').glob('*.sql'))
    operator = sorted((root / 'tools/migration/operator').glob('[0-9]' * 14 + '_*.sql'))
    actual = {p.relative_to(root).as_posix(): p for p in versioned + operator}
    for name, expected in manifest['migrations'].items():
        if name not in actual or digest(actual[name]) != expected:
            raise ValueError(f'Released migration changed: {name}. Review the baseline independently.')
    prefixes = [p.name.split('_', 1)[0] for p in versioned if p.relative_to(root).as_posix() in manifest['migrations']]
    if not prefixes:
        raise ValueError('Empty migration checkpoint')
    pending = []
    for name in sorted(actual.keys() - manifest['migrations'].keys()):
        versioned_name = re.fullmatch(r'supabase/migrations/(\d{14})_[a-zA-Z0-9_]+\.sql', name)
        if not versioned_name:
            raise ValueError(f'Add a focused synthetic upgrade rehearsal for new operator SQL: {name}')
        if versioned_name[1] <= max(prefixes) or versioned_name[1] in [entry.split('/')[-1].split('_',1)[0] for entry in pending]:
            raise ValueError(f'Pending migration must have a new, unique version: {name}')
        pending.append(name)
    return pending


if __name__ == '__main__':
    try:
        for path in plan(Path(__file__).resolve().parents[2]):
            print(path)
    except (OSError, ValueError, KeyError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
