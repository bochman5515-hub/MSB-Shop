/* MSB-Shop: мобильное меню в шапке внутренних страниц (как в демо) */
(function () {
  var btn = document.getElementById("menuButton");
  var nav = document.getElementById("navigation");
  if (!btn || !nav) return;

  function set(open) {
    nav.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
  }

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
})();
