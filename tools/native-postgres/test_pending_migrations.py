import hashlib
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


spec = importlib.util.spec_from_file_location(
    'pending_migrations', Path(__file__).with_name('pending-migrations.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PendingMigrationTests(unittest.TestCase):
    base = 'supabase/migrations/20260101000000_released.sql'
    fixture = 'tools/native-postgres/fixtures/'

    def setUp(self):
        owned = TemporaryDirectory()
        self.addCleanup(owned.cleanup)
        self.root = Path(owned.name)
        checkpoint = self.put(self.fixture + 'released-schema.sql')
        released_migration = self.put(self.base)
        self.put(self.fixture + 'released-schema.json', json.dumps({
            'source': 'ab' * 20,
            'schemaSha256': hashlib.sha256(checkpoint.read_bytes()).hexdigest(),
            'migrations': {self.base: hashlib.sha256(released_migration.read_bytes()).hexdigest()},
        }))

    def put(self, relative, data='-- synthetic SQL\n'):
        target = self.root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(data)
        return target

    def test_lists_new_migrations_in_order(self):
        first = 'supabase/migrations/20260101000001_add_column.sql'
        second = 'supabase/migrations/20260101000002_add_index.sql'
        self.assertEqual(module.plan(self.root), [])
        self.put(second)
        self.put(first)
        self.assertEqual(module.plan(self.root), [first, second])

    def test_refuses_changed_or_missing_released_sql(self):
        changed = self.put(self.base, 'DROP SCHEMA fixture;')
        with self.assertRaisesRegex(ValueError, 'Released migration changed'):
            module.plan(self.root)
        changed.unlink()
        with self.assertRaisesRegex(ValueError, 'Released migration changed'):
            module.plan(self.root)

    def test_refuses_tampered_checkpoint(self):
        self.put(self.fixture + 'released-schema.sql', '-- Not the reviewed schema')
        with self.assertRaisesRegex(ValueError, 'checkpoint digest changed'):
            module.plan(self.root)

    def test_refuses_backdated_or_duplicate_versions(self):
        duplicate = self.put('supabase/migrations/20260101000000_backdated.sql')
        with self.assertRaisesRegex(ValueError, 'new, unique version'):
            module.plan(self.root)
        duplicate.unlink()
        self.put('supabase/migrations/20260101000001_first.sql')
        self.put('supabase/migrations/20260101000001_second.sql')
        with self.assertRaisesRegex(ValueError, 'new, unique version'):
            module.plan(self.root)

    def test_operator_sql_must_get_a_rehearsal(self):
        self.put('tools/migration/operator/20260101000001_guarded.sql')
        with self.assertRaisesRegex(ValueError, 'Add a focused synthetic upgrade rehearsal'):
            module.plan(self.root)
