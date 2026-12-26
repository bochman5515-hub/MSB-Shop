/* MSB-Shop: мобильное меню в шапке, год в футере и кнопка «Скопировать IP» (как в демо) */
(function () {
  var btn = document.getElementById("menuButton");
  var nav = document.getElementById("navigation");
  var header = document.querySelector(".site-header");

  // Высота фиксированной шапки -> CSS-переменная --cx-top (отступы контента)
  function fitHeader() {
    if (header) {
      document.documentElement.style.setProperty("--cx-top", header.offsetHeight + "px");
    }
  }
  fitHeader();
  window.addEventListener("resize", fitHeader);
  window.addEventListener("load", fitHeader);

  if (btn && nav) {
    var set = function (open) {
      nav.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", String(open));
      btn.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
    };

    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      set(!nav.classList.contains("open"));
    });

    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) set(false);
    });

    document.addEventListener("click", function (e) {
      if (!e.target.closest(".site-header")) set(false);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") set(false);
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth > 1050) set(false);
    });
  }

  // Год в футере.
  function setYear() {
    document.querySelectorAll("#year, #profileYear, .footer-year").forEach(function (el) {
      el.textContent = String(new Date().getFullYear());
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setYear);
  else setYear();

  // Кнопка «Скопировать IP» в футере (как в демо).
  function toast(message, isError) {
    var host = document.getElementById("toasts");
    if (!host) {
      host = document.createElement("div");
      host.className = "toasts";
      host.id = "toasts";
      host.setAttribute("aria-live", "polite");
      document.body.appendChild(host);
    }
    var item = document.createElement("div");
    item.className = "toast" + (isError ? " error" : "");
    item.textContent = message;
    host.appendChild(item);
    setTimeout(function () { item.remove(); }, 3000);
  }

  function copyText(text) {
    function done(ok) {
      toast(ok ? "Скопировано: " + text : "Скопируйте вручную: " + text, !ok);
    }
    function fallback() {
      var area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      var ok = false;
      try { area.select(); ok = document.execCommand("copy"); } catch (e) { ok = false; }
      area.remove();
      done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
    } else {
      fallback();
    }
  }

  window.msbToast = toast;
  window.msbCopyText = copyText;

  document.addEventListener("click", function (e) {
    var copyBtn = e.target.closest ? e.target.closest("[data-copy-ip]") : null;
    if (!copyBtn) return;
    copyText(copyBtn.getAttribute("data-copy-ip") || "play.msbuilders.name");
  });
})();
