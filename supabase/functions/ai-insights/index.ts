import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const HEBREW_SYSTEM_INSTRUCTION =
  "אתה יועץ שינה ופעילות לפעוטות. כתוב אך ורק בעברית תקנית, טבעית, בהירה ונקייה משגיאות כתיב. אל תשתמש בניקוד, באותיות ערביות או באותיות זרות כלשהן (למעט שעות, מספרים ו-AI). תמיד בצע הגהה פנימית לפני החזרת ה-JSON.";

const FOREIGN_SCRIPT_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0400-\u04FF\u4E00-\u9FFF]/;

function sanitizeHebrewText(val: unknown): string {
  if (typeof val !== "string") return "";
  return val.replace(/[\u0591-\u05C7]/g, "").trim();
}

function sanitizeJsonStrings(obj: unknown): unknown {
  if (typeof obj === "string") return sanitizeHebrewText(obj);
  if (Array.isArray(obj)) return obj.map(sanitizeJsonStrings);
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = sanitizeJsonStrings(v);
    }
    return out;
  }
  return obj;
}

function hasForeignScript(obj: unknown): boolean {
  if (typeof obj === "string") return FOREIGN_SCRIPT_REGEX.test(obj);
  if (Array.isArray(obj)) return obj.some(hasForeignScript);
  if (obj && typeof obj === "object") {
    return Object.values(obj).some(hasForeignScript);
  }
  return false;
}

async function generateCleanHebrewJson(
  geminiApiKey: string,
  prompt: string
): Promise<{ data: unknown; model: string }> {
  const candidateModels = ["gemini-4-hydrogen", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  let lastError = "";

  for (const model of candidateModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const effectivePrompt =
        attempt === 0
          ? prompt
          : `${prompt}\n\nהערה קריטית: בתשובה הקודמת השתרבבו תווים זרים/ערביים. כתוב את כל הטקסט בעברית נקייה בלבד.`;

      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: HEBREW_SYSTEM_INSTRUCTION }] },
            contents: [{ parts: [{ text: effectivePrompt }] }],
            generationConfig: { responseMimeType: "application/json" },
          }),
        }
      );

      if ([404, 429, 500, 502, 503, 504].includes(geminiRes.status)) {
        lastError = await geminiRes.text();
        break; // try next model
      }

      if (!geminiRes.ok) {
        const errText = await geminiRes.text();
        throw new Error(`Gemini API error (${geminiRes.status}): ${errText}`);
      }

      const geminiData = await geminiRes.json();
      let rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
      rawText = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

      let parsed: unknown;
      try {
        parsed = sanitizeJsonStrings(JSON.parse(rawText));
      } catch (parseErr) {
        lastError = `Model ${model} returned invalid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
        continue;
      }

      if (!hasForeignScript(parsed)) {
        return { data: parsed, model };
      }
      lastError = `Model ${model} returned foreign script characters`;
    }
  }

  throw new Error(lastError || "Failed to generate clean Hebrew response.");
}

const DEFAULT_CHILD_BIRTH_DATE = "2025-01-19";

type DaycareDayConfig = {
  in_daycare: boolean;
  drop_off?: string;
  pick_up?: string;
};

const DEFAULT_DAYCARE_SCHEDULE: Record<string, DaycareDayConfig> = {
  "0": { in_daycare: true, drop_off: "07:30", pick_up: "15:45" },
  "1": { in_daycare: true, drop_off: "07:30", pick_up: "15:45" },
  "2": { in_daycare: true, drop_off: "07:30", pick_up: "15:45" },
  "3": { in_daycare: true, drop_off: "07:30", pick_up: "15:45" },
  "4": { in_daycare: true, drop_off: "07:30", pick_up: "15:45" },
  "5": { in_daycare: true, drop_off: "07:30", pick_up: "11:45" },
  "6": { in_daycare: false },
};

const HEBREW_WEEKDAY_NAMES = ["יום ראשון", "יום שני", "יום שלישי", "יום רביעי", "יום חמישי", "יום שישי", "שבת"];

function getIsraelTodayStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function getDaycareContextForDate(schedule: Record<string, DaycareDayConfig>, dateStr: string): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : getIsraelTodayStr();
  const [y, m, d] = cleanDate.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const dayName = HEBREW_WEEKDAY_NAMES[dow] ?? "";
  const cfg = schedule?.[String(dow)] ?? DEFAULT_DAYCARE_SCHEDULE[String(dow)];
  if (!cfg || !cfg.in_daycare) {
    return `${dayName} — ללא גן (יום בבית עם ההורים)`;
  }
  const hours = cfg.drop_off && cfg.pick_up ? `${cfg.drop_off}–${cfg.pick_up}` : "שעות גן";
  const isHalfDay = dow === 5 || (cfg.pick_up && cfg.pick_up < "13:00");
  return isHalfDay
    ? `${dayName} — יום גן קצר (${hours}, איסוף לפני השנ״צ; שנ״צ בבית)`
    : `${dayName} — יום גן מלא (${hours}; שנ״צ בגן)`;
}

function formatWeeklyDaycareSummary(schedule: Record<string, DaycareDayConfig>): string {
  const sunThu = schedule?.["0"] ?? DEFAULT_DAYCARE_SCHEDULE["0"];
  const fri = schedule?.["5"] ?? DEFAULT_DAYCARE_SCHEDULE["5"];
  const sunThuRange = sunThu?.in_daycare ? `${sunThu.drop_off ?? "07:30"}–${sunThu.pick_up ?? "15:45"}` : "ללא גן";
  const friRange = fri?.in_daycare ? `${fri.drop_off ?? "07:30"}–${fri.pick_up ?? "11:45"} (איסוף לפני השנ״צ)` : "ללא גן";
  return `שגרת גן רגילה (אלא אם סומן חריג/חופש): א׳–ה׳ בגן ${sunThuRange} (שנ״צ בגן), שישי יום קצר ${friRange}, שבת ללא גן (בבית).`;
}

function formatChildAgeHebrew(birthDateStr: string, refDateStr: string): { totalMonths: number; label: string } {
  const cleanBirth = /^\d{4}-\d{2}-\d{2}$/.test(birthDateStr) ? birthDateStr : DEFAULT_CHILD_BIRTH_DATE;
  const cleanRef = /^\d{4}-\d{2}-\d{2}$/.test(refDateStr) ? refDateStr : getIsraelTodayStr();
  const [by, bm, bd] = cleanBirth.split("-").map(Number);
  const [ry, rm, rd] = cleanRef.split("-").map(Number);

  let years = ry - by;
  let months = rm - bm;
  if (rd < bd) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) {
    years = 0;
    months = 0;
  }

  const totalMonths = years * 12 + months;
  let label = "";
  if (years === 0) {
    label = months === 1 ? "חודש אחד" : `${months} חודשים`;
  } else if (years === 1) {
    if (months === 0) label = "שנה";
    else if (months === 1) label = "שנה וחודש";
    else label = `שנה ו-${months} חודשים`;
  } else if (years === 2) {
    if (months === 0) label = "שנתיים";
    else if (months === 1) label = "שנתיים וחודש";
    else label = `שנתיים ו-${months} חודשים`;
  } else {
    if (months === 0) label = `${years} שנים`;
    else if (months === 1) label = `${years} שנים וחודש`;
    else label = `${years} שנים ו-${months} חודשים`;
  }

  return { totalMonths, label };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: "Supabase environment variables are missing." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!jwt) {
      return new Response(
        JSON.stringify({ error: "Missing authorization token." }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const { data: userData, error: authErr } = await supabase.auth.getUser(jwt);
    if (authErr || !userData?.user?.email) {
      return new Response(
        JSON.stringify({ error: "Invalid or expired session." }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const userEmail = userData.user.email.toLowerCase();
    const [{ data: allowedRow }, { data: childProfile }] = await Promise.all([
      supabase
        .from("allowed_parents")
        .select("email")
        .ilike("email", userEmail)
        .maybeSingle(),
      supabase
        .from("child_profile")
        .select("birth_date,daycare_schedule")
        .eq("name", "דין")
        .maybeSingle(),
    ]);

    if (!allowedRow) {
      return new Response(
        JSON.stringify({ error: "User is not in allowed_parents." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!geminiApiKey) {
      return new Response(
        JSON.stringify({ error: "GEMINI_API_KEY is not configured in Edge Function secrets." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const childBirthDate = childProfile?.birth_date
      ? String(childProfile.birth_date).slice(0, 10)
      : DEFAULT_CHILD_BIRTH_DATE;
    const rawSchedule = childProfile?.daycare_schedule;
    const daycareSchedule: Record<string, DaycareDayConfig> =
      rawSchedule && typeof rawSchedule === "object" && Object.keys(rawSchedule).length > 0
        ? (rawSchedule as Record<string, DaycareDayConfig>)
        : DEFAULT_DAYCARE_SCHEDULE;
    const weeklyDaycareSummary = formatWeeklyDaycareSummary(daycareSchedule);

    const body = await req.json().catch(() => ({}));
    const action = body?.action || "insights";

    if (action === "bedtime-prediction") {
      const targetDate = String(body?.date || "");
      const wakeUpTime = body?.wakeUpTime || null;
      const napStart = body?.napStart || null;
      const napEnd = body?.napEnd || null;
      const napDurationMinutes =
        body?.napDurationMinutes === 0 || body?.napDurationMinutes === "0"
          ? 0
          : (body?.napDurationMinutes ? Number(body.napDurationMinutes) : null);
      const afternoonActivity = body?.afternoonActivity || null;
      const exceptionTag = body?.exceptionTag || null;
      const forceRefresh = Boolean(body?.forceRefresh);
      const effectiveDate = targetDate || getIsraelTodayStr();
      const childAge = formatChildAgeHebrew(childBirthDate, effectiveDate);
      const daycareToday = getDaycareContextForDate(daycareSchedule, effectiveDate);

      const { data: history, error: histErr } = await supabase
        .from("daily_records")
        .select("date,wake_up_time,night_wakings,nap_start,nap_end,nap_duration_minutes,afternoon_activity,bed_time,sleep_difficulty,bedtime_duration_minutes,exception_tag,updated_at")
        .order("date", { ascending: false })
        .limit(21);

      if (histErr) throw histErr;

      const inputsKey = `${targetDate}|${wakeUpTime ?? ""}|${napStart ?? ""}|${napEnd ?? ""}|${napDurationMinutes ?? ""}|${afternoonActivity ?? ""}${exceptionTag ? `|${exceptionTag}` : ""}`;
      const recordsHash = inputsKey;
      const cacheKey = `bedtime_${targetDate || "today"}`;

      if (!forceRefresh) {
        const { data: cached } = await supabase
          .from("ai_insights_cache")
          .select("*")
          .eq("cache_key", cacheKey)
          .eq("records_hash", recordsHash)
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
          .maybeSingle();

        if (cached && !hasForeignScript(cached.insights_json)) {
          return new Response(
            JSON.stringify({ cached: true, prediction: cached.insights_json, model: cached.model }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }

      const prompt = [
        "אתה יועץ שינה לפעוטות. תן המלצה מדויקת לשעת ההשכבה של דין הערב על סמך הנתונים של היום וההיסטוריה שלו מ-21 הימים האחרונים.",
        `פרטי הילד: דין בן ${childAge.label} (כ-${childAge.totalMonths} חודשים, תאריך לידה: ${childBirthDate}). התאם את חלונות הערות וצפי השכבה לגילו ההתפתחותי.`,
        `${weeklyDaycareSummary}\nהיום הנבדק: ${daycareToday}.`,
        "שים לב: nap_duration_minutes = 0 משמעו 'ללא שנ״צ' היום (במקרה כזה חלון הערות נמדד מהבוקר וכדאי להקדים השכבה).",
        "שים לב: exception_tag מציין יום חריג (SICK=מחלה, TEETHING=שיניים, TRAVEL=נסיעה, OTHER=חריג אחר) — אל תיתן לימים חריגים בעבר להטות את ההמלצה לשגרה רגילה, ואם היום עצמו חריג קח זאת בחשבון בעדינות.",
        "נתוני היום: " + JSON.stringify({ date: targetDate, childAge: childAge.label, childAgeMonths: childAge.totalMonths, daycareContext: daycareToday, wakeUpTime, napStart, napEnd, napDurationMinutes, afternoonActivity, exceptionTag }),
        "היסטוריית שינה אחרונה: " + JSON.stringify(history ?? []),
        "החזר JSON תקין בלבד במבנה: { \"recommendedWindow\": \"HH:MM–HH:MM\", \"idealTime\": \"HH:MM\", \"reason\": \"הסבר קצר של משפט אחד עד שניים בעברית\", \"confidence\": \"high\" | \"medium\" | \"low\" }."
      ].join("\n\n");

      const { data: predictionJson, model } = await generateCleanHebrewJson(geminiApiKey, prompt);

      await supabase.from("ai_insights_cache").upsert(
        {
          cache_key: cacheKey,
          period_days: 21,
          records_hash: recordsHash,
          insights_json: predictionJson,
          model,
          expires_at: null
        },
        { onConflict: "cache_key" }
      );

      return new Response(
        JSON.stringify({ cached: false, prediction: predictionJson, model }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { periodDays = 7, forceRefresh = false } = body;
    const daysNum = Number(periodDays) || 0;

    let query = supabase
      .from("daily_records")
      .select("date,wake_up_time,night_wakings,nap_start,nap_end,nap_duration_minutes,afternoon_activity,bed_time,sleep_difficulty,bedtime_duration_minutes,notes,exception_tag,updated_at")
      .order("date", { ascending: false });

    const todayIl = getIsraelTodayStr();
    let standardStartStr = "";
    if (daysNum > 0) {
      const [ty, tm, td] = todayIl.split("-").map(Number);
      standardStartStr = new Date(Date.UTC(ty, tm - 1, td - Math.max(0, daysNum - 1))).toISOString().slice(0, 10);
      const extendedStartStr = new Date(Date.UTC(ty, tm - 1, td - daysNum)).toISOString().slice(0, 10);
      query = query.gte("date", extendedStartStr).lte("date", todayIl);
    }

    const childAge = formatChildAgeHebrew(childBirthDate, todayIl);

    const { data: fetchedRecords, error: dbErr } = await query;
    if (dbErr) throw dbErr;

    let records = fetchedRecords ?? [];
    if (daysNum > 0 && records.length > 0) {
      const todayRec = records.find((r) => r.date === todayIl);
      const hasTodayEvening = Boolean(
        todayRec && (todayRec.bed_time || Number(todayRec.bedtime_duration_minutes) > 0 || todayRec.sleep_difficulty)
      );
      if (hasTodayEvening) {
        records = records.filter((r) => r.date >= standardStartStr);
      }
    }

    if (!records || records.length === 0) {
      return new Response(
        JSON.stringify({
          cached: false,
          insights: {
            summary: "אין עדיין מספיק רשומות לניתוח AI.",
            highlights: [],
            recommendation: "מלא כמה ימים ביומן כדי לקבל תובנות מותאמות אישית."
          },
          model: null
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const latestUpdated = records.reduce(
      (max, r) => (r.updated_at && r.updated_at > max ? r.updated_at : max),
      ""
    );
    const recordsHash = `${records.length}_${latestUpdated}_${childAge.totalMonths}m_dc1`;
    const cacheKey = `insights_${daysNum}d`;

    if (!forceRefresh) {
      const { data: cached } = await supabase
        .from("ai_insights_cache")
        .select("*")
        .eq("cache_key", cacheKey)
        .eq("records_hash", recordsHash)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (cached && !hasForeignScript(cached.insights_json)) {
        return new Response(
          JSON.stringify({ cached: true, insights: cached.insights_json, model: cached.model }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    const recordsWithDayContext = records.map((r) => {
      const [ry, rm, rd] = String(r.date).split("-").map(Number);
      const dow = new Date(Date.UTC(ry, rm - 1, rd)).getUTCDay();
      const dayType = dow === 6 ? "שבת (בבית)" : dow === 5 ? "שישי (גן קצר)" : `${HEBREW_WEEKDAY_NAMES[dow] ?? ""} (גן)`;
      return { ...r, day_type: dayType };
    });

    const prompt = [
      "אתה יועץ שינה ופעילות לפעוטות. נתח את יומן השינה והפעילות הבא של דין (JSON) ותן תובנות קצרות, חמות ומעשיות בעברית להורים (זיו וספיר).",
      `פרטי הילד: דין בן ${childAge.label} (כ-${childAge.totalMonths} חודשים, תאריך לידה: ${childBirthDate}). התאם את ההמלצות לצורכי השינה האופייניים לגילו.\n${weeklyDaycareSummary}`,
      "שים לב: nap_duration_minutes = 0 משמעו 'ללא שנ״צ' באותו יום; night_wakings: NONE=0, ONCE=1, TWICE=2, MULTIPLE=3+; sleep_difficulty: EASY/MEDIUM/HARD; exception_tag (SICK=מחלה, TEETHING=שיניים, TRAVEL=נסיעה, OTHER=חריג) מציין ימים חריגים שחשוב להבחין בינם לבין השגרה הרגילה.",
      "החזר JSON תקין בלבד במבנה: { \"summary\": string, \"highlights\": string[], \"recommendation\": string } (עד 3-4 נקודות ב-highlights, משפט אחד קצר לכל נקודה).",
      JSON.stringify(recordsWithDayContext)
    ].join("\n\n");

    const { data: insightsJson, model } = await generateCleanHebrewJson(geminiApiKey, prompt);

    const expiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    await supabase.from("ai_insights_cache").upsert(
      {
        cache_key: cacheKey,
        period_days: daysNum,
        records_hash: recordsHash,
        insights_json: insightsJson,
        model,
        expires_at: expiresAt
      },
      { onConflict: "cache_key" }
    );

    return new Response(
      JSON.stringify({ cached: false, insights: insightsJson, model }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("ai-insights error:", message);
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
