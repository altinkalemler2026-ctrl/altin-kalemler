#!/bin/bash
# AK-08 — Temiz zincir uygulayıcı (altin_kalemler_test, yerel sandbox).
# clean_install.sh semantiği: sıralı zincir + supabase_migrations kaydı +
# 155/156/165 sonrası kanca. Fark: veriven DB düşürülmez (auth şeması
# platform tarafından hazır geldi); PGHOST ortamdan gelir.
set -uo pipefail
export PGUSER=supabase_admin
QA=${QA_DB:-altin_kalemler_test}
M=${MIGRATIONS:-/workspace/supabase/migrations}
H=${HOOKS:-/workspace/scripts/qa-clean-install}
D=${LOGDIR:-/tmp/ak08_logs}

echo "== A0) ön hazırlık =="
[ -d "$M" ] || { echo "MIGRATIONS_DIZIN_YOK"; exit 1; }
mkdir -p "$D"
psql -d "$QA" -v ON_ERROR_STOP=1 -Atc "
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY, name text, statements text[]);
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
" || exit 1

echo "== A1) zincir dongusu =="
APPLIED=0; SKIPPED=0
for f in $(ls "$M"/*.sql | sort); do
  base=$(basename "$f" .sql)
  ver=${base%%_*}
  if [ "$(psql -d "$QA" -Atc "select count(*) from supabase_migrations.schema_migrations where version='$ver'")" = "1" ]; then
    SKIPPED=$((SKIPPED+1)); continue
  fi
  if ! psql -d "$QA" -v ON_ERROR_STOP=1 -f "$f" > "$D/log_$base.txt" 2>&1; then
    echo "CHAIN_FAIL: $base"
    tail -8 "$D/log_$base.txt"
    exit 1
  fi
  psql -d "$QA" -v ON_ERROR_STOP=1 -Atc "insert into supabase_migrations.schema_migrations (version, name, statements) values ('$ver','$base',NULL) on conflict (version) do nothing" >> "$D/history_inserts.log" 2>&1 || { echo "HIST_FAIL: $base"; exit 1; }
  if [ "$ver" = "155" ]; then
    psql -d "$QA" -v ON_ERROR_STOP=1 -f "$H/hook_after155_service_role_baseline.sql" > "$D/hook_pre156.txt" 2>&1 || { echo "HOOK_PRE156_FAIL"; tail -5 "$D/hook_pre156.txt"; exit 1; }
    grep -E "PRE156_BASELINE_OK" "$D/hook_pre156.txt"
  fi
  if [ "$ver" = "156" ]; then
    psql -d "$QA" -v ON_ERROR_STOP=1 -f "$H/hook_after156_write_matrix_baseline.sql" > "$D/hook_pre157.txt" 2>&1 || { echo "HOOK_PRE157_FAIL"; tail -5 "$D/hook_pre157.txt"; exit 1; }
    grep -E "PRE157_BASELINE_OK" "$D/hook_pre157.txt"
  fi
  if [ "$ver" = "165" ]; then
    psql -d "$QA" -v ON_ERROR_STOP=1 -f "$H/hook_after165_service_role_baseline.sql" > "$D/hook_pre166.txt" 2>&1 || { echo "HOOK_PRE166_FAIL"; tail -5 "$D/hook_pre166.txt"; exit 1; }
    grep -E "PRE166_BASELINE_OK" "$D/hook_pre166.txt"
  fi
  APPLIED=$((APPLIED+1))
done
echo "uygulanan=$APPLIED atlanan=$SKIPPED"
echo "== A2) özet =="
psql -d "$QA" -Atc "
select 'hist='||(select count(*) from supabase_migrations.schema_migrations)||
' max='||(select max(version::int) from supabase_migrations.schema_migrations)||
' tables='||(select count(*) from information_schema.tables where table_schema='public')||
' fns='||(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public')"
echo AK08_CHAIN_DONE
