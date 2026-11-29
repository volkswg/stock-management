"""Exact kind/text source for prior schema-layout witnesses; current type/enum tests run separately."""
from pathlib import Path
import hashlib,json,os,sys
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'tools/native-postgres'))
from unused_compatibility_history import before_unused_compatibility
from receiving_history import before_receiving
def copy(target):
 target=Path(target);target.mkdir(parents=True,exist_ok=True);assert not any(target.iterdir())
 fixture=json.loads((ROOT/'tests/fixtures/location-type-before.json').read_text())
 for name,expected in fixture['files'].items():
  source=ROOT/name
  data=before_receiving(name,source.read_bytes() if source.exists() else None)
  data=before_unused_compatibility(name,data)
  edit=fixture['edits'].get(name)
  if edit:
   assert hashlib.sha256(data).hexdigest()==edit['afterSha256'],name
   lines=data.decode().splitlines(keepends=True)
   for d in reversed(edit['inverse']):lines[d['start']:d['start']+d['count']]=[d['before']]
   data=''.join(lines).encode()
  assert hashlib.sha256(data).hexdigest()==expected,name
  destination=target/name;destination.parent.mkdir(parents=True,exist_ok=True);destination.write_bytes(data)
 os.symlink((ROOT/'node_modules').resolve(),target/'node_modules',target_is_directory=True)
 assert not (target/'.env.local').exists() and not (target/'.vercel').exists()
if __name__=='__main__':copy(sys.argv[1])
