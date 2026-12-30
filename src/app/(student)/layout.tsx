import { redirect } from "next/navigation"

import AkademiNav from "@/components/student/AkademiNav"
import { ThemeProvider } from "@/lib/ui/theme-context"
import { createClient } from "@/lib/supabase/server"

/**
 * Öğrenci alanı merkezî oturum koruması.
 *
 * Bu grup altındaki her sayfa (dashboard, training, ...) oturum
 * doğrulamasından geçer; oturum yoksa /login'e yönlendirilir.
 * Mevcut sayfa içi kontroller zararsız biçimde yerinde kalır.
 */
export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/login")
  }

  const { data: profile } = await supabase
    .from("student_profiles")
    .select("nickname")
    .eq("id", user.id)
    .single()

  async function logout() {
    "use server"

    const supabase = await createClient()

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (user) {
      await supabase.auth.signOut()
    }

    redirect("/login")
  }

  return (
    <ThemeProvider>
      <div className="flex min-h-full flex-col">
        <AkademiNav
          nickname={profile?.nickname ?? "öğrenci"}
          logout={logout}
        />

        {/* Yan panel lg+; alt nav <lg. İçerik her iki kabuğundan da taşmaz. */}
        <div className="flex-1 pb-20 lg:pb-0 lg:pl-20 xl:pl-60">{children}</div>
      </div>
    </ThemeProvider>
  )
}
