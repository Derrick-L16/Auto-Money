// Supabase Edge Function: POST /functions/v1/ingest-screenshot
// Pipeline: Auth -> Image Hash Dedup -> Private Storage Upload -> Vision LLM -> Ref/Window Dedup -> Rule Engine -> Ledger Insert

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface VisionExtraction {
  is_valid_receipt: boolean;
  type?: "expense" | "income" | "transfer";
  amount_cents?: number;
  currency?: string;
  merchant_raw?: string;
  merchant_clean?: string;
  suggested_category?: string;
  reference_no?: string | null;
  transacted_at?: string | null;
  account_hint?: string | null;
  notes?: string | null;
  confidence_score: number;
}

const SYSTEM_PROMPT = `You are a high-precision financial receipt and payment screenshot parser. Analyze the uploaded screenshot and extract transaction details into strict JSON matching the provided schema.

Rules:
1. VALIDATION: Set is_valid_receipt to true ONLY if the image shows a financial transaction, bank transfer, e-wallet receipt, QR payment, or order payment confirmation. For memes, chats, selfies, or non-payment screens, set is_valid_receipt to false and leave other fields null.
2. TRANSACTION TYPE (type):
   - "expense": Outgoing payments, DuitNow QR payments, merchant purchases, bill payments, food delivery orders, or negative amounts.
   - "income": Incoming money, received transfers, refunds, or positive credit indicators.
   - "transfer": Self-transfers between the user's own wallets/bank accounts (e.g., "Reload eWallet").
3. AMOUNT & CURRENCY: Extract the final paid/received total. Return amount_cents as a positive integer (e.g., RM 14.50 -> 1450). Default currency to "MYR" if "RM" is shown.
4. MERCHANT / COUNTERPARTY:
   - merchant_raw: Exact recipient, merchant, or sender string printed on the receipt.
   - merchant_clean: Clean, human-readable title case name without corporate suffixes (e.g., "ZUSPRESSO (M) SDN BHD" -> "Zus Coffee").
5. TIMESTAMP (transacted_at): Extract date and time in ISO-8601 format (+08:00 if Malaysian receipt without timezone). If "Today" or omitted, resolve using Current Reference Timestamp.
6. REFERENCE ID (reference_no): Extract DuitNow Ref ID, Bank Reference No., Receipt No., or Order ID if visible.
7. ACCOUNT HINT (account_hint): Identify paying or receiving app/bank/card (e.g., "Maybank MAE", "TnG eWallet", "GrabPay", or last 4 card digits).
8. CONFIDENCE (confidence_score): Float between 0.00 and 1.00. Lower below 0.75 if blurry, cropped, or ambiguous.`;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function matchRule(
  merchantRaw: string,
  matchType: "exact" | "contains" | "regex",
  pattern: string,
): boolean {
  const haystack = merchantRaw.toLowerCase();
  const needle = pattern.toLowerCase();
  if (matchType === "exact") return haystack === needle;
  if (matchType === "contains") return haystack.includes(needle);
  try {
    return new RegExp(pattern, "i").test(merchantRaw);
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const startedAt = Date.now();

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Missing Authorization header" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    // Parse multipart/form-data or JSON body
    const contentType = req.headers.get("content-type") ?? "";
    let imageBytes: Uint8Array;
    let imageHash: string;
    let localTimestamp: string;
    let exifTimestamp: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("image");
      imageHash = String(form.get("image_hash") ?? "");
      localTimestamp = String(form.get("local_timestamp") ?? new Date().toISOString());
      exifTimestamp = form.get("exif_timestamp") ? String(form.get("exif_timestamp")) : null;

      if (!(file instanceof File)) {
        return jsonResponse({ error: "Missing image file" }, 400);
      }
      imageBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const body = await req.json();
      imageHash = String(body.image_hash ?? "");
      localTimestamp = String(body.local_timestamp ?? new Date().toISOString());
      exifTimestamp = body.exif_timestamp ?? null;
      const base64 = String(body.image_base64 ?? "");
      if (!base64) {
        return jsonResponse({ error: "Missing image_base64" }, 400);
      }
      const binary = atob(base64);
      imageBytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    }

    if (!imageHash || imageHash.length !== 64) {
      return jsonResponse({ error: "Invalid 64-char SHA-256 image_hash" }, 400);
    }

    // Step 1: Image hash deduplication check (ignore failed attempts so retries work)
    const { data: existingLog } = await supabase
      .from("raw_ingestion_logs")
      .select("id, parse_status")
      .eq("user_id", user.id)
      .eq("image_hash", imageHash)
      .maybeSingle();

    if (existingLog) {
      if (existingLog.parse_status === "failed") {
        await supabase.from("raw_ingestion_logs").delete().eq("id", existingLog.id);
      } else {
        const { data: existingTx } = await supabase
          .from("transactions")
          .select("id")
          .eq("ingestion_log_id", existingLog.id)
          .maybeSingle();

        return jsonResponse({
          status: "duplicate",
          existing_transaction_id: existingTx?.id ?? null,
        });
      }
    }

    // Step 2: Upload JPEG to private receipts bucket
    const storagePath = `${user.id}/${crypto.randomUUID()}.jpg`;
    const { error: uploadError } = await supabase.storage
      .from("receipts")
      .upload(storagePath, imageBytes, { contentType: "image/jpeg", upsert: false });

    if (uploadError) {
      return jsonResponse({ error: `Storage upload failed: ${uploadError.message}` }, 500);
    }

    // Step 3: Insert pending log
    const { data: logRow, error: logInsertError } = await supabase
      .from("raw_ingestion_logs")
      .insert({
        user_id: user.id,
        source_type: "screenshot",
        image_hash: imageHash,
        image_storage_path: storagePath,
        parse_status: "pending",
      })
      .select("id")
      .single();

    if (logInsertError || !logRow) {
      return jsonResponse(
        { error: `Failed to create ingestion log: ${logInsertError?.message ?? "unknown"}` },
        500,
      );
    }

    if (!geminiApiKey) {
      await supabase
        .from("raw_ingestion_logs")
        .update({ parse_status: "failed", error_message: "GEMINI_API_KEY not configured" })
        .eq("id", logRow.id);
      return jsonResponse({ error: "Vision AI key not configured" }, 500);
    }

    // Fetch user profile & accounts for prompt context
    const [{ data: profile }, { data: accounts }] = await Promise.all([
      supabase.from("profiles").select("base_currency").eq("id", user.id).single(),
      supabase
        .from("accounts")
        .select("id, name, account_type, last_four, institution_name, is_default")
        .eq("user_id", user.id)
        .eq("is_active", true),
    ]);

    const userCurrency = profile?.base_currency ?? "MYR";
    const base64Image = uint8ToBase64(imageBytes);

    // Step 4: Call Gemini 3.5 Flash-Lite Vision API with JSON output
    const contextPrompt = `${SYSTEM_PROMPT}

Context provided by system:
- Current Reference Timestamp: ${localTimestamp}
- EXIF Timestamp: ${exifTimestamp ?? "unavailable"}
- User's Base Currency: ${userCurrency}
- User's Saved Accounts: ${JSON.stringify(accounts ?? [])}`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${geminiApiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: contextPrompt },
                { inline_data: { mime_type: "image/jpeg", data: base64Image } },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
          },
        }),
      },
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      const errDetail = `Gemini API ${geminiRes.status}: ${errText}`;
      await supabase
        .from("raw_ingestion_logs")
        .update({
          parse_status: "failed",
          error_message: errDetail,
          processing_ms: Date.now() - startedAt,
        })
        .eq("id", logRow.id);
      return jsonResponse({ status: "failed", error: errDetail }, 502);
    }

    const geminiPayload = await geminiRes.json();
    const rawText = geminiPayload?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsed: VisionExtraction = JSON.parse(rawText);

    // Step 5: Handle invalid receipt images
    if (!parsed.is_valid_receipt) {
      await supabase
        .from("raw_ingestion_logs")
        .update({
          raw_ai_response: parsed,
          parse_status: "invalid_image",
          processing_ms: Date.now() - startedAt,
        })
        .eq("id", logRow.id);

      return jsonResponse(
        { status: "invalid_image", reason: "No payment details detected" },
        422,
      );
    }

    // Step 6: Resolve account_id
    const activeAccounts = accounts ?? [];
    const hint = (parsed.account_hint ?? "").toLowerCase();
    let matchedAccount = activeAccounts.find(
      (a) =>
        (hint && a.name.toLowerCase().includes(hint)) ||
        (hint && a.institution_name && a.institution_name.toLowerCase().includes(hint)) ||
        (hint && a.last_four && hint.includes(a.last_four)),
    );
    const accountUncertain = !matchedAccount;
    if (!matchedAccount) {
      matchedAccount = activeAccounts.find((a) => a.is_default) ?? activeAccounts[0];
    }

    if (!matchedAccount) {
      return jsonResponse({ error: "No active account found for user" }, 400);
    }

    // Step 7: Reference & +/-15 min fuzzy deduplication
    const amountCents = parsed.amount_cents ?? 0;
    const transactedAt = parsed.transacted_at ?? exifTimestamp ?? localTimestamp;

    if (parsed.reference_no) {
      const { data: refDup } = await supabase
        .from("transactions")
        .select("id")
        .eq("user_id", user.id)
        .eq("account_id", matchedAccount.id)
        .eq("reference_no", parsed.reference_no)
        .maybeSingle();

      if (refDup) {
        await supabase
          .from("raw_ingestion_logs")
          .update({
            raw_ai_response: parsed,
            parse_status: "duplicate_skipped",
            processing_ms: Date.now() - startedAt,
          })
          .eq("id", logRow.id);

        return jsonResponse({ status: "duplicate", existing_transaction_id: refDup.id });
      }
    } else if (amountCents > 0) {
      const txTime = new Date(transactedAt).getTime();
      const windowStart = new Date(txTime - 15 * 60 * 1000).toISOString();
      const windowEnd = new Date(txTime + 15 * 60 * 1000).toISOString();

      const { data: fuzzyDup } = await supabase
        .from("transactions")
        .select("id")
        .eq("user_id", user.id)
        .eq("account_id", matchedAccount.id)
        .eq("amount_cents", amountCents)
        .gte("transacted_at", windowStart)
        .lte("transacted_at", windowEnd)
        .maybeSingle();

      if (fuzzyDup) {
        await supabase
          .from("raw_ingestion_logs")
          .update({
            raw_ai_response: parsed,
            parse_status: "duplicate_skipped",
            processing_ms: Date.now() - startedAt,
          })
          .eq("id", logRow.id);

        return jsonResponse({ status: "duplicate", existing_transaction_id: fuzzyDup.id });
      }
    }

    // Step 8: Evaluate merchant_rules (user rules first, then global rules)
    const merchantRaw = parsed.merchant_raw ?? parsed.merchant_clean ?? "Unknown Merchant";
    let merchantClean = parsed.merchant_clean ?? merchantRaw;
    let txType = parsed.type ?? "expense";
    let categoryId: string | null = null;

    const { data: rules } = await supabase
      .from("merchant_rules")
      .select("user_id, match_type, match_pattern, clean_merchant_name, assign_category_id, assign_type, priority")
      .or(`user_id.eq.${user.id},user_id.is.null`)
      .order("priority", { ascending: true });

    const sortedRules = (rules ?? []).sort((a, b) => {
      if (a.user_id && !b.user_id) return -1;
      if (!a.user_id && b.user_id) return 1;
      return a.priority - b.priority;
    });

    for (const rule of sortedRules) {
      if (matchRule(merchantRaw, rule.match_type, rule.match_pattern)) {
        if (rule.clean_merchant_name) merchantClean = rule.clean_merchant_name;
        if (rule.assign_type) txType = rule.assign_type;
        categoryId = rule.assign_category_id;
        break;
      }
    }

    // Fallback to AI suggested_category if no rule matched
    if (!categoryId && parsed.suggested_category) {
      const { data: cat } = await supabase
        .from("categories")
        .select("id")
        .ilike("name", parsed.suggested_category)
        .or(`user_id.eq.${user.id},user_id.is.null`)
        .limit(1)
        .maybeSingle();
      categoryId = cat?.id ?? null;
    }

    const confidence = parsed.confidence_score ?? 0;
    const needsReview = confidence < 0.75 || accountUncertain || !categoryId;

    // Step 9: Insert into transactions & finalize log
    const { data: transaction, error: txError } = await supabase
      .from("transactions")
      .insert({
        user_id: user.id,
        account_id: matchedAccount.id,
        category_id: categoryId,
        ingestion_log_id: logRow.id,
        amount_cents: amountCents,
        currency: parsed.currency ?? userCurrency,
        type: txType,
        status: "settled",
        merchant_clean: merchantClean,
        merchant_raw: merchantRaw,
        reference_no: parsed.reference_no ?? null,
        transacted_at: transactedAt,
        confidence_score: confidence,
        needs_review: needsReview,
        notes: parsed.notes ?? null,
      })
      .select("*")
      .single();

    if (txError) {
      await supabase
        .from("raw_ingestion_logs")
        .update({
          raw_ai_response: parsed,
          parse_status: "failed",
          error_message: txError.message,
          processing_ms: Date.now() - startedAt,
        })
        .eq("id", logRow.id);

      return jsonResponse({ error: `Ledger insert failed: ${txError.message}` }, 500);
    }

    await supabase
      .from("raw_ingestion_logs")
      .update({
        raw_ai_response: parsed,
        parse_status: "parsed",
        processing_ms: Date.now() - startedAt,
      })
      .eq("id", logRow.id);

    return jsonResponse(
      {
        status: "created",
        transaction,
        needs_review: needsReview,
      },
      201,
    );
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Unexpected error" },
      500,
    );
  }
});
