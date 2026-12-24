/**
 * Global floating plaques on every strategy desk (/view/* except dashboard).
 * Wind (trend) only on Сигнал desks. Cookie session — do not send a stale Bearer.
 * Updates text in-place to avoid twitch on poll.
 */
(function () {
  "use strict";

  const POLL_MS = 20000;
  const $ = function (id) { return document.getElementById(id); };

  let lastLayoutKey = "";
  let lastPayloadKey = "";
  let layoutTimer = 0;
  let refreshInFlight = false;

  function pathIsDashboard() {
    const p = location.pathname;
    return p === "/view" || p === "/view/" || p === "/";
  }

  function pathWantsPlaques() {
    const p = location.pathname || "";
    if (pathIsDashboard()) return false;
    return p.indexOf("/view/") === 0;
  }

  function pathIsCharts() {
    return location.pathname.indexOf("/view/investments") >= 0
      || location.pathname.indexOf("/view/charts") >= 0;
  }

  function pathIsSignal() {
    return location.pathname.indexOf("/view/trend-signal") >= 0
      || location.pathname.indexOf("/view/trend-positional") >= 0
      || location.pathname.indexOf("/view/trend-brm") >= 0;
  }
  function wantsWind() {
    return pathIsSignal();
  }

  function chartInstruments() {
    const sel = $("charts-instrument");
    if (sel && sel.options && sel.options.length) {
      const out = [];
      for (let i = 0; i < sel.options.length; i++) {
        const v = sel.options[i].value;
        if (v) out.push(v);
      }
      if (out.length) return out;
    }
    const panes = document.querySelectorAll("#charts-terminal-grid [data-secid]");
    if (panes.length) {
      return Array.prototype.map.call(panes, function (el) {
        return el.getAttribute("data-secid");
      }).filter(Boolean);
    }
    return null;
  }

  function windsQuery() {
    if (!wantsWind()) return "";
    if (pathIsCharts()) {
      const list = chartInstruments();
      if (list && list.length) return list.join(",");
      // Never default to "all" — that loads every family H1 every poll and storms YGC.
      return "active";
    }
    const sel = $("sig-instrument");
    if (sel && sel.value) return sel.value;
    const q = new URLSearchParams(location.search).get("instrument");
    if (q) return q;
    return "active";
  }

  function plaqueDockSlot() {
    const slot = $("signal-plaque-slot");
    if (!slot) return null;
    try {
      if (window.getComputedStyle(slot).display === "none") return null;
    } catch (_) {
      return null;
    }
    return slot;
  }

  function ensureHost() {
    let host = $("trinity-plaque-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "trinity-plaque-host";
      host.className = "trinity-plaque-host";
      host.addEventListener("scroll", function () {
        host.dataset.userScrolled = host.scrollTop > 4 ? "1" : "0";
      }, { passive: true });
      host.setAttribute("aria-live", "off");
      host.innerHTML =
        '<div class="trinity-plaque-rail" id="trinity-wind-rail" hidden></div>'
        + '<div class="trinity-plaque-stack" id="trinity-robot-stack"></div>';
    }
    const slot = plaqueDockSlot();
    const parent = slot || document.body;
    if (host.parentNode !== parent) {
      parent.appendChild(host);
    }
    host.classList.toggle("is-docked", !!slot);
    return host;
  }

  function toneClass(tone) {
    const t = String(tone || "scan");
    if (t === "trade") return "is-trade";
    if (t === "armed") return "is-armed";
    if (t === "watch") return "is-watch";
    if (t === "flat") return "is-flat";
    return "is-scan";
  }

  function setTone(el, tone) {
    el.classList.remove("is-trade", "is-armed", "is-watch", "is-flat", "is-scan", "is-bid", "is-ask");
    el.classList.add(toneClass(tone));
  }

  function plaqueTextRu(text) {
    let s = text == null ? "" : String(text);
    if (!s) return s;
    s = s.replace(/exclusive hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, "");
    s = s.replace(/positional hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, "");
    s = s.replace(/soft lesson:\s*похожий LOSS в истории\s*\([^)]*\)\s*—\s*/ig,
      "В истории есть похожий убыточный случай — ");
    s = s.replace(/soft lesson[^—]*—\s*/ig, "В истории есть похожий случай — ");
    s = s.replace(/\bLOSS\b/g, "убыток");
    s = s.replace(/Последняя:\s*PATH\b/g, "Последняя: выход по ходу бара");
    s = s.replace(/Последняя:\s*SL sweep\b/g, "Последняя: стоп после выноса");
    s = s.replace(/Последняя:\s*SL\b/g, "Последняя: стоп");
    s = s.replace(/Последняя:\s*TP\d?\b/g, "Последняя: цель");
    s = s.replace(/в зоне BOT/g, "в нижней полке");
    s = s.replace(/в зоне TOP/g, "в верхней полке");
    s = s.replace(/к BOT\b/g, "к нижней полке");
    s = s.replace(/к TOP\b/g, "к верхней полке");
    s = s.replace(/Фаза дня:\s*фаза:\s*/gi, "Фаза дня: ");
    s = s.replace(/рынок в диапазоне,\s*без ясного импульса/gi, "рынок в диапазоне");
    s = s.replace(/нужен ясный часовой тренд \(серия повышающихся или понижающихся экстремумов\)/gi,
      "лесенка экстремумов на окне позиционного входа пока не подтверждена");
    s = s.replace(/\bSL и TP\b/g, "Стоп и цель");
    s = s.replace(/· TP по касанию/g, "· цель по касанию");
    s = s.replace(/^\s*SKIP_ROLL\s*$/i, "Переход на следующий контракт пропущен — ждём условия входа");
    s = s.replace(/\bMTM\b/g, "текущий результат");
    s = s.replace(/§1:\s*playbook #1 is BR futures only \(got ([^)]+)\)/gi,
      "Диапазонная стратегия рассчитана на фьючерс BR, а здесь передан контракт $1.");
    s = s.replace(/§1:\s*playbook BRM is mini futures only \(got ([^)]+)\)/gi,
      "Стратегия BRM рассчитана на мини-контракт, а здесь передан контракт $1.");
    s = s.replace(/ракета в ленте — не шортить в импульс вверх/gi, "ракета в ленте — не продавать в импульс вверх");
    s = s.replace(/плейбук рассчитан только на фьючерс на нефть BR/gi,
      "эта запись осталась от диапазонного расчёта, который принимает только полный фьючерс BR");
    s = s.replace(/Day BOT shelf cleared\s*[—-]\s*cancel stale BUY BOUNCE\.?/gi,
      "Нижняя полка дня снята — прежняя заявка на покупку от отбоя отменена.");
    s = s.replace(/(?:§\d+\s*)?zero point\s+([\d.,]+)\s+not broken by current trend\s*[—-]\s*no trade\.?/gi,
      "нулевая точка тренда $1 ещё не пробита — нового входа нет");
    s = s.replace(/§\d+\s*TOP\+BOT monitor\s*[—-]\s*nearest\s+(TREND_HI|TREND_LO|TOP|BOT)\s+([\d.,]+)\s*[–-]\s*([\d.,]+)\s*[—-]\s*waiting:?\s*/gi,
      function (m, side, lo, hi) {
        return "Следим за " + (/HI|TOP/i.test(side) ? "верхней" : "нижней") + " полкой " + lo + "–" + hi + ": ";
      });
    s = s.replace(/TOP bounce:\s*waiting closed rejection candle in zone/gi,
      "у верхней полки ждём закрытую свечу отбоя");
    s = s.replace(/BOT bounce:\s*waiting closed rejection candle in zone/gi,
      "у нижней полки ждём закрытую свечу отбоя");
    s = s.replace(/price below TOP\s*[—-]\s*waiting return to shelf/gi,
      "цена ниже верхней полки, ждём возвращения к полке");
    s = s.replace(/price above BOT\s*[—-]\s*waiting return to shelf/gi,
      "цена выше нижней полки, ждём возвращения к полке");
    s = s.replace(/§\d+\s*RANGE:\s*BUY\s*(\d+)\s*\/\s*SELL\s*(\d+)\s*of\s*(\d+)/gi,
      function (m, b, sl, n) {
        return "диапазон: покупок " + b + ", продаж " + sl + " из " + n;
      });
    s = s.replace(/TOP shelf\s*[—-]\s*mid-zone,\s*no bounce confirm yet/gi,
      "цена в середине верхней полки, подтверждения отбоя пока нет");
    s = s.replace(/BOT shelf\s*[—-]\s*mid-zone,\s*no bounce confirm yet/gi,
      "цена в середине нижней полки, подтверждения отбоя пока нет");
    s = s.replace(/§\d+\s*TREND_(UP|DOWN):\s*BUY\s*(\d+)\s*\/\s*SELL\s*(\d+)\s*of\s*(\d+)/gi,
      function (m, dir, b, sl, n) {
        return "тренд " + (/up/i.test(dir) ? "вверх" : "вниз") + ": покупок " + b + ", продаж " + sl + " из " + n;
      });
    s = s.replace(/BE_STOP/g, "стоп в безубытке");
    s = s.replace(/cancel stale §8 (BUY|SELL) RETEST\s*[—-]\s*close back inside (TOP|BOT)(?: \([^)]*\))?\.?/gi,
      function (m, sd, sh) {
        return "Прежняя заявка на " + (/buy/i.test(sd) ? "покупку" : "продажу")
          + " от ретеста отменена: цена закрылась обратно внутри "
          + (/top/i.test(sh) ? "верхней" : "нижней") + " полки.";
      });
    s = s.replace(/day (TOP|BOT) shelf cleared(?: after break)?\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)\.?/gi,
      function (m, sh, sd, md) {
        return (/top/i.test(sh) ? "Верхняя" : "Нижняя") + " полка дня снята — прежняя заявка на "
          + (/buy/i.test(sd) ? "покупку" : "продажу") + " от "
          + (/retest/i.test(md) ? "ретеста" : "отскока") + " отменена.";
      });
    s = s.replace(/day (TOP|BOT) re-locked elsewhere\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)(?: \([^)]*\))?\.?/gi,
      function (m, sh, sd, md) {
        return (/top/i.test(sh) ? "Верхняя" : "Нижняя") + " полка дня перенесена на другой уровень — прежняя заявка на "
          + (/buy/i.test(sd) ? "покупку" : "продажу") + " от "
          + (/retest/i.test(md) ? "ретеста" : "отскока") + " отменена.";
      });
    s = s.replace(/day (HI|LO) superseded locked (TOP|BOT)\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)(?: \([^)]*\))?\.?/gi,
      function (m, ext, sh, sd, md) {
        return (ext.toUpperCase() === "HI" ? "Максимум дня" : "Минимум дня")
          + " ушёл дальше " + (/top/i.test(sh) ? "верхней" : "нижней") + " полки — прежняя заявка на "
          + (/buy/i.test(sd) ? "покупку" : "продажу") + " от "
          + (/retest/i.test(md) ? "ретеста" : "отскока") + " отменена.";
      });
    s = s.replace(/\/стакана\/футпринта/g, "/стакана/профиля ленты");
    s = s.replace(/\bPOS_SHORT\b/g, "полка для шорта");
    s = s.replace(/\bPOS_LONG\b/g, "полка для лонга");
    return s.replace(/\s+/g, " ").trim();
  }

  function setText(el, text) {
    if (!el) return false;
    const next = plaqueTextRu(text);
    if (el.textContent === next) return false;
    el.textContent = next;
    return true;
  }

  function paintWindLegs(root, wind) {
    if (!root) return false;
    const legs = [
      wind && wind.h1,
      wind && wind.h4,
      wind && wind.day
    ];
    let html = "";
    legs.forEach(function (leg) {
      leg = leg || {};
      const tone = leg.tone || "flat";
      const cls = tone === "gold" ? "is-gold" : (tone === "black" ? "is-black" : "is-flat");
      const tf = leg.tf || "—";
      const arrow = leg.arrow || "↔";
      const label = leg.label || "боковик";
      html += '<span class="signal-wind-row ' + cls + '"><span class="k">'
        + tf + "</span> " + arrow + " " + label + "</span>";
    });
    if (root.dataset.sig === html) return false;
    root.dataset.sig = html;
    root.innerHTML = html;
    return true;
  }

  function buildRobotButton(robot) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "signal-pressure-fab signal-robot-fab trinity-plaque-robot "
      + toneClass(robot.tone);
    btn.dataset.key = robot.key || "";
    btn.dataset.href = robot.href || "/view";
    btn.dataset.playbook = robot.playbookId || "";
    btn.innerHTML =
      '<span class="signal-pressure-fab-dot" aria-hidden="true"></span>'
      + '<span class="signal-robot-fab-body">'
      + '<span class="signal-robot-fab-kicker">Робот</span>'
      + '<span class="signal-robot-fab-status"></span>'
      + '<span class="signal-robot-fab-scope"></span>'
      + '<span class="signal-robot-fab-detail"></span>'
      + "</span>";
    btn.addEventListener("click", function () {
      navigateRobot({
        href: btn.dataset.href,
        playbookId: btn.dataset.playbook,
        key: btn.dataset.key
      });
    });
    updateRobotButton(btn, robot);
    return btn;
  }

  function updateRobotButton(btn, robot) {
    if (!btn || !robot) return false;
    let changed = false;
    const scope = robot.title || "";
    const status = robot.status || "—";
    const detail = robot.detail || "";
    const prevTone = btn.dataset.tone || "";
    const nextTone = String(robot.tone || "scan");
    if (prevTone !== nextTone) {
      setTone(btn, nextTone);
      btn.dataset.tone = nextTone;
      changed = true;
    }
    if (btn.dataset.href !== (robot.href || "")) {
      btn.dataset.href = robot.href || "/view";
    }
    if (btn.dataset.playbook !== (robot.playbookId || "")) {
      btn.dataset.playbook = robot.playbookId || "";
    }
    changed = setText(btn.querySelector(".signal-robot-fab-status"), status) || changed;
    const scopeEl = btn.querySelector(".signal-robot-fab-scope");
    if (scopeEl) {
      scopeEl.hidden = !scope;
      changed = setText(scopeEl, scope) || changed;
    }
    changed = setText(btn.querySelector(".signal-robot-fab-detail"), detail) || changed;
    btn.setAttribute("aria-label", "Робот · " + status + (scope ? (" · " + scope) : ""));
    btn.title = plaqueTextRu(status + (scope ? (" · " + scope) : "") + " — " + detail);
    return changed;
  }

  function buildWindButton(w) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "signal-pressure-fab signal-wind-fab trinity-plaque-wind";
    btn.dataset.instrument = w.instrument || "";
    btn.innerHTML =
      '<span class="signal-pressure-fab-dot" aria-hidden="true"></span>'
      + '<span class="signal-robot-fab-body">'
      + '<span class="signal-robot-fab-kicker">Ветер (тренд)</span>'
      + '<span class="signal-wind-ticker"></span>'
      + '<span class="signal-wind-rows signal-wind-rows-host"></span>'
      + '<span class="signal-robot-fab-detail"></span>'
      + "</span>";
    btn.addEventListener("click", function () {
      focusWindInstrument(btn.dataset.instrument);
    });
    updateWindButton(btn, w);
    return btn;
  }

  function updateWindButton(btn, w) {
    if (!btn || !w) return false;
    let changed = false;
    const wind = w.wind || {};
    const explain = wind.explain || "Ветер считается…";
    const inst = w.instrument || "";
    if (btn.dataset.instrument !== inst) {
      btn.dataset.instrument = inst;
      changed = true;
    }
    const tick = btn.querySelector(".signal-wind-ticker");
    if (tick) {
      tick.hidden = !inst;
      changed = setText(tick, inst) || changed;
    }
    changed = paintWindLegs(btn.querySelector(".signal-wind-rows-host"), wind) || changed;
    changed = setText(btn.querySelector(".signal-robot-fab-detail"), explain) || changed;
    btn.title = plaqueTextRu(explain);
    btn.setAttribute("aria-label", "Ветер (тренд) · " + inst);
    return changed;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function plaqueAuthHeaders(extra) {
    /* Do not attach a stored Bearer here: an expired JWT 401s and skips the
     * trinity.desk cookie. trinity-fast-boot injects a live token when it can. */
    return Object.assign({ Accept: "application/json" }, extra || {});
  }

  function navigateRobot(robot) {
    const pb = (robot && robot.playbookId) || "";
    if (pb.indexOf("positional") >= 0) {
      location.href = "/view/trend-positional";
      return;
    }
    if (pb.indexOf("levels-profile") >= 0) {
      location.href = "/view/trend-signal";
      return;
    }
    if (pb.indexOf("retail-brm") >= 0 || pb.indexOf("brm") >= 0) {
      location.href = "/view/trend-brm";
      return;
    }
    if ((robot && robot.key) === "investments" || pb.indexOf("invest") >= 0) {
      location.href = "/view/investments";
      return;
    }
    if ((robot && robot.key) === "calendar-arb" || pb.indexOf("calendar") >= 0) {
      location.href = "/view/calendar-arb";
      return;
    }
    if ((robot && robot.key) === "spread" || pb.indexOf("dual") >= 0) {
      location.href = "/view/spread";
      return;
    }
    location.href = (robot && robot.href) || "/view";
  }

  function focusWindInstrument(secid) {
    if (!secid) return;
    if (pathIsCharts()) {
      const sel = $("charts-instrument");
      if (sel) {
        sel.value = secid;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const pane = document.querySelector('#charts-terminal-grid [data-secid="' + secid + '"]');
      if (pane && pane.scrollIntoView) pane.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (pathIsSignal()) {
      const sel = $("sig-instrument");
      if (sel && sel.value !== secid) {
        sel.value = secid;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    location.href = "/view/investments?instrument=" + encodeURIComponent(secid);
  }

  function chromeBottomPx() {
    let bottom = 0;
    const nodes = document.querySelectorAll(
      ".site-header, nav.topnav, nav.topnav-secondary:not([hidden]), .auth-session-bar:not([hidden])"
    );
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i].getBoundingClientRect();
      if (r.bottom > bottom) bottom = r.bottom;
    }
    return Math.max(0, Math.ceil(bottom));
  }

  function layoutPlaques(force) {
    const host = ensureHost();
    if (!host) return;
    const slot = plaqueDockSlot();
    const docked = !!(slot && host.parentNode === slot);
    host.classList.toggle("is-docked", docked);

    const clipTop = chromeBottomPx();
    const pressure = $("signal-pressure-fab");
    let padBottom = 22;
    if (pressure && !pressure.hidden) {
      const ph = Math.round(pressure.getBoundingClientRect().height || 0);
      padBottom = Math.max(padBottom, Math.max(ph, 48) + 18);
    }
    const narrow = window.matchMedia && window.matchMedia("(max-width: 900px)").matches;
    const pressureVisible = !!(pressure && !pressure.hidden && pressure.getBoundingClientRect().height > 0);
    const key = [docked ? "dock" : "float", narrow ? "narrow" : "wide", pressureVisible ? "pressure" : "nopressure",
      clipTop, padBottom, host.scrollHeight, host.clientHeight, window.innerHeight].join("|");
    if (!force && key === lastLayoutKey) return;
    lastLayoutKey = key;

    if (docked || narrow) {
      host.style.top = "";
      host.style.right = "";
      host.style.bottom = "";
      host.style.width = "";
      host.style.paddingBottom = "";
    } else {
      host.style.top = clipTop + "px";
      host.style.right = "0";
      host.style.bottom = "0";
      host.style.width = "12.2rem";
      host.style.paddingBottom = "8px";
    }
    host.classList.toggle("is-narrow", narrow && !docked);

    /* The book-pressure button joins the plaque column, so it cannot cover a robot plaque. */
    const stack = $("trinity-robot-stack");
    if (pressure && stack && pressure.parentNode !== stack) {
      stack.insertBefore(pressure, stack.firstChild);
      pressure.style.position = "relative";
      pressure.style.right = "auto";
      pressure.style.bottom = "auto";
      pressure.style.left = "auto";
    }

    const robots = host.querySelectorAll(".trinity-plaque-robot");
    robots.forEach(function (el) {
      el.style.position = "";
      el.style.right = "";
      el.style.bottom = "";
      el.style.left = "";
    });
    const rail = $("trinity-wind-rail");
    if (rail) {
      rail.style.right = "";
      rail.style.bottom = "";
      rail.style.maxHeight = "";
    }
    /* Start at the top so the upper plaques stay visible; the column scrolls down to the rest. */
    if (host.dataset.userScrolled !== "1") {
      host.scrollTop = 0;
    }
  }

  function scheduleLayout(force) {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(function () {
      layoutPlaques(!!force);
    }, 32);
  }

  function payloadKey(data) {
    try {
      return JSON.stringify({
        r: (data.robots || []).map(function (x) {
          return [x.key, x.tone, x.status, x.detail, x.title];
        }),
        w: (data.winds || []).map(function (x) {
          const wind = x.wind || {};
          return [x.instrument, wind.explain,
            wind.h1 && wind.h1.dir, wind.h4 && wind.h4.dir, wind.day && wind.day.dir,
            wind.h1 && wind.h1.tone, wind.h4 && wind.h4.tone, wind.day && wind.day.tone];
        })
      });
    } catch (_) {
      return String(Date.now());
    }
  }

  function render(data) {
    const host = ensureHost();
    if (!pathWantsPlaques()) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const stack = $("trinity-robot-stack");
    const rail = $("trinity-wind-rail");
    if (!stack) return;

    const key = payloadKey(data || {});
    const samePayload = key === lastPayloadKey;
    lastPayloadKey = key;

    const robots = (data && data.robots) || [];
    let structureChanged = false;
    let contentChanged = false;

    const existing = Array.prototype.slice.call(stack.querySelectorAll(".trinity-plaque-robot"));
    const byKey = {};
    existing.forEach(function (el) { byKey[el.dataset.key || ""] = el; });

    const order = robots.map(function (r) { return r.key || ""; });
    const existingOrder = existing.map(function (el) { return el.dataset.key || ""; });
    if (order.join("|") !== existingOrder.join("|") || existing.length !== robots.length) {
      structureChanged = true;
      stack.innerHTML = "";
      robots.forEach(function (r) {
        stack.appendChild(buildRobotButton(r));
      });
      contentChanged = true;
    } else {
      robots.forEach(function (r) {
        const el = byKey[r.key || ""];
        if (el && updateRobotButton(el, r)) contentChanged = true;
      });
    }

    if (wantsWind() && data && data.winds && data.winds.length) {
      if (rail.hidden) {
        rail.hidden = false;
        structureChanged = true;
      }
      const windBtns = Array.prototype.slice.call(rail.querySelectorAll(".trinity-plaque-wind"));
      const windOrder = data.winds.map(function (w) { return w.instrument || ""; });
      const curOrder = windBtns.map(function (el) { return el.dataset.instrument || ""; });
      if (windOrder.join("|") !== curOrder.join("|") || windBtns.length !== data.winds.length) {
        structureChanged = true;
        rail.innerHTML = "";
        data.winds.forEach(function (w) {
          rail.appendChild(buildWindButton(w));
        });
        contentChanged = true;
      } else {
        data.winds.forEach(function (w, i) {
          if (updateWindButton(windBtns[i], w)) contentChanged = true;
        });
      }
    } else if (rail && !rail.hidden) {
      rail.hidden = true;
      rail.innerHTML = "";
      structureChanged = true;
    }

    if (structureChanged || contentChanged || !samePayload) {
      scheduleLayout(structureChanged);
    }
  }

  let refreshRetryTimer = 0;

  async function refresh() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    try {
      const wq = windsQuery();
      const url = "/api/desk/plaques" + (wq ? ("?winds=" + encodeURIComponent(wq)) : "");
      let res = await fetch(url, { credentials: "include", headers: plaqueAuthHeaders() });
      if (res.status === 401) {
        res = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
      }
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (!res.ok || ct.indexOf("json") < 0) {
        scheduleRefreshRetry();
        return;
      }
      render(await res.json());
    } catch (_) {
      scheduleRefreshRetry();
    } finally {
      refreshInFlight = false;
    }
  }

  function scheduleRefreshRetry() {
    clearTimeout(refreshRetryTimer);
    refreshRetryTimer = setTimeout(refresh, 2500);
  }

  function hideLocalDuplicates() {
    const localRobot = $("signal-status-robot");
    if (localRobot) localRobot.hidden = true;
    const localWind = $("signal-status-wind");
    if (localWind) localWind.hidden = true;
  }

  function boot() {
    hideLocalDuplicates();
    ensureHost();
    refresh();
    setInterval(refresh, POLL_MS);
    window.addEventListener("resize", function () { scheduleLayout(true); });
    window.addEventListener("scroll", function () { scheduleLayout(false); }, { passive: true });
    const sigInst = $("sig-instrument");
    if (sigInst) {
      sigInst.addEventListener("change", function () { setTimeout(refresh, 500); });
    }
    const chartsInst = $("charts-instrument");
    if (chartsInst) {
      chartsInst.addEventListener("change", function () { setTimeout(refresh, 500); });
    }
    if (pathIsCharts()) {
      let tries = 0;
      const t = setInterval(function () {
        tries++;
        if (chartInstruments() || tries > 15) {
          clearInterval(t);
          refresh();
        }
      }, 800);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.TrinityPlaques = {
    refresh: refresh,
    layout: function () { scheduleLayout(false); }
  };
})();
