"""Reconstruct exact source for older, pinned test copies."""
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parents[2]


@lru_cache(maxsize=2)
def edits(fixture):
    return json.loads((ROOT / 'tests/fixtures' / fixture).read_text())['edits']


def restore(name, data, edit):
    if not edit:
        return data
    actual_hash = None if data is None else sha256(data).hexdigest()
    assert actual_hash == edit['afterSha256'], name
    lines = [] if data is None else data.decode().splitlines(keepends=True)
    for chunk in reversed(edit['inverse']):
        lines[chunk['start']:chunk['start'] + chunk['count']] = [chunk['before']]
    result = ''.join(lines).encode()
    assert sha256(result).hexdigest() == edit['beforeSha256'], name
    return result


def before_unused_compatibility(name, data):
    data = restore(name, data, edits('row-token-response-before.json').get(name))
    return restore(name, data, edits('unused-compatibility-before.json').get(name))
