(function () {
  const POLL_MS = 12000;
  /** Align with TrinityFastBoot: abort hung desk, keep cache paint snappy. */
  const DESK_TIMEOUT_MS = (window.TrinityFastBoot && TrinityFastBoot.DESK_MS) || 25000;
  const DEFAULT_FAMS = [
    { code: "BR", name: "Нефть (BR)" },
    { code: "SI", name: "Si (USD/RUB)" },
    { code: "RI", name: "RTS (RI)" },
    { code: "GD", name: "GOLD (GD)" }
  ];
  let chart;
  let series;
  let legsChart;
  let nearSeries;
  let nextSeries;
  let pollTimer;
  let lastFamily = "";
  let lastGood = null;
  let everReady = false;
  let lastSeriesKey = "";
  let lastArbDesk = null;
  let lastSpreadData = [];
  let lastNearData = [];
  let lastFarData = [];
  let lastLegs = { near: "", next: "", structure: "", wing: "" };
  let lastPx = { near: 0, mid: 0, wing: 0 };
  let arbTapeBound = false;
  let arbScaleLocked = false;
  let syncingRange = false;
  let resizeBound = false;
  let autoFocusedOpen = false;
  let entryPriceLine = null;

  function $(id) { return document.getElementById(id); }

  function sideRu(side) {
    if (side === "LONG_SPREAD") return "длинный спред (купили дальний / продали ближний)";
    if (side === "SHORT_SPREAD") return "короткий спред (продали дальний / купили ближний)";
    return side || "—";
  }

  function famMatchOpen(open, sel) {
    if (!open || !sel || !sel.family) return !!open;
    return String(open.family || "").toUpperCase() === String(sel.family || "").toUpperCase();
  }

  function openMtmRub(open, mark) {
    if (!open || !isFinite(Number(mark)) || !isFinite(Number(open.entrySpread))) return null;
    const point = Number(open.pointSize) > 0 ? Number(open.pointSize) : 1;
    const rub = Number(open.rubPerPoint) > 0 ? Number(open.rubPerPoint) : 1;
    const lots = Number(open.lots) > 0 ? Number(open.lots) : 1;
    const sign = open.side === "SHORT_SPREAD" ? -1 : 1;
    return sign * ((Number(mark) - Number(open.entrySpread)) / point) * rub * lots;
  }

  function formatOpenedAt(iso) {
    if (!iso) return "—";
    const s = String(iso).replace("T", " ");
    return s.length > 16 ? s.slice(0, 16) : s;
  }

  /** When plaque opens /view/calendar-arb with no family, land on the live open. */
  function maybeFocusOpenFamily(data) {
    if (autoFocusedOpen) return false;
    if (loadFamilyFromUrl()) {
      autoFocusedOpen = true;
      return false;
    }
    const open = data && data.fairPaper && data.fairPaper.open;
    const fam = open && open.family ? String(open.family).toUpperCase() : "";
    if (!fam) return false;
    autoFocusedOpen = true;
    if ($("arb-family")) $("arb-family").value = fam;
    try {
      const u = new URL(location.href);
      u.searchParams.set("family", fam);
      history.replaceState(null, "", u.pathname + u.search + u.hash);
    } catch (_) {}
    return true;
  }

  function paintOpenPanel(fp, sel) {
    const panel = $("arb-open-panel");
    if (!panel) return;
    const open = fp && fp.open;
    if (!open) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const famMatch = !sel || !sel.family
      || String(sel.family).toUpperCase() === String(open.family || "").toUpperCase();
    const summary = $("arb-open-summary");
    const markEl = $("arb-open-mark");
    const progEl = $("arb-open-progress");
    const legsEl = $("arb-open-legs");
    if (summary) {
      summary.textContent = (open.pair || open.family || "—")
        + " · " + sideRu(open.side)
        + " · вход " + fmt(open.entrySpread, 0)
        + " · " + formatOpenedAt(open.openedAt)
        + (open.lots != null ? (" · " + open.lots + " лот") : "");
    }
    if (!famMatch) {
      if (markEl) {
        markEl.textContent = "Сейчас на экране другая семья — выбери "
          + (open.family || "SI") + ", чтобы видеть ход этой сделки.";
      }
      if (progEl) progEl.textContent = "";
      if (legsEl) {
        legsEl.textContent = (open.nearTicker || "near") + " / " + (open.nextTicker || "next")
          + (open.hedge ? (" · hedge " + open.hedge) : "");
      }
      return;
    }
    const mark = sel && sel.spread != null ? Number(sel.spread) : NaN;
    const mtm = openMtmRub(open, mark);
    if (markEl) {
      if (!isFinite(mark)) {
        markEl.textContent = "Спред сейчас: ждём котировку…";
      } else {
        const delta = mark - Number(open.entrySpread);
        const mtmTxt = mtm == null ? "—" : ((mtm >= 0 ? "+" : "") + Math.round(mtm) + " ₽");
        markEl.innerHTML = "Спред сейчас <strong>" + fmt(mark, 0) + "</strong>"
          + " · от входа " + (delta >= 0 ? "+" : "") + fmt(delta, 0)
          + " · MTM <strong class=\"" + (mtm >= 0 ? "is-up" : "is-down") + "\">" + mtmTxt + "</strong>";
      }
    }
    if (progEl) {
      const z = sel && sel.z != null ? Number(sel.z) : NaN;
      const mean = sel && sel.zMean != null ? Number(sel.zMean) : NaN;
      const act = sel && sel.action ? String(sel.action) : "";
      let line = "";
      if (isFinite(z)) {
        line = "z=" + fmt(z, 2);
        if (isFinite(mean)) line += " · среднее спреда ≈ " + fmt(mean, 0);
      }
      if (act === "HOLD" || act.indexOf("EXIT") === 0 || act === "NONE") {
        line += (line ? " · " : "") + (act === "HOLD" || act === "NONE"
          ? "держим, ждём возврат к среднему / EXIT"
          : act);
      } else if (sel && sel.reason) {
        line += (line ? " · " : "") + sel.reason;
      }
      progEl.textContent = line || "Ждём обновление сигнала…";
    }
    if (legsEl) {
      legsEl.textContent = (open.nearTicker || (sel && sel.near) || "near")
        + " / " + (open.nextTicker || (sel && sel.next) || "next")
        + (open.hedge ? (" · hedge " + open.hedge) : "")
        + (open.fillState ? (" · fill " + open.fillState) : "")
        + (open.execution ? (" · " + open.execution) : "");
    }
  }

  function syncEntryLine(fp, sel) {
    if (!series) return;
    if (entryPriceLine) {
      try { series.removePriceLine(entryPriceLine); } catch (_) {}
      entryPriceLine = null;
    }
    try { series.setMarkers([]); } catch (_) {}
    const open = fp && fp.open;
    if (!open || !sel) return;
    if (String(open.family || "").toUpperCase() !== String(sel.family || "").toUpperCase()) return;
    const entry = Number(open.entrySpread);
    if (!isFinite(entry)) return;
    try {
      entryPriceLine = series.createPriceLine({
        price: entry,
        color: "#2563eb",
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "вход"
      });
    } catch (_) {}
    const openedMs = open.openedAt ? Date.parse(String(open.openedAt).replace(" ", "T")) : NaN;
    if (!isFinite(openedMs)) return;
    const t = Math.floor(openedMs / 1000);
    try {
      series.setMarkers([{
        time: t,
        position: open.side === "SHORT_SPREAD" ? "aboveBar" : "belowBar",
        color: "#2563eb",
        shape: open.side === "SHORT_SPREAD" ? "arrowDown" : "arrowUp",
        text: "вход"
      }]);
    } catch (_) {}
  }

  function fmt(v, d) {
    if (v == null || !isFinite(Number(v))) return "—";
    return Number(v).toFixed(d == null ? 2 : d);
  }

  function fillQualityLine(q, warming) {
    if (!q || !q.bookOk) {
      return warming
        ? "Стакан ещё подгружается. Пока не видно, дорого ли собрать сделку по живым ценам."
        : "В стакане пока нет обеих ног. Робот не входит вслепую: без двух цен нельзя понять, сколько съест исполнение.";
    }
    const cost = q.roundTripRub == null ? null : Math.round(Number(q.roundTripRub));
    const edge = q.edgeToMeanRub == null ? null : Math.round(Number(q.edgeToMeanRub));
    let s = "Это не сигнал входить — только проверка стакана. ";
    if (cost != null && edge != null) {
      s += "Собрать сделку по текущим ценам (купить одну ногу, продать другую и потом закрыть) стоило бы около "
        + cost + " ₽. Если разница месяцев вернётся к своему среднему, это было бы около "
        + edge + " ₽. ";
      s += q.edgeCoversCross
        ? "Издержки меньше потенциального хода: стакан сделку не съел бы."
        : "Издержки больше потенциального хода: даже удачный возврат к среднему мог бы уйти в ноль на спреде стакана.";
    } else {
      s += "Средняя разница месяцев сейчас " + fmt(q.midSpread, 3) + ".";
    }
    return s;
  }

  function skipActionRu(act) {
    if (act === "SKIP_MACRO") return "пауза: рынок нефти неспокойный";
    if (act === "SKIP_REGIME") return "пауза: разница месяцев едет трендом";
    if (act === "SKIP_EVENT") return "пауза из‑за новости по запасам";
    if (act === "SKIP_ROLL") return "пауза: близко окончание контракта";
    if (act === "SKIP_COST") return "пауза: ход не окупит стакан";
    if (act === "SKIP_BOOK") return "пауза: стакан тонкий";
    if (act === "SKIP_THIN") return "пауза: мало сделок в ногах";
    if (act === "SKIP_GO") return "пауза: слишком большое гарантийное обеспечение";
    if (act === "SKIP_LATE") return "пауза: уже слишком далеко от среднего";
    if (act === "SKIP_NO_CURVE") return "ждём цены двух месяцев у брокера";
    if (act === "SKIP_SQUEEZE") return "пауза: не шортим ближний месяц у экспирации";
    if (act && String(act).indexOf("SKIP_") === 0) return "пауза";
    return act || "";
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function uniqueNames(rows) {
    const out = [];
    rows.forEach(function (row) {
      const n = row.name || row.family || "";
      if (n && out.indexOf(n) < 0) out.push(n);
    });
    return out;
  }

  function paintSkipExplain(el, skips, warming) {
    if (!el) return;
    if (warming && (!skips || !skips.length)) {
      el.innerHTML = "<p>Считаем рынки. Через несколько секунд здесь будет обычным языком, почему робот входит или ждёт.</p>";
      return;
    }
    if (!skips || !skips.length) {
      el.innerHTML = "<p><strong>Сделок нет, потому что ещё рано</strong></p>"
        + "<p>Робот здоров и ждёт. Ему нужна необычно дешёвая или дорогая разница между месяцами, которая начинает возвращаться к привычной. Сейчас такого нет — это нормально, не поломка.</p>";
      return;
    }
    const macro = skips.filter(function (s) { return s.action === "SKIP_MACRO"; });
    const regime = skips.filter(function (s) { return s.action === "SKIP_REGIME"; });
    const other = skips.filter(function (s) {
      return s.action !== "SKIP_MACRO" && s.action !== "SKIP_REGIME";
    });
    let html = "<p><strong>Почему робот включён, а сделок нет</strong></p>";
    html += "<p>Это не зависание. Стратегия зарабатывает только в спокойной ситуации: разница цен двух месяцев уехала от обычной и должна вернуться. Сейчас такой ситуации нет ни на одном рынке ниже — робот специально стоит.</p>";
    if (macro.length) {
      html += "<p><strong>" + escapeHtml(uniqueNames(macro).join(", ") || "Нефть") + "</strong></p>";
      html += "<p>" + escapeHtml(macro[0].reason || skipActionRu("SKIP_MACRO")) + "</p>";
    }
    if (regime.length) {
      html += "<p><strong>" + escapeHtml(uniqueNames(regime).join(", ")) + "</strong></p>";
      html += "<p>На этих рынках та же идея: купить дешёвую разницу месяцев, продать дорогую и ждать возврата к среднему. "
        + "Сейчас разница уверенно едет в одну сторону. Если встать против этого, можно долго сидеть в минусе. Поэтому тоже пауза.</p>";
    }
    if (other.length) {
      uniqueNames(other).forEach(function (name) {
        const row = other.find(function (s) { return (s.name || s.family) === name; });
        html += "<p><strong>" + escapeHtml(name) + "</strong></p>";
        html += "<p>" + escapeHtml((row && row.reason) || skipActionRu(row && row.action)) + "</p>";
      });
    }
    el.innerHTML = html;
  }

  function loadFamilyFromUrl() {
    try {
      const u = new URL(location.href);
      return (u.searchParams.get("family") || "").toUpperCase();
    } catch (_) { return ""; }
  }

  function loadStructureFromUrl() {
    try {
      const u = new URL(location.href);
      return (u.searchParams.get("structure") || "").toUpperCase();
    } catch (_) { return ""; }
  }

  function hasPaint(data) {
    const s = data && data.selected && data.selected.series;
    return Array.isArray(s) && s.length > 0;
  }

  function seriesCacheId(fam, st, pair) {
    return "ARB-" + String(fam || "").toUpperCase()
      + "-" + String(st || "CALENDAR").toUpperCase()
      + "-" + String(pair || "_").toUpperCase();
  }

  async function cachePutSeries(sel) {
    if (!sel || !window.TrinityChartKit || typeof TrinityChartKit.barCachePut !== "function") return;
    const series = sel.series;
    if (!Array.isArray(series) || !series.length) return;
    const payload = {
      bars: series,
      family: sel.family,
      structure: sel.structure,
      pair: sel.pair,
      near: sel.near,
      next: sel.next,
      wing: sel.wing
    };
    const kit = TrinityChartKit;
    await kit.barCachePut(seriesCacheId(sel.family, sel.structure, sel.pair), "ARB", payload);
    await kit.barCachePut(seriesCacheId(sel.family, sel.structure, "_"), "ARB", payload);
  }

  async function paintCachedSeries(fam, st, pair) {
    if (!window.TrinityChartKit || typeof TrinityChartKit.barCacheGet !== "function") return false;
    const ids = [];
    if (pair) ids.push(seriesCacheId(fam, st, pair));
    ids.push(seriesCacheId(fam, st, "_"));
    let row = null;
    for (let i = 0; i < ids.length; i++) {
      const hit = await TrinityChartKit.barCacheGet(ids[i], "ARB");
      if (!hit || !hit.bars || !hit.bars.length) continue;
      const tf = String(hit.tf || "").toUpperCase();
      const inst = String(hit.instrument || "").toUpperCase();
      if (tf !== "ARB" || inst !== ids[i].toUpperCase()) continue;
      row = hit;
      break;
    }
    if (!row) return false;
    const sel = {
      family: row.family || fam,
      structure: row.structure || st,
      pair: row.pair || pair,
      near: row.near,
      next: row.next,
      series: row.bars
    };
    arbScaleLocked = false;
    drawCharts(row.bars, sel);
    if ($("arb-pair") && sel.pair) $("arb-pair").textContent = sel.pair;
    if ($("arb-desk-meta")) {
      $("arb-desk-meta").textContent = "локальный архив · " + row.bars.length + " баров · ждём сервер…";
    }
    if ($("arb-chart-label")) {
      $("arb-chart-label").textContent = (sel.structure === "FLY"
        ? "Бабочка: ближний − 2×середина + дальний"
        : "Разница дальнего и ближнего месяца") + " · локальный архив";
    }
    if ($("arb-legs-chart-label") && (sel.near || sel.next)) {
      $("arb-legs-chart-label").textContent = "Ноги · "
        + (sel.near || "ближний") + " / " + (sel.next || "дальний")
        + (sel.structure === "FLY" ? " (середина)" : "")
        + " · локальный архив";
    }
    return true;
  }

  async function fetchJson(url, ms) {
    if (window.TrinityFastBoot && typeof TrinityFastBoot.fetchJson === "function") {
      return TrinityFastBoot.fetchJson(url, { ms: ms || DESK_TIMEOUT_MS });
    }
    const ac = new AbortController();
    const t = setTimeout(function () { ac.abort(); }, ms || DESK_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" }, signal: ac.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  function liveBrokerNote(fp) {
    if (!fp || !fp.liveBroker) return "";
    if (fp.open) return " · брокер · в сделке";
    if (fp.liveArmed) {
      const pause = String(fp.lastAction || "").indexOf("SKIP_") === 0;
      return pause ? " · живые заявки включены, ордеров нет" : " · живые заявки готовы";
    }
    return "";
  }

  function autoOn(data) {
    const settings = (data && data.settings) || data || {};
    const fp = (data && data.fairPaper) || {};
    if (settings.autoExecution != null) return !!settings.autoExecution;
    if (data && data.autoExecution != null) return !!data.autoExecution;
    if (fp.autoExecution != null) return !!fp.autoExecution;
    return null;
  }

  function deliveryRu(code, data) {
    if (autoOn(data) === false) return "наблюдение";
    const c = String(code || "");
    if (c === "LIVE_FORTS") return "авто · живые заявки";
    if (c === "SANDBOX_FAIR" || c === "AUTO") return "авто · журнал";
    if (c === "SIGNAL_ONLY") return "наблюдение";
    return c || "авто";
  }

  function syncArbAutoSwitch(data) {
    const tog = $("desk-arb-auto-execution");
    if (!tog) return;
    const on = autoOn(data);
    if (on == null && tog.dataset.hydrated !== "1") return;
    const shown = on == null ? !!tog.checked : on;
    tog.checked = shown;
    tog.setAttribute("aria-checked", shown ? "true" : "false");
    tog.dataset.hydrated = "1";
    tog.disabled = false;
    const bar = $("arb-auto-wrap");
    if (bar) bar.hidden = false;
    const sw = tog.closest(".mode-switch");
    if (sw) {
      sw.classList.toggle("is-auto", shown);
      sw.classList.toggle("is-signal", !shown);
    }
    const hint = $("arb-mode-hint");
    if (hint) {
      hint.textContent = shown
        ? "Авто: paper/live по правилам + копим DOM ног и CS в broker-tape."
        : "Ручная торговля: график без сделок. DOM всё равно копится, если сервис включён.";
    }
  }

  function deskAuthHeaders(extra) {
    const headers = Object.assign({ Accept: "application/json" }, extra || {});
    try {
      const token = localStorage.getItem("trinity.supabase.access_token");
      if (token) {
        headers.Authorization = "Bearer " + token;
        return headers;
      }
      const user = (localStorage.getItem("imoex.ops.user") || "").trim();
      const pass = localStorage.getItem("imoex.ops.pass") || "";
      if (user && pass && user.indexOf("@") < 0) {
        headers.Authorization = "Basic " + btoa(unescape(encodeURIComponent(user + ":" + pass)));
      }
    } catch (_) {}
    return headers;
  }

  function bindArbAutoSwitch() {
    const tog = $("desk-arb-auto-execution");
    if (!tog || tog.dataset.bound === "1") return;
    tog.dataset.bound = "1";
    tog.addEventListener("change", function () {
      if (tog.dataset.hydrated !== "1") return;
      setArbAutoFromDesk(tog.checked);
    });
  }

  async function setArbAutoFromDesk(enabled) {
    const tog = $("desk-arb-auto-execution");
    if (tog) tog.disabled = true;
    try {
      const res = await fetch("/api/calendar-arb/settings/auto-execution", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
        body: JSON.stringify({ enabled: !!enabled })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(function () { return {}; });
        throw new Error(errBody.message || errBody.error || ("HTTP " + res.status));
      }
      const view = await res.json();
      syncArbAutoSwitch(view);
      if ($("arb-delivery")) $("arb-delivery").textContent = deliveryRu(view.delivery, view);
      if ($("arb-robot") && autoOn(view) === false) $("arb-robot").textContent = "Наблюдение";
      refreshStatus().catch(function () {});
    } catch (err) {
      if (tog) tog.checked = !enabled;
      if ($("arb-desk-meta")) {
        $("arb-desk-meta").textContent = "Не удалось переключить: " + (err.message || err);
      }
    } finally {
      if (tog) tog.disabled = false;
    }
  }

  function robotLine(data) {
    const fp = (data && data.fairPaper) || {};
    const brief = (data && data.operatorBrief) || {};
    const mode = String(brief.mode || "");
    if (fp.open || mode === "IN_TRADE") {
      return "В сделке " + (fp.open && fp.open.pair ? fp.open.pair : "");
    }
    if (autoOn(data) === false) {
      return "Наблюдение";
    }
    if (mode === "ARM_CS") {
      return "Готовит вход · CS";
    }
    if (mode === "COLLECT" || mode === "SKIP" || mode === "NONE") {
      const d = ((data.selected || {}).domArchive) || {};
      const cs = d.csLinesToday == null ? "" : (" · CS " + d.csLinesToday);
      return "Копит DOM " + (d.nearLinesToday || 0) + "/" + (d.nextLinesToday || 0) + cs;
    }
    const act = fp.lastAction || "";
    const live = fp.liveArmed ? "живые заявки" : "журнал";
    if (act.indexOf("SKIP_") === 0) {
      return "Не торгует · " + skipActionRu(act);
    }
    if (act === "NONE" || act === "") {
      return "Копит DOM · " + live;
    }
    return skipActionRu(act) || (act + " · " + live);
  }

  function paintStatus(data) {
    if (!data) return;
    const settings = data.settings || data;
    const fp = data.fairPaper || {};
    const st = data.statement || {};
    if ($("arb-robot")) $("arb-robot").textContent = robotLine(data);
    if ($("arb-source")) $("arb-source").textContent = data.dataSource || settings.dataSource || "брокер";
    if ($("arb-delivery")) $("arb-delivery").textContent = deliveryRu(settings.delivery, data);
    syncArbAutoSwitch(data);
    if ($("arb-action") && ($("arb-action").textContent === "—" || $("arb-action").textContent === "…")) {
      $("arb-action").textContent = fp.open ? "OPEN" : (fp.lastAction || "—");
    }
    if ($("arb-reason") && ($("arb-reason").textContent === "—" || $("arb-reason").textContent.indexOf("ждём") === 0
        || $("arb-reason").textContent.indexOf("Загрузка") === 0)) {
      if (fp.lastReason) $("arb-reason").textContent = fp.lastReason;
    }
    if ($("arb-fair")) {
      $("arb-fair").textContent = fp.open
        ? ("OPEN " + sideRu(fp.open.side) + " " + (fp.open.pair || "")
          + " · вход " + fmt(fp.open.entrySpread, 0)
          + " · " + formatOpenedAt(fp.open.openedAt))
        : ((fp.lastAction || "idle") + (fp.lastReason ? " · " + fp.lastReason : ""));
      if (fp.liveBroker) {
        $("arb-fair").textContent += liveBrokerNote(fp);
      }
    }
    paintOpenPanel(fp, data.selected || null);
    if ($("arb-paper-today") && st.todayPnlRub != null) {
      $("arb-paper-today").textContent = Number(st.todayPnlRub).toFixed(0) + " ₽";
    }
    fillFamilySelect(
      data.families && data.families.length ? data.families : DEFAULT_FAMS,
      loadFamilyFromUrl()
        || ($("arb-family") && $("arb-family").value)
        || (fp.open && fp.open.family)
        || settings.family
    );
    if ($("arb-desk-meta")) {
      const armed = fp.open
        ? ("в сделке " + (fp.open.pair || fp.open.family || "")
          + (fp.open.entrySpread != null ? (" · вход " + fmt(fp.open.entrySpread, 0)) : ""))
        : (autoOn(data) === false
          ? "наблюдение"
          : (fp.liveArmed ? "авто · живые заявки, ордеров нет" : "авто · журнал, ордеров нет"));
      $("arb-desk-meta").textContent = "Котировки брокера · " + armed;
    }
  }

  async function refreshStatus() {
    const data = await fetchJson("/api/calendar-arb/status", 8000);
    paintStatus(data);
    return data;
  }

  async function refresh() {
    const fam = ($("arb-family") && $("arb-family").value) || loadFamilyFromUrl();
    const st = window.__arbStructure || loadStructureFromUrl();
    let qs = fam ? ("?family=" + encodeURIComponent(fam)) : "";
    if (st) qs += (qs ? "&" : "?") + "structure=" + encodeURIComponent(st);
    let data = await fetchJson("/api/calendar-arb/desk" + qs, DESK_TIMEOUT_MS);
    const wantFam = (fam || "").toUpperCase();
    const wantSt = (st || "").toUpperCase();
    const goodSel = (lastGood && lastGood.selected) || {};
    const sameInstrument = !!(lastGood && (goodSel.family || "").toUpperCase() === wantFam
      && (!wantSt || (goodSel.structure || "").toUpperCase() === wantSt));
    // Cold poll / H1 still on disk fetch: keep last good paint for this tile, never wipe charts.
    if (!hasPaint(data) && sameInstrument && hasPaint(lastGood)) {
      data = Object.assign({}, lastGood, {
        stale: true,
        warming: false,
        warning: data.warning || lastGood.warning
      });
    }
    if (hasPaint(data)) {
      lastGood = data;
      everReady = true;
      cachePutSeries(data.selected).catch(function () {});
    }
    render(data);
  }

  let decisionFrameUi = null;
  let dfJournalUi = null;
  let arbFactFocusTimer = null;

  function clearArbFactFocus() {
    if (arbFactFocusTimer) {
      clearTimeout(arbFactFocusTimer);
      arbFactFocusTimer = null;
    }
    document.querySelectorAll("#calendar-arb-desk .is-df-focus, #arb-book-near-body .is-df-focus, #arb-book-next-body .is-df-focus")
      .forEach(function (el) { el.classList.remove("is-df-focus"); });
  }

  function flashArbDomTop() {
    ["arb-book-near-body", "arb-book-next-body"].forEach(function (id) {
      const body = $(id);
      if (!body) return;
      const asks = Array.prototype.slice.call(body.querySelectorAll(".arb-row.arb-ask"));
      const bids = Array.prototype.slice.call(body.querySelectorAll(".arb-row.arb-bid"));
      asks.slice(-5).forEach(function (el) { el.classList.add("is-df-focus"); });
      bids.slice(0, 5).forEach(function (el) { el.classList.add("is-df-focus"); });
    });
  }

  function focusArbDecisionFact(detail) {
    clearArbFactFocus();
    if (!detail) return;
    const source = String(detail.source || "");
    if (source === "dom" || source === "delta" || source === "cluster") {
      flashArbDomTop();
    } else {
      const df = $("decision-frame");
      if (df) df.classList.add("is-df-focus");
      flashArbDomTop();
    }
    arbFactFocusTimer = setTimeout(clearArbFactFocus, 12000);
  }

  function paintDecisionFrame(data) {
    if (!window.TrinityDecisionFrame || typeof TrinityDecisionFrame.create !== "function") return;
    if (!decisionFrameUi) {
      decisionFrameUi = TrinityDecisionFrame.create({
        root: "decision-frame",
        onFactFocus: focusArbDecisionFact
      });
    }
    if (!decisionFrameUi) return;
    decisionFrameUi.render(data && data.decisionFrame);
  }
  function paintDecisionFrameJournal(payload) {
    if (!window.TrinityDecisionFrame || typeof TrinityDecisionFrame.mountJournal !== "function") return;
    if (!dfJournalUi) {
      dfJournalUi = TrinityDecisionFrame.mountJournal({
        panel: "signal-df-journal",
        list: "signal-df-journal-list",
        meta: "signal-df-journal-meta",
        title: "signal-df-journal-title",
        filters: "signal-df-journal-filters",
        onFactFocus: focusArbDecisionFact
      });
    }
    if (dfJournalUi) dfJournalUi.paint(payload || null);
  }

  function render(data) {
    lastArbDesk = data || null;
    const warming = !!data.warming && !everReady;
    const desk = $("calendar-arb-desk");
    if (desk) desk.classList.toggle("is-warming", warming);
    paintDecisionFrame(data);
    paintDecisionFrameJournal(data && data.decisionFrames);

    const sel = data.selected || {};
    const settings = data.settings || {};
    $("arb-source").textContent = data.dataSource || "брокер";
    $("arb-delivery").textContent = deliveryRu(settings.delivery, data);
    syncArbAutoSwitch(data);
    $("arb-pair").textContent = sel.pair || (warming ? "…" : "—");
    if ($("arb-structure")) {
      $("arb-structure").textContent = sel.structure === "FLY"
        ? "три месяца"
        : (sel.structure ? "два месяца" : (warming ? "…" : "—"));
    }
    if ($("arb-hedge")) $("arb-hedge").textContent = sel.hedge || (warming ? "…" : "—");
    if ($("arb-go")) {
      const go = sel.goRub;
      const factor = sel.goFactor;
      $("arb-go").textContent = go == null || !isFinite(Number(go)) || Number(go) <= 0
        ? (warming ? "…" : "—")
        : (Math.round(Number(go)) + " ₽"
          + (factor ? (" ×" + Number(factor).toFixed(2)) : ""));
      if (sel.goSource && $("arb-go").title !== undefined) {
        $("arb-go").title = sel.goSource;
      }
    }
    if ($("arb-dom-arch")) {
      const d = sel.domArchive || {};
      const cs = d.csTicker
        ? (" · " + d.csTicker + " " + (d.csLinesToday || 0))
        : (d.csLinesToday ? (" · CS " + d.csLinesToday) : "");
      $("arb-dom-arch").textContent = warming ? "…"
        : ((d.ok ? "сегодня " : "копится ")
          + (d.nearLinesToday || 0) + "/" + (d.nextLinesToday || 0) + cs);
    }
    if ($("arb-book")) {
      const b = sel.book || {};
      $("arb-book").textContent = b.ok
        ? ("long " + fmt(b.longSpread, 3) + " / short " + fmt(b.shortSpread, 3)
          + " · " + (b.minTopLots == null ? "—" : b.minTopLots) + " лот")
        : (warming ? "…" : "нет DOM");
    }
    renderBooks(sel.book || {}, sel, warming);
    if ($("arb-eia") || $("arb-eia-chip")) {
      const line = sel.eiaLine || "EIA: нет цифры FRED";
      if ($("arb-eia")) $("arb-eia").textContent = line;
      if ($("arb-eia-chip")) {
        $("arb-eia-chip").textContent = sel.eiaOk
          ? ("surprise " + (sel.eiaSurpriseKbbl == null ? "—" : Math.round(sel.eiaSurpriseKbbl))
            + (sel.eiaStreetConsensus ? " street" : ""))
          : "нет цифры";
      }
    }
    if ($("arb-cot")) $("arb-cot").textContent = sel.cotLine || "CFTC: —";
    if ($("arb-crack")) $("arb-crack").textContent = sel.crackLine || "Crack: —";
    if ($("arb-journal")) {
      const j = sel.journalOos || {};
      $("arb-journal").textContent = warming && j.n == null
        ? "…"
        : ((j.family ? j.family + " · " : "")
          + "n=" + (j.n == null ? "0" : j.n)
          + " · " + (j.pnl == null ? "—" : Math.round(Number(j.pnl)) + " ₽"));
    }
    if ($("arb-oos")) {
      const o = sel.oos || {};
      $("arb-oos").textContent = o.oosN == null
        ? (warming ? "…" : "—")
        : ("n=" + o.oosN + " · " + (o.oosPnl == null ? "—" : Math.round(o.oosPnl) + " ₽")
          + (o.histDomBars ? (" · DOM " + o.histDomBars) : ""));
    }
    if ($("arb-oos-note")) {
      let note = "Дневник сделок — песочница по реальным ценам стакана брокера. Это основной счёт, чтобы видеть, как робот вёл бы себя без живых денег. "
        + "Прогон старой истории ниже — только справка, не обещание, что так будет завтра.";
      if (sel.oos && sel.oos.histDomBars) {
        note += " Для этой пары в архиве есть стакан на " + sel.oos.histDomBars + " часовых свечах.";
      }
      $("arb-oos-note").textContent = note;
    }
    if ($("arb-fill-quality")) {
      $("arb-fill-quality").textContent = fillQualityLine(sel.fillQuality, warming);
    }
    if ($("arb-near-locked")) {
      const nl = !!sel.nearLocked;
      $("arb-near-locked").hidden = !nl;
      if (nl) {
        $("arb-near-locked").textContent = "Цены в стакане пересеклись (редкий сбой котировок). Это пометка для разбора, робот из‑за этого ордер сам не шлёт.";
      }
    }
    if ($("arb-session-skips")) {
      paintSkipExplain($("arb-session-skips"), data.sessionSkips, warming);
    }
    if ($("arb-chart-label")) {
      $("arb-chart-label").textContent = sel.structure === "FLY"
        ? "Бабочка: ближний − 2×середина + дальний (час брокера)"
        : "Разница дальнего и ближнего месяца (час брокера)";
    }
    if ($("arb-legs-chart-label")) {
      const nearName = sel.near || "near";
      const nextName = sel.next || "next";
      $("arb-legs-chart-label").textContent = sel.structure === "FLY"
        ? ("Ноги · " + nearName + " / " + nextName + " (середина)")
        : ("Ноги · " + nearName + " / " + nextName);
    }
    window.__arbStructure = sel.structure || window.__arbStructure || "";
    $("arb-spread").textContent = warming && sel.spread == null ? "…" : fmt(sel.spread, 3);
    $("arb-z").textContent = warming && sel.z == null ? "…" : fmt(sel.z, 2);
    $("arb-action").textContent = warming && !sel.action
      ? "загрузка"
      : (String(sel.action || "").indexOf("SKIP_") === 0
        ? skipActionRu(sel.action)
        : (sel.action === "NONE" ? "ждёт перекос" : (sel.action || "—")));
    $("arb-reason").textContent = warming
      ? "Загрузка ближнего/дальнего контракта у T-Invest (первый запрос часто пустой, пока прогреется gRPC)…"
      : (data.stale
        ? ((sel.reason || "—") + " · снимок чуть устарел")
        : (sel.reason || "—"));
    $("arb-legs").textContent = sel.pair
      ? (sel.near + " last=" + fmt(sel.nearLast, 3)
        + " · " + sel.next + " last=" + fmt(sel.nextLast, 3)
        + (sel.wing ? (" · " + sel.wing + " last=" + fmt(sel.wingLast, 3)) : "")
        + " · DTE near=" + (sel.nearDte == null ? "—" : sel.nearDte)
        + (sel.hedge ? (" · hedge " + sel.hedge) : "")
        + (sel.ltd ? (" · LTD " + sel.ltd) : "")
        + (sel.expiration ? (" · EXP " + sel.expiration) : ""))
      : (warming ? "ждём кривую у брокера…" : "нет кривой у брокера");
    const fp = data.fairPaper || {};
    if ($("arb-robot")) $("arb-robot").textContent = robotLine(data);
    if (fp.open && famMatchOpen(fp.open, sel)) {
      $("arb-action").textContent = (String(sel.action || "").indexOf("EXIT") === 0)
        ? sel.action
        : "В сделке · держим";
    }
    $("arb-fair").textContent = fp.open
      ? ("OPEN " + sideRu(fp.open.side) + " " + (fp.open.pair || "")
        + " · вход " + fmt(fp.open.entrySpread, 0)
        + " · " + formatOpenedAt(fp.open.openedAt))
      : ((fp.lastAction || "idle") + (fp.lastReason ? " · " + fp.lastReason : ""));
    if (fp.liveBroker) {
      $("arb-fair").textContent += liveBrokerNote(fp);
    }
    paintOpenPanel(fp, sel);
    const warn = $("arb-warning");
    if (data.warning) {
      warn.hidden = false;
      warn.textContent = data.warning;
    } else {
      warn.hidden = true;
    }
    fillFamilySelect(data.families || [], sel.family || settings.family);
    if (warming && !(data.cards && data.cards.some(function (c) { return c.pair; }))) {
      fillCardsSkeleton(data.families || []);
    } else {
      fillCards(data.cards || [], sel);
    }
    fillPaper(data.paper || {});
    const series = sel.series || [];
    if (series.length) {
      drawCharts(series, sel);
    }
    $("arb-desk-meta").textContent =
      "Котировки брокера" +
      (data.tokenPresent === false ? " · нет токена" : " · час") +
      (series.length ? (" · баров " + series.length) : (sel.bars ? (" · баров " + sel.bars) : "")) +
      (warming ? " · загрузка…" : "") +
      (data.stale ? " · локальный снимок" : "") +
      (fp.open
        ? (" · в сделке " + (fp.open.pair || fp.open.family || "")
          + (fp.open.entrySpread != null ? (" · вход " + fmt(fp.open.entrySpread, 0)) : ""))
        : (autoOn(data) === false ? " · наблюдение"
          : (fp.liveArmed ? " · авто · живые заявки, ордеров нет" : " · авто · журнал, ордеров нет")));
  }

  function fmtPx(p, pointSize) {
    const n = Number(p);
    if (!isFinite(n)) return "—";
    const step = Number(pointSize);
    if (isFinite(step) && step > 0) {
      if (step >= 1) return n.toFixed(0);
      if (step >= 0.1) return n.toFixed(1);
      if (step >= 0.01) return n.toFixed(2);
      return n.toFixed(3);
    }
    if (Math.abs(n) >= 1000) return n.toFixed(1);
    if (Math.abs(n) >= 100) return n.toFixed(2);
    return n.toFixed(3);
  }

  function samePx(a, b) {
    return isFinite(Number(a)) && isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < 1e-8;
  }

  function renderBooks(book, sel, warming) {
    const detail = $("arb-book-detail");
    if (detail) {
      if (book.ok) {
        const rtRub = book.roundTripRub;
        detail.textContent = "исполняемый LONG " + fmt(book.longSpread, 3)
          + " · SHORT " + fmt(book.shortSpread, 3)
          + " · крест " + fmt(book.roundTripPoints, 3)
          + (rtRub != null && isFinite(Number(rtRub)) ? (" (~" + Math.round(Number(rtRub)) + " ₽)") : "")
          + " · топ " + (book.minTopLots == null ? "—" : book.minTopLots) + " лот";
      } else {
        detail.textContent = warming
          ? "ждём кривую и DOM у T-Invest…"
          : "два стакана T-Invest ещё не пришли — paper не ставит вслепую";
      }
    }
    const isFly = (sel.structure || book.structure) === "FLY";
    const nextRole = isFly ? "Mid" : "Next";
    const near = book.near || {};
    const next = book.next || {};
    if ($("arb-book-near-name")) {
      $("arb-book-near-name").textContent = near.ticker || sel.near || "Near";
    }
    if ($("arb-book-next-name")) {
      $("arb-book-next-name").textContent = (next.ticker || sel.next || nextRole)
        + (isFly ? " · mid" : "");
    }
    const emptyNear = warming ? "ждём DOM…" : "нет стакана near";
    const emptyNext = warming ? "ждём DOM…" : "нет стакана next";
    renderLadder("arb-book-near-body", "arb-book-near-meta", near, {
      longOnBid: !isFly,
      shortOnAsk: !isFly,
      empty: emptyNear,
      pointSize: book.pointSize
    });
    renderLadder("arb-book-next-body", "arb-book-next-meta", next, {
      longOnAsk: !isFly,
      shortOnBid: !isFly,
      empty: emptyNext,
      pointSize: book.pointSize
    });
  }

  function renderLadder(bodyId, metaId, ladder, opt) {
    const body = $(bodyId);
    const meta = $(metaId);
    if (!body) return;
    const bids = (ladder && ladder.bids) || [];
    const asks = (ladder && ladder.asks) || [];
    if (!ladder || !ladder.ok || (!bids.length && !asks.length)) {
      body.innerHTML = "<div class=\"signal-dom-empty\">" + (opt.empty || "нет DOM") + "</div>";
      if (meta) meta.textContent = "—";
      return;
    }
    const bestBid = Number(ladder.bestBid);
    const bestAsk = Number(ladder.bestAsk);
    let maxQ = 1;
    bids.forEach(function (b) { maxQ = Math.max(maxQ, Number(b.q) || 0); });
    asks.forEach(function (a) { maxQ = Math.max(maxQ, Number(a.q) || 0); });
    const barW = function (q) {
      return Math.max(6, Math.round(100 * (Number(q) || 0) / maxQ));
    };
    const px = function (p) { return fmtPx(p, opt.pointSize); };
    let html = "";
    for (let i = asks.length - 1; i >= 0; i--) {
      const a = asks[i];
      const p = Number(a.p);
      const q = Number(a.q) || 0;
      const isBest = samePx(p, bestAsk);
      const isLong = isBest && opt.longOnAsk;
      const isShort = isBest && opt.shortOnAsk;
      html += ladderRow("ask", p, q, barW(q), px(p), isBest, isLong, isShort);
    }
    if (isFinite(bestBid) && isFinite(bestAsk)) {
      html += "<div class=\"arb-row arb-spread\">"
        + "<span>" + px(bestAsk - bestBid) + "</span></div>";
    }
    for (let i = 0; i < bids.length; i++) {
      const b = bids[i];
      const p = Number(b.p);
      const q = Number(b.q) || 0;
      const isBest = samePx(p, bestBid);
      const isLong = isBest && opt.longOnBid;
      const isShort = isBest && opt.shortOnBid;
      html += ladderRow("bid", p, q, barW(q), px(p), isBest, isLong, isShort);
    }
    body.innerHTML = html;
    if (meta) {
      const age = ladder.asOf ? new Date(ladder.asOf).toLocaleTimeString("ru-RU") : "";
      meta.textContent = (isFinite(bestBid) && isFinite(bestAsk)
        ? ("top " + (ladder.topBidLots || "—") + "/" + (ladder.topAskLots || "—"))
        : "—")
        + (age ? (" · " + age) : "");
    }
  }

  function ladderRow(side, p, q, w, pxLabel, isBest, isLong, isShort) {
    const cls = ["arb-row", "arb-" + side];
    if (isBest) cls.push("is-best");
    if (isLong) cls.push("is-cross-long");
    if (isShort) cls.push("is-cross-short");
    const tag = isLong
      ? "<b class=\"arb-cross-tag is-long\" title=\"нога LONG\">L</b>"
      : (isShort ? "<b class=\"arb-cross-tag is-short\" title=\"нога SHORT\">S</b>" : "");
    const bidCell = side === "bid"
      ? ("<span class=\"arb-q arb-q-bid\"><i style=\"width:" + w + "%\"></i><em>" + q + "</em></span>")
      : "<span class=\"arb-q\"></span>";
    const askCell = side === "ask"
      ? ("<span class=\"arb-q arb-q-ask\"><i style=\"width:" + w + "%\"></i><em>" + q + "</em></span>")
      : "<span class=\"arb-q\"></span>";
    const title = isLong
      ? (side === "bid" ? "SELL · нога LONG" : "BUY · нога LONG")
      : (isShort ? (side === "ask" ? "BUY · нога SHORT" : "SELL · нога SHORT") : "");
    return "<div class=\"" + cls.join(" ") + "\" data-px=\"" + (isFinite(p) ? p : "") + "\""
      + (title ? (" title=\"" + title + "\"") : "") + ">"
      + bidCell
      + "<span class=\"arb-px\">" + tag + pxLabel + "</span>"
      + askCell
      + "</div>";
  }

  function fillCardsSkeleton(families) {
    const host = $("arb-cards");
    if (!host) return;
    const list = families.length ? families : [{ code: "BR" }, { code: "SI" }, { code: "RI" }, { code: "GD" }, { code: "NG" }];
    host.innerHTML = list.map(function (f) {
      return '<button type="button" class="arb-card is-skeleton" disabled>' +
        "<strong>" + (f.code || f.name || "?") + "</strong> …" +
        "<span>загрузка кривой…</span></button>";
    }).join("");
  }

  function fillFamilySelect(families, current) {
    const el = $("arb-family");
    if (!el) return;
    const cur = current || el.value;
    if (el.options.length !== families.length) {
      el.innerHTML = "";
      families.forEach(function (f) {
        const o = document.createElement("option");
        o.value = f.code;
        o.textContent = f.name || f.code;
        el.appendChild(o);
      });
    }
    if (cur) el.value = cur;
    lastFamily = el.value;
  }

  function fillCards(cards, sel) {
    const host = $("arb-cards");
    if (!host) return;
    const fam = (sel && sel.family) || "";
    const st = (sel && sel.structure) || "";
    host.innerHTML = cards.map(function (c) {
      const z = c.z == null ? "—" : Number(c.z).toFixed(2);
      const cst = c.structure || "CALENDAR";
      const on = (c.family || "") === fam && (!st || cst === st);
      return '<button type="button" class="arb-card' + (on ? " is-active" : "") +
        '" data-family="' + (c.family || "") +
        '" data-structure="' + cst +
        '" data-pair="' + (c.pair || "") + '">' +
        "<strong>" + (c.family || "") + " " + (cst === "FLY" ? "FLY" : "") + "</strong> " + (c.pair || "—") +
        "<span>z=" + z + " · " + (c.action || "") + "</span></button>";
    }).join("");
    host.querySelectorAll(".arb-card").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const fam = btn.getAttribute("data-family");
        const st = btn.getAttribute("data-structure") || "";
        const pair = btn.getAttribute("data-pair") || "";
        if ($("arb-family")) $("arb-family").value = fam;
        window.__arbStructure = st;
        arbScaleLocked = false;
        paintCachedSeries(fam, st, pair).finally(function () {
          refresh().catch(function (e) { console.warn(e); });
        });
      });
    });
  }

  function bookLine(st) {
    const books = (st && st.books) || [];
    if (!books.length) return "";
    return books.map(function (b) {
      const pnl = b.realizedPnlRub == null ? 0 : Math.round(b.realizedPnlRub);
      return (b.book || "") + " " + (b.closedCount || 0) + " · " + pnl + " ₽";
    }).join("    ");
  }

  function fillPaper(paper) {
    const st = paper.statement || {};
    $("arb-paper-today").textContent = st.todayPnlRub == null ? "—" : (Math.round(st.todayPnlRub) + " ₽");
    const books = $("arb-paper-books");
    if (books) books.textContent = bookLine(st);
    const rows = paper.todayTrades || [];
    const panel = $("arb-paper-panel");
    const body = $("arb-paper-body");
    if (!rows.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    body.innerHTML = rows.map(function (t) {
      const pnl = t.pnlRub == null ? 0 : t.pnlRub;
      const cls = pnl > 0 ? "is-buy" : (pnl < 0 ? "is-sell" : "");
      const book = (t.tag && String(t.tag).indexOf("LIVE") === 0) ? "LIVE" : "PAPER";
      return "<tr><td>" + (t.closedAt || "") + "</td><td>" + book + "</td><td>" + (t.pair || "") + "</td><td>" +
        (t.side || "") + "</td><td>" + fmt(t.entryPrice, 3) + "</td><td>" + fmt(t.exitPrice, 3) +
        "</td><td class=\"" + cls + "\">" + (pnl > 0 ? "+" : "") + Math.round(pnl) + " ₽</td></tr>";
    }).join("");
  }

  function deskChartTheme() {
    if (window.TrinityTheme && typeof TrinityTheme.chartColors === "function") {
      return TrinityTheme.chartColors();
    }
    const dark = document.documentElement.getAttribute("data-theme-resolved") === "dark";
    return {
      background: dark ? "#1a2030" : "#ffffff",
      text: dark ? "#c5cad6" : "#1a2228",
      grid: dark ? "#2a3142" : "#eef1f3",
      border: dark ? "#3a4254" : "#d5dde2",
      crosshair: dark ? "rgba(197,202,214,0.35)" : "rgba(30,42,50,0.45)",
      crosshairLabel: dark ? "#c5cad6" : "#1a2228",
      up: dark ? "#6eb5a8" : "#16a34a",
      down: dark ? "#d98992" : "#dc2626"
    };
  }

  function whiteChartOpts(el, height) {
    const tc = deskChartTheme();
    return {
      width: el.clientWidth || el.offsetWidth || 600,
      height: height || el.clientHeight || 320,
      layout: { backgroundColor: tc.background, textColor: tc.text },
      grid: {
        vertLines: { color: tc.grid },
        horzLines: { color: tc.grid }
      },
      crosshair: {
        vertLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel, width: 1 },
        horzLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel, width: 1 }
      },
      rightPriceScale: { borderColor: tc.border },
      timeScale: { borderColor: tc.border, timeVisible: true, secondsVisible: false },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: false, pinch: true }
    };
  }

  function bindArbChartScale(el, chartInst, seriesInst, getBars, pointSize) {
    if (!el || !chartInst || !seriesInst) return;
    const kit = window.TrinityChartKit;
    if (kit && typeof kit.attachFriendlyNav === "function") {
      kit.attachFriendlyNav({
        chart: chartInst,
        series: seriesInst,
        hostEl: el,
        barSec: 3600,
        pointSize: pointSize > 0 ? pointSize : 0.01,
        getBars: getBars,
        onTimeGesture: function () { arbScaleLocked = true; }
      });
      return;
    }
    if (!kit || typeof kit.bindScaleOverlayFollow !== "function") return;
    if (el._trinityOverlayFollowBound) return;
    kit.bindScaleOverlayFollow(el, {
      chart: chartInst,
      series: seriesInst,
      freezePrice: false,
      onLayout: function () {
        arbScaleLocked = true;
      }
    });
    el.addEventListener("wheel", function () { arbScaleLocked = true; }, { passive: true });
  }

  function setLineDataKeep(chartInst, seriesInst, data) {
    const kit = window.TrinityChartKit;
    if (arbScaleLocked && kit && typeof kit.setSeriesDataKeepView === "function") {
      kit.setSeriesDataKeepView(chartInst, seriesInst, data);
    } else {
      seriesInst.setData(data);
    }
  }

  function bindChartSync() {
    if (!chart || !legsChart) return;
    function copy(from, to) {
      from.timeScale().subscribeVisibleTimeRangeChange(function (range) {
        if (syncingRange || !range) return;
        syncingRange = true;
        try { to.timeScale().setVisibleRange(range); } catch (_) {}
        syncingRange = false;
      });
    }
    copy(chart, legsChart);
    copy(legsChart, chart);
  }

  function resizeCharts() {
    [[chart, $("arb-chart")], [legsChart, $("arb-legs-chart")]].forEach(function (pair) {
      const c = pair[0];
      const el = pair[1];
      if (!c || !el) return;
      c.resize(el.clientWidth || 600, el.clientHeight || 280);
    });
  }

  let arbTimeline = null;

  function ensureCharts() {
    if (typeof LightweightCharts === "undefined") return;
    const spreadEl = $("arb-chart");
    const legsEl = $("arb-legs-chart");
    if (spreadEl && !chart) {
      chart = LightweightCharts.createChart(spreadEl, whiteChartOpts(spreadEl, spreadEl.clientHeight || 360));
      series = chart.addLineSeries({ color: "#0b7a66", lineWidth: 2 });
      bindArbChartScale(spreadEl, chart, series, function () { return lastSpreadData; }, 0.01);
      const kit = window.TrinityChartKit;
      if (kit && typeof kit.attachTimelineRail === "function") {
        arbTimeline = kit.attachTimelineRail({ hostEl: spreadEl, chart: chart });
      }
    }
    if (legsEl && !legsChart) {
      legsChart = LightweightCharts.createChart(legsEl, whiteChartOpts(legsEl, legsEl.clientHeight || 280));
      nearSeries = legsChart.addLineSeries({ color: "#15803d", lineWidth: 2, title: "near" });
      nextSeries = legsChart.addLineSeries({ color: "#b45309", lineWidth: 2, title: "next" });
      bindArbChartScale(legsEl, legsChart, nearSeries, function () { return lastNearData; }, 0.01);
      bindChartSync();
    }
    if (!resizeBound) {
      resizeBound = true;
      window.addEventListener("resize", resizeCharts);
    }
  }

  function arbRailMarkers(desk, points) {
    const out = [];
    if (!desk || !points || !points.length) return out;
    const lastT = points[points.length - 1].t || points[points.length - 1].time;
    if (!lastT) return out;
    const fam = (desk.selected && desk.selected.family) || (desk.settings && desk.settings.family) || "";
    const skips = desk.sessionSkips || [];
    skips.forEach(function (s) {
      if (!s) return;
      if (fam && s.family && s.family !== fam) return;
      const act = String(s.action || "");
      if (act === "SKIP_ROLL" || act.indexOf("ROLL") >= 0 || act.indexOf("EXPIR") >= 0) {
        out.push({
          time: lastT,
          kind: "CONTRACT_EXPIRY",
          color: "#dc2626",
          text: "Exp",
          title: s.reason || "Окно roll / FND",
          detail: (s.family || "") + (s.structure ? (" · " + s.structure) : "")
        });
      }
    });
    const fp = desk.fairPaper || {};
    if (fp.lastAction === "SKIP_ROLL" && fp.lastReason) {
      out.push({
        time: lastT,
        kind: "CONTRACT_EXPIRY",
        color: "#dc2626",
        text: "Exp",
        title: fp.lastReason,
        detail: "calendar-arb"
      });
    }
    return out;
  }

  function toLine(points, field) {
    return (points || []).map(function (p) {
      const ts = Date.parse(p.t);
      return { time: Math.floor(ts / 1000), value: Number(p[field]) };
    }).filter(function (p) { return isFinite(p.time) && isFinite(p.value); });
  }

  function drawCharts(points, sel) {
    ensureCharts();
    const spread = toLine(points, "spread");
    if (!spread.length) return;
    const key = (sel.family || "") + "|" + (sel.structure || "") + "|" + (sel.pair || "");
    const pairChanged = key !== lastSeriesKey;
    lastSeriesKey = key;
    if (pairChanged) arbScaleLocked = false;
    const near = toLine(points, "near");
    const next = toLine(points, "far");
    lastSpreadData = spread;
    lastNearData = near;
    lastFarData = next;
    lastLegs = { near: sel.near || "", next: sel.next || "", structure: sel.structure || "", wing: sel.wing || "" };
    lastPx = {
      near: Number(sel.nearLast) || 0,
      mid: Number(sel.nextLast) || 0,
      wing: Number(sel.wingLast) || 0
    };
    subscribeArbTape();
    if (series) setLineDataKeep(chart, series, spread);
    if (nearSeries) setLineDataKeep(legsChart, nearSeries, near);
    if (nextSeries) setLineDataKeep(legsChart, nextSeries, next);
    syncEntryLine((lastArbDesk && lastArbDesk.fairPaper) || {}, sel);
    if (pairChanged) {
      if (chart) chart.timeScale().fitContent();
      if (legsChart) legsChart.timeScale().fitContent();
    }
    function paintNav(el) {
      const api = el && el._trinityFriendlyNav;
      if (api && api.ohlcTip && typeof api.ohlcTip.paintLast === "function") api.ohlcTip.paintLast();
      if (api && api.syncGoLive) api.syncGoLive();
    }
    paintNav($("arb-chart"));
    paintNav($("arb-legs-chart"));
    if (arbTimeline && typeof arbTimeline.setMarkers === "function") {
      arbTimeline.setMarkers(arbRailMarkers(lastArbDesk, points));
    }
  }

  function subscribeArbTape() {
    const kit = window.TrinityChartKit;
    if (!kit || !kit.tape) return;
    if (!arbTapeBound) {
      arbTapeBound = true;
      kit.tape.onTrade(function (msg) {
        const px = Number(msg.px);
        if (!(px > 0)) return;
        const inst = msg.instrument;
        if (lastLegs.near && kit.sameTapeInstrument(lastLegs.near, inst)) {
          lastPx.near = px;
          kit.applyTradeToLine(nearSeries, lastNearData, px);
        }
        if (lastLegs.next && kit.sameTapeInstrument(lastLegs.next, inst)) {
          lastPx.mid = px;
          kit.applyTradeToLine(nextSeries, lastFarData, px);
        }
        if (lastLegs.wing && kit.sameTapeInstrument(lastLegs.wing, inst)) {
          lastPx.wing = px;
        }
        if (lastLegs.structure === "FLY") {
          if (lastPx.near > 0 && lastPx.mid > 0 && lastPx.wing > 0) {
            kit.applyTradeToLine(series, lastSpreadData, lastPx.near - 2 * lastPx.mid + lastPx.wing);
          }
        } else if (lastPx.near > 0 && lastPx.mid > 0) {
          kit.applyTradeToLine(series, lastSpreadData, lastPx.mid - lastPx.near);
        }
      });
    }
    kit.tape.subscribe([lastLegs.near, lastLegs.next, lastLegs.wing].filter(Boolean));
  }

  function bindArbGuide() {
    let lastFocus = null;
    function openGuide() {
      const gate = $("arb-guide-modal");
      const dialog = gate && gate.querySelector(".signal-guide-modal");
      if (!gate || !dialog) return;
      lastFocus = document.activeElement;
      gate.hidden = false;
      gate.setAttribute("aria-hidden", "false");
      requestAnimationFrame(function () {
        gate.classList.add("is-open");
        dialog.focus();
      });
    }
    function closeGuide() {
      const gate = $("arb-guide-modal");
      if (!gate || gate.hidden) return;
      gate.classList.remove("is-open");
      gate.setAttribute("aria-hidden", "true");
      window.setTimeout(function () {
        gate.hidden = true;
        if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
        lastFocus = null;
      }, 220);
    }
    const openBtn = $("arb-guide-open");
    if (openBtn) openBtn.addEventListener("click", openGuide);
    const gate = $("arb-guide-modal");
    if (gate) {
      gate.querySelectorAll("[data-arb-guide-close]").forEach(function (el) {
        el.addEventListener("click", closeGuide);
      });
      gate.querySelectorAll(".signal-guide-toc a").forEach(function (a) {
        a.addEventListener("click", function (ev) {
          const id = (a.getAttribute("href") || "").replace(/^#/, "");
          const target = id && document.getElementById(id);
          const body = gate.querySelector(".signal-guide-body");
          if (!target || !body) return;
          ev.preventDefault();
          body.scrollTo({ top: Math.max(0, target.offsetTop - 8), behavior: "smooth" });
        });
      });
    }
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      const g = $("arb-guide-modal");
      if (g && !g.hidden) {
        closeGuide();
        ev.preventDefault();
      }
    });
  }

  function bind() {
    const arbWrap = $("arb-auto-wrap");
    if (arbWrap) arbWrap.hidden = true;
    fillFamilySelect(DEFAULT_FAMS, loadFamilyFromUrl());
    bindArbAutoSwitch();
    bindArbGuide();
    if ($("arb-desk-refresh")) {
      $("arb-desk-refresh").addEventListener("click", function () {
        refreshStatus().catch(function () {});
        refresh().catch(function (e) { $("arb-desk-meta").textContent = String(e); });
      });
    }
    if ($("arb-family")) {
      $("arb-family").addEventListener("change", function () {
        window.__arbStructure = "";
        arbScaleLocked = false;
        const fam = $("arb-family").value;
        paintCachedSeries(fam, "", "").finally(function () {
          refresh().catch(function (e) { console.warn(e); });
        });
      });
    }
    function bootDesk() {
      const fam0 = ($("arb-family") && $("arb-family").value) || loadFamilyFromUrl();
      const st0 = window.__arbStructure || loadStructureFromUrl();
      paintCachedSeries(fam0, st0, "").finally(function () {
        refresh().catch(function (e) {
          $("arb-desk-meta").textContent = "Desk: " + (e.message || e);
        });
      });
    }
    refreshStatus().then(function (data) {
      if (maybeFocusOpenFamily(data)) {
        bootDesk();
        return;
      }
      bootDesk();
    }).catch(function () {
      bootDesk();
    });
    setTimeout(function () {
      if (!everReady) refresh().catch(function () {});
    }, 2500);
    pollTimer = setInterval(function () {
      refreshStatus().catch(function () {});
      refresh().catch(function () {});
    }, POLL_MS);
  }

  document.addEventListener("trinity:theme", function () {
    const tc = deskChartTheme();
    const opts = {
      layout: { backgroundColor: tc.background, textColor: tc.text },
      grid: { vertLines: { color: tc.grid }, horzLines: { color: tc.grid } },
      rightPriceScale: { borderColor: tc.border },
      timeScale: { borderColor: tc.border },
      crosshair: {
        vertLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel },
        horzLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel }
      }
    };
    try { if (chart) chart.applyOptions(opts); } catch (_) {}
    try { if (legsChart) legsChart.applyOptions(opts); } catch (_) {}
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();
