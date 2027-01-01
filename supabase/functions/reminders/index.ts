import { createClient } from "jsr:@supabase/supabase-js@2";
import { createVapid, send, type Vapid } from "./webpush.ts";
import { dueReminders, melbourneNow, type Lesson, type Person, type Subscription } from "./due.ts";

// verify_jwt is off because the database scheduler calls this without a user.
// Every path below checks its own caller: a signed-in user, or the token.
const PAGES_ORIGIN = "https://precis60.github.io";
const SUBJECT = PAGES_ORIGIN + "/Home_Schooling/";

function corsHeadersFor(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (req.headers.get("Origin") === PAGES_ORIGIN) headers["Access-Control-Allow-Origin"] = PAGES_ORIGIN;
  return headers;
}

function sameToken(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  const cors = corsHeadersFor(req);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const options = { auth: { autoRefreshToken: false, persistSession: false } };
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, options);

  async function config(key: string) {
    const { data, error } = await admin.from("hs_server_config").select("value").eq("key", key).maybeSingle();
    if (error) throw error;
    return data?.value;
  }
  // The signing key is made here on first use and never leaves the server.
  async function vapid(): Promise<Vapid> {
    const existing = await config("vapid");
    if (existing) return existing as Vapid;
    const { error } = await admin.from("hs_server_config").upsert({ key: "vapid", value: await createVapid() }, { onConflict: "key", ignoreDuplicates: true });
    if (error) throw error;
    return await config("vapid") as Vapid;
  }

  try {
    const body = await req.json().catch(() => ({}));

    if (body.action === "key") {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer /i, "");
      const { data, error } = token ? await admin.auth.getUser(token) : { data: null, error: true };
      const role = data?.user?.app_metadata?.role;
      if (error || (role !== "manager" && role !== "student")) return json({ error: "Please sign in again." }, 401);
      return json({ publicKey: (await vapid()).publicKey });
    }

    if (body.action !== "run") return json({ error: "Unknown action" }, 400);
    if (!sameToken(req.headers.get("x-reminder-token") || "", String(await config("reminder_token") || ""))) return json({ error: "Not allowed" }, 401);

    const now = melbourneNow();
    const { data: subs, error: subError } = await admin.from("hs_push_subscriptions").select("id, user_id, endpoint, p256dh, auth, lead_minutes");
    if (subError) throw subError;
    if (!subs?.length) return json({ sent: 0 });
    const { data: rows, error: taskError } = await admin.from("hs_tasks").select("id, data").eq("data->>startDate", now.date);
    if (taskError) throw taskError;

    const people: Person[] = [];
    for (const id of new Set(subs.map((sub) => sub.user_id as string))) {
      const { data } = await admin.auth.admin.getUserById(id);
      if (data?.user) people.push({ id, email: (data.user.email || "").toLowerCase(), role: String(data.user.app_metadata?.role || "") });
    }
    const lessons = (rows || []).map((row) => ({ ...(row.data as Lesson), id: row.id as string }));
    const key = await vapid();
    let sent = 0;
    for (const item of dueReminders(lessons, people, subs as Subscription[], now)) {
      // Claim it first, so two runs can never send the same reminder twice.
      const claim = await admin.from("hs_push_sent").insert({ subscription_id: item.subscription.id, task_id: item.lesson.id, starts_at: item.startsAt });
      if (claim.error) continue;
      const title = String(item.lesson.title || "Lesson").replace(/^T[0O]?\d+W\d+[SH]\d+:\s*/i, "").replace(/!+$/, "").slice(0, 120);
      const status = await send(item.subscription, { title, body: "Starts at " + item.lesson.startTime, task: item.lesson.id, tag: item.lesson.id + "|" + item.lesson.startDate }, key, SUBJECT).catch((error) => {
        console.error("Push failed", error);
        return 0;
      });
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) await admin.from("hs_push_subscriptions").delete().eq("id", item.subscription.id);
      else console.error("Push service answered", status);
    }
    return json({ sent });
  } catch (error) {
    console.error("Reminder run failed", error);
    return json({ error: "Reminders are not available right now." }, 500);
  }
});
