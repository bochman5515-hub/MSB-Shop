
const ALLOWED_ORIGINS = [
  "https://ms-builders.site",
  "https://www.ms-builders.site"
];

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin");

  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };

  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return headers;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

async function getUser(request, env) {
  const auth = request.headers.get("Authorization") || "";

  if (!auth.startsWith("Bearer ")) {
    return null;
  }

  try {
    const response = await fetch(
      `${env.SUPABASE_URL}/auth/v1/user`,
      {
        headers: {
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: auth
        }
      }
    );

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch {
    return null;
  }
}

function safeKey(key) {
  return Boolean(
    key &&
    !key.includes("..") &&
    !key.startsWith("/") &&
    !key.includes("\\") &&
    /^[a-zA-Z0-9/_\-.]+$/.test(key)
  );
}

function decodeKey(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function maxFor(kind) {
  if (kind === "avatar") return 512 * 1024;
  if (kind === "portfolio") return 5 * 1024 * 1024;
  if (kind === "attachment") return 5 * 1024 * 1024;
  if (kind === "archive") return 30 * 1024 * 1024;

  return 0;
}

function allowed(kind, type, name) {
  if (kind === "avatar" || kind === "portfolio") {
    return [
      "image/jpeg",
      "image/png",
      "image/webp"
    ].includes(type);
  }

  if (kind === "attachment") {
    return [
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/pdf",
      "text/plain"
    ].includes(type);
  }

  if (kind === "archive") {
    return /\.(zip|7z|rar|schem|schematic|litematic)$/i.test(name);
  }

  return false;
}


async function canAccessConversation(env, auth, conversationId) {
  if (!conversationId || !/^[0-9a-f-]{36}$/i.test(conversationId)) return false;
  const endpoint = `${env.SUPABASE_URL}/rest/v1/chat_conversations?id=eq.${encodeURIComponent(conversationId)}&select=id&limit=1`;
  const response = await fetch(endpoint, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: auth,
      Accept: "application/json"
    }
  });
  if (!response.ok) return false;
  const rows = await response.json();
  return Array.isArray(rows) && rows.length === 1;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const CORS_HEADERS = getCorsHeaders(request);

    // Проверка разрешённых доменов
    if (origin && !ALLOWED_ORIGINS.includes(origin)) {
      return json(
        { error: "Origin not allowed" },
        403,
        CORS_HEADERS
      );
    }

    // Предварительный CORS-запрос
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS
      });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    try {
      // ==========================================
      // ПОЛУЧЕНИЕ ПУБЛИЧНЫХ ФАЙЛОВ
      // GET /public/avatars/...
      // GET /public/portfolio/...
      // ==========================================

      if (
        request.method === "GET" &&
        parts[0] === "public" &&
        parts.length >= 2
      ) {
        const key = decodeKey(parts.slice(1).join("/"));

        if (
          !key ||
          !safeKey(key) ||
          !(
            key.startsWith("avatars/") ||
            key.startsWith("portfolio/")
          )
        ) {
          return json(
            { error: "Not found" },
            404,
            CORS_HEADERS
          );
        }

        const object = await env.MSB_FILES.get(key);

        if (!object) {
          return json(
            { error: "Not found" },
            404,
            CORS_HEADERS
          );
        }

        const headers = new Headers(CORS_HEADERS);

        object.writeHttpMetadata(headers);

        headers.set("ETag", object.httpEtag);
        headers.set("Cache-Control", "public, max-age=3600");
        headers.set("X-Content-Type-Options", "nosniff");

        return new Response(object.body, {
          status: 200,
          headers
        });
      }

      // ==========================================
      // ЗАЩИЩЁННОЕ ПОЛУЧЕНИЕ ВЛОЖЕНИЙ ЧАТА
      // GET /file/attachments/... или /file/archives/...
      // ==========================================
      if (request.method === "GET" && parts[0] === "file" && parts.length >= 2) {
        const auth = request.headers.get("Authorization") || "";
        const user = await getUser(request, env);
        if (!user?.id) return json({ error: "Unauthorized" }, 401, CORS_HEADERS);

        const key = decodeKey(parts.slice(1).join("/"));
        if (!key || !safeKey(key) || !(key.startsWith("attachments/") || key.startsWith("archives/"))) {
          return json({ error: "Not found" }, 404, CORS_HEADERS);
        }

        const object = await env.MSB_FILES.get(key);
        if (!object) return json({ error: "Not found" }, 404, CORS_HEADERS);

        const meta = object.customMetadata || {};
        if (meta.ownerId !== user.id) {
          const allowed = await canAccessConversation(env, auth, meta.conversationId);
          if (!allowed) return json({ error: "Forbidden" }, 403, CORS_HEADERS);
        }

        const headers = new Headers(CORS_HEADERS);
        object.writeHttpMetadata(headers);
        headers.set("Cache-Control", "private, max-age=2592000, immutable");
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(meta.originalName || "attachment")}`);
        headers.set("ETag", object.httpEtag);
        return new Response(object.body, { status: 200, headers });
      }

      // ==========================================
      // ЗАГРУЗКА ФАЙЛОВ
      // POST /upload
      // ==========================================

      if (
        request.method === "POST" &&
        url.pathname === "/upload"
      ) {
        const user = await getUser(request, env);

        if (!user?.id) {
          return json(
            { error: "Unauthorized" },
            401,
            CORS_HEADERS
          );
        }

        let form;

        try {
          form = await request.formData();
        } catch {
          return json(
            { error: "Invalid form data" },
            400,
            CORS_HEADERS
          );
        }

        const file = form.get("file");
        const kind = String(form.get("kind") || "");
        const conversationId = String(form.get("conversation_id") || "");

        if (!(file instanceof File)) {
          return json(
            { error: "File is required" },
            400,
            CORS_HEADERS
          );
        }

        if (kind === "attachment" || kind === "archive") {
          const auth = request.headers.get("Authorization") || "";
          if (!await canAccessConversation(env, auth, conversationId)) {
            return json({ error: "Conversation not found or access denied" }, 403, CORS_HEADERS);
          }
        }

        const limit = maxFor(kind);

        if (!limit) {
          return json(
            { error: "Unsupported file category" },
            400,
            CORS_HEADERS
          );
        }

        if (file.size < 1 || file.size > limit) {
          return json(
            {
              error: `File exceeds limit (${limit} bytes)`,
              maxSize: limit
            },
            413,
            CORS_HEADERS
          );
        }

        if (!allowed(kind, file.type, file.name)) {
          return json(
            { error: "File type is not allowed" },
            415,
            CORS_HEADERS
          );
        }

        const ext =
          kind === "avatar" || kind === "portfolio"
            ? (
                file.type === "image/png"
                  ? "png"
                  : file.type === "image/jpeg"
                    ? "jpg"
                    : "webp"
              )
            : (
                file.name.split(".").pop() || "bin"
              )
                .toLowerCase()
                .replace(/[^a-z0-9]/g, "");

        const folder =
          kind === "avatar"
            ? "avatars"
            : kind === "portfolio"
              ? "portfolio"
              : kind === "archive"
                ? "archives"
                : "attachments";

        const key = `${folder}/${user.id}/${crypto.randomUUID()}.${ext}`;

        await env.MSB_FILES.put(key, file.stream(), {
          httpMetadata: {
            contentType: file.type || "application/octet-stream"
          },
          customMetadata: {
            ownerId: user.id,
            kind,
            originalName: file.name.slice(0, 180),
            conversationId: (kind === "attachment" || kind === "archive") ? conversationId : ""
          }
        });

        return json(
          {
            success: true,
            key,
            size: file.size,
            contentType: file.type,
            kind,
            name: file.name.slice(0, 180)
          },
          201,
          CORS_HEADERS
        );
      }

      // ==========================================
      // УДАЛЕНИЕ ФАЙЛОВ
      // DELETE /object/...
      // ==========================================

      if (
        request.method === "DELETE" &&
        parts[0] === "object" &&
        parts.length >= 2
      ) {
        const user = await getUser(request, env);

        if (!user?.id) {
          return json(
            { error: "Unauthorized" },
            401,
            CORS_HEADERS
          );
        }

        const key = decodeKey(parts.slice(1).join("/"));

        if (!key || !safeKey(key)) {
          return json(
            { error: "Invalid key" },
            400,
            CORS_HEADERS
          );
        }

        const object = await env.MSB_FILES.head(key);

        if (!object) {
          return json(
            { error: "Not found" },
            404,
            CORS_HEADERS
          );
        }

        // Пользователь может удалять только собственные файлы
        if (object.customMetadata?.ownerId !== user.id) {
          return json(
            { error: "Forbidden" },
            403,
            CORS_HEADERS
          );
        }

        await env.MSB_FILES.delete(key);

        return json(
          {
            success: true,
            deleted: true
          },
          200,
          CORS_HEADERS
        );
      }

      // ==========================================
      // НЕИЗВЕСТНЫЙ МАРШРУТ
      // ==========================================

      return json(
        { error: "Not found" },
        404,
        CORS_HEADERS
      );

    } catch (error) {
      // Ошибки Worker не должны раскрывать внутренние данные
      console.error("MSB Files Worker error:", error);

      return json(
        { error: "Internal server error" },
        500,
        CORS_HEADERS
      );
    }
  }
};
