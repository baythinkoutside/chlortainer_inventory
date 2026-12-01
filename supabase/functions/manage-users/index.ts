// manage-users — admin-only user management for the ChlorTainer Inventory app.
// Actions: list, invite, update, set_active, set_role, set_admin, remove.
// Caller must have app_metadata.role === "admin".
// Roles: admin (full + users), staff (no role set; full app), fabricator (role="fabricator" + fabricator_id; checklist only).
// Name lives in user_metadata.full_name. Deactivated = banned in Supabase Auth (can't sign in or refresh a session).
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const BAN_FOREVER = "876000h"; // ~100 years
const isBanned = (u: { banned_until?: string | null }) =>
  !!u.banned_until && new Date(u.banned_until).getTime() > Date.now();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Identify the caller from their JWT, then re-read their record server-side
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user: caller }, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !caller) return json({ error: "Not signed in" }, 401);
    const { data: fresh } = await admin.auth.admin.getUserById(caller.id);
    if (fresh?.user?.app_metadata?.role !== "admin" || isBanned(fresh.user)) return json({ error: "Admins only" }, 403);

    const { action, email, userId, isAdmin, redirectTo, role, fabricatorId, fullName, active } = await req.json();

    // Record admin changes in the app's audit log (best effort — never blocks the change).
    async function audit(act: string, target: string | undefined, details: Record<string, unknown>) {
      try {
        await admin.from("audit_log").insert({
          user_id: caller!.id, user_email: caller!.email, action: act,
          entity_type: "user", entity_id: target || null, details,
        });
      } catch (_) { /* ignore */ }
    }

    // Validate a requested role/fabricator pair and return the app_metadata to apply
    async function metaFor(base: Record<string, unknown>, wantRole: string, fabId?: string) {
      const meta: Record<string, unknown> = { ...base };
      delete meta.role; delete meta.fabricator_id;
      if (wantRole === "admin") meta.role = "admin";
      else if (wantRole === "fabricator") {
        if (!fabId) throw new Error("Choose the fabricator company");
        const { data: f } = await admin.from("fabricators").select("id,active").eq("id", fabId).maybeSingle();
        if (!f || !f.active) throw new Error("Unknown or inactive fabricator");
        meta.role = "fabricator"; meta.fabricator_id = fabId;
      } else if (wantRole !== "staff") throw new Error("Unknown role");
      return meta;
    }
    const roleOf = (m: Record<string, unknown> | undefined) =>
      m?.role === "admin" ? "admin" : m?.role === "fabricator" ? "fabricator" : "staff";

    if (action === "list") {
      const { data, error } = await admin.auth.admin.listUsers({ perPage: 1000 });
      if (error) throw error;
      const users = data.users.map((u) => ({
        id: u.id,
        email: u.email,
        name: (u.user_metadata?.full_name as string) || "",
        isAdmin: u.app_metadata?.role === "admin",
        role: roleOf(u.app_metadata),
        fabricatorId: u.app_metadata?.fabricator_id || null,
        active: !isBanned(u),
        createdAt: u.created_at,
        lastSignInAt: u.last_sign_in_at,
        invitedAt: u.invited_at,
        confirmed: !!u.email_confirmed_at,
      })).sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || ""));
      return json({ users });
    }

    if (action === "invite") {
      const clean = String(email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return json({ error: "Enter a valid email" }, 400);
      const name = String(fullName || "").trim().slice(0, 120);
      const wantRole = String(role || "staff");
      let meta: Record<string, unknown>;
      try { meta = await metaFor({}, wantRole, fabricatorId); } catch (e) { return json({ error: (e as Error).message }, 400); }
      const opts: { redirectTo?: string; data?: Record<string, unknown> } = {};
      if (redirectTo) opts.redirectTo = redirectTo;
      if (name) opts.data = { full_name: name };
      const { data, error } = await admin.auth.admin.inviteUserByEmail(clean, opts);
      if (error) {
        const msg = /already|registered|exists/i.test(error.message) ? "That email already has access" : error.message;
        return json({ error: msg }, 400);
      }
      if (data.user?.id && Object.keys(meta).length) {
        const { error: mErr } = await admin.auth.admin.updateUserById(data.user.id, { app_metadata: meta });
        if (mErr) throw mErr;
      }
      await audit("user_invite", clean, { name, role: wantRole, fabricator_id: fabricatorId || null });
      return json({ ok: true, id: data.user?.id });
    }

    // Edit dialog: name, role (+ fabricator company), active — in one save.
    if (action === "update") {
      if (!userId) return json({ error: "Missing user" }, 400);
      const self = userId === caller.id;
      const { data: target, error: gErr } = await admin.auth.admin.getUserById(userId);
      if (gErr) throw gErr;
      const t = target.user;
      const wantRole = role ? String(role) : roleOf(t.app_metadata);
      if (self && wantRole !== "admin") return json({ error: "You can't change your own role — ask another admin" }, 400);
      if (self && active === false) return json({ error: "You can't deactivate yourself" }, 400);
      let meta: Record<string, unknown>;
      try { meta = await metaFor(t.app_metadata || {}, wantRole, fabricatorId); } catch (e) { return json({ error: (e as Error).message }, 400); }
      const changes: Record<string, unknown> = { app_metadata: meta };
      if (typeof fullName === "string") changes.user_metadata = { ...(t.user_metadata || {}), full_name: fullName.trim().slice(0, 120) };
      if (typeof active === "boolean" && active === isBanned(t)) changes.ban_duration = active ? "none" : BAN_FOREVER;
      const { error } = await admin.auth.admin.updateUserById(userId, changes);
      if (error) throw error;
      await audit("user_update", t.email, {
        name: typeof fullName === "string" ? fullName.trim() : undefined,
        role: wantRole, fabricator_id: meta.fabricator_id || null,
        active: typeof active === "boolean" ? active : !isBanned(t),
      });
      return json({ ok: true });
    }

    if (action === "set_active") {
      if (!userId) return json({ error: "Missing user" }, 400);
      if (userId === caller.id) return json({ error: "You can't deactivate yourself" }, 400);
      const { data: target, error: gErr } = await admin.auth.admin.getUserById(userId);
      if (gErr) throw gErr;
      const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: active ? "none" : BAN_FOREVER });
      if (error) throw error;
      await audit(active ? "user_reactivate" : "user_deactivate", target.user.email, {});
      return json({ ok: true });
    }

    if (action === "set_role") {
      if (!userId) return json({ error: "Missing user" }, 400);
      const wantRole = String(role || "staff");
      if (userId === caller.id && wantRole !== "admin") return json({ error: "You can't change your own role" }, 400);
      const { data: target, error: gErr } = await admin.auth.admin.getUserById(userId);
      if (gErr) throw gErr;
      let meta: Record<string, unknown>;
      try { meta = await metaFor(target.user.app_metadata || {}, wantRole, fabricatorId); } catch (e) { return json({ error: (e as Error).message }, 400); }
      const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: meta });
      if (error) throw error;
      await audit("user_update", target.user.email, { role: wantRole, fabricator_id: meta.fabricator_id || null });
      return json({ ok: true });
    }

    if (action === "remove") {
      if (!userId) return json({ error: "Missing user" }, 400);
      if (userId === caller.id) return json({ error: "You can't remove yourself" }, 400);
      const { data: target } = await admin.auth.admin.getUserById(userId);
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
      await audit("user_remove", target?.user?.email, {});
      return json({ ok: true });
    }

    if (action === "set_admin") {
      if (!userId) return json({ error: "Missing user" }, 400);
      if (userId === caller.id && !isAdmin) return json({ error: "You can't remove your own admin rights" }, 400);
      const { data: target, error: gErr } = await admin.auth.admin.getUserById(userId);
      if (gErr) throw gErr;
      const meta = { ...(target.user.app_metadata || {}) };
      if (isAdmin) meta.role = "admin"; else { delete meta.role; delete meta.fabricator_id; }
      const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: meta });
      if (error) throw error;
      await audit("user_update", target.user.email, { role: isAdmin ? "admin" : "staff" });
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || String(e) }, 500);
  }
});
