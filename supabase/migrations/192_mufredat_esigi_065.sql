-- ============================================================
-- 192 — MÜFREDAT KAPISI EŞİĞİ 0.65 (KULLANICI KARARI, 2026-12-16)
--
-- R11 §2.1 kalibrasyonu (200 etiketli soru + bağımsız doğrulama):
-- 0.90 uygun soruların yalnız %42'sini geçiriyor (insan kuyruğu %77,5);
-- 0.65, aykırı-false-positive ÜRETMEYEN (0/50 kalibrasyon, 0/15 holdout)
-- en düşük eşik. Kullanıcı kararı: müfredat eşiği 0.65.
-- Cevap ve kalite kapısı eşikleri DEĞİŞMEZ (0.90 / 0.90+0.85).
--
-- Kapsam (üç yazma noktası, hepsi yalnız curriculum):
--   1) start_bulk_gate_control (154 canlı sürüm) içindeki
--      start_curriculum_fit_verification çağrısı 0.90 → 0.65.
--   2) public/private start_curriculum_fit_verification PARAMETRE
--      VARSAYILANI 0.90 → 0.65 (panel ve etkileşim yolundan başlatan
--      çağrılar eşiksiz gelir; varsayılan tek gerçek kaynak olsun).
--     3) Açık koşumlardan kalan, henüz doğrulanmamış ve insan kararı
--      verilmemiş curriculum run satırlarının minimum_confidence'ı 0.65
--      (konsensüs run satırından okunur — 034:747). verified runların
--     geçmiş kaydı VE insan kararı verilenler AYNEN kalır.
-- ============================================================
BEGIN;

-- 1) Toplu kontrol: müfredat çağrı satırı 0.65 (cevap/kalite satırları
--    değişmeden korunur; gövde 154 canlı sürümünden alınmadır).
CREATE OR REPLACE FUNCTION public.start_bulk_gate_control(p_batch_id uuid, p_scope text, p_candidate_ids uuid[] DEFAULT ARRAY[]::uuid[], p_gates text[] DEFAULT ARRAY[]::text[], p_group_filter text DEFAULT NULL::text, p_model text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_plan jsonb;
  v_task jsonb;
  v_run_id uuid;
  v_bulk_run_id uuid;
  v_created integer := 0;
  v_errors jsonb := '[]'::jsonb;
  v_staging uuid;
  v_gate text;
  v_role text;
  v_need_start boolean;
  v_gate_run_id uuid;
  v_snapshot jsonb;
  v_position integer;
  v_start_error text;
  v_carry_attempts integer;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  IF p_scope NOT IN ('selection', 'filter') THEN
    RAISE EXCEPTION 'Invalid bulk scope.';
  END IF;

  IF COALESCE(btrim(p_model), '') = '' THEN
    RAISE EXCEPTION 'Model identifier is required.';
  END IF;

  -- MODEL BEYAZ LİSTESİ (sunucu garantisi; TS katmanına ek)
  IF NOT (p_model = ANY(private.bulk_allowed_models())) THEN
    RAISE EXCEPTION 'Bulk model is not allowed.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_gates, ARRAY[]::text[])) g(g)
    WHERE g.g NOT IN ('answer', 'curriculum', 'quality')
  ) THEN
    RAISE EXCEPTION 'Unsupported gate for bulk control.';
  END IF;

  IF p_scope = 'selection'
     AND COALESCE(array_length(p_candidate_ids, 1), 0) = 0
  THEN
    RAISE EXCEPTION 'No candidate selected.';
  END IF;

  -- Plan sunucuda yeniden hesaplanır (istemci listesi güvenilmez).
  v_plan := private.bulk_gate_plan(
    p_batch_id,
    p_scope,
    p_candidate_ids,
    p_gates,
    p_group_filter
  );

  INSERT INTO public.admin_bulk_gate_runs (
    batch_id,
    scope,
    filter_spec,
    gates,
    model,
    status,
    planned_candidate_count,
    planned_task_count,
    planned_model_call_count,
    cost_estimate_status,
    cost_estimate_minor_units,
    cost_currency,
    created_by
  )
  VALUES (
    p_batch_id,
    p_scope,
    jsonb_build_object('group', p_group_filter),
    COALESCE(p_gates, ARRAY[]::text[]),
    p_model,
    'planned',
    (v_plan ->> 'selected_candidate_count')::integer,
    jsonb_array_length(v_plan -> 'tasks'),
    (v_plan ->> 'planned_model_calls')::integer,
    'unavailable',
    NULL,
    NULL,
    auth.uid()
  )
  RETURNING id INTO v_bulk_run_id;

  FOR v_task IN SELECT value FROM jsonb_array_elements(v_plan -> 'tasks') AS t(value)
  LOOP
    v_staging := (v_task ->> 'staging_question_id')::uuid;
    v_gate := (v_task ->> 'gate_key');
    v_role := (v_task ->> 'gate_role');
    v_need_start := COALESCE((v_task ->> 'need_start')::boolean, false);
    v_gate_run_id := (v_task ->> 'gate_run_id')::uuid;
    v_snapshot := v_task -> 'content_snapshot';
    v_position := (v_task ->> 'candidate_position')::integer;

    -- DENEME TAŞIMA (G7): aynı (aday, kapı, rol) için 'run_cancelled'
    -- terminal olmuş görevlerin en yüksek attempt_count'u yeni göreve
    -- taşınır; 2 ile sınırlanır (yeni görev en az 1 taze deneme alır,
    -- asla 3 tam hak değil). Geçmiş satırlar olduğu gibi kalır.
    SELECT LEAST(coalesce(max(c.attempt_count), 0), 2)
    INTO v_carry_attempts
    FROM public.admin_bulk_gate_tasks c
    WHERE c.staging_question_id = v_staging
      AND c.gate_key = v_gate
      AND c.gate_role = v_role
      AND c.status = 'skipped'
      AND c.error_code = 'run_cancelled';

    -- Kapı çalıştırma kaydı yoksa oluştur (mevcut start RPC'ler üzerinden;
    --   guard ve kapı sözleşmesi AYNEN korunur).
    IF v_need_start THEN
      BEGIN
        IF v_gate = 'answer' THEN
          v_gate_run_id := private.start_answer_verification(v_staging, 0.90);
        ELSIF v_gate = 'curriculum' THEN
          -- 192: müfredat eşiği kullanıcı kararı 0.65 (R11 §2.1).
          v_gate_run_id := private.start_curriculum_fit_verification(v_staging, 0.65);
        ELSIF v_gate = 'quality' THEN
          v_gate_run_id := private.start_question_quality_review(v_staging, 0.90, 0.85);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_start_error := SQLERRM;
        v_gate_run_id := NULL;
      END;
    END IF;

    IF v_start_error IS NOT NULL THEN
      v_errors := v_errors || jsonb_build_object(
        'staging_question_id', v_staging,
        'candidate_position', v_position,
        'gate_key', v_gate,
        'gate_role', v_role,
        'error_code', 'gate_start_failed',
        'error_message', v_start_error
      );
      v_start_error := NULL;
      CONTINUE;
    END IF;

    IF v_gate_run_id IS NULL THEN
      v_errors := v_errors || jsonb_build_object(
        'staging_question_id', v_staging,
        'candidate_position', v_position,
        'gate_key', v_gate,
        'gate_role', v_role,
        'error_code', 'gate_run_missing',
        'error_message', 'Gate run could not be opened.'
      );
      CONTINUE;
    END IF;

    -- Görev ekleme: plan-INSERT yarış penceresine karşı kısmi unique
    -- index ile korunur; ihlal bütün koşumu DEĞİL, yalnız o görevi
    -- düşürür (fail-closed; mükerrer çalışma oluşmaz).
    BEGIN
      INSERT INTO public.admin_bulk_gate_tasks (
        bulk_run_id,
        staging_question_id,
        candidate_position,
        gate_key,
        gate_role,
        status,
        attempt_count,
        gate_run_id,
        content_snapshot
      )
      VALUES (
        v_bulk_run_id,
        v_staging,
        v_position,
        v_gate,
        v_role,
        'pending',
        v_carry_attempts,
        v_gate_run_id,
        v_snapshot
      )
      ON CONFLICT (bulk_run_id, staging_question_id, gate_key, gate_role)
      DO NOTHING;

      IF FOUND THEN
        v_created := v_created + 1;
      END IF;
    EXCEPTION
      WHEN unique_violation THEN
        v_errors := v_errors || jsonb_build_object(
          'staging_question_id', v_staging,
          'candidate_position', v_position,
          'gate_key', v_gate,
          'gate_role', v_role,
          'error_code', 'duplicate_pending_task',
          'error_message', 'Aynı (aday, kapı, rol) için bekleyen/çalışan görev zaten var; ikinci kopya oluşturulmadı.'
        );
    END;
  END LOOP;

  UPDATE public.admin_bulk_gate_runs
  SET
    planned_task_count = v_created,
    planned_model_call_count = v_created,
    status = CASE WHEN v_created = 0 THEN 'completed' ELSE 'planned' END
  WHERE id = v_bulk_run_id;

  RETURN jsonb_build_object(
    'bulk_run_id', v_bulk_run_id,
    'created_task_count', v_created,
    'selected_candidate_count', (v_plan ->> 'selected_candidate_count')::integer,
    'skipped', v_plan -> 'skipped',
    'human_queue', v_plan -> 'human_queue',
    'errors', v_errors,
    'planned_model_calls', v_created,
    'cost_estimate_status', 'unavailable',
    'cost_estimate_minor_units', NULL,
    'cost_currency', NULL,
    'model', p_model
  );
END;
$function$;

REVOKE ALL
  ON FUNCTION public.start_bulk_gate_control(uuid, text, uuid[], text[], text, text)
  FROM PUBLIC, anon;

GRANT EXECUTE
  ON FUNCTION public.start_bulk_gate_control(uuid, text, uuid[], text[], text, text)
  TO authenticated, service_role;

-- 2) Parametre varsayılanları (panel/etkileşim yolu eşiksiz çağırır).
-- AK-09 ZORUNLU SAPMA (bug fix): "ALTER FUNCTION ... DEFAULT" PostgreSQL
-- sözdizimi DEĞİLDİR (hiçbir PG sürümünde çalışmaz; taze zincirde
-- 268. satırda CHAIN_FAIL ölçüldü). PG mevcut fonksiyonun parametre
-- varsayılanını sonradan değiştirmeye izin vermez (CREATE OR REPLACE de
-- değiştirmez). TASLAK NİYETİ (eşiksiz çağrı → 0.90 yerine 0.65) tek
-- argümanlı overload sarmalayıcılarla birebir sağlanır: birebir-arity
-- eşleşmesi varsayılan-tamamlamalı iki-argümanlı adaydan önceliklidir,
-- dolayısıyla tüm "eşiksiz" çağrılar artık 0.65 görür; açık iki
-- argümanlı çağrılar etkilenmez. Güvenlik nitelikleri 034'teki
-- hedeflerle birebir kopyalanmıştır (public INVOKER, private DEFINER,
-- search_path='').
CREATE OR REPLACE FUNCTION public.start_curriculum_fit_verification(
  p_staging_question_id uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT public.start_curriculum_fit_verification(
    p_staging_question_id,
    0.65::numeric
  );
$$;

REVOKE ALL
  ON FUNCTION public.start_curriculum_fit_verification(uuid)
  FROM PUBLIC, anon;

GRANT EXECUTE
  ON FUNCTION public.start_curriculum_fit_verification(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.start_curriculum_fit_verification(
  p_staging_question_id uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.start_curriculum_fit_verification(
    p_staging_question_id,
    0.65::numeric
  );
$$;

REVOKE ALL
  ON FUNCTION private.start_curriculum_fit_verification(uuid)
  FROM PUBLIC, anon;

GRANT EXECUTE
  ON FUNCTION private.start_curriculum_fit_verification(uuid)
  TO authenticated, service_role;

-- 3) Koşumda açık curriculum run'larının eşiği güncellenir
--    (konsensüs run.minimum_confidence'ı okur). verified / insan
--    kararı verilmiş satırlara dokunulmaz — denetim izi korunur.
UPDATE public.ai_curriculum_fit_runs
   SET minimum_confidence = 0.65,
       updated_at = now()
 WHERE minimum_confidence = 0.90
   AND human_decision IS NULL
   AND status <> 'verified';

COMMIT;

SELECT '192 uygulandi' AS sonuc;
