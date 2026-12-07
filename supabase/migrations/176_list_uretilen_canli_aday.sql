-- 176 — Üretim Talepleri listesindeki "Üretilen" sayacı: harici üretimde
-- talep detayıyla (170: admin_uretim_talep_detay) AYNI doğrulanmış kaynaktan.
--
-- Sorun: liste 139 RPC'si generated_count'u yalnız
-- question_generation_requests.generated_candidate_count kolonundan okuyordu;
-- harici üretim hattı (öğretmen adayı girişi) bu kolonu hiç güncellemez, bu
-- yüzden detay "Üretilen 1" derken liste "Üretilen 0" gösteriyordu.
--
-- Kural (detayla birebir aynı): harici üretim taleplerinde
--   GREATEST(kolon, talebe bağlı BENZERSİZ aday sayısı)
-- burada bağlı aday = ai_question_staging satırları
--   (metadata.generation_request_id = talep kimliği).
-- Dahili üretim yolu (internal_ai) MEVCUT davranışını korur: yalnız kolon.
--
-- Performans/sözleşme: tek RETURN QUERY içinde bir kümeleme JOIN'i eklenir;
-- talep başına ayrı sorgu YOK. Sıralama (created_at DESC), limit tavanı
-- (1..200), yetki kapısı ve dönüş imzası 139 ile birebir aynıdır.

CREATE OR REPLACE FUNCTION public.list_question_generation_requests(p_limit integer DEFAULT 50)
 RETURNS TABLE(request_id uuid, request_status text, requested_quantity integer, generated_count integer, producer_type text, dispatch_mode text, dispatch_id uuid, dispatch_status text, dispatch_requested integer, dispatch_inserted integer, dispatch_invalid integer, dispatch_duplicate integer, ai_job_id uuid, ai_job_status text, ai_job_attempts integer, ai_job_error_code text, batch_id uuid, batch_count integer, last_error_message text, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT private.current_user_has_admin_permission('ai.manage')
     AND NOT private.current_user_has_admin_permission('questions.approve')
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  RETURN QUERY
  WITH latest_dispatch AS (
    SELECT DISTINCT ON (d.generation_request_id)
      d.generation_request_id, d.id, d.status, d.requested_quantity,
      d.inserted_quantity, d.invalid_quantity, d.duplicate_quantity, d.error_message
    FROM public.ai_question_generation_dispatches d
    ORDER BY d.generation_request_id, d.created_at DESC
  ),
  latest_job AS (
    SELECT DISTINCT ON (j.generation_request_id)
      j.generation_request_id, j.id, j.status, j.attempt_count, j.error_code
    FROM public.ai_jobs j
    WHERE j.job_type = 'question_generation'
      AND j.generation_request_id IS NOT NULL
    ORDER BY j.generation_request_id, j.created_at DESC
  ),
  batch_counts AS (
    SELECT b.generation_request_id, count(*) AS batch_count
    FROM public.candidate_question_batches b
    WHERE b.generation_request_id IS NOT NULL
    GROUP BY b.generation_request_id
  ),
  -- Detay RPC'siyle (admin_uretim_talep_detay) aynı bağlı aday tanımı:
  -- metadata.generation_request_id üzerinden talebe bağlı staging satırları.
  staged_counts AS (
    SELECT s.metadata ->> 'generation_request_id' AS request_id_text,
           count(DISTINCT s.id)::integer AS staged_count
    FROM public.ai_question_staging s
    WHERE jsonb_typeof(s.metadata) = 'object'
      AND s.metadata ? 'generation_request_id'
    GROUP BY 1
  )
  SELECT
    r.id,
    r.request_status,
    r.requested_question_count,
    CASE
      WHEN r.dispatch_mode = 'external_batch'
        OR r.producer_type = 'external_batch'
      THEN GREATEST(COALESCE(r.generated_candidate_count, 0), COALESCE(sc.staged_count, 0))::integer
      ELSE COALESCE(r.generated_candidate_count, 0)
    END,
    r.producer_type,
    r.dispatch_mode,
    d.id,
    d.status,
    d.requested_quantity,
    d.inserted_quantity,
    d.invalid_quantity,
    d.duplicate_quantity,
    j.id,
    j.status,
    j.attempt_count,
    j.error_code,
    bc.generation_request_id,
    COALESCE(bc.batch_count, 0)::integer,
    d.error_message,
    r.created_at,
    r.updated_at
  FROM public.question_generation_requests r
  LEFT JOIN latest_dispatch d ON d.generation_request_id = r.id
  LEFT JOIN latest_job j ON j.generation_request_id = r.id
  LEFT JOIN batch_counts bc ON bc.generation_request_id = r.id
  LEFT JOIN staged_counts sc ON sc.request_id_text = r.id::text
  ORDER BY r.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)::int;
END;
$function$;
