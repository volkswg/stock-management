BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE stock_operational.products
  ADD COLUMN "excludeFromMovementAI" boolean NOT NULL DEFAULT false;
GRANT UPDATE ("excludeFromMovementAI") ON stock_operational.products TO stock_runtime;

COMMIT;
