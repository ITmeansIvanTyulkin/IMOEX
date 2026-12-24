/**
 * Update offer for the installed desktop application (macOS and Windows).
 * The server checks for updates once at launch. This script only reads that result
 * and shows the window after the welcome screen. Installation starts only from
 * the «Обновить приложение» button.
 */
(function () {
  "use strict";

  var SHOWN_KEY = "trinity.desktop.update.shown";
  var pollTimer = 0;
  var launchId = "";

  // The mark belongs to one application launch. A later launch offers a skipped update again.
  function shownThisLaunch() {
    try { return launchId !== "" && sessionStorage.getItem(SHOWN_KEY) === launchId; } catch (_) { return false; }
  }

  function markShown() {
    try { sessionStorage.setItem(SHOWN_KEY, launchId || "1"); } catch (_) { /* ignore */ }
  }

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

  function getJson(url, options) {
    return fetch(url, Object.assign({ credentials: "same-origin", headers: { Accept: "application/json" } }, options || {}))
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
  }

  function buildModal(info) {
    var old = document.getElementById("trinity-update-modal");
    if (old) old.remove();
    var wrap = document.createElement("div");
    wrap.id = "trinity-update-modal";
    wrap.className = "trinity-update-modal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "trinity-update-title");
    var notes = Array.isArray(info.notes) ? info.notes.filter(Boolean) : [];
    var list = notes.length
      ? "<ul class=\"trinity-update-notes\">" + notes.map(function (n) { return "<li>" + esc(n) + "</li>"; }).join("") + "</ul>"
      : "";
    var installNote = info.canInstall === false
      ? "<p class=\"trinity-update-status\">Автоматическая установка доступна в установленном приложении.</p>"
      : "";
    wrap.innerHTML =
      "<div class=\"trinity-update-card\">" +
        "<p class=\"trinity-update-kicker\">Обновление</p>" +
        "<h2 class=\"trinity-update-title\" id=\"trinity-update-title\">Доступна новая версия " + esc(info.latestVersion || "") + "</h2>" +
        "<p class=\"trinity-update-copy\">Установлена версия " + esc(info.currentVersion || "") + ". Что изменилось:</p>" +
        (list || "<p class=\"trinity-update-copy\">Улучшения и исправления приложения.</p>") +
        "<p class=\"trinity-update-copy trinity-update-safe\">Перед установкой приложение сохранит копию журналов и состояния бумажных позиций.</p>" +
        installNote +
        "<p class=\"trinity-update-status\" id=\"trinity-update-status\" hidden></p>" +
        "<div class=\"trinity-update-actions\">" +
          "<button type=\"button\" class=\"btn btn-primary\" id=\"trinity-update-apply\"" + (info.canInstall === false ? " disabled" : "") + ">Обновить приложение</button>" +
          "<button type=\"button\" class=\"btn btn-ghost\" id=\"trinity-update-later\">Позже</button>" +
        "</div>" +
      "</div>";
    document.body.appendChild(wrap);
    return wrap;
  }

  function close(wrap) {
    if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
  }

  function setStatus(text) {
    var el = document.getElementById("trinity-update-status");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function watchInstall(wrap) {
    clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      getJson("/api/desktop/update").then(function (s) {
        if (s.message) setStatus(s.message);
        if (s.phase === "failed") {
          clearInterval(pollTimer);
          var apply = document.getElementById("trinity-update-apply");
          var later = document.getElementById("trinity-update-later");
          if (apply) apply.disabled = false;
          if (later) later.disabled = false;
        }
        if (s.phase === "restarting") {
          clearInterval(pollTimer);
          setStatus("Обновление проверено. Приложение перезапустится в новой версии.");
          setTimeout(function () { waitForRestart(); }, 2500);
        }
      }).catch(function () {
        // The application is restarting into the new version.
        clearInterval(pollTimer);
        waitForRestart();
      });
    }, 1000);
  }

  function waitForRestart() {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      fetch("/actuator/health", { cache: "no-store" }).then(function (r) {
        if (r.ok && tries > 2) {
          clearInterval(timer);
          location.reload();
        }
      }).catch(function () { /* restarting */ });
      if (tries > 180) clearInterval(timer);
    }, 1000);
  }

  function show(info) {
    if (shownThisLaunch()) return;
    markShown();
    var wrap = buildModal(info);
    var apply = document.getElementById("trinity-update-apply");
    var later = document.getElementById("trinity-update-later");
    if (later) {
      later.addEventListener("click", function () { close(wrap); });
      setTimeout(function () { later.focus(); }, 50);
    }
    if (apply) {
      apply.addEventListener("click", function () {
        apply.disabled = true;
        if (later) later.disabled = true;
        setStatus("Загружаем обновление…");
        getJson("/api/desktop/update/install", { method: "POST" }).then(function (res) {
          if (!res.started) {
            setStatus(res.message || "Обновление не запущено.");
            apply.disabled = false;
            if (later) later.disabled = false;
            return;
          }
          watchInstall(wrap);
        }).catch(function () {
          setStatus("Не удалось начать обновление. Текущая версия продолжает работать.");
          apply.disabled = false;
          if (later) later.disabled = false;
        });
      });
    }
    document.addEventListener("keydown", function onKey(ev) {
      if (ev.key === "Escape" && document.getElementById("trinity-update-modal")) {
        var laterBtn = document.getElementById("trinity-update-later");
        if (laterBtn && !laterBtn.disabled) close(wrap);
        document.removeEventListener("keydown", onKey);
      }
    });
  }

  function showAfterLessons(info) {
    if (typeof window.trinityLessonsPending === "function" && window.trinityLessonsPending()) {
      window.addEventListener("trinity-lessons-decided", function () { show(info); }, { once: true });
      return;
    }
    show(info);
  }

  function check() {
    var attempts = 0;
    var denied = 0;
    function ask() {
      attempts += 1;
      fetch("/api/desktop/update", { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) {
          if (r.status === 401 || r.status === 403) {
            // The welcome and login screen is still open. Ask again after the user enters the desk.
            denied += 1;
            if (denied < 900) setTimeout(ask, 1000);
            return null;
          }
          if (!r.ok) return null;
          return r.json();
        })
        .then(function (s) {
          if (!s || !s.desktop) return;
          launchId = String(s.launchId || "");
          if (shownThisLaunch()) return;
          if ((s.phase === "checking" || s.phase === "idle") && attempts < 30) {
            setTimeout(ask, 1000);
            return;
          }
          if (s.available && s.latestVersion) {
            afterWelcome(function () { showAfterLessons(s); });
          }
        })
        .catch(function () {
          // No update information: open the current version without a message.
        });
    }
    ask();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", check);
  } else {
    check();
  }
})();
