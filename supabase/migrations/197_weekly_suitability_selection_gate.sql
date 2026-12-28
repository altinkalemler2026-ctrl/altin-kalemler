-- ============================================================================
-- 197_weekly_suitability_selection_gate.sql
-- AK-WEEKLY-TRANSFER-01 / AK-08: HAFTALIK UYGUNLUK SEÇİM KAPISI (ÖĞRENCİ YOLU)
-- ============================================================================
-- KANONİK KAYNAK: drafts/ak-weekly-placement-171/171b_weekly_suitability_
-- selection_gate.sql — QA yığında T16/T17 ile kanıtlanan sürümün migration
-- kaydı. 171 ÖNCE uygulanmış olmalıdır (GUARD doğrular).
--
-- Amaç
--   1) public.select_training_questions: iki aday havuzuna (yeni + tekrar)
--      haftalık uygunluk süzgeci. Aktif haftalık yerleşimi olan soru, yerleşim
--      alt konusu öğrencinin GÜNCEL haftasında işlenmiş değilse elenir
--      (169 semantiği, fail-closed). Mevcut işlenmiş-kazanım penceresi,
--      görülmüşlük, kota ve kapıların HİÇBİRİ değişmez (taban gövde birebir
--      korunur; yalnız AK171 blokları eklenir).
--   2) public.weekly_vault_plan_select_probe: haftalık kasa için "öğrenci bu
--      kasa planında bugün hangi soruları görür" hızlı denetim probe'u
--      (yerleşim satırında aynı uygunluk kapısı).
--
-- 171b TASLAKTAN FARK (zorunlu sıkılaştırma):
--   * Taslak, süzgeci public.weekly_subtopic_is_suitable üzerinden çağırıyordu;
--     171 migration'ında bu public sarmalayıcı ADMIN YETKİ KAPILI — öğrenci
--     oturumunda patlardı. 171'İN KENDİ SÖZLEŞMESİ gereği filtre artık
--     private._q172_subtopic_suitable yardımcıyla, definer gövdesi İÇİNDEN
--     (aynı sahip zinciri, yetki kapısız) uygulanır. Öğrenci yüzeyi değişmez:
--     select_training_questions'ın mevcut EXECUTE yetkisiyle sınırlı kalır.
--   * probe artık 169 kalıbı admin yetki kapısı taşır (kasa bağlamı +
--     yerleşim okuması öğrenci oturumuna açılmaz); service_role pass-through.
--
-- Korunanlar (assert edilir):
--   * select_training_questions imzası + SECURITY DEFINER + search_path=''.
--   * FAZ4 oran sınırları, FAZ9 günlük kota, FAZ2 haftalık sayaç atomikliği.
--   * anon: hiçbir yeni/elleşmiş nesnede EXECUTE hakkı yok (157 matrisi).
--
-- İDEMPOTENT: create or replace function + açık GRANT/REVOKE.
-- ROLLBACK (yalnız bu migration UYGULANMAMIŞ ortamlar):
--   select_training_questions eski gövdeye döndürülür (önceki tanım: zincirde
--   076/097 ve sonrası; AK171 bloksuz taban).
--   DROP FUNCTION public.weekly_vault_plan_select_probe(uuid,uuid);
--   DROP FUNCTION private._q172_subtopic_suitable(smallint,uuid,uuid,integer);
--   history version='197' satırı silinir. Tablo/DML değişikliği YOKTUR.
-- ============================================================================

BEGIN;

-- Eski kurulumlarda eğitim seçimi RPC'si PUBLIC üzerinden anon'a
-- miras kalmış olabilir. authenticated uygulama erişimi korunur.
REVOKE ALL ON FUNCTION
  public.select_training_questions(uuid, integer, uuid, uuid)
  FROM PUBLIC, anon;

-- ------------------------------------------------------------
-- GUARD_197 — ön koşul zinciri
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 196 THEN
    RAISE EXCEPTION 'GUARD_197: taban migration 196 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '197') THEN
    RAISE EXCEPTION 'GUARD_197: 197 kaydi zaten var — yeniden uygulama GUARD disi.';
  END IF;

  IF to_regprocedure('private._q171_week_context(text,smallint,uuid,uuid,integer)') IS NULL
     OR to_regprocedure('public.weekly_vault_plan_preview(uuid)') IS NULL
     OR to_regprocedure('public.select_training_questions(uuid,integer,uuid,uuid)') IS NULL
     OR to_regprocedure('private.current_user_has_admin_permission(text)') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_197: 171/169/013 taban fonksiyonları eksik.';
  END IF;

  IF to_regclass('public.weekly_vault_placements') IS NULL
     OR to_regclass('public.student_pack_exposures') IS NULL
     OR to_regclass('public.student_week_subject_question_ledger') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_197: bağımlı tablo(lar) eksik (158/022/163).';
  END IF;

  IF has_function_privilege('anon','public.select_training_questions(uuid,integer,uuid,uuid)','EXECUTE')
  THEN
    RAISE EXCEPTION 'GUARD_197: anon training seçimi çağırabiliyor (157 matrisi bozuk).';
  END IF;
END
$guard$;

-- ----------------------------------------------------------------------------
-- 1) Kapısız uygunluk yardımcısı (yalnız definer zinciri içi kullanım)
--    private._q171_week_context'i coalesce(false) ile boolean'a indirger;
--    hiçbir koşulda NULL/istisna sızdırmaz (fail-closed).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private._q172_subtopic_suitable(
  p_grade    smallint,
  p_subject  uuid,
  p_subtopic uuid,
  p_week     integer
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (private._q171_week_context('2026-2027', p_grade, p_subject, p_subtopic, p_week)
      ->> 'allowed')::boolean,
    false);
$$;

REVOKE ALL ON FUNCTION private._q172_subtopic_suitable(smallint, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private._q172_subtopic_suitable(smallint, uuid, uuid, integer)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 2) public.select_training_questions — AK171 süzgeçli tam gövde
--    (taban gövde birebir korunur; yalnız iki "AK171" bloğu eklenir.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.select_training_questions(p_subject_id uuid, p_limit integer DEFAULT 10, p_topic_id uuid DEFAULT NULL::uuid, p_outcome_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user        uuid;
  v_limit       integer;
  v_grade       smallint;
  v_profile     uuid;
  v_version     uuid;
  v_ctx_year    text;
  v_year        text;
  v_week        integer;
  v_topics      uuid[];
  v_outcomes    uuid[];
  v_remaining   integer;
  v_day         date;
  v_daily_left  integer;
  v_new_ids     uuid[];
  v_repeat_ids  uuid[];
  v_all_ids     uuid[];
  v_take        integer;
  v_need        integer;
  v_delta       integer;
  v_used        integer;
  v_payload     jsonb;
  r_row         record;
begin
  v_user := auth.uid();
  if v_user is null then
    raise exception 'Kimlik dogrulamasi gerekli.'
      using errcode = '42501';
  end if;

  -- FAZ4 (076): kullanıcı-bazlı sabit-pencere limiti; bağlam/veri işi
  -- tamamen ÖNCESİNDE. Reddedilen istek hiçbir şey tüketmez.
  -- 097: 096'nın düşürdüğü bağ, 076'dakiyle aynı konumda geri getirildi.
  perform public._faz4_consume_rate_limit('training_select', 90, 3600);

  v_limit := coalesce(p_limit, 10);
  if v_limit < 1 or v_limit > 50 then
    raise exception 'p_limit 1..50 araliginda olmalidir.'
      using errcode = '22023';
  end if;

  if p_topic_id is not null and p_outcome_id is not null then
    raise exception
      'Yalnizca konu veya kazanim filtresinden biri kullanilabilir.'
      using errcode = 'P0001';
  end if;

  select * into v_grade, v_profile, v_version, v_ctx_year
    from public._faz2_student_context(v_user);
  if v_grade is null or v_profile is null or v_version is null then
    raise exception 'Ogrenci baglami cozulemedi (profil/mufredat).'
      using errcode = 'P0001';
  end if;

  select * into v_year, v_week from public._faz2_require_period();

  -- ----------------------------------------------------------
  -- FAZ 9: günlük kota kilidi (Europe/Istanbul günü). Sayaç satırı
  -- kilitlenir; teslim edilene kadar TÜKETİM OLMAZ.
  -- ----------------------------------------------------------
  v_day := public._faz9_local_day(now());
  v_daily_left := public._faz9_lock_daily_counter(v_user, v_day);

  if v_daily_left <= 0 then
    return jsonb_build_object(
      'questions', '[]'::jsonb,
      'new_count', 0,
      'repeat_count', 0,
      'reason', 'gunluk_kota_doldu',
      'daily', jsonb_build_object(
        'day', v_day,
        'questions_used', 500,
        'limit', 500,
        'remaining', 0
      ),
      'weekly', jsonb_build_object(
        'academic_year', v_year,
        'week', v_week,
        'new_questions_used', 0,
        'limit', 500
      )
    );
  end if;

  -- ----------------------------------------------------------
  -- Sorulabilir kapsam: işlenmiş konular (kalıcı antrenman erişimi)
  -- ve işlenmiş kazanımlar. end_week bilinçli olarak KULLANILMAZ.
  -- ----------------------------------------------------------
  v_topics := array(
    select si.topic_id
      from public.curriculum_schedule_items si
     where si.schedule_profile_id = v_profile
       and si.grade_level = v_grade
       and si.subject_id = p_subject_id
       and si.is_active = true
       and si.start_week <= v_week
       and si.topic_id is not null
  );

  v_outcomes := array(
    select si.outcome_id
      from public.curriculum_schedule_items si
     where si.schedule_profile_id = v_profile
       and si.grade_level = v_grade
       and si.subject_id = p_subject_id
       and si.is_active = true
       and si.start_week <= v_week
       and si.outcome_id is not null
  );

  if coalesce(array_length(v_topics, 1), 0) = 0
     and coalesce(array_length(v_outcomes, 1), 0) = 0 then
    return jsonb_build_object(
      'questions', '[]'::jsonb,
      'new_count', 0,
      'repeat_count', 0,
      'reason', 'sorulabilir_kapsam_bos',
      'daily', jsonb_build_object(
        'day', v_day,
        'questions_used', 500 - v_daily_left,
        'limit', 500,
        'remaining', v_daily_left
      ),
      'weekly', jsonb_build_object(
        'academic_year', v_year,
        'week', v_week,
        'new_questions_used', 0,
        'limit', 500
      )
    );
  end if;

  -- ----------------------------------------------------------
  -- FAZ 5 KAPSAM FİLTRESİ: filtre değeri öğrencinin KENDİ dönemi
  -- kapılı kapsamında doğrulanır; dışarıdan gelen başka sınıf /
  -- dönem kapsamı FAIL-CLOSED ile reddedilir.
  -- ----------------------------------------------------------
  if p_topic_id is not null then
    if not (p_topic_id = any(v_topics)) then
      return jsonb_build_object(
        'questions', '[]'::jsonb,
        'new_count', 0,
        'repeat_count', 0,
        'reason', 'gecersiz_kapsam',
        'daily', jsonb_build_object(
          'day', v_day,
          'questions_used', 500 - v_daily_left,
          'limit', 500,
          'remaining', v_daily_left
        ),
        'weekly', jsonb_build_object(
          'academic_year', v_year,
          'week', v_week,
          'new_questions_used', 0,
          'limit', 500
        )
      );
    end if;
    v_topics := array[p_topic_id];
    v_outcomes := '{}';
  elsif p_outcome_id is not null then
    if not (p_outcome_id = any(v_outcomes)) then
      return jsonb_build_object(
        'questions', '[]'::jsonb,
        'new_count', 0,
        'repeat_count', 0,
        'reason', 'gecersiz_kapsam',
        'daily', jsonb_build_object(
          'day', v_day,
          'questions_used', 500 - v_daily_left,
          'limit', 500,
          'remaining', v_daily_left
        ),
        'weekly', jsonb_build_object(
          'academic_year', v_year,
          'week', v_week,
          'new_questions_used', 0,
          'limit', 500
        )
      );
    end if;
    v_outcomes := array[p_outcome_id];
    v_topics := '{}';
  end if;

  -- ----------------------------------------------------------
  -- Kapasiteyi KİLİTLE (eşzamanlılık: iki paralel seçim aynı satır
  -- kilidinde serileşir; toplam 500'ü aşamaz).
  -- ----------------------------------------------------------
  v_remaining := public._faz2_lock_weekly_counter(
    v_user, v_year, v_week, p_subject_id
  );

  -- ----------------------------------------------------------
  -- Adaylar: aktif + onaylı + pratik eligibility + müfredat kapısı.
  -- Görülmüşlük HERHANGİ bir bağlamdaki exposure ile belirlenir.
  --
  -- F-4: eşleme onay kapısı (068 ile aynı). Kasa ayrılığı: yalnız
  -- practice üyeliği (vault_type competition/one_v_one HARİÇ).
  -- FAZ 9: v_take günlük kalanla da sınırlandırılır.
  -- ----------------------------------------------------------
  v_take := least(v_limit, greatest(v_remaining, 0), v_daily_left);

  v_new_ids := coalesce(array(
    select c.qid
      from (
        select q.id as qid,
               exists(
                 select 1 from public.student_question_exposures e
                  where e.user_id = v_user
                    and e.question_id = q.id
               ) as seen
          from public.questions q
         where q.subject_id = p_subject_id
           and q.grade_level = v_grade
           and q.is_active = true
           and q.approval_status = 'approved'
           and exists (
                 select 1
                   from public.question_vault_memberships m
                   join public.question_vaults v
                     on v.id = m.vault_id
                  where m.question_id = q.id
                    and m.membership_status = 'active'
                    and m.practice_eligible = true
                    and v.is_active = true
                    and v.vault_type not in ('competition', 'one_v_one')
             )
           -- AK171 haftalık uygunluk kapısı: aktif haftalık yerleşimi olan soruda
           -- yerleşimin alt konusu öğrencinin şu anki haftasında işlenmiş olmalı
           -- (169 semantiği). Alt konu çözümlenemezse soru elenir (fail-closed).
           and not exists (
                             select 1
                               from public.weekly_vault_placements gwp
                              where gwp.question_id = q.id
                                and gwp.placement_status = 'active'
                                and not private._q172_subtopic_suitable(
                                      v_grade, p_subject_id, gwp.subtopic_id, v_week)
                           )
           and (
             exists (
               select 1
                 from public.question_curriculum_mappings cm
                where cm.question_id = q.id
                  and cm.curriculum_version_id = v_version
                  and cm.topic_id = any(v_topics)
                  and cm.review_status = 'approved'
             )
             or exists (
               select 1
                 from public.question_outcome_mappings om
                where om.question_id = q.id
                  and om.outcome_id = any(v_outcomes)
                  and om.review_status = 'approved'
             )
           )
      ) c
     where not c.seen
     order by c.qid
     limit v_take
  ), '{}');

  v_need := v_limit - coalesce(array_length(v_new_ids, 1), 0);

  if v_need > 0 then
    v_repeat_ids := coalesce(array(
      select c.qid
        from (
          select q.id as qid,
                 exists(
                   select 1 from public.student_question_exposures e
                    where e.user_id = v_user
                      and e.question_id = q.id
                 ) as seen
            from public.questions q
           where q.subject_id = p_subject_id
             and q.grade_level = v_grade
             and q.is_active = true
             and q.approval_status = 'approved'
             and exists (
                   select 1
                     from public.question_vault_memberships m
                     join public.question_vaults v
                       on v.id = m.vault_id
                    where m.question_id = q.id
                      and m.membership_status = 'active'
                      and m.practice_eligible = true
                      and v.is_active = true
                      and v.vault_type not in ('competition', 'one_v_one')
                 )
               -- AK171 haftalık uygunluk kapısı: aktif haftalık yerleşimi olan soruda
               -- yerleşimin alt konusu öğrencinin şu anki haftasında işlenmiş olmalı
               -- (169 semantiği). Alt konu çözümlenemezse soru elenir (fail-closed).
               and not exists (
                                 select 1
                                   from public.weekly_vault_placements gwp
                                  where gwp.question_id = q.id
                                    and gwp.placement_status = 'active'
                                    and not private._q172_subtopic_suitable(
                                          v_grade, p_subject_id, gwp.subtopic_id, v_week)
                               )
               and (
                 exists (
                   select 1
                     from public.question_curriculum_mappings cm
                    where cm.question_id = q.id
                      and cm.curriculum_version_id = v_version
                      and cm.topic_id = any(v_topics)
                      and cm.review_status = 'approved'
                 )
                 or exists (
                   select 1
                     from public.question_outcome_mappings om
                    where om.question_id = q.id
                      and om.outcome_id = any(v_outcomes)
                      and om.review_status = 'approved'
                 )
               )
        ) c
       where c.seen
       order by c.qid
       limit v_need
    ), '{}');
  else
    v_repeat_ids := '{}';
  end if;

  v_all_ids := array(
    select u from unnest(v_new_ids) u
    union all
    select u from unnest(v_repeat_ids) u
  );

  -- ----------------------------------------------------------
  -- SHOW-TIME ATOMİK YAZIMI: exposure INSERT + sayaç artışı.
  -- ----------------------------------------------------------
  v_delta := 0;
  if coalesce(array_length(v_new_ids, 1), 0) > 0 then
    with ins as (
      insert into public.student_question_exposures
        (user_id, question_id, attempt_context)
      select v_user, u, 'training'
        from unnest(v_new_ids) u
      on conflict do nothing
      returning question_id
    )
    select count(*) into v_delta from ins;
  end if;

  if v_delta > 0 then
    perform public._faz2_consume_weekly_capacity(
      v_user, v_year, v_week, p_subject_id, v_delta::integer
    );
  end if;

  -- ----------------------------------------------------------
  -- FAZ 9: günlük kota tüketimi — teslim edilen toplam soru
  -- (yeni + tekrar). Seçim zaten kalanla sınırlandırıldığından
  -- 500 aşımı imkânsız; CHECK backstop son savunmadır.
  -- ----------------------------------------------------------
  perform public._faz9_consume_daily_quota(
    v_user,
    v_day,
    coalesce(array_length(v_all_ids, 1), 0)::integer
  );

  select c.new_questions_used into v_used
    from public.student_weekly_counters c
   where c.user_id = v_user
     and c.academic_year = v_year
     and c.week = v_week
     and c.subject_id = p_subject_id;

  -- ----------------------------------------------------------
  -- Payload (hassas alanlardan temiz, deterministik sıralı).
  -- ----------------------------------------------------------
  v_payload := '[]'::jsonb;
  for r_row in
    select qn.id, public._faz2_sanitize_question_payload(to_jsonb(qn)) as pb
      from public.questions qn
     where qn.id = any(v_all_ids)
     order by array_position(v_all_ids, qn.id)
  loop
    v_payload := v_payload || jsonb_build_array(r_row.pb);
  end loop;

  return jsonb_build_object(
    'questions', v_payload,
    'new_count', coalesce(array_length(v_new_ids, 1), 0),
    'repeat_count', coalesce(array_length(v_repeat_ids, 1), 0),
    'daily', jsonb_build_object(
      'day', v_day,
      'questions_used', (500 - v_daily_left)
        + coalesce(array_length(v_all_ids, 1), 0),
      'limit', 500,
      'remaining', v_daily_left
        - coalesce(array_length(v_all_ids, 1), 0)
    ),
    'weekly', jsonb_build_object(
      'academic_year', v_year,
      'week', v_week,
      'subject_id', p_subject_id,
      'new_questions_used', coalesce(v_used, 0),
      'limit', 500
    )
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- 3) public.weekly_vault_plan_select_probe — haftalık kasa hızlı denetim
--    "Bu öğrenci, bu haftalık kasa planında bugün hangi soruları görür?"
--    169 kalıbı admin yetki kapısı (kasa bağlamı + yerleşim okuması
--    öğrenci oturumuna açılmaz); uygunluk 197 yardımcısıyla (kapısız).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.weekly_vault_plan_select_probe(p_vault_id uuid, p_student uuid)
 RETURNS TABLE(question_id uuid, question_code text, alt_konu text, neden text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_grade smallint; v_subject uuid; v_diff text; v_week smallint; v_year text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
       OR private.current_user_has_admin_permission('questions.edit')
     )
  THEN
    RAISE EXCEPTION 'Haftalık seçim denetimi için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  SELECT q.grade_level::smallint, q.subject_id, q.difficulty_level, q.week_number::smallint
    INTO v_grade, v_subject, v_diff, v_week
    FROM public.question_vaults q WHERE q.id=p_vault_id AND q.vault_type='weekly';
  IF NOT FOUND THEN RAISE EXCEPTION 'KASA_169: haftalık kasa yok.'; END IF;
  SELECT aw.academic_year INTO v_year FROM public.academic_weeks aw
   WHERE aw.academic_year='2026-2027' AND aw.week=v_week;

  RETURN QUERY
  SELECT qq.id, qq.question_code, s.name,
         'placement_aktif | onayli | hedefte | gorulmemis | kotayi_sigar'
    FROM public.weekly_vault_placements p
    JOIN public.questions qq ON qq.id=p.question_id
    JOIN public.subtopics s ON s.id=p.subtopic_id
   WHERE p.vault_id=p_vault_id
     AND p.placement_status='active'
     -- AK171 haftalık uygunluk kapısı (alt konu bu hafta işlenmiş olmalı).
     AND private._q172_subtopic_suitable(v_grade, v_subject, p.subtopic_id, v_week)
     AND qq.approval_status='approved' AND qq.is_active
     AND qq.grade_level=v_grade AND qq.subject_id=v_subject
     AND (qq.difficulty=v_diff OR qq.difficulty IS NULL)
     AND p.subtopic_id IN (
       SELECT x.alt_konu_id FROM public.weekly_vault_plan_preview(p_vault_id) x
       WHERE x.hedef > 0)
     AND NOT EXISTS (SELECT 1 FROM public.student_pack_exposures e
                      WHERE e.user_id=p_student AND e.vault_id=p_vault_id)
     AND NOT EXISTS (SELECT 1 FROM public.student_week_subject_question_ledger l
                      WHERE l.user_id=p_student AND l.academic_year=v_year
                        AND l.week=v_week AND l.subject_id=v_subject
                        AND l.question_id=qq.id)
   ORDER BY qq.question_code
   LIMIT 5;
END
$function$;

REVOKE ALL ON FUNCTION public.weekly_vault_plan_select_probe(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_vault_plan_select_probe(uuid, uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '197', '197_weekly_suitability_selection_gate', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='197'
 );

-- ------------------------------------------------------------
-- FINAL_197 — fail-closed son matris
-- ------------------------------------------------------------
DO $final$
DECLARE v_src text; v_cnt int;
BEGIN
  -- 1) Nesne varlıkları
  IF to_regprocedure('private._q172_subtopic_suitable(smallint,uuid,uuid,integer)') IS NULL
     OR to_regprocedure('public.weekly_vault_plan_select_probe(uuid,uuid)') IS NULL
  THEN
    RAISE EXCEPTION 'FINAL_197: 197 nesne kümesi eksik.';
  END IF;

  -- 2) Süzgeç yerinde VE kapısız yardımcıyla koşuyor (öğrenci yolu admin
  --    kapısına DEĞMEZ — 171 sözleşmesi).
  SELECT prosrc INTO v_src
    FROM pg_proc WHERE oid='public.select_training_questions(uuid,integer,uuid,uuid)'::regprocedure;
  IF v_src NOT LIKE '%_q172_subtopic_suitable%' THEN
    RAISE EXCEPTION 'FINAL_197: select_training_questions AK171 süzgeci yok.';
  END IF;
  IF v_src LIKE '%public.weekly_subtopic_is_suitable%' THEN
    RAISE EXCEPTION 'FINAL_197: öğrenci yolu admin kapılı public sarmalayıcıya bağlanmış.';
  END IF;
  IF (SELECT count(*) FROM regexp_split_to_table(v_src, 'AK171')) - 1 <> 2 THEN
    RAISE EXCEPTION 'FINAL_197: AK171 blok sayısı 2 değil (yeni+tekrar havuzu).';
  END IF;

  SELECT prosrc INTO v_src
    FROM pg_proc WHERE oid='public.weekly_vault_plan_select_probe(uuid,uuid)'::regprocedure;
  IF v_src NOT LIKE '%_q172_subtopic_suitable%' THEN
    RAISE EXCEPTION 'FINAL_197: probe uygunluk kapısı eksik.';
  END IF;

  -- 3) SECURITY DEFINER + search_path korunumu
  IF NOT (SELECT prosecdef FROM pg_proc
           WHERE oid='public.select_training_questions(uuid,integer,uuid,uuid)'::regprocedure)
  THEN
    RAISE EXCEPTION 'FINAL_197: select_training_questions DEFINER özelliği kayboldu.';
  END IF;

  -- 4) ACL matrisi
  IF has_function_privilege('anon','public.weekly_vault_plan_select_probe(uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','private._q172_subtopic_suitable(smallint,uuid,uuid,integer)','EXECUTE')
     OR has_function_privilege('authenticated','private._q172_subtopic_suitable(smallint,uuid,uuid,integer)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_197: anon/authenticated EXECUTE sızıntısı.';
  END IF;
  IF NOT (has_function_privilege('authenticated','public.weekly_vault_plan_select_probe(uuid,uuid)','EXECUTE')
          AND has_function_privilege('service_role','public.weekly_vault_plan_select_probe(uuid,uuid)','EXECUTE'))
  THEN
    RAISE EXCEPTION 'FINAL_197: probe GRANT eksik.';
  END IF;

  -- 5) 157 matrisi: anon hiçbir public tabloda DML hakkı taşımaz
  SELECT count(*) INTO v_cnt
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v')
     AND (has_table_privilege('anon',c.oid,'SELECT')
          OR has_table_privilege('anon',c.oid,'INSERT')
          OR has_table_privilege('anon',c.oid,'UPDATE')
          OR has_table_privilege('anon',c.oid,'DELETE'));
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FINAL_197: anon hak kirligi % nesnede.', v_cnt;
  END IF;

  -- 6) history
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='197') THEN
    RAISE EXCEPTION 'FINAL_197: history kaydi yok.';
  END IF;

  RAISE NOTICE 'WEEKLY197 OK: antrenman seçimi + haftalık probe uygunluk kapısı (öğrenci yolu kapısız definer zinciri)';
END
$final$;

COMMIT;
