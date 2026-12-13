// Regular check-up of how-to video links.
// - The daily check runs inside the database (migration 002). This function is the "check now" button.
// - Optional: with a CRON_SECRET set, an x-cron-secret header checks every family.
// - A signed-in parent can call it to check their own family right away.
// Broken links are marked so the app falls back to the starter video, and the person who added it is told.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function linkWorks(url: string): Promise<boolean> {
  try {
    const host = new URL(url).hostname.replace(/^www\.|^m\./, "");
    if (host === "youtube.com" || host === "youtu.be" || host === "youtube-nocookie.com") {
      // oEmbed answers 200 only for videos that exist, are public or unlisted, and allow embedding
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
        signal: AbortSignal.timeout(8000),
      });
      return r.ok;
    }
    if (host === "vimeo.com") {
      const r = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`, {
        signal: AbortSignal.timeout(8000),
      });
      return r.ok;
    }
    let r = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(8000) });
    if (r.status === 405 || r.status === 403) {
      r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(8000) });
    }
    return r.status < 400;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  let familyId: string | null = null;
  const cron = Deno.env.get("CRON_SECRET");
  if (!(cron && req.headers.get("x-cron-secret") === cron)) {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again" }, 401);
    const { data: me } = await admin.from("profiles").select("family_id, role").eq("id", user.id).single();
    if (!me || me.role !== "parent") return json({ error: "Only parents can do this" }, 403);
    familyId = me.family_id;
  }

  let q = admin.from("chores").select("id, family_id, name, video_url, video_status, created_by")
    .eq("archived", false).like("video_url", "http%");
  if (familyId) q = q.eq("family_id", familyId);
  const { data: chores, error } = await q.limit(2000);
  if (error) return json({ error: error.message }, 500);

  let ok = 0, broken = 0;
  const list = chores ?? [];
  for (let i = 0; i < list.length; i += 8) {
    await Promise.all(list.slice(i, i + 8).map(async (c) => {
      const works = await linkWorks(c.video_url);
      works ? ok++ : broken++;
      await admin.from("chores").update({ video_status: works ? "ok" : "broken", video_checked_at: new Date().toISOString() })
        .eq("id", c.id);
      if (!works && c.video_status !== "broken") {
        let to: string[] = c.created_by ? [c.created_by] : [];
        if (!to.length) {
          const { data: parents } = await admin.from("profiles").select("id").eq("family_id", c.family_id).eq("role", "parent");
          to = (parents ?? []).map((p) => p.id);
        }
        if (to.length) {
          await admin.from("notes").insert(to.map((uid) => ({
            family_id: c.family_id, user_id: uid,
            text: `The how-to video for "${c.name}" no longer works. Players see the starter video until you add a new one.`,
          })));
        }
      }
    }));
  }
  return json({ checked: list.length, ok, broken });
});
