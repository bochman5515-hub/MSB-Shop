const ALLOWED_ORIGINS = new Set(["https://ms-builders.site", "https://www.ms-builders.site"]);
function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://ms-builders.site";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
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
  if (kind === "portfolio" || kind === "attachment") return 5 * 1024 * 1024;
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
export default {
  async fetch(request, env) {
    if (!corsAllowed(request)) return json(request, { error: "Origin not allowed" }, 403);
    const headers = corsHeaders(request);
    if (request.method === "OPTIONS") return new Response(null, { headers });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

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

    if (request.method === "DELETE" && parts[0] === "admin" && parts[1] === "conversation" && parts[2]) {
      const user = await getUser(request, env);
      if (!user?.id) return json(request, { error: "Unauthorized" }, 401);
      const auth = request.headers.get("Authorization") || "";
      const roleUrl = `${env.SUPABASE_URL}/rest/v1/msb_staff_roles?user_id=eq.${encodeURIComponent(user.id)}&role=eq.admin&select=role`;
      const roleResponse = await fetch(roleUrl, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth } });
      if (!roleResponse.ok) return json(request, { error: "Не удалось проверить права администратора." }, 403);
      const roles = await roleResponse.json();
      if (!Array.isArray(roles) || !roles.some(r => r.role === "admin")) return json(request, { error: "Только администратор может удалять обращения." }, 403);
      const conversationId = parts[2];
      const attachmentUrl = `${env.SUPABASE_URL}/rest/v1/chat_attachments?conversation_id=eq.${encodeURIComponent(conversationId)}&select=object_key`;
      const attachmentResponse = await fetch(attachmentUrl, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth } });
      if (!attachmentResponse.ok) return json(request, { error: "Не удалось получить список файлов обращения." }, 502);
      const attachments = await attachmentResponse.json();
      for (const item of (Array.isArray(attachments) ? attachments : [])) {
        if (safeKey(item.object_key) && (item.object_key.startsWith("attachments/") || item.object_key.startsWith("archives/"))) {
          await env.MSB_FILES.delete(item.object_key);
        }
      }
      const deleteUrl = `${env.SUPABASE_URL}/rest/v1/chat_conversations?id=eq.${encodeURIComponent(conversationId)}`;
      const deleteResponse = await fetch(deleteUrl, { method: "DELETE", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth, Prefer: "return=minimal" } });
      if (!deleteResponse.ok) return json(request, { error: "Файлы удалены, но обращение не удалось удалить из базы. Проверьте SQL-политику администратора." }, 502);
      return json(request, { deleted: true, filesDeleted: Array.isArray(attachments) ? attachments.length : 0 });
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
