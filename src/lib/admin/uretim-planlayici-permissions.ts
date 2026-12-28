import "server-only"

import { createClient } from "@/lib/supabase/server"

type PermissionRpc = (
  functionName: "teacher_review_admin_has_permission",
  args: { p_permission_code: string },
) => Promise<{ data: boolean | null; error: { message: string } | null }>

export async function hasUretimPlanlayiciPermission(): Promise<boolean> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as PermissionRpc
  const [aiResult, approveResult] = await Promise.all([
    rpc("teacher_review_admin_has_permission", {
      p_permission_code: "ai.manage",
    }),
    rpc("teacher_review_admin_has_permission", {
      p_permission_code: "questions.approve",
    }),
  ])
  return (
    (aiResult.error === null && aiResult.data === true) ||
    (approveResult.error === null && approveResult.data === true)
  )
}
