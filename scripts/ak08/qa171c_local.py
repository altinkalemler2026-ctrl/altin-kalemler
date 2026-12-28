#!/usr/bin/env python3
"""171 EŞZAMANLILIK KABUL TESTİ (yalnız QA: supabase_db_akrev).

Haftalık yerleştirme yazıcısının (public.place_question_in_weekly_vault)
eşzamanlı iki oturumda:
  C1) AYNI soruyu İKİ FARKLI haftalık kasaya yerleştirmeye çalışması
      → tam olarak bir tanesi kazanır; 151 tek-aktif-kasa kuralı bozulmaz,
        ikinci kasada yarım kayıt kalmaz.
  C2) AYNI soruyu AYNI kasaya çift tıklama (çift istek)
      → tek üyelik + tek yerleşim satırı; ikinci çağrı "already" döner.

Fixture'lar KALICI açılır ve sonunda kendi kimlikleriyle SİLİNİR
(qa171c_* sabit uuid'leri; başka hiçbir satıra dokunulmaz).
Kalıntı kontrolü: silme sonrası sayaçlar başlangıç değerine dönmeli.

Kullanım:
  python3 drafts/ak-weekly-placement-171/qa171c_concurrency.py           # tam test
  python3 drafts/ak-weekly-placement-171/qa171c_concurrency.py --cleanup  # yalnız temizlik
"""
import os
import subprocess
import sys
import threading
import time

DB = "supabase_db_akrev"

# ---- fixture kimlikleri (171c ayrılmış aralığı) -----------------------------
ADMIN = "171c171c-0000-4000-8000-000000000001"
Q1 = "171c171c-1000-4000-8000-000000000001"
MAT = "430903f3-527e-4e12-b7e8-ac0afdb784aa"
SUB_MAT914 = "a6090000-0000-4000-8000-000000000004"
OUT_MAT914 = "a7090000-0000-4000-8000-000000000004"

PRE = """SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
"""


def sql(statement, on_error_stop=True):
    """Tek oturumda SQL çalıştırır (commit ederek)."""
    args = ["-v", "ON_ERROR_STOP=1"] if on_error_stop else []
    r = subprocess.run(
        ["psql", "-d", os.environ.get("QA_DB","altin_kalemler_test"), "-At", *args],
        input=statement, text=True, capture_output=True,
    )
    if r.returncode:
        print("HATA:", r.stderr.strip()[-700:])
    return r.stdout.strip()


def run_call(vault, out_path):
    """Bir yerleştirme çağrısını AYRI psql oturumunda koşar (thread içinden)."""
    stmt = (
        "BEGIN;\n" + PRE
        + f"SELECT coalesce((public.place_question_in_weekly_vault('{vault}','{Q1}','{SUB_MAT914}','manual','{ADMIN}'))->>'status','RAISE');\nCOMMIT;\n"
    )
    r = subprocess.run(
        ["psql", "-d", os.environ.get("QA_DB","altin_kalemler_test"), "-At"],
        input=stmt, text=True, capture_output=True,
    )
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write((r.stdout or "") + "||" + (r.stderr or "").strip()[-400:])


def setup():
    sql(f"""BEGIN;
INSERT INTO auth.users (id, email) VALUES ('{ADMIN}', 'qa171c-admin@test.local')
  ON CONFLICT DO NOTHING;
INSERT INTO public.questions
  (id, question_code, exam_track, grade_level, subject_id, question_text,
   option_a, option_b, option_c, option_d, option_e, correct_answer, difficulty,
   cognitive_type, approval_status, is_active, ownership_status, license_status,
   commercial_use_allowed, estimated_solve_time_seconds)
VALUES
  ('{Q1}', 'QA171C-RACE-001', 'TYT', 9, '{MAT}', 'QA171c eşzamanlılık sahte sorusu',
   'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95);
INSERT INTO public.question_outcome_mappings
  (question_id, outcome_id, mapping_source, confidence, review_status, is_primary)
VALUES ('{Q1}', '{OUT_MAT914}', 'manual', 1.0, 'approved', true);
COMMIT;""")


def vaults():
    rows = sql(f"""SELECT vault_code||'='||id::text FROM public.question_vaults
WHERE vault_type='weekly' AND is_active AND grade_level=9 AND subject_id='{MAT}'::uuid
  AND difficulty_level='medium' AND week_number IN (6,11) ORDER BY week_number""")
    out = {}
    for line in rows.splitlines():
        code, vid = line.split("=")
        out[code] = vid
    return out


def soft_cleanup():
    """Soru+mapping kalır; yalnız üyelik/yerleşim/denetim satırları silinir."""
    sql(f"""BEGIN;
DELETE FROM public.weekly_vault_placements WHERE question_id='{Q1}';
DELETE FROM public.question_vault_memberships WHERE question_id='{Q1}';
DELETE FROM public.admin_audit_log
 WHERE entity_id='{Q1}' AND action_code='vault_assignment.weekly_place';
COMMIT;""")


def cleanup():
    sql(f"""BEGIN;
DELETE FROM public.weekly_vault_placements WHERE question_id='{Q1}';
DELETE FROM public.question_vault_memberships WHERE question_id='{Q1}';
DELETE FROM public.question_outcome_mappings WHERE question_id='{Q1}';
DELETE FROM public.questions WHERE id='{Q1}';
DELETE FROM auth.users WHERE id='{ADMIN}';
COMMIT;""")
    # denetim satırları tek işlemde silinir (append-only tetikleyici varsa ana
    # temizliği düşürmesin); kalırsa raporlanır.
    sql(f"""BEGIN;
DELETE FROM public.admin_audit_log
 WHERE entity_id='{Q1}' AND action_code='vault_assignment.weekly_place';
COMMIT;""")
    left = sql(f"""SELECT 'umyelik='||count(*)::text FROM public.question_vault_memberships WHERE question_id='{Q1}'""")
    left2 = sql(f"""SELECT 'yerlesim='||count(*)::text FROM public.weekly_vault_placements WHERE question_id='{Q1}'""")
    left3 = sql(f"""SELECT 'soru='||count(*)::text FROM public.questions WHERE id='{Q1}'""")
    left4 = sql(f"""SELECT 'denetim='||count(*)::text FROM public.admin_audit_log WHERE entity_id='{Q1}'""")
    print(f"  kalıntı: {left} | {left2} | {left3} | {left4}")


def main():
    if "--cleanup" in sys.argv:
        cleanup()
        return

    base = sql("""SELECT (SELECT count(*) FROM public.question_vault_memberships)::text
  ||' üyelik / '||(SELECT count(*) FROM public.weekly_vault_placements)::text||' yerleşim'""")
    print("başlangıç sayaçları:", base)

    setup()
    vs = vaults()
    if len(vs) < 2:
        print("C SKIP: 9.Matematik orta K6 ve K11 kasalarından biri yok:", vs)
        cleanup()
        return
    a_code, a_id = sorted(vs.items())[0]
    b_code, b_id = sorted(vs.items())[1]
    print(f"  kasalar: A={a_code} B={b_code}")

    # ---------------- C1: aynı soru, iki farklı kasa, aynı anda ----------------
    t1 = threading.Thread(target=run_call, args=(a_id, "/tmp/ak08_logs/qa171c_a.txt"))
    t2 = threading.Thread(target=run_call, args=(b_id, "/tmp/ak08_logs/qa171c_b.txt"))
    t1.start(); t2.start(); t1.join(); t2.join()
    ra = open("/tmp/ak08_logs/qa171c_a.txt", encoding="utf-8").read()
    rb = open("/tmp/ak08_logs/qa171c_b.txt", encoding="utf-8").read()
    ok_a = "placed" in ra or "already" in ra
    ok_b = "placed" in rb or "already" in rb

    state = sql(f"""SELECT (SELECT count(*) FROM public.question_vault_memberships
                WHERE question_id='{Q1}' AND membership_status='active')::text
  ||'|'||(SELECT count(*) FROM public.weekly_vault_placements
                WHERE question_id='{Q1}' AND placement_status='active')::text""")
    n_mem, n_plc = (int(x) for x in state.split("|"))
    win = [c for c, ok in ((a_code, ok_a), (b_code, ok_b)) if ok]
    lose = [(c, t) for c, ok, t in ((a_code, ok_a, ra), (b_code, ok_b, rb)) if not ok]
    print(f"C1: A={ra.strip()[:60]!r} B={rb.strip()[:60]!r}")
    if len(win) == 1 and n_mem == 1 and n_plc == 1:
        loser_reason = lose[0][1].split("YERLEŞİM_RED")[-1][:60].strip()
        print(f"C1 PASS: tek kazanan {win[0]}; 1 üyelik + 1 yerleşim; kaybeden: {loser_reason}")
    else:
        print(f"C1 FAIL: kazanan={win} üyelik={n_mem} yerleşim={n_plc}")

    # ---------------- C2: aynı soru, aynı kasa, iki eşzamanlı istek ------------
    soft_cleanup()
    t1 = threading.Thread(target=run_call, args=(a_id, "/tmp/ak08_logs/qa171c_a2.txt"))
    t2 = threading.Thread(target=run_call, args=(a_id, "/tmp/ak08_logs/qa171c_b2.txt"))
    t1.start(); t2.start(); t1.join(); t2.join()
    ra = open("/tmp/ak08_logs/qa171c_a2.txt", encoding="utf-8").read()
    rb = open("/tmp/ak08_logs/qa171c_b2.txt", encoding="utf-8").read()
    state = sql(f"""SELECT (SELECT count(*) FROM public.question_vault_memberships
                WHERE question_id='{Q1}')::text
  ||'|'||(SELECT count(*) FROM public.weekly_vault_placements
                WHERE question_id='{Q1}')::text""")
    n_mem, n_plc = (int(x) for x in state.split("|"))
    print(f"C2: A={ra.strip()[:40]!r} B={rb.strip()[:40]!r} → {n_mem} üyelik / {n_plc} yerleşim")
    if n_mem == 1 and n_plc == 1 and ("placed" in ra or "already" in ra) and ("placed" in rb or "already" in rb):
        print("C2 PASS: çift istek tek üyelik + tek yerleşim üretti (çift kayıt yok).")
    else:
        print("C2 FAIL: çift kayıt ya da hata oluştu.")

    # ---------------- C3: denetim kaydı tek mi --------------------------------
    n_audit = sql(f"""SELECT count(*)::text FROM public.admin_audit_log
WHERE entity_id='{Q1}' AND action_code='vault_assignment.weekly_place'""")
    print(f"C3: denetim satırı sayısı={n_audit} (yerleşim başına 1 beklenir)")

    print("temizlik:")
    cleanup()
    after = sql("""SELECT (SELECT count(*) FROM public.question_vault_memberships)::text
  ||' üyelik / '||(SELECT count(*) FROM public.weekly_vault_placements)::text||' yerleşim'""")
    print("bitiş sayaçları:", after, "(başlangıç:", base + ")")


if __name__ == "__main__":
    main()
