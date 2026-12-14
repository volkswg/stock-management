-- Synthetic operational identity for each new test cluster. No imported rows.
INSERT INTO stock_operational.environment(singleton, purpose) VALUES (true, 'isolated-staging');
INSERT INTO stock_operational.revision(singleton, value) VALUES (true, 0);
