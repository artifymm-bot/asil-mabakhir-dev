// الأصيل — إدارة الحسابات
// ------------------------------------------------------------------
// كل عملية هنا بتتنفّذ بـ service_role جوه السيرفر، ومش بتتنفّذ غير بعد
// التأكد إن التوكن اللي جاي من المتصفح بتاع حساب مدير مسجّل في app_roles.
// العمليات:
//   create      { email, password, role }        إنشاء حساب + تسجيل الدور
//   set_role    { user_id, role }                تغيير دور حساب
//   set_active  { user_id, active }              إيقاف / تشغيل حساب
//   list        {}                                كل الحسابات بأدوارها وحالتها
//   ping        {}                                فحص إن الدالة شغالة
// ------------------------------------------------------------------

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const ROLES = ["manager", "preparer"];
// مدة الحظر لما الحساب يتوقف (١٠٠ سنة) — Supabase بيستخدم ban_duration للحظر.
const BAN_DURATION = "876000h";

type Role = "manager" | "preparer";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function fail(error: string, status = 400, extra: Record<string, unknown> = {}) {
  return json({ ok: false, error, ...extra }, status);
}

function isEmail(value: string) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isBanned(bannedUntil: string | null | undefined) {
  if (!bannedUntil) return false;
  const t = Date.parse(bannedUntil);
  return Number.isFinite(t) && t > Date.now();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", 405);

  // ١) التوكن لازم يكون موجود
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return fail("not_authenticated", 401);

  // ٢) التحقق من التوكن مع GoTrue (مش بنثق بأي حاجة جوه الـbody)
  const asCaller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await asCaller.auth.getUser();
  const caller = userData?.user;
  if (userError || !caller?.id) return fail("not_authenticated", 401);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // ٣) الدور الحقيقي من app_roles — قراءة بـ service_role عشان RLS ما تأثرش على القرار
  const { data: callerRole, error: roleError } = await admin
    .from("app_roles")
    .select("role")
    .eq("user_id", caller.id)
    .maybeSingle();
  if (roleError) return fail("role_lookup_failed", 500);
  if (!callerRole || callerRole.role !== "manager") return fail("not_manager", 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("bad_json", 400);
  }
  const action = String(body?.action || "");

  async function countManagers(): Promise<number> {
    const { count, error } = await admin
      .from("app_roles")
      .select("user_id", { count: "exact", head: true })
      .eq("role", "manager");
    if (error) throw new Error("role_lookup_failed");
    return count || 0;
  }

  async function writeRole(userId: string, role: Role) {
    const { data: updated, error: updateError } = await admin
      .from("app_roles")
      .update({ role })
      .eq("user_id", userId)
      .select("user_id");
    if (updateError) throw new Error("role_write_failed");
    if (updated && updated.length > 0) return;
    const { error: insertError } = await admin
      .from("app_roles")
      .insert({ user_id: userId, role });
    if (insertError) throw new Error("role_write_failed");
  }

  try {
    switch (action) {
      case "ping":
        return json({ ok: true, caller_role: callerRole.role });

      // ------------------------------------------------------------
      case "create": {
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        const role = String(body.role || "") as Role;
        if (!isEmail(email)) return fail("invalid_email", 400);
        if (password.length < 8) return fail("weak_password", 400);
        if (!ROLES.includes(role)) return fail("bad_role", 400);

        const { data: created, error: createError } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { app: "asil", app_role: role },
        });
        if (createError) {
          const message = String(createError.message || "").toLowerCase();
          if (message.includes("already") || message.includes("registered") || message.includes("exists")) {
            return fail("email_taken", 409);
          }
          if (message.includes("password")) return fail("weak_password", 400);
          return fail("create_failed", 500, { detail: createError.message });
        }
        const newUser = created?.user;
        if (!newUser?.id) return fail("create_failed", 500);

        try {
          await writeRole(newUser.id, role);
        } catch (error) {
          // لو فشل تسجيل الدور، منسيبش حساب بلا دور: نمسح الحساب اللي لسه اتولد
          await admin.auth.admin.deleteUser(newUser.id).catch(() => {});
          throw error;
        }
        return json({ ok: true, user: { id: newUser.id, email: newUser.email, role } });
      }

      // ------------------------------------------------------------
      case "set_role": {
        const userId = String(body.user_id || "");
        const role = String(body.role || "") as Role;
        if (!isUuid(userId)) return fail("bad_user_id", 400);
        if (!ROLES.includes(role)) return fail("bad_role", 400);
        if (userId === caller.id) return fail("cannot_change_own_role", 400);

        const { data: target, error: targetError } = await admin
          .from("app_roles")
          .select("role")
          .eq("user_id", userId)
          .maybeSingle();
        if (targetError) return fail("role_lookup_failed", 500);
        if (!target) return fail("user_not_found", 404);

        if (target.role === "manager" && role !== "manager") {
          if ((await countManagers()) <= 1) return fail("last_manager", 409);
        }
        await writeRole(userId, role);
        return json({ ok: true, user_id: userId, role });
      }

      // ------------------------------------------------------------
      case "set_active": {
        const userId = String(body.user_id || "");
        const active = body.active === true;
        if (!isUuid(userId)) return fail("bad_user_id", 400);
        if (userId === caller.id) return fail("cannot_disable_self", 400);

        const { data: target, error: targetError } = await admin
          .from("app_roles")
          .select("role")
          .eq("user_id", userId)
          .maybeSingle();
        if (targetError) return fail("role_lookup_failed", 500);
        if (!target) return fail("user_not_found", 404);

        if (!active && target.role === "manager" && (await countManagers()) <= 1) {
          return fail("last_manager", 409);
        }

        const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
          ban_duration: active ? "none" : BAN_DURATION,
        });
        if (updateError) return fail("update_failed", 500, { detail: updateError.message });
        return json({ ok: true, user_id: userId, active });
      }

      // ------------------------------------------------------------
      case "list": {
        const { data: listed, error: listError } = await admin.auth.admin.listUsers({
          page: 1,
          perPage: 200,
        });
        if (listError) return fail("list_failed", 500, { detail: listError.message });
        const { data: rolesRows, error: rolesError } = await admin
          .from("app_roles")
          .select("user_id, role");
        if (rolesError) return fail("role_lookup_failed", 500);

        const roleByUser: Record<string, string> = {};
        (rolesRows || []).forEach((row: { user_id: string; role: string }) => {
          roleByUser[String(row.user_id)] = String(row.role);
        });

        const users = (listed?.users || []).map((u) => ({
          id: u.id,
          email: u.email || "",
          role: roleByUser[String(u.id)] || "",
          banned: isBanned(u.banned_until as unknown as string),
          last_sign_in_at: u.last_sign_in_at || null,
          created_at: u.created_at || null,
        }));
        return json({ ok: true, users });
      }

      default:
        return fail("unknown_action", 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown_error";
    return fail(message, 500);
  }
});
