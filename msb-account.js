/* MSB-Shop: единая кнопка аккаунта в шапке.
   Гость видит «Войти», после входа — ник профиля (не email) и аватар. */
(function () {
  var btn = document.querySelector(".site-header .account-button");
  if (!btn) return;

  var nameEl = btn.querySelector("#headerAccountName") || btn.querySelector("span:not(.header-avatar)") || btn;
  var avatarEl = btn.querySelector("#headerAvatar");

  function redirectTarget() {
    var file = location.pathname.split("/").pop() || "account.html";
    if (!/\.html$/i.test(file) || /^auth\.html$/i.test(file)) return "account.html";
    return file + location.search;
  }

  function showGuest() {
    btn.classList.add("button", "yellow");
    btn.setAttribute("href", "auth.html?redirect=" + encodeURIComponent(redirectTarget()));
    btn.removeAttribute("data-action");
    if (avatarEl) avatarEl.hidden = true;
    nameEl.textContent = "Войти";
    btn.setAttribute("aria-label", "Войти в аккаунт");
  }

  function initials(name) {
    var text = String(name || "").trim();
    if (!text) return "MS";
    var parts = text.split(/\s+/);
    return (parts.length > 1 ? parts[0].charAt(0) + parts[1].charAt(0) : text.slice(0, 2)).toUpperCase();
  }

  function showUser(nick, avatarUrl) {
    btn.classList.add("button", "yellow");
    btn.setAttribute("href", "account.html");
    btn.removeAttribute("data-action");
    nameEl.textContent = nick;
    btn.setAttribute("aria-label", "Личный кабинет: " + nick);
    if (!avatarEl) return;
    avatarEl.hidden = false;
    avatarEl.textContent = "";
    if (avatarUrl) {
      var img = document.createElement("img");
      img.alt = "";
      img.addEventListener("error", function () {
        img.remove();
        avatarEl.textContent = initials(nick);
      }, { once: true });
      img.src = avatarUrl;
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = initials(nick);
    }
  }

  function boot() {
    var client = window.msbSupabase;
    if (!client && window.supabase && window.supabase.createClient &&
        window.MSB_SUPABASE && window.MSB_SUPABASE.url && window.MSB_SUPABASE.anonKey) {
      client = window.msbSupabase = window.supabase.createClient(window.MSB_SUPABASE.url, window.MSB_SUPABASE.anonKey);
    }
    if (!client || !client.auth) { showGuest(); return; }
    client.auth.getSession().then(function (result) {
      var session = result && result.data && result.data.session;
      if (!session || !session.user) { showGuest(); return; }
      var user = session.user;
      var meta = user.user_metadata || {};
      var fallbackNick = meta.username || meta.display_name || meta.name || "Профиль";
      return client.from("profiles").select("username,display_name,avatar_path").eq("id", user.id).maybeSingle()
        .then(function (r) {
          if (r && r.error) throw r.error;
          var p = (r && r.data) || {};
          var nick = p.username || p.display_name || fallbackNick;
          var url = "";
          if (p.avatar_path) url = window.MSBFiles && window.MSBFiles.url ? window.MSBFiles.url(p.avatar_path) : "";
          showUser(nick, url);
        })
        .catch(function () {
          showUser(fallbackNick, "");
        });
    }).catch(function () {
      showGuest();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
