/**
 * Launch window for material MOEX notices.
 * The window stays until the user presses «Ознакомлен».
 */
(function () {
  "use strict";

  var shown = false;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function gateVisible() {
    var gate = document.getElementById("trinity-auth-gate");
    if (document.documentElement.classList.contains("trinity-need-gate")) return true;
    if (!gate || gate.hidden) return false;
    return gate.classList.contains("is-open") || gate.classList.contains("is-welcome")
      || gate.classList.contains("is-leaving") || gate.classList.contains("is-done");
  }

  function afterWelcome(fn) {
    function tick() {
      if (!gateVisible()) {
        setTimeout(fn, 350);
        return;
      }
      setTimeout(tick, 250);
    }
    tick();
  }

  function itemHtml(item) {
    var summary = item.summary
      ? "<p class=\"trinity-notice-summary\">" + esc(item.summary) + "</p>"
      : "";
    var link = item.url
      ? "<a class=\"trinity-notice-link\" href=\"" + esc(item.url) + "\" target=\"_blank\" rel=\"noopener\">Открыть на сайте биржи</a>"
      : "";
    return "<article class=\"trinity-notice-item\">" +
      "<p class=\"trinity-notice-meta\">" + esc(item.kind || "Новость") +
        (item.publishedAt ? " · " + esc(item.publishedAt) : "") + "</p>" +
      "<h3 class=\"trinity-notice-title\">" + esc(item.title || "") + "</h3>" +
      summary + link +
      "</article>";
  }

  function show(info) {
    if (shown || document.getElementById("trinity-notice-modal")) return;
    var items = Array.isArray(info.items) ? info.items : [];
    if (!items.length) return;
    shown = true;
    var wrap = document.createElement("div");
    wrap.id = "trinity-notice-modal";
    wrap.className = "trinity-update-modal trinity-notice-modal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "trinity-notice-title");
    wrap.innerHTML =
      "<div class=\"trinity-update-card trinity-notice-card\">" +
        "<p class=\"trinity-update-kicker\">Московская биржа</p>" +
        "<h2 class=\"trinity-update-title\" id=\"trinity-notice-title\">Существенные сообщения</h2>" +
        "<p class=\"trinity-update-copy\">Расписание, остановка торгов, клиринг и другие важные изменения. Окно закрывается кнопкой «Ознакомлен».</p>" +
        "<div class=\"trinity-notice-list\">" + items.map(itemHtml).join("") + "</div>" +
        "<p class=\"trinity-update-status\" id=\"trinity-notice-status\" hidden></p>" +
        "<div class=\"trinity-update-actions\">" +
          "<button type=\"button\" class=\"btn btn-primary\" id=\"trinity-notice-ack\">Ознакомлен</button>" +
        "</div>" +
      "</div>";
    document.body.appendChild(wrap);
    var list = wrap.querySelector(".trinity-notice-list");
    if (list) list.scrollTop = 0;
    var card = wrap.querySelector(".trinity-notice-card");
    if (card) card.scrollTop = 0;
    var btn = document.getElementById("trinity-notice-ack");
    if (btn) {
      btn.addEventListener("click", function () {
        btn.disabled = true;
        var status = document.getElementById("trinity-notice-status");
        fetch("/api/market/notices/ack", {
          method: "POST",
          credentials: "same-origin",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ ids: items.map(function (item) { return item.id; }) })
        }).then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        }).then(function (res) {
          if (!res || res.ok === false) {
            throw new Error((res && res.message) || "ack failed");
          }
          if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        }).catch(function () {
          btn.disabled = false;
          if (status) {
            status.hidden = false;
            status.textContent = "Не удалось сохранить отметку. Нажмите «Ознакомлен» ещё раз.";
          }
        });
      });
      setTimeout(function () { btn.focus({ preventScroll: true }); }, 50);
    }
    document.addEventListener("keydown", function onKey(ev) {
      if (!document.getElementById("trinity-notice-modal")) {
        document.removeEventListener("keydown", onKey);
        return;
      }
      if (ev.key === "Escape" || ev.key === "Esc") {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);
  }

  function check() {
    var denied = 0;
    function ask() {
      fetch("/api/market/notices", { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) {
          if (r.status === 401 || r.status === 403) {
            denied += 1;
            if (denied < 900) setTimeout(ask, 1000);
            return null;
          }
          if (!r.ok) return null;
          return r.json();
        })
        .then(function (s) {
          if (!s || !s.offer) return;
          afterWelcome(function () { show(s); });
        })
        .catch(function () { /* Desk opens without the notice window when the exchange feed is silent. */ });
    }
    ask();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", check);
  } else {
    check();
  }
})();
