import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEFAULT_VAPID_PUBLIC_KEY =
  "BHr--3XLcBvGRcj5DsKDySLvP7I7x8W88RMVT105CQP0_-1umo2NDY4GD7CZjFoNrKAmajngo4dRqChVJpP8VKI";

const REMINDER_COPY = {
  morning: {
    title: "בוקר טוב",
    body: "זמן למלא מתי דין התעורר וכמה פעמים התעורר בלילה.",
  },
  afternoon: {
    title: "אחר הצהריים",
    body: "איך דין ישן צהריים ומה התוכניות לאחה״צ?",
  },
  evening: {
    title: "לילה טוב",
    body: "באיזו שעה דין נרדם ואיך הייתה ההרדמה?",
  },
} as const;

function getNowInTimezone(tz: string): { dateStr: string; timeStr: string } {
  const now = new Date();
  const dateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const getVal = (parts: Intl.DateTimeFormatPart[], type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";

  const dateStr = `${getVal(dateParts, "year")}-${getVal(dateParts, "month")}-${getVal(dateParts, "day")}`;
  const timeStr = `${getVal(timeParts, "hour")}:${getVal(timeParts, "minute")}`;
  return { dateStr, timeStr };
}

function isPartAlreadyFilled(
  part: "morning" | "afternoon" | "evening",
  record: Record<string, unknown> | null
): boolean {
  if (!record) return false;
  if (part === "morning") {
    return Boolean(record.wake_up_time || record.night_wakings);
  }
  if (part === "afternoon") {
    return Boolean(
      record.nap_start ||
        record.nap_end ||
        (record.nap_duration_minutes !== null && record.nap_duration_minutes !== undefined) ||
        record.afternoon_activity
    );
  }
  if (part === "evening") {
    return Boolean(
      record.bed_time ||
        record.sleep_difficulty ||
        (record.bedtime_duration_minutes !== null && record.bedtime_duration_minutes !== undefined)
    );
  }
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
    const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY") || DEFAULT_VAPID_PUBLIC_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Missing Supabase environment variables.");
    }
    if (!vapidPrivateKey) {
      return new Response(
        JSON.stringify({ error: "VAPID_PRIVATE_KEY is not configured in Edge Function secrets." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    webpush.setVapidDetails("mailto:ziv264@gmail.com", vapidPublicKey, vapidPrivateKey);

    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const body = await req.json().catch(() => ({}));
    const mode = body?.mode || "cron";

    if (mode === "test") {
      const authHeader = req.headers.get("Authorization") ?? "";
      const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
      const { data: userData, error: authErr } = await supabase.auth.getUser(jwt);
      if (authErr || !userData?.user?.email) {
        return new Response(
          JSON.stringify({ error: "Unauthorized" }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const userEmail = userData.user.email.toLowerCase();
      const { data: subs } = await supabase
        .from("push_subscriptions")
        .select("*")
        .ilike("user_email", userEmail);

      let sent = 0;
      for (const sub of subs || []) {
        if (body?.endpoint && sub.endpoint !== body.endpoint) continue;
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({
              title: "התראות Push פעילות!",
              body: "מעולה — תקבל תזכורות חכמות גם כשהאפליקציה סגורה.",
              tag: "dean-test-push",
              url: "./index.html",
            }),
            { urgency: "high", TTL: 3600 }
          );
          sent++;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          if (status === 410 || status === 404) {
            await supabase.from("push_subscriptions").delete().eq("id", sub.id);
          }
        }
      }
      return new Response(
        JSON.stringify({ ok: true, mode: "test", sent }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Cron mode: check all subscriptions
    const { data: subs, error: subsErr } = await supabase
      .from("push_subscriptions")
      .select("*");
    if (subsErr) throw subsErr;

    const recordCache: Record<string, Record<string, unknown> | null> = {};
    let sentCount = 0;

    for (const sub of subs || []) {
      const tz = sub.timezone || "Asia/Jerusalem";
      const { dateStr, timeStr } = getNowInTimezone(tz);

      if (!(dateStr in recordCache)) {
        const { data: rec } = await supabase
          .from("daily_records")
          .select("*")
          .eq("date", dateStr)
          .maybeSingle();
        recordCache[dateStr] = rec ?? null;
      }
      const todayRecord = recordCache[dateStr];

      const updates: Record<string, string> = {};
      let subscriptionGone = false;

      for (const part of ["morning", "afternoon", "evening"] as const) {
        const enabled = Boolean(sub[`${part}_enabled`]);
        const targetTime = String(sub[`${part}_time`] || "");
        const lastSentDate = sub[`last_sent_${part}_date`];

        if (!enabled || !targetTime) continue;
        if (timeStr < targetTime) continue;
        if (lastSentDate === dateStr) continue;
        if (isPartAlreadyFilled(part, todayRecord)) continue;

        const copy = REMINDER_COPY[part];
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({
              title: copy.title,
              body: copy.body,
              tag: `dean-${part}-${dateStr}`,
              url: "./index.html",
            }),
            { urgency: "high", TTL: 3600 }
          );
          updates[`last_sent_${part}_date`] = dateStr;
          sentCount++;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          console.error(`Push error for sub ${sub.id} (${part}):`, status, err);
          if (status === 410 || status === 404) {
            subscriptionGone = true;
            break;
          }
        }
      }

      if (subscriptionGone) {
        await supabase.from("push_subscriptions").delete().eq("id", sub.id);
      } else if (Object.keys(updates).length > 0) {
        await supabase.from("push_subscriptions").update(updates).eq("id", sub.id);
      }
    }

    return new Response(
      JSON.stringify({ ok: true, mode: "cron", sent: sentCount }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("send-push-reminders error:", msg);
    return new Response(
      JSON.stringify({ error: msg }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
