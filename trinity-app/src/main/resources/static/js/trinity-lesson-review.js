/**
 * Operator review of closed lessons received from users.
 * A lesson enters the robot books only after approval.
 */
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function bookTitle(book) {
    if (book === "positional-h1-lessons.json") return "Позиционная";
    if (book === "investments-lessons.json") return "Инвестиции";
    return "Диапазон и BRM";
  }

  function render(data) {
    var status = document.getElementById("lesson-review-status");
    var list = document.getElementById("lesson-review-list");
    if (!status || !list) return;
    if (!data || !data.inbox) {
      status.textContent = "Приём уроков выключен, пока не задан ключ приёма.";
      list.innerHTML = "";
      return;
    }
    var rows = Array.isArray(data.pending) ? data.pending : [];
    status.textContent = rows.length
      ? "На проверке: " + rows.length
      : "Новых уроков на проверке нет.";
    list.innerHTML = rows.map(function (row) {
      return "<article class=\"callout\" data-book=\"" + esc(row.book) + "\" data-fingerprint=\"" + esc(row.fingerprint) + "\">" +
        "<p><strong>" + esc(bookTitle(row.book)) + "</strong> · " + esc(row.instrument) + " · " + esc(row.side) + "</p>" +
        "<p class=\"meta\">" + esc(row.openedAt) + " → " + esc(row.closedAt) + " · " + esc(row.exitReason) + " · " + esc(row.pnlRub) + " ₽</p>" +
        "<button type=\"button\" class=\"btn btn-primary\" data-approve=\"true\">В уроки роботов</button> " +
        "<button type=\"button\" class=\"btn btn-ghost\" data-approve=\"false\">Отклонить</button>" +
        "</article>";
    }).join("");
  }

  function load() {
    if (!document.getElementById("lesson-review-settings")) return;
    fetch("/api/lessons/review", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(render)
      .catch(function () {
        var status = document.getElementById("lesson-review-status");
        if (status) status.textContent = "Не удалось загрузить входящие уроки.";
      });
  }

  document.addEventListener("click", function (ev) {
    var button = ev.target.closest("#lesson-review-list button[data-approve]");
    if (!button) return;
    var card = button.closest("[data-fingerprint]");
    if (!card) return;
    button.disabled = true;
    fetch("/api/lessons/review", {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        book: card.getAttribute("data-book"),
        fingerprint: card.getAttribute("data-fingerprint"),
        approve: button.getAttribute("data-approve") === "true"
      })
    }).then(function () { load(); }).catch(function () { button.disabled = false; });
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", load);
  } else {
    load();
  }
})();
