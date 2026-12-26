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
export default {
  async fetch(request, env) {
    if (!corsAllowed(request)) return json(request, { error: "Origin not allowed" }, 403);
    const headers = corsHeaders(request);
    if (request.method === "OPTIONS") return new Response(null, { headers });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);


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
