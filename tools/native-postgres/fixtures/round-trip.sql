-- Emit only counts and digests, never values. Test every table and sequence,
-- including retained archives and non-public configuration.
SELECT format(
  'SELECT json_build_object(''table'',%L,''rows'',count(*),''sha256'',encode(sha256(convert_to(coalesce(string_agg(length(v)::text||'':''||v,'''' ORDER BY v COLLATE "C"),''''),''UTF8'')),''hex'')) FROM (SELECT to_jsonb(t)::text AS v FROM %I.%I t) rows;',
  schemaname||'.'||tablename,schemaname,tablename)
FROM pg_tables WHERE schemaname IN ('stock_operational','stock_configuration','stock_migration')
ORDER BY schemaname,tablename
\gexec
SELECT format(
  'SELECT json_build_object(''sequence'',%L,''lastValue'',last_value,''isCalled'',is_called) FROM %I.%I;',
  schemaname||'.'||sequencename,schemaname,sequencename)
FROM pg_sequences WHERE schemaname IN ('stock_operational','stock_configuration','stock_migration')
ORDER BY schemaname,sequencename
\gexec
