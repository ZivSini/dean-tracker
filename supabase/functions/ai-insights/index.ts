import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!geminiApiKey) {
      return new Response(
        JSON.stringify({ error: "GEMINI_API_KEY is not configured in Edge Function secrets." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { periodDays = 7, forceRefresh = false } = await req.json().catch(() => ({}));
    const supabase = createClient(supabaseUrl!, serviceRoleKey!);

    let query = supabase
      .from("daily_records")
      .select("*")
      .order("date", { ascending: false });

    if (Number(periodDays) > 0) {
      query = query.limit(Number(periodDays));
    }

    const { data: records, error: dbErr } = await query;
    if (dbErr) throw dbErr;

    const latestUpdated = records?.[0]?.updated_at ?? "empty";
    const recordsHash = `${records?.length ?? 0}_${latestUpdated}`;
    const cacheKey = `insights_${periodDays}d`;

    if (!forceRefresh) {
      const { data: cached } = await supabase
        .from("ai_insights_cache")
        .select("*")
        .eq("cache_key", cacheKey)
        .eq("records_hash", recordsHash)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (cached) {
        return new Response(
          JSON.stringify({ cached: true, insights: cached.insights_json, model: cached.model }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    const model = "gemini-2.5-flash";
    const prompt = [
      "אתה יועץ שינה ופעילות לילדים. נתח את יומן השינה הבא של דין (JSON) ותן 3-4 תובנות קצרות ומעשיות בעברית להורים (זיו וספיר).",
      "התייחס לשעות קימה, שנ״צ (שים לב ש-nap_duration_minutes = 0 משמעו ללא שנ״צ), פעילות אחה״צ, חלונות ערות ומשך ההרדמה.",
      "החזר JSON תקין במבנה: { \"summary\": string, \"highlights\": string[], \"recommendation\": string }.",
      JSON.stringify(records ?? [])
    ].join("\n\n");

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      throw new Error(`Gemini API error (${geminiRes.status}): ${errText}`);
    }

    const geminiData = await geminiRes.json();
    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const insightsJson = JSON.parse(rawText);

    const expiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    await supabase.from("ai_insights_cache").upsert(
      {
        cache_key: cacheKey,
        period_days: Number(periodDays),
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
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
