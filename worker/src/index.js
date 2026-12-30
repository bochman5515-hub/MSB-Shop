const ALLOWED_ORIGINS = new Set(["https://ms-builders.site", "https://www.ms-builders.site"]);
function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://ms-builders.site";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}
function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8" }
  });
}
function corsAllowed(request) {
  const origin = request.headers.get("Origin");
  return !origin || ALLOWED_ORIGINS.has(origin);
}
async function getUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth }
  });
  if (!r.ok) return null;
  return await r.json();
}
function safeKey(key) {
  return !!key && !key.includes("..") && !key.startsWith("/") &&
    !key.includes("\\") && /^[a-zA-Z0-9/_\-.]+$/.test(key);
}
function maxFor(kind) {
  if (kind === "avatar") return 512 * 1024;
  if (kind === "portfolio") return 1 * 1024 * 1024;
  if (kind === "attachment") return 5 * 1024 * 1024;
  if (kind === "archive") return 30 * 1024 * 1024;
  return 0;
}
function allowed(kind, type, name) {
  if (kind === "avatar" || kind === "portfolio")
    return ["image/jpeg", "image/png", "image/webp"].includes(type);
  if (kind === "attachment")
    return ["image/jpeg", "image/png", "image/webp", "application/pdf", "text/plain"].includes(type);
  if (kind === "archive")
    return /\.(zip|7z|rar|schem|schematic|litematic)$/i.test(name);
  return false;
}
async function canReadConversation(request, env, conversationId) {
  if (!conversationId) return false;
  const endpoint = `${env.SUPABASE_URL}/rest/v1/chat_conversations?id=eq.${encodeURIComponent(conversationId)}&select=id`;
  const response = await fetch(endpoint, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: request.headers.get("Authorization") || "",
      Accept: "application/json"
    }
  });
  if (!response.ok) return false;
  const rows = await response.json();
  return Array.isArray(rows) && rows.length > 0;
}
function decodeKey(parts) {
  try { return decodeURIComponent(parts.join("/")); } catch { return ""; }
}

// MSB Bridge API helpers. Required Worker secrets:
// SUPABASE_SERVICE_ROLE_KEY and MSB_BRIDGE_SECRET.
function bridgeJson(request, data, status = 200) {
  return json(request, data, status);
}
async function serviceRequest(env, path, init = {}) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  const headers = new Headers(init.headers || {});
  headers.set("apikey", key);
  headers.set("Authorization", `Bearer ${key}`);
  headers.set("Content-Type", "application/json");
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { ...init, headers });
}
async function requireBridge(request, env) {
  const provided = request.headers.get("X-MSB-Bridge-Key") || "";
  const expected = env.MSB_BRIDGE_SECRET || "";
  if (!provided || !expected) return false;
  const a = new TextEncoder().encode(provided);
  const b = new TextEncoder().encode(expected);
  if (a.length !== b.length) return false;
  return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(a, b) :
    a.every((v, i) => v === b[i]);
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function makeLinkCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "MSB-" + [...bytes].map(b => alphabet[b % alphabet.length]).join("");
}
async function requireSiteUser(request, env) {
  return getUser(request, env);
}

// XP Bot is called only from this Worker. Its API key is never sent to the browser.
async function loadXpStats(env, discordId) {
  if (!discordId) return { available: false, reason: "discord_not_linked" };
  const apiKey = env.XP_BOT_API_KEY || "";
  const base = (env.XP_BOT_API_URL || "https://msbuildersxp.fadehost.app").replace(/\/+$/, "");
  if (!apiKey) return { available: false, reason: "xp_api_not_configured" };
  try {
    const response = await fetch(`${base}/api/msb/player/${encodeURIComponent(discordId)}`, {
      method: "GET",
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404) return { available: false, reason: "xp_profile_not_found" };
    if (!response.ok) return { available: false, reason: `xp_api_http_${response.status}` };
    return { available: true, ...(await response.json()) };
  } catch {
    return { available: false, reason: "xp_api_unavailable" };
  }
}

async function notifyEmail(env, to, subject, html) {
  if (!env.RESEND_API_KEY) return { ok: false, error: "RESEND_API_KEY is not configured" };
  if (!to) return { ok: false, error: "Recipient email is missing" };
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.RESEND_FROM || "MS Builders <notifications@mail.ms-builders.site>", to: [to], subject, html })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Resend API error", response.status, JSON.stringify(payload).slice(0, 1000));
    return { ok: false, error: `Resend HTTP ${response.status}: ${payload.message || payload.name || "request failed"}` };
  }
  return { ok: true, id: payload.id || null };
}
async function notifyTelegram(env, chatId, text) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" };
  if (!chatId) return { ok: false, error: "Telegram chat ID is missing" };
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    const description = String(payload.description || payload.error || "request failed").slice(0, 400);
    console.error("Telegram API error", response.status, description);
    return { ok: false, error: `Telegram HTTP ${response.status}: ${description}` };
  }
  return { ok: true, id: payload.result?.message_id || null };
}
async function getAuthEmail(env, userId) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` }
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data.email || null;
}
async function handleTelegramUpdate(request, env) {
  const secret = env.TELEGRAM_WEBHOOK_SECRET || "";
  if (!secret || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
    return json(request, { error: "Unauthorized Telegram webhook" }, 401);
  const update = await request.json().catch(() => null);
  const message = update?.message;
  const chatId = message?.chat?.id;
  const text = String(message?.text || "").trim();
  const match = text.match(/^\/start(?:@\w+)?\s+(MSBN-[A-Z2-9]{6})$/i);
  if (!chatId || !match) return json(request, { ok: true });
  const codeHash = await sha256Hex(match[1].toUpperCase());
  const found = await serviceRequest(env, `msb_telegram_link_codes?code_hash=eq.${codeHash}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=user_id`, { method: "GET" });
  if (!found.ok) return json(request, { error: "Could not validate link code" }, 500);
  const rows = await found.json();
  if (!rows?.length) {
    await notifyTelegram(env, chatId, "Код привязки недействителен или истёк. Создайте новый код в личном кабинете MS Builders.");
    return json(request, { ok: true });
  }
  const userId = rows[0].user_id;
  const saved = await serviceRequest(env, `msb_notification_preferences?user_id=eq.${encodeURIComponent(userId)}`, {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: userId, telegram_chat_id: String(chatId), telegram_enabled: true })
  });
  if (!saved.ok) return json(request, { error: "Could not save Telegram link" }, 500);
  await serviceRequest(env, `msb_telegram_link_codes?code_hash=eq.${codeHash}`, { method: "DELETE" });
  await notifyTelegram(env, chatId, "Telegram успешно привязан к MS Builders. Теперь вы будете получать выбранные уведомления.");
  return json(request, { ok: true });
}
async function dispatchNotifications(env) {
  // Limit each scheduled invocation to four jobs to stay below Cloudflare's subrequest ceiling.
  const response = await serviceRequest(env, "msb_notification_outbox?status=eq.pending&select=*&order=created_at.asc&limit=4", { method: "GET" });
  if (!response.ok) {
    console.error("Notification queue read failed", response.status, (await response.text()).slice(0, 500));
    return;
  }
  const jobs = await response.json();
  for (const job of jobs || []) {
    const claimed = await serviceRequest(env, `msb_notification_outbox?id=eq.${encodeURIComponent(job.id)}&status=eq.pending`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ status: "processing", attempts: Number(job.attempts || 0) + 1 })
    });
    if (!claimed.ok) {
      console.error("Notification claim failed", job.id, claimed.status, (await claimed.text()).slice(0, 500));
      continue;
    }
    const claimedRows = await claimed.json().catch(() => []);
    if (!Array.isArray(claimedRows) || claimedRows.length === 0) continue;

    const errors = [];
    let attempted = false;
    try {
      const prefsResponse = await serviceRequest(env, `msb_notification_preferences?user_id=eq.${encodeURIComponent(job.user_id)}&select=*`, { method: "GET" });
      if (!prefsResponse.ok) throw new Error(`Preferences HTTP ${prefsResponse.status}: ${(await prefsResponse.text()).slice(0, 300)}`);
      const prefs = (await prefsResponse.json())[0];
      if (!prefs) throw new Error("Notification preferences not found");

      const type = job.event_type;
      const emailType = type === "new_order" ? prefs.email_orders : type === "order_status" ? prefs.email_order_status : prefs.email_messages;
      const telegramType = type === "new_order" ? prefs.telegram_orders : type === "order_status" ? prefs.telegram_order_status : prefs.telegram_messages;
      const title = String(job.title || "Уведомление MS Builders").slice(0, 180);
      const body = String(job.body || "").slice(0, 1500);
      const url = "https://ms-builders.site/" + (job.deep_link || "account.html");

      const markChannelSent = async column => {
        const result = await serviceRequest(env, `msb_notification_outbox?id=eq.${encodeURIComponent(job.id)}&status=eq.processing`, {
          method: "PATCH", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ [column]: new Date().toISOString() })
        });
        if (!result.ok) throw new Error(`Could not record ${column}: HTTP ${result.status} ${(await result.text()).slice(0, 250)}`);
      };

      // Channels are independent: a failure in one does not prevent attempting the other.
      if (prefs.email_enabled && emailType && !job.email_sent_at) {
        attempted = true;
        try {
          const email = await getAuthEmail(env, job.user_id);
          if (!email) throw new Error("Could not resolve recipient email from Supabase Auth");
          const safe = value => value.replace(/[<>&"]/g, c => ({"<":"&lt;",">":"&gt;","&":"&amp;",'"':"&quot;"}[c]));
          const emailResult = await notifyEmail(env, email, title, `<div style="font-family:Arial,sans-serif;max-width:600px"><h2>${safe(title)}</h2><p>${safe(body)}</p><p><a href="${url}">Открыть MS Builders</a></p></div>`);
          if (!emailResult.ok) throw new Error(emailResult.error || "Email delivery failed");
          await markChannelSent("email_sent_at");
        } catch (error) {
          const message = String(error?.message || error).slice(0, 500);
          errors.push(`email: ${message}`);
          console.error("Notification email channel failed", job.id, message);
        }
      }

      if (prefs.telegram_enabled && prefs.telegram_chat_id && telegramType && !job.telegram_sent_at) {
        attempted = true;
        try {
          const telegramResult = await notifyTelegram(env, prefs.telegram_chat_id, `${title}\n\n${body}\n\n${url}`);
          if (!telegramResult.ok) throw new Error(telegramResult.error || "Telegram delivery failed");
          await markChannelSent("telegram_sent_at");
        } catch (error) {
          const message = String(error?.message || error).slice(0, 500);
          errors.push(`telegram: ${message}`);
          console.error("Notification Telegram channel failed", job.id, message);
        }
      }

      if (errors.length) {
        const attempts = Number(job.attempts || 0) + 1;
        const update = await serviceRequest(env, `msb_notification_outbox?id=eq.${encodeURIComponent(job.id)}&status=eq.processing`, {
          method: "PATCH", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ status: attempts >= 5 ? "failed" : "pending", last_error: errors.join(" | ").slice(0, 1000) })
        });
        if (!update.ok) console.error("Could not update failed notification", job.id, update.status, (await update.text()).slice(0, 300));
        continue;
      }

      const completed = await serviceRequest(env, `msb_notification_outbox?id=eq.${encodeURIComponent(job.id)}&status=eq.processing`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", sent_at: new Date().toISOString(), last_error: attempted ? null : "No channels enabled" })
      });
      if (!completed.ok) console.error("Could not mark notification as sent", job.id, completed.status, (await completed.text()).slice(0, 300));
    } catch (error) {
      const attempts = Number(job.attempts || 0) + 1;
      const message = String(error?.message || error).slice(0, 1000);
      console.error("Notification job failed", job.id, message);
      await serviceRequest(env, `msb_notification_outbox?id=eq.${encodeURIComponent(job.id)}&status=eq.processing`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: attempts >= 5 ? "failed" : "pending", last_error: message })
      });
    }
  }
}

export default {
  async scheduled(controller, env, ctx) { await dispatchNotifications(env); },
  async fetch(request, env) {
    if (!corsAllowed(request)) return json(request, { error: "Origin not allowed" }, 403);
    const headers = corsHeaders(request);
    if (request.method === "OPTIONS") return new Response(null, { headers });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    if (request.method === "POST" && url.pathname === "/telegram/webhook")
      return await handleTelegramUpdate(request, env);

    if (url.pathname === "/notifications/preferences" && request.method === "GET") {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const r = await serviceRequest(env, `msb_notification_preferences?user_id=eq.${encodeURIComponent(user.id)}&select=email_enabled,email_orders,email_order_status,email_messages,telegram_enabled,telegram_orders,telegram_order_status,telegram_messages,telegram_chat_id`, { method: "GET" });
      if (!r.ok) return json(request, { error: "Could not load preferences", detail: await r.text() }, 500);
      const rows = await r.json();
      return json(request, rows?.[0] || { email_enabled: true, email_orders: true, email_order_status: true, email_messages: true, telegram_enabled: false, telegram_orders: true, telegram_order_status: true, telegram_messages: true, telegram_chat_id: null });
    }
    if (url.pathname === "/notifications/preferences" && request.method === "PATCH") {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => null);
      const keys = ["email_enabled","email_orders","email_order_status","email_messages","telegram_enabled","telegram_orders","telegram_order_status","telegram_messages"];
      const update = {};
      for (const key of keys) if (typeof body?.[key] === "boolean") update[key] = body[key];
      if (!Object.keys(update).length) return json(request, { error: "No valid preferences" }, 400);
      const r = await serviceRequest(env, "msb_notification_preferences", {
        method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({ user_id: user.id, ...update })
      });
      if (!r.ok) return json(request, { error: "Could not save preferences", detail: await r.text() }, 500);
      return json(request, { saved: true });
    }
    if (request.method === "POST" && url.pathname === "/notifications/telegram-code") {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const telegramBotUsername = String(env.TELEGRAM_BOT_USERNAME || "msbuilders_bot").replace(/^@/, "").trim();
      if (!telegramBotUsername) return json(request, { error: "Telegram bot username is not configured" }, 503);
      const raw = crypto.getRandomValues(new Uint8Array(6));
      const code = "MSBN-" + [...raw].map(x => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 32]).join("");
      const codeHash = await sha256Hex(code);
      const expiresAt = new Date(Date.now()+10*60*1000).toISOString();
      const r = await serviceRequest(env, "msb_telegram_link_codes", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ user_id: user.id, code_hash: codeHash, expires_at: expiresAt })
      });
      if (!r.ok) return json(request, { error: "Could not create Telegram link code" }, 500);
      return json(request, { code, expires_at: expiresAt, url: `https://t.me/${telegramBotUsername}?start=${code}` });
    }


    // Request a one-time Minecraft link code (authenticated website user).
    if (request.method === "POST" && url.pathname === "/msb/link/request") {
      const user = await requireSiteUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const code = makeLinkCode();
      const codeHash = await sha256Hex(code);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      const response = await serviceRequest(env, "minecraft_link_codes", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ user_id: user.id, code_hash: codeHash, expires_at: expiresAt })
      });
      if (!response.ok) return json(request, { error: "Could not create link code", detail: await response.text() }, 500);
      return json(request, { code, expires_at: expiresAt, command: `/link ${code}` }, 201);
    }

    // Claim code from the Purpur plugin. The bridge secret is server-only.
    if (request.method === "POST" && url.pathname === "/msb/link/claim") {
      if (!(await requireBridge(request, env))) return json(request, { error: "Unauthorized bridge" }, 401);
      const body = await request.json().catch(() => null);
      const code = String(body?.code || "").trim().toUpperCase();
      const uuid = String(body?.minecraft_uuid || "").replace(/-/g, "").toLowerCase();
      const username = String(body?.minecraft_username || "").trim();
      if (!/^MSB-[A-HJ-NP-Z2-9]{5}$/.test(code) ||
          !/^[0-9a-f]{32}$/.test(uuid) || !/^[A-Za-z0-9_]{3,16}$/.test(username))
        return json(request, { error: "Invalid request" }, 400);
      const response = await serviceRequest(env, "rpc/msb_claim_minecraft_link", {
        method: "POST",
        body: JSON.stringify({ p_code_hash: await sha256Hex(code), p_minecraft_uuid: uuid, p_minecraft_username: username })
      });
      const resultText = await response.text();
      if (!response.ok) return json(request, { error: "Link rejected", detail: resultText }, 400);
      let result;
      try { result = JSON.parse(resultText); } catch { result = null; }
      return json(request, { linked: true, user_id: result?.user_id || result?.[0]?.user_id || null });
    }

    // Snapshot sent by MSB Bridge on player join/quit.
    if (request.method === "POST" && url.pathname === "/msb/player/sync") {
      if (!(await requireBridge(request, env))) return json(request, { error: "Unauthorized bridge" }, 401);
      const body = await request.json().catch(() => null);
      const uuid = String(body?.minecraft_uuid || "").replace(/-/g, "").toLowerCase();
      const username = String(body?.minecraft_username || "").trim();
      const points = Number(body?.player_points);
      const vault = Number(body?.vault_balance);
      const playtime = Number(body?.playtime_seconds);
      const completed = Number(body?.advancements_completed ?? 0);
      let total = Number(body?.advancements_total ?? 0);
      const discordId = body?.discord_id == null ? null : String(body.discord_id).trim();
      if ((discordId !== null && !/^[0-9]{17,20}$/.test(discordId)) ||
          !/^[0-9a-f]{32}$/.test(uuid) || !/^[A-Za-z0-9_]{3,16}$/.test(username) ||
          !Number.isSafeInteger(points) || points < 0 ||
          !Number.isFinite(vault) || !Number.isFinite(playtime) || playtime < 0 ||
          !Number.isSafeInteger(completed) || completed < 0 ||
          !Number.isSafeInteger(total) || total < 0)
        return json(request, { error: "Invalid statistics payload" }, 400);

      // Old advancement progress may outlive removed datapack definitions.
      // Preserve the completed count and avoid rejecting the entire player snapshot.
      total = Math.max(total, completed);

      const linked = await serviceRequest(env,
        `minecraft_links?minecraft_uuid=eq.${uuid}&select=user_id`, { method: "GET" });
      if (!linked.ok) return json(request, { error: "Could not verify Minecraft link" }, 500);
      const linkedRows = await linked.json();
      if (!Array.isArray(linkedRows) || linkedRows.length === 0)
        return json(request, { error: "Minecraft account is not linked" }, 404);
      const userId = linkedRows[0].user_id;
      const statsResponse = await serviceRequest(env, "minecraft_stats?on_conflict=user_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          user_id: userId, minecraft_uuid: uuid, minecraft_username: username,
          player_points: points, vault_balance: vault, playtime_seconds: Math.floor(playtime),
          advancements_completed: completed, advancements_total: total,
          ...(discordId ? { discord_id: discordId } : {}),
          last_seen: new Date().toISOString(), updated_at: new Date().toISOString()
        })
      });
      if (!statsResponse.ok) return json(request, { error: "Could not save player statistics", detail: await statsResponse.text() }, 500);
      await serviceRequest(env, `profiles?id=eq.${userId}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ minecraft_username: username })
      });
      return json(request, { synced: true, user_id: userId });
    }

    // Read linked player's stats for the signed-in account.
    if (request.method === "GET" && url.pathname === "/msb/player/me") {
      const user = await requireSiteUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const [linkResponse, statsResponse] = await Promise.all([
        serviceRequest(env, `minecraft_links?user_id=eq.${user.id}&select=minecraft_uuid,minecraft_username,linked_at`, { method: "GET" }),
        serviceRequest(env, `minecraft_stats?user_id=eq.${user.id}&select=minecraft_uuid,minecraft_username,player_points,vault_balance,playtime_seconds,advancements_completed,advancements_total,last_seen,updated_at,discord_id`, { method: "GET" })
      ]);
      if (!linkResponse.ok || !statsResponse.ok)
        return json(request, { error: "Could not load Minecraft link status" }, 500);
      const links = await linkResponse.json();
      const stats = await statsResponse.json();
      const linked = Array.isArray(links) && links.length > 0;
      const snapshot = stats?.[0] || null;
      const xp = linked && snapshot?.discord_id
        ? await loadXpStats(env, snapshot.discord_id)
        : { available: false, reason: linked ? "discord_not_synced_yet" : "minecraft_not_linked" };
      return json(request, { linked, link: links?.[0] || null, stats: snapshot, xp });
    }

    if (request.method === "GET" && parts[0] === "public" && parts.length >= 2) {
      const key = decodeKey(parts.slice(1));
      if (!safeKey(key) || !(key.startsWith("avatars/") || key.startsWith("portfolio/")))
        return json(request, { error: "Not found" }, 404);
      const object = await env.MSB_FILES.get(key);
      if (!object) return json(request, { error: "Not found" }, 404);
      const out = new Headers(headers);
      object.writeHttpMetadata(out);
      out.set("etag", object.httpEtag);
      out.set("Cache-Control", "public, max-age=3600");
      return new Response(object.body, { headers: out });
    }

    if (request.method === "GET" && parts[0] === "file" && parts.length >= 2) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const key = decodeKey(parts.slice(1));
      if (!safeKey(key) || !(key.startsWith("attachments/") || key.startsWith("archives/")))
        return json(request, { error: "Not found" }, 404);
      const object = await env.MSB_FILES.head(key);
      if (!object) return json(request, { error: "Not found" }, 404);
      const meta = object.customMetadata || {};
      const owner = meta.ownerId === user.id;
      const member = meta.conversationId
        ? await canReadConversation(request, env, meta.conversationId)
        : false;
      if (!owner && !member) return json(request, { error: "Forbidden" }, 403);
      const file = await env.MSB_FILES.get(key);
      const out = new Headers(headers);
      file.writeHttpMetadata(out);
      out.set("etag", file.httpEtag);
      out.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(meta.originalName || key.split("/").pop())}`);
      out.set("Cache-Control", "private, max-age=2592000");
      return new Response(file.body, { headers: out });
    }

    if (request.method === "POST" && url.pathname === "/upload") {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      let form;
      try { form = await request.formData(); } catch { return json(request, { error: "Invalid form data" }, 400); }
      const file = form.get("file");
      const kind = String(form.get("kind") || "");
      const conversationId = String(form.get("conversation_id") || "");
      if (!(file instanceof File)) return json(request, { error: "File is required" }, 400);
      const limit = maxFor(kind);
      if (!limit) return json(request, { error: "Unsupported file category" }, 400);
      if (file.size < 1 || file.size > limit)
        return json(request, { error: `File exceeds limit (${limit} bytes)` }, 413);
      if (!allowed(kind, file.type, file.name))
        return json(request, { error: "File type is not allowed" }, 415);
      if ((kind === "attachment" || kind === "archive") &&
          !(await canReadConversation(request, env, conversationId)))
        return json(request, { error: "Нет доступа к этому диалогу." }, 403);

      const ext = kind === "avatar" || kind === "portfolio"
        ? (file.type === "image/png" ? "png" : file.type === "image/jpeg" ? "jpg" : "webp")
        : (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
      const folder = kind === "avatar" ? "avatars" : kind === "portfolio" ? "portfolio" : kind === "archive" ? "archives" : "attachments";
      const key = `${folder}/${user.id}/${crypto.randomUUID()}.${ext}`;
      await env.MSB_FILES.put(key, file.stream(), {
        httpMetadata: { contentType: file.type || "application/octet-stream" },
        customMetadata: {
          ownerId: user.id, kind, originalName: file.name.slice(0, 180),
          ...(conversationId ? { conversationId } : {})
        }
      });
      return json(request, { key, size: file.size, contentType: file.type, kind, originalName: file.name }, 201);
    }

    if (request.method === "DELETE" && parts[0] === "order-chat" && parts.length === 2) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const orderId = parts[1];
      const allowed = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/msb_can_delete_order_chat`, {
        method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "", "Content-Type": "application/json" }, body: JSON.stringify({ p_order: orderId })
      });
      if (!allowed.ok || (await allowed.json()) !== true) return json(request, { error: "Удаление истории недоступно: дождитесь 30 дней после завершения заказа." }, 403);
      const orderResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/msb_orders?id=eq.${encodeURIComponent(orderId)}&select=conversation_id`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "" } });
      const orders = orderResponse.ok ? await orderResponse.json() : [];
      const conversationId = orders?.[0]?.conversation_id;
      if (!conversationId) return json(request, { error: "Чат заказа не найден" }, 404);
      const filesResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/chat_attachments?conversation_id=eq.${encodeURIComponent(conversationId)}&select=object_key`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "" } });
      if (!filesResponse.ok) return json(request, { error: "Не удалось получить вложения чата" }, 500);
      const files = await filesResponse.json();
      for (const file of files || []) if (safeKey(file.object_key)) await env.MSB_FILES.delete(file.object_key);
      const deleted = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/msb_delete_order_chat`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "", "Content-Type": "application/json" }, body: JSON.stringify({ p_order: orderId }) });
      if (!deleted.ok) return json(request, { error: "Не удалось удалить чат", detail: await deleted.text() }, 400);
      return json(request, { deleted: true, filesDeleted: (files || []).length });
    }

    // Administrative chat actions. All destructive operations require an authenticated admin.
    if (parts[0] === "admin" && parts[1] === "conversation" && parts.length === 3 &&
        (request.method === "DELETE" || request.method === "PATCH")) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const adminCheck = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/msb_has_role`, {
        method: "POST",
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "", "Content-Type": "application/json" },
        body: JSON.stringify({ p_roles: ["admin"] })
      });
      if (!adminCheck.ok || (await adminCheck.json()) !== true) return json(request, { error: "Требуются права администратора" }, 403);
      const conversationId = parts[2];
      if (!/^[0-9a-f-]{36}$/i.test(conversationId)) return json(request, { error: "Некорректный ID обращения" }, 400);

      if (request.method === "PATCH") {
        const body = await request.json().catch(() => null);
        const status = body?.status;
        if (!["open", "closed"].includes(status)) return json(request, { error: "Некорректный статус" }, 400);
        const updated = await serviceRequest(env, `chat_conversations?id=eq.${encodeURIComponent(conversationId)}`, {
          method: "PATCH", headers: { Prefer: "return=representation" },
          body: JSON.stringify({ status, closed_at: status === "closed" ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
        });
        if (!updated.ok) return json(request, { error: "Не удалось изменить статус обращения", detail: await updated.text() }, 500);
        const rows = await updated.json();
        if (!rows?.length) return json(request, { error: "Обращение не найдено" }, 404);
        return json(request, { updated: true, status });
      }

      // Заказные чаты удаляются только вместе с заказом через /admin/order/:id,
      // чтобы не оставить заказ без связанного диалога.
      const linkedOrdersResponse = await serviceRequest(env, `msb_orders?conversation_id=eq.${encodeURIComponent(conversationId)}&select=id,code,status`, { method: "GET" });
      if (!linkedOrdersResponse.ok) return json(request, { error: "Не удалось проверить связь обращения с заказом", detail: await linkedOrdersResponse.text() }, 500);
      const linkedOrders = await linkedOrdersResponse.json();
      if (linkedOrders?.length) return json(request, { error: `Обращение связано с заказом ${linkedOrders[0].code || linkedOrders[0].id}. Удалите заказ в разделе управления заказами, чтобы сохранить целостность данных.` }, 409);
      const filesResponse = await serviceRequest(env, `chat_attachments?conversation_id=eq.${encodeURIComponent(conversationId)}&select=object_key`, { method: "GET" });
      if (!filesResponse.ok) return json(request, { error: "Не удалось получить вложения обращения", detail: await filesResponse.text() }, 500);
      const files = await filesResponse.json();
      const deleted = await serviceRequest(env, `chat_conversations?id=eq.${encodeURIComponent(conversationId)}`, {
        method: "DELETE", headers: { Prefer: "return=representation" }
      });
      if (!deleted.ok) return json(request, { error: "Не удалось удалить обращение", detail: await deleted.text() }, 500);
      const rows = await deleted.json();
      if (!rows?.length) return json(request, { error: "Обращение не найдено" }, 404);
      let filesDeleted = 0, filesFailed = 0;
      for (const file of files || []) {
        if (!safeKey(file.object_key)) { filesFailed++; continue; }
        try { await env.MSB_FILES.delete(file.object_key); filesDeleted++; } catch { filesFailed++; }
      }
      return json(request, { deleted: true, filesDeleted, filesFailed });
    }

    if (request.method === "DELETE" && parts[0] === "admin" && parts[1] === "message" && parts.length === 3) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const adminCheck = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/msb_has_role`, {
        method: "POST",
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "", "Content-Type": "application/json" },
        body: JSON.stringify({ p_roles: ["admin"] })
      });
      if (!adminCheck.ok || (await adminCheck.json()) !== true) return json(request, { error: "Требуются права администратора" }, 403);
      const messageId = parts[2];
      if (!/^[0-9a-f-]{36}$/i.test(messageId)) return json(request, { error: "Некорректный ID сообщения" }, 400);
      const filesResponse = await serviceRequest(env, `chat_attachments?message_id=eq.${encodeURIComponent(messageId)}&select=object_key`, { method: "GET" });
      if (!filesResponse.ok) return json(request, { error: "Не удалось получить вложения сообщения", detail: await filesResponse.text() }, 500);
      const files = await filesResponse.json();
      const deleted = await serviceRequest(env, `chat_messages?id=eq.${encodeURIComponent(messageId)}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
      if (!deleted.ok) return json(request, { error: "Не удалось удалить сообщение", detail: await deleted.text() }, 500);
      const rows = await deleted.json();
      if (!rows?.length) return json(request, { error: "Сообщение не найдено" }, 404);
      let filesDeleted = 0, filesFailed = 0;
      for (const file of files || []) {
        if (!safeKey(file.object_key)) { filesFailed++; continue; }
        try { await env.MSB_FILES.delete(file.object_key); filesDeleted++; } catch { filesFailed++; }
      }
      return json(request, { deleted: true, filesDeleted, filesFailed });
    }

    if (request.method === "DELETE" && parts[0] === "admin" && parts[1] === "order" && parts.length === 3) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const orderId = parts[2];
      const orderResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/msb_orders?id=eq.${encodeURIComponent(orderId)}&select=conversation_id`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "" } });
      if (!orderResponse.ok) return json(request, { error: "Нет доступа к заказу" }, 403);
      const orders = await orderResponse.json();
      if (!orders?.length) return json(request, { error: "Заказ не найден" }, 404);
      const conversationId = orders[0].conversation_id;
      let files = [];
      if (conversationId) {
        const filesResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/chat_attachments?conversation_id=eq.${encodeURIComponent(conversationId)}&select=object_key`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "" } });
        if (!filesResponse.ok) return json(request, { error: "Не удалось получить вложения чата" }, 500);
        files = await filesResponse.json();
      }
      // RPC verifies administrator role before any database deletion.
      const deleted = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/msb_admin_delete_order`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: request.headers.get("Authorization") || "", "Content-Type": "application/json" }, body: JSON.stringify({ p_order: orderId }) });
      if (!deleted.ok) return json(request, { error: "Не удалось удалить заказ", detail: await deleted.text() }, 403);
      for (const file of files || []) if (safeKey(file.object_key)) await env.MSB_FILES.delete(file.object_key);
      return json(request, { deleted: true, filesDeleted: (files || []).length });
    }

    // Модерация: стереть файл, который этот же сотрудник только что убрал из профиля игрока
    // (msb_moderate_profile проверяет права и пишет журнал). Другие файлы так удалить нельзя.
    if (request.method === "DELETE" && parts[0] === "staff" && parts[1] === "photo" && parts.length >= 3) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const key = decodeKey(parts.slice(2));
      if (!safeKey(key) || !(key.startsWith("avatars/") || key.startsWith("portfolio/")))
        return json(request, { error: "Invalid key" }, 400);
      const logged = await serviceRequest(env,
        `msb_staff_log?actor_id=eq.${user.id}&action=eq.photo_removed&details->>key=eq.${encodeURIComponent(key)}&select=target_id&limit=1`, { method: "GET" });
      if (!logged.ok) return json(request, { error: "Не удалось проверить журнал модерации" }, 500);
      const rows = await logged.json();
      // Файл должен лежать в папке того игрока, чей профиль модерировали.
      if (!rows?.length || key.split("/")[1] !== rows[0].target_id) return json(request, { error: "Forbidden" }, 403);
      await env.MSB_FILES.delete(key);
      return json(request, { deleted: true });
    }

    if (request.method === "DELETE" && parts[0] === "object" && parts.length >= 2) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const key = decodeKey(parts.slice(1));
      if (!safeKey(key)) return json(request, { error: "Invalid key" }, 400);
      const object = await env.MSB_FILES.head(key);
      if (!object) return json(request, { error: "Not found" }, 404);
      if (object.customMetadata?.ownerId !== user.id) return json(request, { error: "Forbidden" }, 403);
      await env.MSB_FILES.delete(key);
      return json(request, { deleted: true });
    }
    return json(request, { error: "Not found" }, 404);
  }
};
