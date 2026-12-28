-- 177 — Talep detayına "Talebe bağlı aday" sayacı:
-- detay ekranında üç ayrık ölçüm yan yana okunabilsin:
--   Üretilen          = GREATEST(kayıtlı kolon, talebe bağlı aday)  (mevcut hesap, değişmedi)
--   Talebe bağlı aday = talep kimliğine bağlı BENZERSİZ staging kaydı (durum filtresi YOK)
--   Denetimdeki aday  = bağlı adaylardan reddedilmiş/kasaya yerleşmiş OLMAYANLAR (mevcut filtre)
-- Böylece reddedilen veya yerleşen aday varken GREATEST tavanı ile canlı bağlı sayısı
-- birbirine karışmaz. Imza ve yetki kapısı 170 ile birebir aynıdır; yalnız QA DB'de
-- uygulanmıştır.
CREATE OR REPLACE FUNCTION public.admin_uretim_talep_detay(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_r record;
  v_kasa text;
  v_plan jsonb := '[]'::jsonb;
  v_onaylayan text;
  v_gen bigint := 0;
  v_bagli bigint := 0;
  v_den bigint := 0;
  v_onay bigint := 0;
  v_yer bigint := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = 'P0001';
  END IF;

  SELECT r.* INTO v_r FROM public.question_generation_requests r WHERE r.id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Talep bulunamadı.' USING ERRCODE = 'P0001';
  END IF;

  SELECT v.vault_code INTO v_kasa
  FROM public.question_vaults v WHERE v.id = v_r.vault_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'konu_adi', tp.name,
           'alt_konu_adi', st.name,
           'alt_konu_id', (row ->> 'subtopic_id')::uuid,
           'zorluk', row ->> 'difficulty',
           'secilen', (row ->> 'selected')::integer
         ) ORDER BY ord), '[]'::jsonb)
    INTO v_plan
  FROM jsonb_array_elements(COALESCE(v_r.ai_generation_spec -> 'plan_rows', '[]'::jsonb))
         WITH ORDINALITY AS x(row, ord)
  LEFT JOIN public.topics tp ON tp.id = NULLIF(row ->> 'topic_id', '')::uuid
  LEFT JOIN public.subtopics st ON st.id = NULLIF(row ->> 'subtopic_id', '')::uuid;

  SELECT u.email INTO v_onaylayan
  FROM auth.users u WHERE u.id = v_r.approved_by;

  -- Canlı aşama sayaçları: 170 metadata bağı üzerinden (dış üretim hattında
  -- request kolonları boru hattı tarafından hiç güncellenmeyebilir; teslim
  -- ekranı GERÇEK bağlı aday sayısını göstermeli).
  SELECT
    count(*),
    count(DISTINCT s.id),
    count(*) FILTER (WHERE s.staging_status NOT IN ('rejected','promoted','already_promoted')),
    count(*) FILTER (WHERE s.staging_status IN ('approved','ready')),
    count(*) FILTER (WHERE w.id IS NOT NULL)
  INTO v_gen, v_bagli, v_den, v_onay, v_yer
  FROM public.ai_question_staging s
  LEFT JOIN public.weekly_vault_placements w
    ON w.question_id = s.final_question_id
   AND w.vault_id = v_r.vault_id
   AND w.placement_status = 'active'
  WHERE s.metadata ->> 'generation_request_id' = p_request_id::text;

  RETURN jsonb_build_object(
    'talep_id', v_r.id,
    'durum', v_r.request_status,
    'kasa_kodu', v_kasa,
    'istenen', v_r.requested_question_count,
    'uretilen', GREATEST(COALESCE(v_r.generated_candidate_count, 0), v_gen),
    'talebe_bagli_aday', v_bagli,
    'denetimdeki_aday', v_den,
    'plan_inceleme_payi', COALESCE(v_r.review_question_count, 0),
    'gorev_bekleyen', (SELECT count(*)::integer
                         FROM public.admin_bulk_gate_tasks g
                        WHERE g.status IN ('pending','claimed')
                          AND g.staging_question_id IN (
                                SELECT s4.id FROM public.ai_question_staging s4
                                 WHERE s4.metadata ->> 'generation_request_id' = p_request_id::text)),
    'gorev_toplam', (SELECT count(*)::integer
                       FROM public.admin_bulk_gate_tasks g
                      WHERE g.staging_question_id IN (
                            SELECT s5.id FROM public.ai_question_staging s5
                             WHERE s5.metadata ->> 'generation_request_id' = p_request_id::text)),
    'onaylanan', GREATEST(COALESCE(v_r.approved_question_count, 0), v_onay),
    'reddedilen', v_r.rejected_question_count,
    'kasaya_yerlesen', GREATEST(COALESCE(v_r.placed_question_count, 0), v_yer),
    'mevcut_uyelik', v_r.current_question_count,
    'ureatici_turu', v_r.producer_type,
    'dagitim_modu', v_r.dispatch_mode,
    'gorevli_ogretmen', NULLIF(btrim(COALESCE(v_r.producer_config ->> 'teacher_name', '')), ''),
    'producer_config', v_r.producer_config,
    'onaylayan', v_onaylayan,
    'onay_zamani', to_char(v_r.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI'),
    'ceo_task_id', v_r.metadata ->> 'ceo_task_id',
    'ceo_task_state', v_r.metadata ->> 'ceo_task_state',
    'ceo_task_reason', v_r.metadata ->> 'ceo_task_reason',
    'ceo_task_linked_at', v_r.metadata ->> 'ceo_task_linked_at',
    'plan_rows', v_plan,
    'plan_notu', v_r.ai_generation_spec ->> 'plan_note',
    'olustma', to_char(v_r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')
  );
END;
$function$;
