/**
 * First launch of the installed desktop application.
 * After the welcome screen the user downloads past robot lessons
 * or starts a blank history on this computer.
 */
(function () {
  "use strict";

  var decided = false;

  function markDecided() {
    decided = true;
    announceIfReady();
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
    var old = document.getElementById("trinity-lessons-modal");
    if (old) old.remove();
    var wrap = document.createElement("div");
    wrap.id = "trinity-lessons-modal";
    wrap.className = "trinity-update-modal trinity-lessons-modal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "trinity-lessons-title");
    var downloadDisabled = info.canDownload === false ? " disabled" : "";
    var unavailable = info.canDownload === false
      ? "<p class=\"trinity-update-status\">Пакет прошлых уроков сейчас недоступен. Можно начать историю с нуля.</p>"
      : "";
    wrap.innerHTML =
      "<div class=\"trinity-update-card\">" +
        "<p class=\"trinity-update-kicker\">Первый запуск</p>" +
        "<h2 class=\"trinity-update-title\" id=\"trinity-lessons-title\">История для роботов</h2>" +
        "<p class=\"trinity-update-copy\">Роботы могут опереться на прошлые уроки или начать копить историю на этом компьютере с нуля.</p>" +
        unavailable +
        "<p class=\"trinity-update-status\" id=\"trinity-lessons-status\" hidden></p>" +
        "<div class=\"trinity-update-actions trinity-lessons-actions\">" +
          "<button type=\"button\" class=\"btn btn-primary\" id=\"trinity-lessons-download\"" + downloadDisabled + ">Скачать прошлые уроки для роботов</button>" +
          "<button type=\"button\" class=\"btn btn-ghost\" id=\"trinity-lessons-fresh\">Начать историю с нуля</button>" +
        "</div>" +
      "</div>";
    document.body.appendChild(wrap);
    return wrap;
  }

  function close(wrap) {
    if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
  }

  function setStatus(text) {
    var el = document.getElementById("trinity-lessons-status");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function show(info) {
    if (decided || document.getElementById("trinity-lessons-modal")) return;
    var wrap = buildModal(info);
    var download = document.getElementById("trinity-lessons-download");
    var fresh = document.getElementById("trinity-lessons-fresh");
    if (fresh) {
      fresh.addEventListener("click", function () {
        fresh.disabled = true;
        if (download) download.disabled = true;
        setStatus("История начнётся с нуля.");
        getJson("/api/desktop/lessons/fresh", { method: "POST" }).then(function (res) {
          if (!res.ok) {
            setStatus(res.message || "Не удалось сохранить выбор.");
            fresh.disabled = false;
            if (download && info.canDownload !== false) download.disabled = false;
            return;
          }
          markDecided();
          close(wrap);
          askShare();
        }).catch(function () {
          setStatus("Не удалось сохранить выбор. Повторите.");
          fresh.disabled = false;
          if (download && info.canDownload !== false) download.disabled = false;
        });
      });
    }
    if (download) {
      download.addEventListener("click", function () {
        download.disabled = true;
        if (fresh) fresh.disabled = true;
        setStatus("Скачиваем прошлые уроки…");
        getJson("/api/desktop/lessons/download", { method: "POST" }).then(function (res) {
          if (!res.ok) {
            setStatus(res.message || "Не удалось скачать прошлые уроки.");
            download.disabled = info.canDownload === false;
            if (fresh) fresh.disabled = false;
            return;
          }
          markDecided();
          close(wrap);
          askShare();
        }).catch(function () {
          setStatus("Не удалось скачать прошлые уроки. Можно повторить или начать историю с нуля.");
          download.disabled = false;
          if (fresh) fresh.disabled = false;
        });
      });
      setTimeout(function () { download.focus(); }, 50);
    }
  }

  function check() {
    var denied = 0;
    function ask() {
      fetch("/api/desktop/lessons", { credentials: "same-origin", headers: { Accept: "application/json" } })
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
          if (!s) {
            markDecided();
            markShareDecided();
            return;
          }
          if (!s.desktop || !s.offer) {
            markDecided();
            if (s.desktop) askShare();
            else markShareDecided();
            return;
          }
          afterWelcome(function () { show(s); });
        })
        .catch(function () {
          markDecided();
          markShareDecided();
        });
    }
    ask();
  }

  var shareDecided = false;

  function markShareDecided() {
    shareDecided = true;
    announceIfReady();
  }

  function announceIfReady() {
    if (!decided || !shareDecided) return;
    try { window.dispatchEvent(new Event("trinity-lessons-decided")); } catch (_) { /* ignore */ }
  }

  function showShare() {
    if (shareDecided || document.getElementById("trinity-share-modal")) return;
    var wrap = document.createElement("div");
    wrap.id = "trinity-share-modal";
    wrap.className = "trinity-update-modal trinity-lessons-modal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "trinity-share-title");
    wrap.innerHTML =
      "<div class=\"trinity-update-card\">" +
        "<p class=\"trinity-update-kicker\">Передача уроков</p>" +
        "<h2 class=\"trinity-update-title\" id=\"trinity-share-title\">Разрешить передачу закрытых уроков?</h2>" +
        "<p class=\"trinity-update-copy\">Если разрешить, приложение отправит только закрытые уроки роботов. Логин, токены и номер счёта не передаются. В общую историю и в пакет для скачивания урок попадёт после проверки.</p>" +
        "<p class=\"trinity-update-status\" id=\"trinity-share-status\" hidden></p>" +
        "<div class=\"trinity-update-actions trinity-lessons-actions\">" +
          "<button type=\"button\" class=\"btn btn-primary\" id=\"trinity-share-allow\">Разрешить передачу</button>" +
          "<button type=\"button\" class=\"btn btn-ghost\" id=\"trinity-share-deny\">Не передавать</button>" +
        "</div>" +
      "</div>";
    document.body.appendChild(wrap);
    function decide(allowed) {
      var allow = document.getElementById("trinity-share-allow");
      var deny = document.getElementById("trinity-share-deny");
      if (allow) allow.disabled = true;
      if (deny) deny.disabled = true;
      getJson("/api/desktop/lessons/share", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ allowed: allowed })
      }).then(function (res) {
        if (!res.ok) {
          var status = document.getElementById("trinity-share-status");
          if (status) {
            status.hidden = false;
            status.textContent = res.message || "Не удалось сохранить решение.";
          }
          if (allow) allow.disabled = false;
          if (deny) deny.disabled = false;
          return;
        }
        markShareDecided();
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }).catch(function () {
        var status = document.getElementById("trinity-share-status");
        if (status) {
          status.hidden = false;
          status.textContent = "Не удалось сохранить решение. Повторите.";
        }
        if (allow) allow.disabled = false;
        if (deny) deny.disabled = false;
      });
    }
    document.getElementById("trinity-share-allow").addEventListener("click", function () { decide(true); });
    document.getElementById("trinity-share-deny").addEventListener("click", function () { decide(false); });
  }

  function askShare() {
    fetch("/api/desktop/lessons/share", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) {
        if (!s || !s.desktop || !s.offer) {
          markShareDecided();
          return;
        }
        afterWelcome(showShare);
      })
      .catch(function () { markShareDecided(); });
  }

  window.trinityLessonsPending = function () {
    return !decided || !shareDecided;
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", check);
  } else {
    check();
  }
})();
