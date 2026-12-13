// Parents create (or reset the password of) accounts for kids under 13.
// Kids sign in with a username; behind the scenes it maps to a private placeholder email.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const KID_DOMAIN = "kids.hustlecity.local";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again" }, 401);

    const { data: me } = await admin.from("profiles").select("family_id, role").eq("id", user.id).single();
    if (!me || me.role !== "parent") return json({ error: "Only parents can do this" }, 403);
    const { data: fam } = await admin.from("families").select("plan").eq("id", me.family_id).single();
    if (fam?.plan !== "family") return json({ error: "Kid accounts are part of the Family plan" }, 403);

    const body = await req.json();
    const password = String(body.password ?? "");
    if (password.length < 6) return json({ error: "Password needs at least 6 characters" }, 400);

    if (body.action === "password") {
      const { data: kid } = await admin.from("profiles").select("family_id, role").eq("id", body.kid_id).single();
      if (!kid || kid.family_id !== me.family_id || kid.role !== "kid") return json({ error: "Kid not found" }, 404);
      const { error } = await admin.auth.admin.updateUserById(body.kid_id, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    const name = String(body.name ?? "").trim().slice(0, 40);
    const username = String(body.username ?? "").trim().toLowerCase();
    const birthYear = String(body.birth_year ?? "");
    if (!name) return json({ error: "Add a name" }, 400);
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      return json({ error: "Username: 3-20 letters, numbers or _" }, 400);
    }
    if (!/^\d{4}$/.test(birthYear)) return json({ error: "Add a birth year" }, 400);

    // one-time pass: the database only makes a kid account in this family if this pass exists (and uses it up)
    const { data: pass, error: pe } = await admin.from("kid_passes").insert({ family_id: me.family_id }).select("token").single();
    if (pe || !pass) return json({ error: pe?.message ?? "Could not start" }, 500);
    const { data, error } = await admin.auth.admin.createUser({
      email: `${username}@${KID_DOMAIN}`,
      password,
      email_confirm: true,
      user_metadata: { name, birth_year: birthYear, kid_pass: pass.token },
    });
    if (error) await admin.from("kid_passes").delete().eq("token", pass.token);
    if (error) {
      const taken = /already|exists|registered/i.test(error.message);
      return json({ error: taken ? "That username is taken" : error.message }, taken ? 409 : 400);
    }
    return json({ ok: true, id: data.user?.id, username });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
