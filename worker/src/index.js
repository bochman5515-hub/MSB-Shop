const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://msbuilders.site",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" }
  });
}
function cors(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== "https://msbuilders.site" && origin !== "https://www.msbuilders.site") return false;
  return true;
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
  return key && !key.includes("..") && !key.startsWith("/") && !key.includes("\\") && /^[a-zA-Z0-9/_\-.]+$/.test(key);
}
function maxFor(kind) {
  if (kind === "avatar") return 512 * 1024;
  if (kind === "portfolio") return 10 * 1024 * 1024;
  if (kind === "attachment") return 25 * 1024 * 1024;
  if (kind === "archive") return 300 * 1024 * 1024;
  return 0;
}
function allowed(kind, type, name) {
  if (kind === "avatar" || kind === "portfolio") return ["image/jpeg", "image/png", "image/webp"].includes(type);
  if (kind === "attachment") return ["image/jpeg", "image/png", "image/webp", "application/pdf", "text/plain"].includes(type);
  if (kind === "archive") return /\.(zip|7z|rar|schem|schematic|litematic)$/i.test(name);
  return false;
}
export default {
  async fetch(request, env) {
    if (!cors(request)) return json({ error: "Origin not allowed" }, 403);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    if (request.method === "GET" && parts[0] === "public" && parts.length >= 2) {
      const key = decodeURIComponent(parts.slice(1).join("/"));
      if (!safeKey(key) || !(key.startsWith("avatars/") || key.startsWith("portfolio/"))) return json({ error: "Not found" }, 404);
      const object = await env.MSB_FILES.get(key);
      if (!object) return json({ error: "Not found" }, 404);
      const headers = new Headers(CORS_HEADERS);
      object.writeHttpMetadata(headers);
      headers.set("etag", object.httpEtag);
      headers.set("Cache-Control", "public, max-age=3600");
      return new Response(object.body, { headers });
    }

    if (request.method === "POST" && url.pathname === "/upload") {
      const user = await getUser(request, env);
      if (!user?.id) return json({ error: "Unauthorized" }, 401);
      let form;
      try { form = await request.formData(); } catch { return json({ error: "Invalid form data" }, 400); }
      const file = form.get("file");
      const kind = String(form.get("kind") || "");
      if (!(file instanceof File)) return json({ error: "File is required" }, 400);
      const limit = maxFor(kind);
      if (!limit) return json({ error: "Unsupported file category" }, 400);
      if (file.size < 1 || file.size > limit) return json({ error: `File exceeds limit (${limit} bytes)` }, 413);
      if (!allowed(kind, file.type, file.name)) return json({ error: "File type is not allowed" }, 415);

      const ext = kind === "avatar" || kind === "portfolio"
        ? (file.type === "image/png" ? "png" : file.type === "image/jpeg" ? "jpg" : "webp")
        : (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
      const folder = kind === "avatar" ? "avatars" : kind === "portfolio" ? "portfolio" : kind === "archive" ? "archives" : "attachments";
      const key = `${folder}/${user.id}/${crypto.randomUUID()}.${ext}`;
      await env.MSB_FILES.put(key, file.stream(), {
        httpMetadata: { contentType: file.type },
        customMetadata: { ownerId: user.id, kind, originalName: file.name.slice(0, 180) }
      });
      return json({ key, size: file.size, contentType: file.type, kind }, 201);
    }

    if (request.method === "DELETE" && parts[0] === "object" && parts.length >= 2) {
      const user = await getUser(request, env);
      if (!user?.id) return json({ error: "Unauthorized" }, 401);
      const key = decodeURIComponent(parts.slice(1).join("/"));
      if (!safeKey(key)) return json({ error: "Invalid key" }, 400);
      const object = await env.MSB_FILES.head(key);
      if (!object) return json({ error: "Not found" }, 404);
      if (object.customMetadata?.ownerId !== user.id) return json({ error: "Forbidden" }, 403);
      await env.MSB_FILES.delete(key);
      return json({ deleted: true });
    }
    return json({ error: "Not found" }, 404);
  }
};