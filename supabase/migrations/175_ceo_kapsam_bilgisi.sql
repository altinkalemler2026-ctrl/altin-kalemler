-- 175: QA CEO devir testi — CEO akışına üretim talebi kapsamını (sınıf/ders/
-- kazanım/zorluk) taşır. İki parça:
--  A) admin_ceo_kapsam_bilgisi(uuid): panelin (actions.ts 170 akışı) kart
--     açıklamasına yazdığı salt-okunur kapsam JSON'u. Kazanım çözümleme
--     sözleşmesi planla aynı: kazanım > alt konu eşlemesi.
--  B) build_ceo_task_instruction(uuid) güncellemesi: CEO'nun MCP
--     get_task_details ile okuduğu talimata kapsam satırını ekler. Eski
--     sürümde kazanım/zorluk yoktu; öğretmen "hedef kazanım belirsiz" diye
--     blocked oluyordu (2026-12-05 QA kanıtı).
-- Uygulama alanı: yalnız akrev QA (bu sürüm orada canlı). Geri alma: önceki
-- build_ceo_task_instruction tanımını geri yükle; A fonksiyonu bağımsızdır.
create or replace function public.admin_ceo_kapsam_bilgisi(p_request_id uuid)
 returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_r        record;
  v_kasa     record;
  v_satir    jsonb;
  v_kazanim  text;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and not (
       private.current_user_has_admin_permission('ai.manage')
       or private.current_user_has_admin_permission('questions.approve')
     )
  then
    raise exception 'Admin permission required.';
  end if;

  select r.* into v_r
  from public.question_generation_requests r
  where r.id = p_request_id;
  if not found then
    raise exception 'Talep bulunamadı.' using errcode = 'P0001';
  end if;

  select v.grade_level, v.difficulty_level, s.name as ders_adi
    into v_kasa
  from public.question_vaults v
  left join public.subjects s on s.id = v.subject_id
  where v.id = v_r.vault_id;

  v_satir := coalesce(v_r.ai_generation_spec -> 'plan_rows' -> 0, '{}'::jsonb);

  -- Kazanım önceliği plan sözleşmesiyle aynı: kazanım > alt konu eşlemesi.
  select co.outcome_code into v_kazanim
  from public.curriculum_outcomes co
  where co.id = nullif(v_satir ->> 'outcome_id', '')::uuid
  limit 1;

  if v_kazanim is null then
    select co.outcome_code into v_kazanim
    from public.curriculum_outcomes co
    where co.subtopic_id = nullif(v_satir ->> 'subtopic_id', '')::uuid
    order by co.sort_order
    limit 1;
  end if;

  return jsonb_build_object(
    'sinif',        v_kasa.grade_level,
    'ders',         v_kasa.ders_adi,
    'zorluk',       coalesce(v_satir ->> 'difficulty', v_kasa.difficulty_level),
    'kazanim_kodu', v_kazanim
  );
end;
$$;

create or replace function public.build_ceo_task_instruction(request_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select format(
    $txt$QA Tek Tık Üretim Testi — Tek Soru Üretimi (otomasyon testi).
Bu görev tek bir özgün soru üretimidir.
Kapsam: sınıf %s, ders %s, kazanım %s, zorluk %s, istenen sayı %s.
1) Aynı kazanımdan önceki onaylı soruları tekrar ETME; soru ÖZGÜN olsun.
2) Olgun, kökü ve tüm çarpanları 1–99 aralığında tamsayı olan tam sayı seç; çarpan listesi ve doğru şık matematiksel olarak tutarlı olsun.
3) Kazanım ve zorluğa uygun, Türkçe, açıklayıcı bir soru üret.
4) Denetimden geçen adayı "Soruyu Gönder" bağlantısıyla panele gönder.
5) Panelde insan onayı varsa aday yayınlanır. Bittiğinde görevi tamamlandı olarak kapat.$txt$,
    coalesce(v.grade_level::text, '?'),
    coalesce(s.name, '?'),
    coalesce(o.outcome_code || ' — ' || left(o.outcome_text, 160), '?'),
    coalesce(req.ai_generation_spec->'plan_rows'->0->>'difficulty', '?'),
    req.requested_question_count::text
  )
  from public.question_generation_requests req
  left join public.question_vaults v on v.id = req.vault_id
  left join public.subjects s on s.id = v.subject_id
  left join public.curriculum_outcomes o
    on o.id::text = (req.ai_generation_spec->'plan_rows'->0->>'outcome_id')
    and o.subject_id = v.subject_id and o.grade_level = v.grade_level
  where req.id = request_id;
$$;
revoke execute on function public.build_ceo_task_instruction(uuid) from public, anon, authenticated;
grant execute on function public.build_ceo_task_instruction(uuid) to service_role;
