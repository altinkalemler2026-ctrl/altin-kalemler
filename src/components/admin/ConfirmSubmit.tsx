"use client"

/**
 * AK-17 — Yıkıcı/eylem düğmeleri için tek kullanımlık onay adımı.
 *
 * İlk tıklama yalnız onay sorusunu açar (hiçbir form gönderilmez);
 * gerçek submit ancak "Onayla" ile gerçekleşir. Vazgeç ilk duruma döner.
 * Mevcut <form action={serverAction}>= deseninin içine yerleştirilir;
 * submit düğmesi formun içinde kalır, name/value taşır (çok düğmeli
 * formlarda hangi eylem olduğu korunur).
 */

import { useEffect, useRef, useState } from "react"

export type ConfirmSubmitProps = {
  /** Form alanı adına gönderilecek değer (varsa). */
  name?: string
  value?: string
  /** Birinci adım düğme metni. */
  label: string
  /** Onay (submit) düğmesi metni; verilmezse label kullanılır. */
  confirmLabel?: string
  /** Vazgeç düğmesi metni. */
  cancelLabel?: string
  /** Düğme stilleri. */
  className?: string
  /** Varsa formun name="..." ile aynı ada yazma yerine ayrı alan. */
  danger?: boolean
}

export default function ConfirmSubmit({
  name,
  value,
  label,
  confirmLabel,
  cancelLabel = "Vazgeç",
  className,
  danger = false,
}: ConfirmSubmitProps) {
  const [armed, setArmed] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (armed) confirmRef.current?.focus()
  }, [armed])

  if (!armed) {
    return (
      <button
        type="button"
        onClick={() => setArmed(true)}
        className={className}
      >
        {label}
      </button>
    )
  }

  return (
    <span
      role="group"
      aria-label={`Onay adımı: ${label}`}
      className={`inline-flex flex-wrap items-center gap-2 rounded-xl border px-2 py-1 ${
        danger ? "border-red-300 bg-red-50" : "border-amber-300 bg-amber-50"
      }`}
    >
      <span className={`text-xs font-semibold ${danger ? "text-red-900" : "text-amber-900"}`}>
        Emin misiniz?
      </span>
      <button
        ref={confirmRef}
        type="submit"
        name={name}
        value={value}
        className={className}
      >
        {confirmLabel ?? label}
      </button>
      <button
        type="button"
        onClick={() => setArmed(false)}
        className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-medium text-gray-700 hover:bg-white"
      >
        {cancelLabel}
      </button>
    </span>
  )
}
