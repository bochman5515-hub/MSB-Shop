/* MS Builders file service. Set workerBase after deploying the Worker. */
(() => {
  const workerBase = "https://REPLACE-WITH-WORKER-SUBDOMAIN.workers.dev";
  const base = workerBase.replace(/\/+$/, "");
  async function token() {
    const { data, error } = await window.msbSupabase.auth.getSession();
    if (error) throw error;
    const value = data?.session?.access_token;
    if (!value) throw new Error("Требуется авторизация.");
    return value;
  }
  function url(key) {
    if (!key) return "";
    return `${base}/public/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
  async function upload(file, kind = "avatar") {
    const accessToken = await token();
    const form = new FormData();
    form.append("file", file, file.name || "upload");
    form.append("kind", kind);
    const response = await fetch(`${base}/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Ошибка загрузки (${response.status})`);
    return result;
  }
  async function remove(key) {
    const accessToken = await token();
    const response = await fetch(`${base}/object/${key.split("/").map(encodeURIComponent).join("/")}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Ошибка удаления (${response.status})`);
    return result;
  }
  window.MSBFiles = { url, upload, remove };
})();