(function () {
  let chart = null;
  let volumeChart = null;
  let candleSeries = null;
  let volumeSeries = null;
  let priceLines = [];
  let lastOverlayKey = "";
  let overlayStructure = {};
  let lastCandleTime = null;
  let lastBarsRaw = [];
  let lastSanitizedCandles = [];
  let chartNeedsFit = false;
  let userPinned = false;
  let followLive = true;
  let applyingScale = false;
  let scaleLocked = false;
  let lockedBarSpacing = null;
  let lockedLogical = null;
  let lastCandlesLen = 0;
  let priceScaleLocked = false;
  let scaleRememberTimer = null;
  let userScaleGesture = false;
  /** Only true after wheel/pinch/axis zoom — not click, pan, or programmatic restore. */
  let userScaleIntent = false;
  let chartNav = null;
  const SCALE_STORE = "trinity.trend.desk.scale";
  const DEFAULT_BAR_SPACING = 8;
  // Soft ceiling only. Hard caps (16/48) made mouse zoom feel broken: at ~900px
  // width, spacing 48 ≈ 19 bars and wheel zoom-in could not go closer.
  const MAX_BAR_SPACING = 160;
  // Keep user's close zoom (≥4 bars). Below ~2.5 is healInsaneZoom territory.
  const MIN_KEEP_LOGICAL = 4;
  const INST_STORE = "trinity.trend.desk.instrument";
  const PB_STORE = "trinity.trend.desk.playbook";
  let deskInstrumentPinned = null;
  let rightPadOn = true;
  let showVolume = false;
  let showProfile = true;
  let showMacd = true; /* default on under chart */
  let fpToolActive = false;
  let fpPinned = [];
  let curtainFocusPx = null;
  let fpHoverTime = null;
  let fpAnchor = null;
  let fpRangeFrom = null;
  let fpRangeTo = null;
  let fpSelected = false;
  let fpDragEnd = null; // 'from' | 'to'
  let footprintByTime = {};
  let lastProfile = [];
  let lastFootprint = [];
  let lastChartTf = "M5";
  let fpHostBound = false;
  let macdChart = null;
  let macdHistSeries = null;
  let macdLineSeries = null;
  let macdSignalSeries = null;
  let macdSynced = false;
  let lastDivMarkers = [];
  let lastSignalMarkers = [];
  let lastTimelineMarkers = [];
  let lastDivMarkersKey = "";
  let lastDeskInstrument = "";
  let deskFetchGen = 0;
  let deskQueuedForceFit = false;
  let chartTools = null;
  let chartFlow = null;
  let deskLayoutDoc = null;
  let deskLayoutTimer = null;
  let domFollowMid = true;
  let domScrollBound = false;
  let domScrollProgrammatic = false;
  let lastDomBook = null;
  const DOM_DEPTH = 50;
  const DESK_MS = 12000;
  const BOOK_MS = 6000;
  /** Hard ceiling — prefer TrinityFastBoot contract (all strategies). */
  const DESK_FETCH_MS = (window.TrinityFastBoot && TrinityFastBoot.DESK_MS) || 25000;
  const BOOK_FETCH_MS = (window.TrinityFastBoot && TrinityFastBoot.BOOK_MS) || 12000;
  const FP_PIN_MAX = 8;
  const MACD_FAST = 12;
  const MACD_SLOW = 26;
  const MACD_SIGNAL = 9;
  const RIGHT_PAD_ON = 22;
  const RIGHT_PAD_OFF = 4;
  const HI_LO_COLOR = "#b91c1c";
  const ZONE_EDGE = "#6d28d9";
  const DESK_LIVE_MS = 2000;
  const BOOK_LIVE_MS = 6000;
  let lastWorkingOpen = null;
  let lastOverlayPlan = {};
  let lastOverlaySig = {};
  let lastOverlayCandles = [];
  let lastDeskSnapshot = null;
  let liveFlatUntil = 0;
  let liveTp1Until = 0;
  let decisionFrameUi = null;

  function $(id) { return document.getElementById(id); }
  function ensureDecisionFrameUi() {
    if (decisionFrameUi) return decisionFrameUi;
    if (!window.TrinityDecisionFrame || typeof TrinityDecisionFrame.create !== "function") {
      return null;
    }
    decisionFrameUi = TrinityDecisionFrame.create({
      root: "decision-frame",
      staleAfterMs: Math.max(DESK_MS * 3, 45000),
      onFactFocus: focusDecisionFact
    });
    return decisionFrameUi;
  }
  function deskScope() {
    const root = $("trend-signal-desk");
    const s = root && root.getAttribute("data-desk-scope");
    if (s === "positional") return "positional";
    if (s === "brm") return "brm";
    return "range";
  }
  function isRangeDesk() {
    return deskScope() === "range" || deskScope() === "brm";
  }
  function isOilInstrument(secid) {
    const f = instrumentFamily(secid);
    return f === "BR" || f === "BRM";
  }
  function viewPlaybookId() {
    if (deskScope() === "positional") return "positional-volume-h1";
    if (deskScope() === "brm") return "retail-brm-m5";
    return "levels-profile-br-m5";
  }
  function deskBars(data) {
    if (deskScope() === "positional" || (data && data.deskScope === "positional")) {
      if (data && Array.isArray(data.barsH1) && data.barsH1.length) return data.barsH1;
    }
    return (data && data.bars) || [];
  }
  function instrumentTitle(data) {
    if (!data) return "—";
    if (data.instrumentName) return data.instrumentName + " · " + formatSecidWithMonth(data.instrument);
    return formatSecidWithMonth(data.instrument);
  }
  /** FORTS month letter → Russian name (V=октябрь). */
  const FORTS_MONTH_RU = {
    F: "январь", G: "февраль", H: "март", J: "апрель", K: "май", M: "июнь",
    N: "июль", Q: "август", U: "сентябрь", V: "октябрь", X: "ноябрь", Z: "декабрь"
  };
  function fortsExpiryYear(digit) {
    const d = Number(digit);
    if (!Number.isFinite(d) || d < 0 || d > 9) return null;
    const nowY = new Date().getFullYear();
    let y = Math.floor(nowY / 10) * 10 + d;
    if (y < nowY - 2) y += 10;
    if (y > nowY + 8) y -= 10;
    return y;
  }
  /** BRV6 → «BRV6 · октябрь 2026» so the chart never looks like a random month. */
  function formatSecidWithMonth(secid) {
    const u = String(secid || "").trim().toUpperCase();
    if (!u) return "—";
    const m = u.match(/^([A-Z]{2,3})([FGHJKMNQUVXZ])(\d)$/);
    if (!m) return u;
    const mon = FORTS_MONTH_RU[m[2]];
    const year = fortsExpiryYear(m[3]);
    if (!mon || year == null) return u;
    return u + " · " + mon + " " + year;
  }
  /** Stretch left column to paper bottom (red line) without moving chart/DOM/paper. */
  let flushReadRaf = 0;
  function flushReadToPaperBaseline() {
    const desk = $("trend-signal-desk");
    const read = $("signal-desk-read");
    const paper = $("signal-paper-panel");
    const grid = read && read.parentElement;
    if (!desk || !read || !grid || !desk.classList.contains("is-dense")) return;
    if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) {
      read.classList.remove("is-flush-paper");
      read.style.height = "";
      read.style.marginBottom = "";
      return;
    }
    if (!paper || paper.hidden) {
      read.classList.remove("is-flush-paper");
      read.style.height = "";
      read.style.marginBottom = "";
      return;
    }
    // Document coordinates: viewport top moves on scroll and must not change the flush height.
    const scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
    const readTop = read.getBoundingClientRect().top + scrollY;
    const gridBottom = grid.getBoundingClientRect().bottom + scrollY;
    const paperBottom = paper.getBoundingClientRect().bottom + scrollY;
    const extra = Math.round(paperBottom - gridBottom);
    if (extra <= 0) {
      read.classList.remove("is-flush-paper");
      read.style.height = "";
      read.style.marginBottom = "";
      return;
    }
    const h = Math.round(paperBottom - readTop);
    if (h < 120) return;
    read.classList.add("is-flush-paper");
    read.style.height = h + "px";
    read.style.marginBottom = (-extra) + "px";
  }
  function scheduleFlushReadToPaper() {
    if (flushReadRaf) return;
    flushReadRaf = requestAnimationFrame(function () {
      flushReadRaf = 0;
      flushReadToPaperBaseline();
    });
  }
  /**
   * Stretch the book column down to the bottom of the chart.
   * The flushed left column reaches the paper panel with a negative margin and must not
   * set the book height: the book has no such margin, so the grid would grow, the paper
   * panel would move down, and the next tick would lengthen the book again.
   */
  let fitRightRaf = 0;
  function fitDeskRightToViewport() {
    const desk = $("trend-signal-desk");
    const right = $("signal-desk-right");
    if (!desk || !right || !desk.classList.contains("is-dense")) return;
    if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) {
      right.style.height = "";
      right.style.maxHeight = "";
      right.style.minHeight = "";
      return;
    }
    right.style.minHeight = "";
    // Document coordinates stay put when the page is scrolled. Viewport top shrinks
    // on scroll and would add that scroll back into the column height on every tick.
    const scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
    const top = right.getBoundingClientRect().top + scrollY;
    const chart = desk.querySelector(".signal-chart-wrap");
    const read = $("signal-desk-read");
    let bottom = Math.max(top, window.innerHeight - 8);
    if (chart && !chart.classList.contains("is-chart-expanded")) {
      const chartBottom = chart.getBoundingClientRect().bottom + scrollY;
      if (chartBottom > top + 280) bottom = Math.max(bottom, chartBottom);
    }
    if (read && !read.classList.contains("is-flush-paper")) {
      const readBottom = read.getBoundingClientRect().bottom + scrollY;
      if (readBottom > top + 280) bottom = Math.max(bottom, readBottom);
    }
    const h = Math.round(bottom - top);
    if (h < 280) return;
    const px = h + "px";
    if (right.style.height !== px) right.style.height = px;
    if (right.style.maxHeight !== px) right.style.maxHeight = px;
  }
  function scheduleFitDeskRight() {
    if (fitRightRaf) return;
    fitRightRaf = requestAnimationFrame(function () {
      fitRightRaf = 0;
      fitDeskRightToViewport();
    });
  }

  function applyDeskChrome() {
    try {
      document.body.classList.add("desk-trend");
    } catch (_) {}
    scheduleFlushReadToPaper();
    scheduleFitDeskRight();
    const pos = deskScope() === "positional";
    const brm = deskScope() === "brm";
    const volLab = $("signal-desk-volume-label");
    if (volLab) volLab.textContent = pos ? "Объём H1" : "Объём M5";
    const hint = $("signal-chart-hint");
    if (hint && pos) {
      hint.textContent = "Часовой график · след / MACD / профиль / линии · "
        + "инвестиции (меню) · "
        + "вход в промежуточную полку объёма · сетка 1:1:2:4 · стоп и тейк";
    } else if (hint && brm) {
      hint.textContent = "M5 · BRM мини · тот же чеклист полок, что у диапазонной · "
        + "для счетов ~50–150 тыс. · описание — в меню «Описание»";
    }
    const oilBan = $("us-oil-banner");
    if (oilBan) oilBan.hidden = pos;
    const lead = $("signal-guide-lead");
    const gtitle = $("signal-guide-title");
    if (pos) {
      if (gtitle) gtitle.textContent = "Как торгует позиционная";
      if (lead) {
        lead.textContent = "Часовой тренд → средняя полка объёма → пирамида 1:1:2:4, стоп в объёме. "
          + "Рукав закрытия гэпа выключен. Далеко от полки вход не готовим — слот уходит другой семье. "
          + "«Сканирует» = робот живой, сетапа сейчас нет.";
      }
    } else if (brm) {
      if (gtitle) gtitle.textContent = "Как торгует BRM мини";
      if (lead) {
        lead.textContent = "Тот же чеклист полок, что у диапазонной, на мини-контракте BRM (~50–150 тыс. ₽): "
          + "верхняя и нижняя полки, отскок или ретест, узкий микрофильтр, цели 1, 2 и 3, обычно 1 лот, одновременно с полным BR не торгует.";
      }
    } else {
      if (gtitle) gtitle.textContent = "Как торгует диапазонная";
      if (lead) {
        lead.textContent = "Нефть BR на M5: дневные верхняя и нижняя полки, отскок или ретест после пробоя, "
          + "ветер часа и узкий микрофильтр — потом лимитки, стоп за зоной, лестница целей 1, 2 и 3.";
      }
    }
    // Stuck reset is automatic in the engine (soft ~20 мин) — no manual kick button.
    if (pos) {
      const rangeWrap = $("range-auto-wrap");
      if (rangeWrap) rangeWrap.hidden = true;
    } else {
      const wrap = $("positional-auto-wrap");
      if (wrap) wrap.hidden = true;
    }
    const modeLink = $("signal-desk-mode-link");
    if (modeLink) {
      modeLink.setAttribute("href", pos
        ? "/view/settings#positional-playbook-settings"
        : (brm ? "/view/settings#brm-playbook-settings" : "/view/settings#trend-playbook-settings"));
    }
    document.querySelectorAll("[data-guide-scope]").forEach(function (el) {
      const want = el.getAttribute("data-guide-scope");
      el.hidden = !!(want && want !== "both" && want !== deskScope());
    });
  }
  function paintDecisionFrame(data) {
    const ui = ensureDecisionFrameUi();
    if (!ui) return;
    ui.render(data && data.decisionFrame);
  }

  let syncPanelOpen = false;
  let syncAnomOnly = false;
  let syncPanelBound = false;
  let syncContextCache = null;
  let syncPreset = "oil";

  let capitalPanelOpen = false;
  let capitalPanelBound = false;
  let capitalWeightsCache = null;

  function pctInput(id, share) {
    const el = $(id);
    if (!el) return;
    const v = share == null || !Number.isFinite(Number(share)) ? 0 : Math.round(Number(share) * 100);
    el.value = String(v);
  }

  function readPctShare(id) {
    const el = $(id);
    if (!el) return 0;
    const n = Number(el.value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return n / 100;
  }

  function fmtRub(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "—";
    return Math.round(v).toLocaleString("ru-RU") + " ₽";
  }

  function bindCapitalPanel() {
    if (capitalPanelBound) return;
    const toggle = $("signal-capital-toggle");
    const live = $("signal-capital-live");
    const body = $("signal-capital-body");
    const save = $("signal-capital-save");
    if (!toggle || !body) return;
    capitalPanelBound = true;
    try {
      capitalPanelOpen = localStorage.getItem("trinity.df.capitalOpen") === "1";
    } catch (_) {}
    toggle.addEventListener("click", function () {
      capitalPanelOpen = !capitalPanelOpen;
      try { localStorage.setItem("trinity.df.capitalOpen", capitalPanelOpen ? "1" : "0"); } catch (_) {}
      paintCapitalPanel(capitalWeightsCache);
    });
    if (live) {
      live.addEventListener("change", async function () {
        if (!hasDeskWriteAuth || !hasDeskWriteAuth()) {
          live.checked = !live.checked;
          return;
        }
        try {
          const res = await fetch("/api/trend/capital/live-rebalance", {
            method: "POST",
            headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
            body: JSON.stringify({ enabled: !!live.checked })
          });
          if (!res.ok) throw new Error("HTTP " + res.status);
          capitalWeightsCache = await res.json();
          paintCapitalPanel(capitalWeightsCache);
        } catch (e) {
          live.checked = !live.checked;
          alert("Live-rebalance: " + (e && e.message ? e.message : e));
        }
      });
    }
    if (save) {
      save.addEventListener("click", async function () {
        if (!hasDeskWriteAuth || !hasDeskWriteAuth()) {
          alert("Нужна сессия кабинета, чтобы сохранить веса.");
          return;
        }
        try {
          const res = await fetch("/api/trend/capital/weights", {
            method: "POST",
            headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
            body: JSON.stringify({
              pairs: 0,
              trendM5: readPctShare("cap-w-m5"),
              positional: readPctShare("cap-w-pos"),
              arb: readPctShare("cap-w-arb"),
              liveRebalance: !!(live && live.checked)
            })
          });
          if (!res.ok) throw new Error("HTTP " + res.status);
          capitalWeightsCache = await res.json();
          paintCapitalPanel(capitalWeightsCache);
        } catch (e) {
          alert("Веса: " + (e && e.message ? e.message : e));
        }
      });
    }
  }

  function paintCapitalPanel(cw) {
    bindCapitalPanel();
    capitalWeightsCache = cw || null;
    const panel = $("signal-capital-panel");
    const toggle = $("signal-capital-toggle");
    const body = $("signal-capital-body");
    const live = $("signal-capital-live");
    const meta = $("signal-capital-meta");
    const eff = $("signal-capital-eff");
    const risk = $("signal-capital-risk");
    if (!panel) return;
    panel.hidden = !cw;
    if (!cw) return;
    if (toggle) {
      toggle.setAttribute("aria-pressed", capitalPanelOpen ? "true" : "false");
      toggle.classList.toggle("is-active", capitalPanelOpen);
    }
    if (body) body.hidden = !capitalPanelOpen;
    if (live) live.checked = !!cw.liveRebalance;
    const uw = cw.userWeights || {};
    pctInput("cap-w-m5", uw.trendM5);
    pctInput("cap-w-pos", uw.positional);
    pctInput("cap-w-arb", uw.arb);
    if (meta) {
      const focusRu = {
        BALANCED: "сбалансировано",
        TREND_M5: "диапазонная M5",
        TREND_POSITIONAL: "позиционная",
        ARB: "арбитраж",
        PAIRS: "пары"
      }[String(cw.focusSlot || "").toUpperCase()] || (cw.focusSlot || "—");
      meta.textContent = focusRu
        + (cw.multiFocusOk ? "" : " · один рукав до 300к")
        + (cw.liveRebalance ? " · пересчёт включён" : "");
    }
    if (eff) {
      eff.textContent = "Эффективно: " + (cw.effectiveSummary || "—")
        + (cw.userSummary && cw.userSummary !== cw.effectiveSummary
          ? (" (база " + cw.userSummary + ")") : "");
    }
    if (risk) {
      const ri = cw.riskImpact || {};
      risk.textContent = "Лимиты: M5 " + fmtRub(ri.trendM5GrossCap)
        + " · pos " + fmtRub(ri.positionalGrossCap)
        + " · arb " + fmtRub(ri.arbGrossCap);
    }
  }

  function bindSyncPanel() {
    if (syncPanelBound) return;
    const toggle = $("signal-sync-toggle");
    const anom = $("signal-sync-anom-only");
    const presetEl = $("signal-sync-preset");
    const list = $("signal-sync-list");
    if (!toggle || !list) return;
    syncPanelBound = true;
    try {
      syncPanelOpen = localStorage.getItem("trinity.df.syncOpen") === "1";
      syncAnomOnly = localStorage.getItem("trinity.df.syncAnom") === "1";
      const sp = localStorage.getItem("trinity.df.syncPreset");
      if (sp === "index-oil" || sp === "oil") syncPreset = sp;
    } catch (_) {}
    if (anom) anom.checked = syncAnomOnly;
    if (presetEl) presetEl.value = syncPreset;
    toggle.addEventListener("click", function () {
      syncPanelOpen = !syncPanelOpen;
      try { localStorage.setItem("trinity.df.syncOpen", syncPanelOpen ? "1" : "0"); } catch (_) {}
      paintSyncPanel(syncContextCache);
    });
    if (anom) {
      anom.addEventListener("change", function () {
        syncAnomOnly = !!anom.checked;
        try { localStorage.setItem("trinity.df.syncAnom", syncAnomOnly ? "1" : "0"); } catch (_) {}
        paintSyncPanel(syncContextCache);
        refreshSyncAnomalyMarkers();
      });
    }
    if (presetEl) {
      presetEl.addEventListener("change", function () {
        syncPreset = presetEl.value === "index-oil" ? "index-oil" : "oil";
        try { localStorage.setItem("trinity.df.syncPreset", syncPreset); } catch (_) {}
        loadDesk(false);
      });
    }
    list.addEventListener("click", function (ev) {
      const btn = ev.target && ev.target.closest
        ? ev.target.closest("[data-sync-at]")
        : null;
      if (!btn) return;
      const meta = {
        text: btn.getAttribute("data-sync-text") || "",
        peer: btn.getAttribute("data-sync-peer") || "",
        kind: btn.getAttribute("data-sync-kind") || "",
        anomaly: btn.getAttribute("data-sync-anomaly") === "1"
      };
      seekChartToBarIso(btn.getAttribute("data-sync-at"), meta);
      openSyncBrief(btn.getAttribute("data-sync-at"), meta);
    });
    const sparksHost = $("signal-sync-sparks");
    if (sparksHost && !sparksHost._syncSparkBound) {
      sparksHost._syncSparkBound = true;
      sparksHost.addEventListener("click", function (ev) {
        const card = ev.target && ev.target.closest
          ? ev.target.closest("[data-sync-peer].signal-sync-spark")
          : null;
        if (!card) return;
        openSyncBriefForPeer(card.getAttribute("data-sync-peer") || "");
      });
    }
  }

  /** Latest sync event for a spark peer → same modal as list row. */
  function pickSyncEventForPeer(peer) {
    const want = String(peer || "").trim().toUpperCase();
    if (!want) return null;
    const events = (syncContextCache && syncContextCache.events) || [];
    let best = null;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!e) continue;
      const p = String(e.peer || "").trim().toUpperCase();
      if (p !== want && p.indexOf(want) < 0 && want.indexOf(p) < 0) continue;
      if (!best) {
        best = e;
        continue;
      }
      const a = !!e.anomaly;
      const b = !!best.anomaly;
      if (a && !b) {
        best = e;
        continue;
      }
      if (a === b) {
        const ta = String(e.at || "");
        const tb = String(best.at || "");
        if (ta > tb) best = e;
      }
    }
    return best;
  }

  function openSyncBriefForPeer(peer) {
    const e = pickSyncEventForPeer(peer);
    const meta = e
      ? {
          text: e.text || "",
          peer: e.peer || peer || "",
          kind: e.kind || "",
          anomaly: !!e.anomaly
        }
      : {
          text: peer ? ("Контекст · " + peer) : "Контекст peers",
          peer: peer || "",
          kind: "",
          anomaly: false
        };
    const at = (e && e.at) || "";
    if (at) seekChartToBarIso(at, meta);
    openSyncBrief(at, meta);
  }

  let syncBriefBound = false;
  let syncBriefExpanded = false;
  let syncBriefMeta = null;

  function deskAutoOn() {
    const data = lastDeskSnapshot || {};
    const scope = deskScope();
    if (scope === "positional") return !!positionalAutoFlag(data);
    if (scope === "brm") return !!brmAutoFlag(data);
    return !!rangeAutoOn(data);
  }

  function syncBriefTitle(kind, peer, text) {
    const k = String(kind || "").toUpperCase();
    if (k === "RI_LAGS" || k.indexOf("RI_LAG") >= 0) {
      return "RI отстаёт от нефти";
    }
    if (k === "RI_DIVERGE" || k === "RI_HOUR_AGAINST" || k === "RI_AGAINST_BR") {
      return "RI не с нефтью";
    }
    if (k === "OIL_FX_SPLIT" || k === "OIL_SPLIT") return "Нефть и Si разошлись";
    if (k === "VOL_ANOMALY") return "Объём часа необычный";
    if (k === "RANGE_ANOMALY") return "Ход бара необычный";
    if (k === "SI_LEADS" || k === "BRM_LEADS") return "Si сильнее нефти";
    if (k === "ALIGNED") return "Рынок согласован";
    if (peer) return "Расхождение · " + peer;
    return (text || "Расхождение").slice(0, 64);
  }

  function syncBriefLead(kind) {
    const k = String(kind || "").toUpperCase();
    if (k === "RI_LAGS") {
      return "Нефть уже ушла, индекс почти стоит. Это фон к решению, не команда «входи» или «выходи».";
    }
    if (k === "RI_DIVERGE" || k === "RI_HOUR_AGAINST") {
      return "Широкий рынок спорит с нефтью. Ход по BR может быть локальным — смотрим осторожнее.";
    }
    if (k === "OIL_FX_SPLIT" || k === "OIL_SPLIT") {
      return "Нефть и доллар (Si) смотрят в разные стороны — кросс-актив без единой картины.";
    }
    if (k === "VOL_ANOMALY" || k === "RANGE_ANOMALY") {
      return "Сейчас час выглядит иначе, чем обычно в это же время. Имеет смысл проверить, кто давит в стакане и ленте.";
    }
    if (k === "ALIGNED") {
      return "Нефть и широкий рынок сегодня в одну сторону — контекст спокойнее, но вход всё равно по чеклисту.";
    }
    return "Короткий контекст к кадру решения. Разбор — по кнопке ниже.";
  }

  function syncBriefWhatHappened(kind, text) {
    const k = String(kind || "").toUpperCase();
    if (k === "RI_LAGS") {
      return "За последний час нефть (BR) сделала заметный ход, а RI (индекс RTS) почти не сдвинулся. "
        + "Рынок «в целом» ещё не подтвердил нефтяной импульс.";
    }
    if (k === "RI_DIVERGE" || k === "RI_HOUR_AGAINST") {
      return "Нефть и RI идут в разные стороны (день или час). Давление по BR не поддержано широким рынком.";
    }
    if (k === "OIL_FX_SPLIT" || k === "OIL_SPLIT") {
      return "BR и Si за день разошлись по знаку хода. Нефтяной импульс и валютный фон не совпадают.";
    }
    if (k === "VOL_ANOMALY") {
      return text || "Объём текущего часа сильно отличается от медианы таких же часов раньше.";
    }
    if (k === "RANGE_ANOMALY") {
      return text || "Размах бара необычен для этого часа — волатильность не как обычно.";
    }
    if (k === "SI_LEADS" || k === "BRM_LEADS") {
      return "За час Si сильнее BR — валютный ход опережает нефть. Это фон, не сигнал входа.";
    }
    if (k === "ALIGNED") {
      return text || "Нефть, мини и RI сегодня в одну сторону.";
    }
    return text || "На срезе видно расхождение между инструментами или нормой часа.";
  }

  function syncBriefWhatYouDo(kind, anomaly) {
    const k = String(kind || "").toUpperCase();
    let core = "Не ловите середину хода «потому что аномалия». Смотрите кадр решения и полку: "
      + "есть ли сетап по чеклисту. При желании включите профиль ленты на отмеченной свече — кто купил/продал.";
    if (k === "RI_LAGS" || k === "RI_DIVERGE" || k === "RI_HOUR_AGAINST") {
      core = "Не догоняйте нефть только потому, что она уже ушла. Дождитесь либо подтяжки RI, "
        + "либо своего сетапа на полке (касание + подтверждение). Профиль ленты на свече — чтобы увидеть, "
        + "была ли агрессия или тонкий ход.";
    } else if (k === "VOL_ANOMALY" || k === "RANGE_ANOMALY") {
      core = "Сверьте со стаканом и профилем ленты: аномальна ли лента у полки, или просто «тихий/шумный» час. "
        + "Вход только если чеклист собран.";
    } else if (!anomaly) {
      core = "Это спокойный фон. Действуйте по кадру и чеклисту как обычно.";
    }
    return core;
  }

  function syncBriefAutoBlock(kind, autoOn, live) {
    if (!autoOn) {
      return "Автоторговля выключена: робот только показывает решение. Вход/пропуск — ваше. "
        + "Аномалия не выставляет и не отменяет заявки сама.";
    }
    const liveBit = live
      ? "Сейчас контур боевой — будьте особенно внимательны."
      : "Сейчас песочница (бумага): робот сам может выставить/вести сетку по чеклисту.";
    return liveBit + " Аномалия — не стоп-кран и не «жми market». "
      + "Робот по-прежнему ждёт правила playbook (полка, микро, сессия). "
      + "Если контекст не устраивает — выключите авто.";
  }

  function syncBriefRobotWait(posture, why) {
    const p = String(posture || "SCANNING").toUpperCase();
    if (p === "WAITING_FILL") {
      return "Робот ждёт исполнения: лимитки/сетка уже в работе. Аномалия не отменяет заявки — "
        + "ждём касание цены. Следите за кадром и статусом «ждёт».";
    }
    if (p === "WATCHING_ZONE") {
      return "Робот смотрит зону: сторона и полка есть, ждёт подход цены и подтверждение (бар/кластер/микро). "
        + "Пока RI отстаёт или спорит — чаще остаётся в ожидании, а не в середине хода.";
    }
    if (p === "IN_TRADE") {
      return "Робот уже в сделке: ведёт стоп/тейк по правилам. Аномалия — фон, не новая команда входа.";
    }
    if (p === "NOT_IN_TRADE") {
      return "Робот не в сделке / пропускает: чеклист или сессия не дают вход. Аномалия объясняет фон пропуска.";
    }
    const whyBit = why ? (" Сейчас в кадре: «" + String(why).slice(0, 120) + "».") : "";
    return "Робот сканирует / ждёт сетап." + whyBit
      + " Пока нет касания полки и микро-подтверждения — новых входов нет.";
  }

  function buildSyncBriefHtml(meta) {
    const data = lastDeskSnapshot || {};
    const sit = data.situation || {};
    const kind = (meta && meta.kind) || "";
    const text = (meta && meta.text) || "";
    const anomaly = !!(meta && meta.anomaly);
    const autoOn = deskAutoOn();
    const live = !!(sit.liveExecution || data.liveExecution);
    const posture = sit.posture || data.posture || "SCANNING";
    const why = sit.why || data.summary || "";
    return ""
      + "<section class='signal-sync-brief-sec'><h4>Что случилось</h4><p>"
      + escHtml(syncBriefWhatHappened(kind, text)) + "</p></section>"
      + "<section class='signal-sync-brief-sec'><h4>Что делать вам</h4><p>"
      + escHtml(syncBriefWhatYouDo(kind, anomaly)) + "</p></section>"
      + "<section class='signal-sync-brief-sec'><h4>Если автоторговля</h4><p>"
      + escHtml(syncBriefAutoBlock(kind, autoOn, live)) + "</p></section>"
      + "<section class='signal-sync-brief-sec'><h4>Что ждёт робот</h4><p>"
      + escHtml(syncBriefRobotWait(posture, why)) + "</p></section>";
  }

  function bindSyncBrief() {
    if (syncBriefBound) return;
    const gate = $("signal-sync-brief");
    if (!gate) return;
    syncBriefBound = true;
    gate.querySelectorAll("[data-sync-brief-close]").forEach(function (el) {
      el.addEventListener("click", closeSyncBrief);
    });
    const expand = $("signal-sync-brief-expand");
    if (expand) {
      expand.addEventListener("click", function () {
        syncBriefExpanded = true;
        const body = $("signal-sync-brief-body");
        if (body) {
          body.hidden = false;
          body.innerHTML = buildSyncBriefHtml(syncBriefMeta || {});
        }
        expand.hidden = true;
        const fpBtn = $("signal-sync-brief-fp");
        if (fpBtn) fpBtn.hidden = false;
      });
    }
    const fpBtn = $("signal-sync-brief-fp");
    if (fpBtn) {
      fpBtn.addEventListener("click", function () {
        const tool = $("tool-footprint");
        if (tool && !tool.classList.contains("is-active")) {
          tool.click();
        }
        closeSyncBrief();
      });
    }
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && gate && !gate.hidden) closeSyncBrief();
    });
  }

  function openSyncBrief(at, meta) {
    bindSyncBrief();
    const gate = $("signal-sync-brief");
    if (!gate) return;
    syncBriefMeta = meta || {};
    syncBriefExpanded = false;
    const title = $("signal-sync-brief-title");
    const lead = $("signal-sync-brief-lead");
    const body = $("signal-sync-brief-body");
    const expand = $("signal-sync-brief-expand");
    const fpBtn = $("signal-sync-brief-fp");
    if (title) {
      title.textContent = syncBriefTitle(
        syncBriefMeta.kind, syncBriefMeta.peer, syncBriefMeta.text);
    }
    if (lead) lead.textContent = syncBriefLead(syncBriefMeta.kind);
    if (body) {
      body.hidden = true;
      body.innerHTML = "";
    }
    if (expand) expand.hidden = false;
    if (fpBtn) fpBtn.hidden = true;
    gate.hidden = false;
    gate.setAttribute("aria-hidden", "false");
    const dialog = gate.querySelector(".signal-sync-brief-modal");
    if (dialog && dialog.focus) {
      try { dialog.focus(); } catch (_) {}
    }
  }

  function closeSyncBrief() {
    const gate = $("signal-sync-brief");
    if (!gate) return;
    gate.hidden = true;
    gate.setAttribute("aria-hidden", "true");
    syncBriefExpanded = false;
  }

  function seekChartToBarIso(iso, meta) {
    if (!chart || !iso) return;
    const sec = toChartTime(iso);
    if (sec == null) return;
    const times = barTimesSorted();
    const target = times.length ? nearestBarTime(sec) : sec;
    // No zoom — small chart pane; only skull + dashed vline.
    const rail = ensureDeskTimelineRail();
    if (rail && typeof rail.highlightAt === "function") {
      const peer = (meta && meta.peer) || "";
      const text = (meta && meta.text) || "";
      const kind = (meta && meta.kind) || "SYNC_ANOMALY";
      const isFact = kind === "DF_FACT" || kind === "FACT";
      rail.highlightAt(target, {
        kind: kind,
        color: (meta && meta.color) || (isFact ? "#c4a35a" : "#dc2626"),
        text: (meta && meta.mark) || (isFact ? "·" : "!"),
        title: (meta && meta.title)
          || (isFact ? "Факт кадра" : (peer ? ("Аномалия · " + peer) : "Аномалия")),
        detail: text || iso
      });
    }
  }

  /** Click DF / journal fact → chart zone / price line / DOM / sync pin. */
  let factFocusState = null;
  let factFocusLines = [];

  function parseFactPriceRange(text) {
    const m = String(text || "").match(
      /(\d+(?:[.,]\d+)?)\s*[–—\-]\s*(\d+(?:[.,]\d+)?)/
    );
    if (!m) return null;
    const a = Number(String(m[1]).replace(",", "."));
    const b = Number(String(m[2]).replace(",", "."));
    if (!isFinite(a) || !isFinite(b)) return null;
    return { lo: Math.min(a, b), hi: Math.max(a, b) };
  }

  function parseFactPrice(text) {
    const s = String(text || "");
    const near = s.match(/(?:около|POC|полка|уровн\w*)\s+(\d+(?:[.,]\d+)?)/i);
    if (near) {
      const v = Number(String(near[1]).replace(",", "."));
      if (isFinite(v) && v > 0) return v;
    }
    const nums = s.match(/\d+(?:[.,]\d+)?/g) || [];
    for (let i = nums.length - 1; i >= 0; i--) {
      const v = Number(String(nums[i]).replace(",", "."));
      if (isFinite(v) && v >= 1) return v;
    }
    return null;
  }

  function clearFactFocusLines() {
    if (!candleSeries) {
      factFocusLines = [];
      return;
    }
    factFocusLines.forEach(function (l) {
      try { candleSeries.removePriceLine(l); } catch (_) {}
    });
    factFocusLines = [];
  }

  function addFactFocusLine(price, title, color) {
    if (!candleSeries || !(price > 0)) return;
    try {
      const line = candleSeries.createPriceLine({
        price: price,
        color: color || "#c4a35a",
        lineWidth: 2,
        lineStyle: 0,
        axisLabelVisible: false,
        title: ""
      });
      factFocusLines.push(line);
    } catch (_) {}
  }

  function clearFactFocusVisuals() {
    if (factFocusState && factFocusState.timer) {
      clearTimeout(factFocusState.timer);
    }
    factFocusState = null;
    curtainFocusPx = null;
    clearFactFocusLines();
    document.querySelectorAll(".is-df-focus").forEach(function (el) {
      el.classList.remove("is-df-focus");
    });
    const rail = ensureDeskTimelineRail();
    if (rail && typeof rail.clearHighlight === "function") {
      try { rail.clearHighlight(); } catch (_) {}
    }
  }

  function flashDomTopLevels() {
    const body = $("signal-dom-body");
    if (!body) return;
    body.querySelectorAll(".dom-row.is-df-focus").forEach(function (el) {
      el.classList.remove("is-df-focus");
    });
    const asks = Array.prototype.slice.call(body.querySelectorAll(".dom-row.dom-ask"));
    const bids = Array.prototype.slice.call(body.querySelectorAll(".dom-row.dom-bid"));
    asks.slice(-5).forEach(function (el) { el.classList.add("is-df-focus"); });
    bids.slice(0, 5).forEach(function (el) { el.classList.add("is-df-focus"); });
    try { centerDomOnSpread(body); } catch (_) {}
    const first = body.querySelector(".dom-row.is-df-focus");
    if (first && first.scrollIntoView) {
      try { first.scrollIntoView({ block: "nearest" }); } catch (_) {}
    }
    body.classList.add("is-df-focus-host");
    setTimeout(function () { body.classList.remove("is-df-focus-host"); }, 1200);
  }

  /** Highlight live DOM rows near snapshot prices; draw chart lines for snap best bid/ask. */
  function flashDomFromSnap(domSnap) {
    if (!domSnap || typeof domSnap !== "object") {
      flashDomTopLevels();
      return;
    }
    clearFactFocusLines();
    const prices = [];
    (domSnap.bids || []).forEach(function (lv) {
      const p = Number(lv && lv.p);
      if (p > 0) prices.push(p);
    });
    (domSnap.asks || []).forEach(function (lv) {
      const p = Number(lv && lv.p);
      if (p > 0) prices.push(p);
    });
    const bestBid = Number(domSnap.bestBid);
    const bestAsk = Number(domSnap.bestAsk);
    if (bestBid > 0) addFactFocusLine(bestBid, "спрос в стакане·кадр", "#15803d");
    if (bestAsk > 0) addFactFocusLine(bestAsk, "предложение в стакане·кадр", "#b91c1c");
    const body = $("signal-dom-body");
    if (!body || !prices.length) {
      if (!prices.length) flashDomTopLevels();
      return;
    }
    body.querySelectorAll(".dom-row.is-df-focus").forEach(function (el) {
      el.classList.remove("is-df-focus");
    });
    let hit = 0;
    body.querySelectorAll(".dom-row[data-px]").forEach(function (row) {
      const px = Number(row.getAttribute("data-px"));
      if (!(px > 0)) return;
      for (let i = 0; i < prices.length; i++) {
        if (Math.abs(px - prices[i]) <= Math.max(px * 0.0003, 0.02)) {
          row.classList.add("is-df-focus");
          hit += 1;
          break;
        }
      }
    });
    if (!hit) {
      flashDomTopLevels();
      return;
    }
    try { centerDomOnSpread(body); } catch (_) {}
    const first = body.querySelector(".dom-row.is-df-focus");
    if (first && first.scrollIntoView) {
      try { first.scrollIntoView({ block: "nearest" }); } catch (_) {}
    }
    body.classList.add("is-df-focus-host");
    setTimeout(function () { body.classList.remove("is-df-focus-host"); }, 1200);
  }

  function zoneFromSnap(snap, preferBot) {
    if (!snap) return null;
    const top = snap.zoneTop;
    const bot = snap.zoneBottom;
    if (preferBot && bot) return bot;
    if (!preferBot && top) return top;
    return top || bot || null;
  }

  function flashZoneBandsForFocus() {
    const ov = $("signal-zone-overlay");
    if (!ov || !factFocusState) return;
    const lo = factFocusState.lo;
    const hi = factFocusState.hi;
    ov.querySelectorAll(".signal-zone-band").forEach(function (band) {
      band.classList.remove("is-df-focus");
      if (!(lo > 0) || !(hi > 0)) {
        band.classList.add("is-df-focus");
        return;
      }
      const label = (band.querySelector(".signal-zone-label") || {}).textContent || "";
      const range = parseFactPriceRange(label);
      if (range && Math.abs(range.lo - lo) < 0.05 && Math.abs(range.hi - hi) < 0.05) {
        band.classList.add("is-df-focus");
      } else if (!range) {
        band.classList.add("is-df-focus");
      }
    });
  }

  function flashProfilePoc(px) {
    if (!(px > 0)) return;
    document.querySelectorAll(".signal-profile-row.is-poc, .charts-profile-row.is-poc, .is-poc")
      .forEach(function (el) {
        el.classList.add("is-df-focus");
      });
  }

  function flashElBrief(el) {
    if (!el) return;
    el.classList.add("is-df-focus");
    setTimeout(function () { el.classList.remove("is-df-focus"); }, 1600);
  }

  function openSyncPanelForFact() {
    if (!syncPanelOpen) {
      syncPanelOpen = true;
      try { localStorage.setItem("trinity.df.syncOpen", "1"); } catch (_) {}
      paintSyncPanel(syncContextCache);
    }
  }

  function openCapitalPanelForFact() {
    if (!capitalPanelOpen) {
      capitalPanelOpen = true;
      try { localStorage.setItem("trinity.df.capitalOpen", "1"); } catch (_) {}
      paintCapitalPanel(capitalWeightsCache);
    }
  }

  function repaintFactFocusLines() {
    if (!factFocusState || !factFocusState.lines || !factFocusState.lines.length) return;
    clearFactFocusLines();
    factFocusState.lines.forEach(function (ln) {
      addFactFocusLine(ln.price, ln.title, ln.color);
    });
    if (factFocusState.source === "shelf") flashZoneBandsForFocus();
    if (factFocusState.source === "poc" && factFocusState.lines[0]) {
      flashProfilePoc(factFocusState.lines[0].price);
    }
  }

  function reapplyFactFocusAfterPaint() {
    if (!factFocusState) return;
    if (factFocusState.source === "dom") {
      if (factFocusState.domSnap) flashDomFromSnap(factFocusState.domSnap);
      else flashDomTopLevels();
    } else {
      repaintFactFocusLines();
    }
    if (factFocusState.source === "curtain" && factFocusState.px > 0) {
      flashDomPrice(factFocusState.px, false);
    }
  }

  function escAttr(t) {
    return escHtml(t).replace(/"/g, "&quot;");
  }

  function flashDomPrice(px, scroll) {
    const body = $("signal-dom-body");
    if (!body || !(px > 0)) return;
    body.querySelectorAll(".dom-row.is-df-focus").forEach(function (el) {
      el.classList.remove("is-df-focus");
    });
    let hit = null;
    let bestD = Infinity;
    body.querySelectorAll(".dom-row[data-px]").forEach(function (row) {
      const p = Number(row.getAttribute("data-px"));
      if (!(p > 0)) return;
      const d = Math.abs(p - px);
      if (d < bestD) {
        bestD = d;
        hit = row;
      }
    });
    if (!hit || bestD > 0.02) return;
    hit.classList.add("is-df-focus");
    if (scroll !== false && hit.scrollIntoView) {
      try { hit.scrollIntoView({ block: "nearest" }); } catch (_) {}
    }
  }

  function curtainAbsorbNums(data) {
    const curtain = curtainBag(data) || {};
    const sit = (data && data.situation) || {};
    const hunt = huntBag(data);
    const cluster = sit.cluster || {};
    const delta = Number(
      hunt.delta != null ? hunt.delta
        : (cluster.delta != null ? cluster.delta : NaN)
    );
    const lots = curtain.absorptionLots != null
      ? Number(curtain.absorptionLots)
      : Number(hunt.largePrintLots != null ? hunt.largePrintLots
        : (cluster.largePrintLots != null ? cluster.largePrintLots : NaN));
    return { delta: delta, lots: lots };
  }

  function curtainProofRu(kind, curtain, data, row) {
    const c = curtain || {};
    const bits = [];
    if (kind === "iceberg") {
      bits.push("Класс: прокси, не номер заявки");
      const src = String((row && row.iceSource) || c.icebergSource || "");
      if (src) {
        bits.push(src.replace("TAPE_BOOK", "лента+стакан").replace("TAPE", "лента").replace("DOM", "стакан"));
      }
      const tape = c.tapeIceberg || {};
      const traded = row && row.tradedLots != null ? row.tradedLots : tape.tradedLots;
      const drop = row && row.bookDropLots != null ? row.bookDropLots : tape.bookDropLots;
      const nowLots = row && row.bookLotsNow != null ? row.bookLotsNow : tape.bookLotsNow;
      if (traded != null && isFinite(Number(traded))) bits.push("лента " + Math.round(Number(traded)) + "л");
      if (drop != null && isFinite(Number(drop))) bits.push("стакан −" + Math.round(Number(drop)) + "л");
      if (nowLots != null && isFinite(Number(nowLots))) bits.push("сейчас " + Math.round(Number(nowLots)) + "л");
      else if (c.wallLots != null) bits.push("стена " + Math.round(Number(c.wallLots)) + "л");
    } else if (kind === "holds") {
      bits.push("Класс: стена в агрегированном стакане");
      if (c.wallLots != null) bits.push(Math.round(Number(c.wallLots)) + "л");
      if (c.wallSide) bits.push(String(c.wallSide).toLowerCase());
    } else if (kind === "pulled") {
      bits.push("Класс: стену сняли со стакана");
      if (c.wallSide) bits.push(String(c.wallSide).toLowerCase());
    } else if (kind === "absorb") {
      bits.push("Класс: поглощение по ленте и дельте");
      const nums = curtainAbsorbNums(data);
      const dlt = row && row.absorbDelta != null ? Number(row.absorbDelta) : nums.delta;
      const lots = row && row.absorbLots != null ? Number(row.absorbLots) : nums.lots;
      if (isFinite(dlt)) bits.push("Δ" + (dlt >= 0 ? "+" : "") + Math.round(dlt));
      if (isFinite(lots)) bits.push(Math.round(lots) + "л");
      if (c.absorptionSide === "BUY") bits.push("спрос держит");
      else if (c.absorptionSide === "SELL") bits.push("предложение держит");
    } else {
      bits.push("Класс: уровень ширмы");
    }
    if (c.nowRu) bits.push(String(c.nowRu).replace(/^Прямо сейчас:\s*/i, ""));
    return bits.join(" · ");
  }

  let curtainEvidenceBound = false;

  function bindCurtainEvidence() {
    if (curtainEvidenceBound) return;
    const board = $("signal-curtain-board");
    if (!board) return;
    curtainEvidenceBound = true;
    board.addEventListener("click", function (ev) {
      const el = ev.target && ev.target.closest
        ? ev.target.closest("[data-curtain-kind][data-px]")
        : null;
      if (!el || !board.contains(el)) return;
      focusCurtainEvidence(el);
    });
  }

  function footprintTimeNearPrice(preferPx, aroundSec) {
    const keys = Object.keys(footprintByTime).map(Number).filter(function (t) { return isFinite(t); });
    if (!keys.length) return null;
    const tol = 0.015;
    let best = null;
    let bestD = Infinity;
    keys.forEach(function (t) {
      const fb = footprintByTime[t];
      const levels = (fb && fb.levels) || [];
      let hit = preferPx == null;
      if (preferPx != null) {
        for (let i = 0; i < levels.length; i++) {
          if (finitePrice(levels[i].price) && Math.abs(Number(levels[i].price) - preferPx) <= tol) {
            hit = true;
            break;
          }
        }
      } else if (!levels.length) {
        hit = false;
      }
      if (!hit) return;
      const d = aroundSec == null ? -t : Math.abs(t - aroundSec);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    });
    return best;
  }

  function revealFootprintBar(iso, preferPx) {
    let sec = iso ? toChartTime(iso) : null;
    if (sec != null) sec = nearestBarTime(sec);
    else {
      const times = barTimesSorted();
      sec = times.length ? times[times.length - 1] : null;
    }
    const px = preferPx != null && isFinite(Number(preferPx)) ? Number(preferPx) : null;
    const fbSec = footprintTimeNearPrice(px, sec);
    if (fbSec != null) sec = nearestBarTime(fbSec) || fbSec;
    if (sec == null) return;
    // One inspected bar at a time: earlier history clicks must not stack columns on top of each other.
    fpPinned = [sec];
    fpRangeFrom = null;
    fpRangeTo = null;
    fpSelected = false;
    fpAnchor = null;
    scrollChartToBarSec(sec);
    layoutFootprint();
  }

  function showCurtainProof(text) {
    const el = $("signal-curtain-proof");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function focusCurtainEvidence(el) {
    if (!el) return;
    const kind = el.getAttribute("data-curtain-kind") || "";
    const px = Number(el.getAttribute("data-px"));
    if (!(px > 0)) return;
    const at = el.getAttribute("data-at") || lastBarIso();
    const proof = el.getAttribute("data-proof")
      || curtainProofRu(kind, curtainBag(lastDeskSnapshot), lastDeskSnapshot, null);
    clearFactFocusVisuals();
    curtainFocusPx = px;
    const board = $("signal-curtain-board");
    if (board) {
      board.querySelectorAll(".is-on").forEach(function (n) { n.classList.remove("is-on"); });
    }
    el.classList.add("is-on");
    const title = kind === "iceberg" ? "айсберг"
      : (kind === "absorb" ? "поглощение"
        : (kind === "pulled" ? "спуф" : "стена"));
    const color = kind === "absorb" ? "#0f766e" : (kind === "pulled" ? "#475569" : "#c2410c");
    factFocusState = {
      source: "curtain",
      px: px,
      lines: [{ price: px, title: title, color: color }],
      barIso: at || null
    };
    repaintFactFocusLines();
    flashDomPrice(px, true);
    if (at) {
      seekChartToBarIso(at, {
        kind: "CURTAIN",
        color: color,
        mark: "·",
        title: title,
        text: proof
      });
    }
    revealFootprintBar(at, px);
    showCurtainProof(proof + (at ? (" " + frameOutcomeRu(at)) : ""));
    setChartExpanded(true);
    factFocusState.timer = setTimeout(function () {
      clearFactFocusVisuals();
      curtainFocusPx = null;
      if (board) board.querySelectorAll(".is-on").forEach(function (n) { n.classList.remove("is-on"); });
    }, 20000);
  }

  function lastBarIso() {
    const b = lastBarsRaw && lastBarsRaw.length ? lastBarsRaw[lastBarsRaw.length - 1] : null;
    return b && b.time ? String(b.time) : "";
  }

  function bindBookChangesUi() {
    const list = $("signal-book-changes");
    if (!list || list.dataset.bound === "1") return;
    list.dataset.bound = "1";
    list.addEventListener("click", function (ev) {
      const row = ev.target && ev.target.closest ? ev.target.closest("[data-px]") : null;
      if (!row) return;
      const px = Number(row.getAttribute("data-px"));
      if (!(px > 0)) return;
      clearFactFocusVisuals();
      factFocusState = {
        source: "curtain",
        px: px,
        lines: [{ price: px, title: "стакан", color: "#c4a35a" }]
      };
      repaintFactFocusLines();
      flashDomPrice(px, true);
    });
  }

  function paintBookChanges(payload) {
    const list = $("signal-book-changes");
    const meta = $("signal-book-changes-meta");
    if (!list) return;
    bindBookChangesUi();
    if (meta) {
      meta.textContent = "";
      meta.hidden = true;
    }
    const rows = payload && Array.isArray(payload.changes) ? payload.changes : [];
    if (!rows.length) {
      const samples = payload && payload.samples != null ? Number(payload.samples) : 0;
      list.innerHTML = "<div class=\"signal-book-changes-empty\">"
        + (samples < 2
          ? "срезы стакана ещё собираются"
          : "за последние минуты крупных сдвигов нет")
        + "</div>";
      return;
    }
    list.innerHTML = rows.map(function (r) {
      const side = String(r.side || "").toUpperCase();
      const kind = String(r.kind || "").toLowerCase();
      let t = "";
      if (r.at) {
        try {
          t = new Date(r.at).toLocaleTimeString("ru-RU", {
            hour: "2-digit", minute: "2-digit", second: "2-digit",
            timeZone: "Europe/Moscow"
          });
        } catch (_) { t = ""; }
      }
      const px = Number(r.price);
      const q0 = r.qtyBefore != null ? Math.round(Number(r.qtyBefore)) : "";
      const q1 = r.qtyAfter != null ? Math.round(Number(r.qtyAfter)) : "";
      return "<div class=\"signal-book-change is-" + (side === "ASK" ? "ask" : "bid")
        + (kind ? (" is-" + kind) : "") + "\" data-px=\"" + (isFinite(px) ? px.toFixed(2) : "") + "\">"
        + "<span>" + escHtml(t) + "</span>"
        + "<span>" + escHtml(side === "ASK" ? "предложение" : "спрос") + "</span>"
        + "<span>" + (isFinite(px) ? px.toFixed(2) : "—") + "</span>"
        + "<span>" + escHtml(r.labelRu || kind) + " · " + q0 + "→" + q1 + "</span>"
        + "</div>";
    }).join("");
  }

  function bindBookSessionUi() {
    const list = $("signal-book-session");
    if (!list || list.dataset.bound === "1") return;
    list.dataset.bound = "1";
    list.addEventListener("click", function (ev) {
      const row = ev.target && ev.target.closest ? ev.target.closest("[data-px]") : null;
      if (!row) return;
      const px = Number(row.getAttribute("data-px"));
      if (!(px > 0)) return;
      clearFactFocusVisuals();
      factFocusState = {
        source: "curtain",
        px: px,
        lines: [{ price: px, title: "сессия", color: "#c4a35a" }]
      };
      repaintFactFocusLines();
      flashDomPrice(px, true);
    });
  }

  function paintBookSession(payload) {
    const list = $("signal-book-session");
    const meta = $("signal-book-session-meta");
    const head = list && list.previousElementSibling;
    if (!list) return;
    list.hidden = false;
    if (head) head.hidden = false;
    bindBookSessionUi();
    const samples = payload && payload.samples != null ? Number(payload.samples) : 0;
    if (meta) {
      meta.textContent = samples > 0 ? ("срезов " + samples) : "";
      meta.hidden = !(samples > 0);
    }
    const walls = payload && Array.isArray(payload.walls) ? payload.walls : [];
    if (!walls.length) {
      list.innerHTML = "<div class=\"signal-book-changes-empty\">"
        + (samples ? "за сессию крупных стен пока нет" : "след сессии ещё собирается")
        + "</div>";
      return;
    }
    list.innerHTML = walls.map(function (w) {
      const side = String(w.side || "").toUpperCase();
      const px = Number(w.price);
      return "<div class=\"signal-book-change is-" + (side === "ASK" ? "ask" : "bid")
        + "\" data-px=\"" + (isFinite(px) ? px.toFixed(2) : "") + "\">"
        + "<span>" + escHtml(side === "ASK" ? "предложение" : "спрос") + "</span>"
        + "<span>" + (isFinite(px) ? px.toFixed(2) : "—") + "</span>"
        + "<span>" + Math.round(Number(w.maxLots) || 0) + "л</span>"
        + "<span>" + escHtml(w.statusRu || w.status || "") 
        + (w.refills ? (" · пополн. " + w.refills) : "")
        + "</span></div>";
    }).join("");
  }

  let bookSessionInFlight = false;
  let bookSessionAt = 0;
  let bookSessionQuery = "";
  function hideBookSession() {
    const list = $("signal-book-session");
    const head = list && list.previousElementSibling;
    if (list) list.hidden = true;
    if (head) head.hidden = true;
  }

  async function loadBookSession(force) {
    const list = $("signal-book-session");
    if (!list || bookSessionInFlight) return;
    const query = deskInstrumentQuery();
    if (!force && query === bookSessionQuery && Date.now() - bookSessionAt < 25000) return;
    bookSessionInFlight = true;
    try {
      const res = await fetch("/api/marketdata/book-session" + query, {
        headers: { Accept: "application/json" }
      });
      if (!res.ok) {
        list.innerHTML = "<div class=\"signal-book-changes-empty\">след сессии HTTP " + res.status + "</div>";
        return;
      }
      bookSessionAt = Date.now();
      bookSessionQuery = query;
      const payload = await res.json();
      const want = decodeURIComponent((query.split("instrument=")[1] || "")).toUpperCase();
      const got = String((payload && payload.instrumentId) || "").toUpperCase();
      if (want && got && instrumentFamily(want) !== instrumentFamily(got)) {
        paintBookSession({ samples: 0, walls: [] });
        return;
      }
      paintBookSession(payload);
    } catch (_) {
      if (!list.querySelector(".signal-book-change")) {
        list.innerHTML = "<div class=\"signal-book-changes-empty\">нет следа сессии</div>";
      }
    } finally {
      bookSessionInFlight = false;
    }
  }

  let bookChangesInFlight = false;
  async function loadBookChanges() {
    const list = $("signal-book-changes");
    if (!list || bookChangesInFlight) return;
    bookChangesInFlight = true;
    try {
      const res = await fetch("/api/marketdata/book-changes" + deskInstrumentQuery(), {
        headers: { Accept: "application/json" }
      });
      if (!res.ok) {
        list.innerHTML = "<div class=\"signal-book-changes-empty\">лента стакана HTTP "
          + res.status + "</div>";
        return;
      }
      paintBookChanges(await res.json());
    } catch (_) {
      if (!list.querySelector(".signal-book-change")) {
        list.innerHTML = "<div class=\"signal-book-changes-empty\">нет ленты стакана</div>";
      }
    } finally {
      bookChangesInFlight = false;
    }
  }

  function frameOutcomeRu(iso) {
    const sec = toChartTime(iso);
    if (sec == null) return "Время кадра не читается.";
    const bars = (lastBarsRaw || []).map(function (b) {
      const t = toChartTime(b && b.time);
      if (t == null || b.close == null || !isFinite(Number(b.close))) return null;
      return { t: t, close: Number(b.close) };
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
    if (!bars.length) return "Свечей на графике ещё нет.";
    let idx = 0;
    let bestD = Math.abs(bars[0].t - sec);
    for (let i = 1; i < bars.length; i++) {
      const d = Math.abs(bars[i].t - sec);
      if (d < bestD) {
        bestD = d;
        idx = i;
      }
    }
    const base = bars[idx].close;
    const pt = deskPointSize(lastDeskInstrument, 0.01) || 0.01;
    let out = "На кадре закрытие " + base.toFixed(2) + ".";
    [3, 6].forEach(function (n) {
      if (idx + n < bars.length) {
        const later = bars[idx + n].close;
        const pts = Math.round((later - base) / pt);
        out += " Через " + n + " свечи " + later.toFixed(2)
          + " (" + (pts >= 0 ? "+" : "") + pts + " пт).";
      } else {
        out += " Через " + n + " свечи следующих баров ещё нет.";
      }
    });
    return out;
  }

  function scrollChartToBarSec(sec) {
    if (!chart || sec == null) return;
    const times = barTimesSorted();
    if (!times.length) return;
    const target = nearestBarTime(sec);
    let idx = times.indexOf(target);
    if (idx < 0) idx = 0;
    followLive = false;
    userPinned = true;
    const follow = $("signal-desk-follow");
    if (follow) follow.checked = false;
    let span = 24;
    try {
      const plotW = chart.timeScale().width() || 0;
      const clustersOn = !!(chartFlow && chartFlow.getShowClusters && chartFlow.getShowClusters());
      if (plotW > 80 && (clustersOn || fpPinned.length)) {
        span = Math.max(6, Math.min(24, Math.floor(plotW / 70)));
      }
    } catch (_) {}
    const before = Math.max(2, Math.floor(span * 0.45));
    let from = Math.max(0, idx - before);
    let to = from + span;
    const end = times.length + 1;
    if (to > end) {
      to = end;
      from = Math.max(0, to - span);
    }
    try {
      chart.timeScale().setVisibleLogicalRange({ from: from, to: to });
    } catch (_) {}
    if (typeof syncGoLiveBtn === "function") {
      try { syncGoLiveBtn(); } catch (_) {}
    }
  }

  function reviewJournalFrame(item) {
    if (!item) return;
    let iso = item.getAttribute("data-bar-time") || "";
    if (!iso) {
      const member = item.querySelector("[data-bar-time]");
      if (member) iso = member.getAttribute("data-bar-time") || "";
    }
    if (iso) {
      seekChartToBarIso(iso, {
        kind: "DF_FACT",
        color: "#c4a35a",
        mark: "·",
        title: "Кадр журнала",
        text: iso
      });
      const sec = toChartTime(iso);
      if (sec != null) scrollChartToBarSec(sec);
      revealFootprintBar(iso);
    }
    let details = null;
    for (let i = 0; i < item.children.length; i++) {
      if (item.children[i].classList
          && item.children[i].classList.contains("signal-df-journal-details")) {
        details = item.children[i];
        break;
      }
    }
    if (!details) return;
    let note = details.querySelector(".signal-df-journal-review");
    if (!note) {
      note = document.createElement("p");
      note.className = "signal-df-journal-review";
      details.appendChild(note);
    }
    note.textContent = frameOutcomeRu(iso);
  }

  function focusDecisionFact(detail, ctx) {
    ctx = ctx || {};
    clearFactFocusVisuals();
    if (!detail) {
      if (window.TrinityDecisionFrame && TrinityDecisionFrame.clearFactActive) {
        TrinityDecisionFrame.clearFactActive(document);
      }
      return;
    }
    const source = String(detail.source || "");
    const frame = detail.frame || ctx.frame
      || (lastDeskSnapshot && lastDeskSnapshot.decisionFrame) || {};
    const snap = detail.marketSnap || frame.marketSnap
      || (ctx.origin === "live" && lastDeskSnapshot && lastDeskSnapshot.decisionFrame
        && lastDeskSnapshot.decisionFrame.marketSnap)
      || null;
    const text = String(detail.text || "");
    const value = detail.value != null ? Number(detail.value) : NaN;
    const barIso = detail.barTime || (snap && snap.barTime) || frame.barTime || frame.asOf || null;
    const lines = [];

    if (source === "shelf") {
      const st = overlayStructure || {};
      let z = null;
      let zFromSnap = false;
      const preferBot = /нижн|bot|BOTTOM/i.test(text);
      const preferTop = /верхн|top|TOP/i.test(text);
      if (snap) {
        if (preferBot) z = zoneFromSnap(snap, true);
        else if (preferTop) z = zoneFromSnap(snap, false);
        else {
          const range = parseFactPriceRange(text);
          if (range && snap.zoneTop && snap.zoneBottom) {
            const mid = (range.lo + range.hi) / 2;
            const topMid = (Number(snap.zoneTop.low) + Number(snap.zoneTop.high)) / 2;
            const botMid = (Number(snap.zoneBottom.low) + Number(snap.zoneBottom.high)) / 2;
            z = Math.abs(mid - topMid) <= Math.abs(mid - botMid) ? snap.zoneTop : snap.zoneBottom;
          } else {
            z = zoneFromSnap(snap, preferBot);
          }
        }
        if (z) zFromSnap = true;
      }
      if (!z) {
        if (preferBot && st.zoneBottom) z = st.zoneBottom;
        else if (preferTop && st.zoneTop) z = st.zoneTop;
        else {
          const range = parseFactPriceRange(text);
          if (range && st.zoneTop && st.zoneBottom) {
            const mid = (range.lo + range.hi) / 2;
            const topMid = (Number(st.zoneTop.low) + Number(st.zoneTop.high)) / 2;
            const botMid = (Number(st.zoneBottom.low) + Number(st.zoneBottom.high)) / 2;
            z = Math.abs(mid - topMid) <= Math.abs(mid - botMid) ? st.zoneTop : st.zoneBottom;
          } else if (range && st.zoneTop) z = st.zoneTop;
          else z = st.zoneTop || st.zoneBottom;
        }
      }
      if (z && finitePrice(Number(z.low)) && finitePrice(Number(z.high))) {
        const tag = zFromSnap ? "полка·кадр" : "полка";
        lines.push({ price: Number(z.high), title: tag + "↑", color: "#7c3aed" });
        lines.push({ price: Number(z.low), title: tag + "↓", color: "#7c3aed" });
        factFocusState = { source: source, lines: lines, lo: Number(z.low), hi: Number(z.high), barIso: barIso };
      } else {
        const range = parseFactPriceRange(text);
        if (range) {
          lines.push({ price: range.hi, title: "полка↑", color: "#7c3aed" });
          lines.push({ price: range.lo, title: "полка↓", color: "#7c3aed" });
          factFocusState = { source: source, lines: lines, lo: range.lo, hi: range.hi, barIso: barIso };
        }
      }
      if (factFocusState) {
        repaintFactFocusLines();
        flashZoneBandsForFocus();
      }
    } else if (source === "poc") {
      const snapPoc = snap && snap.poc != null ? Number(snap.poc) : NaN;
      const px = (snapPoc > 0) ? snapPoc
        : ((isFinite(value) && value > 0) ? value : parseFactPrice(text));
      if (px > 0) {
        lines.push({ price: px, title: (snapPoc > 0) ? "POC·кадр" : "POC", color: "#ca8a04" });
        factFocusState = { source: source, lines: lines, barIso: barIso };
        repaintFactFocusLines();
        flashProfilePoc(px);
      }
    } else if (source === "dom") {
      const keep = [];
      const domSnap = (snap && snap.dom && typeof snap.dom === "object") ? snap.dom : null;
      if (domSnap) {
        if (Number(domSnap.bestBid) > 0) {
          keep.push({ price: Number(domSnap.bestBid), title: "спрос в стакане·кадр", color: "#15803d" });
        }
        if (Number(domSnap.bestAsk) > 0) {
          keep.push({ price: Number(domSnap.bestAsk), title: "предложение в стакане·кадр", color: "#b91c1c" });
        }
      }
      factFocusState = { source: source, lines: keep, barIso: barIso, domSnap: domSnap };
      if (domSnap) flashDomFromSnap(domSnap);
      else flashDomTopLevels();
    } else if (source === "delta" || source === "cluster" || source === "footprint") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#c4a35a",
          mark: "·",
          title: sourceRuFact(source),
          text: text
        });
      }
      if (source === "cluster" || source === "shelf") {
        flashZoneBandsForFocus();
      }
    } else if (source === "sync") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      openSyncPanelForFact();
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#dc2626",
          mark: "!",
          title: "Расхождение",
          text: text
        });
      }
    } else if (source === "leadLag") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      openSyncPanelForFact();
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#0f766e",
          mark: "↔",
          title: "Связка",
          text: text
        });
      }
    } else if (source === "sessionNorm") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      flashElBrief($("signal-brief") || $("signal-desk-brief") || $("decision-frame"));
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#64748b",
          mark: "⏱",
          title: "Норма сессии",
          text: text
        });
      }
    } else if (source === "robot") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      flashElBrief($("decision-frame"));
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#1e293b",
          mark: "R",
          title: "Робот",
          text: text
        });
      }
    } else if (source === "allocator") {
      factFocusState = { source: source, lines: [], barIso: barIso };
      openCapitalPanelForFact();
      flashElBrief($("signal-capital-panel") || $("decision-frame"));
    } else {
      factFocusState = { source: source, lines: [], barIso: barIso };
      if (barIso) {
        seekChartToBarIso(barIso, {
          kind: "DF_FACT",
          color: "#c4a35a",
          mark: "·",
          title: sourceRuFact(source),
          text: text
        });
      }
    }

    if (factFocusState) {
      factFocusState.timer = setTimeout(function () {
        clearFactFocusVisuals();
        if (window.TrinityDecisionFrame && TrinityDecisionFrame.clearFactActive) {
          TrinityDecisionFrame.clearFactActive(document);
        }
      }, 14000);
    }
  }

  function sourceRuFact(src) {
    if (window.TrinityDecisionFrame && TrinityDecisionFrame.sourceRu) {
      return TrinityDecisionFrame.sourceRu(src) || src;
    }
    return src || "факт";
  }

  /** «Только аномалии»: skulls for anomaly events in the last 20 minutes. */
  function refreshSyncAnomalyMarkers() {
    const rail = ensureDeskTimelineRail();
    if (!rail || typeof rail.setAnomalyMarkers !== "function") return;
    if (!syncAnomOnly) {
      rail.setAnomalyMarkers([]);
      return;
    }
    const events = (syncContextCache && syncContextCache.events) || [];
    const times = barTimesSorted();
    const nowSec = times.length ? times[times.length - 1] : Math.floor(Date.now() / 1000);
    const cutoff = nowSec - 20 * 60;
    const byTime = {};
    events.forEach(function (e) {
      if (!e || !e.anomaly) return;
      const sec = toChartTime(e.at);
      if (sec == null || sec < cutoff) return;
      const t = times.length ? nearestBarTime(sec) : sec;
      const key = String(t);
      if (byTime[key]) return;
      byTime[key] = {
        time: t,
        kind: "SYNC_ANOMALY",
        color: "#dc2626",
        text: "!",
        title: e.peer ? ("Аномалия · " + e.peer) : "Аномалия",
        detail: e.text || ""
      };
    });
    rail.setAnomalyMarkers(Object.keys(byTime).map(function (k) { return byTime[k]; }));
  }

  function sparklineSvg(closes, up) {
    const pts = (closes || []).filter(function (v) { return Number.isFinite(Number(v)); })
      .map(Number);
    if (pts.length < 2) {
      return "<svg class='signal-sync-spark-svg' viewBox='0 0 120 36' preserveAspectRatio='none' aria-hidden='true'></svg>";
    }
    let min = pts[0];
    let max = pts[0];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i] < min) min = pts[i];
      if (pts[i] > max) max = pts[i];
    }
    const span = max - min || 1;
    const w = 120;
    const h = 36;
    const pad = 2;
    const n = pts.length;
    const path = pts.map(function (v, i) {
      const x = pad + (i / (n - 1)) * (w - pad * 2);
      const y = pad + (1 - (v - min) / span) * (h - pad * 2);
      return (i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
    }).join(" ");
    const stroke = up ? "#0f766e" : (up === false ? "#b45309" : "#64748b");
    return "<svg class='signal-sync-spark-svg' viewBox='0 0 " + w + " " + h
      + "' preserveAspectRatio='none' aria-hidden='true'>"
      + "<path d='" + path + "' fill='none' stroke='" + stroke
      + "' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/></svg>";
  }

  function paintSyncSparks(ctx) {
    const host = $("signal-sync-sparks");
    if (!host) return;
    const sparks = (ctx && ctx.peerSparks) || [];
    if (!sparks.length) {
      host.innerHTML = "<p class='signal-sync-spark-empty'>Нет ряда peers</p>";
      return;
    }
    host.innerHTML = sparks.map(function (s) {
      const peer = (s && s.peer) || "—";
      const day = s && s.dayPts != null && Number.isFinite(Number(s.dayPts))
        ? Number(s.dayPts) : null;
      const up = day == null ? null : day > 0;
      const dayLbl = day == null ? "—" : ((day > 0 ? "+" : "") + day + " пт");
      const dayCls = day == null ? "" : (day > 0 ? " is-up" : (day < 0 ? " is-down" : ""));
      return "<button type='button' class='signal-sync-spark" + dayCls + "'"
        + " data-sync-peer='" + escHtml(peer) + "'"
        + " title='Разбор контекста · " + escHtml(peer) + "'>"
        + "<header class='signal-sync-spark-head'>"
        + "<span class='signal-sync-spark-peer'>" + escHtml(peer) + "</span>"
        + "<span class='signal-sync-spark-day'>" + escHtml(dayLbl) + "</span>"
        + "</header>"
        + sparklineSvg(s && s.closes, up)
        + "<p class='signal-sync-spark-secid'>" + escHtml((s && s.secid) || "") + "</p>"
        + "</button>";
    }).join("");
  }

  function paintSyncPanel(ctx) {
    bindSyncPanel();
    syncContextCache = ctx || null;
    const panel = $("signal-sync-panel");
    const toggle = $("signal-sync-toggle");
    const body = $("signal-sync-body");
    const list = $("signal-sync-list");
    const meta = $("signal-sync-meta");
    if (!panel || !list) return;
    const events = (ctx && ctx.events) || [];
    const peers = (ctx && ctx.peers) || [];
    const sparks = (ctx && ctx.peerSparks) || [];
    const presetEl = $("signal-sync-preset");
    if (ctx && ctx.preset && (ctx.preset === "oil" || ctx.preset === "index-oil")) {
      syncPreset = ctx.preset;
      if (presetEl && presetEl.value !== syncPreset) presetEl.value = syncPreset;
    }
    // Show panel when there are events or peer sparks (open still reveals sparklines).
    panel.hidden = !ctx || (!events.length && !sparks.length);
    refreshSyncAnomalyMarkers();
    if (panel.hidden) return;
    if (toggle) {
      toggle.setAttribute("aria-pressed", syncPanelOpen ? "true" : "false");
      toggle.classList.toggle("is-active", syncPanelOpen);
    }
    panel.classList.toggle("is-open", syncPanelOpen);
    if (body) body.hidden = !syncPanelOpen;
    const shown = syncAnomOnly
      ? events.filter(function (e) { return e && e.anomaly; })
      : events;
    if (meta) {
      const anomN = events.filter(function (e) { return e && e.anomaly; }).length;
      meta.textContent = (peers.length ? peers.join(" · ") + " · " : "")
        + shown.length + "/" + events.length
        + (anomN ? (" · аномалий " + anomN) : "");
    }
    if (!syncPanelOpen) {
      list.innerHTML = "";
      const sparksEl = $("signal-sync-sparks");
      if (sparksEl) sparksEl.innerHTML = "";
      return;
    }
    paintSyncSparks(ctx);
    if (!shown.length) {
      list.innerHTML = "<li class='signal-sync-empty'>Нет расхождений"
        + (syncAnomOnly ? " (снимите «только аномалии»)" : "") + "</li>";
      return;
    }
    list.innerHTML = shown.map(function (e) {
      const at = e.at || "";
      const t = shortTime(at);
      const cls = e.anomaly ? " is-anomaly" : "";
      return "<li class='signal-sync-item" + cls + "'>"
        + "<button type='button' class='signal-sync-btn' data-sync-at='"
        + escHtml(at) + "' data-sync-text='" + escHtml(e.text || "")
        + "' data-sync-peer='" + escHtml(e.peer || "")
        + "' data-sync-kind='" + escHtml(e.kind || "")
        + "' data-sync-anomaly='" + (e.anomaly ? "1" : "0")
        + "' title='Маркер на графике + короткий разбор'>"
        + "<span class='signal-sync-time'>" + escHtml(t || "—") + "</span>"
        + "<span class='signal-sync-peer'>" + escHtml(e.peer || "") + "</span>"
        + "<span class='signal-sync-text'>" + escHtml(e.text || "") + "</span>"
        + "</button></li>";
    }).join("");
  }

  /** Shared DF journal (Exclusive / positional / BRM — same mount). */
  let dfJournalUi = null;
  let dfJournalKindFetchGen = 0;

  /** Server-side kind filter — desk «все» window is only the newest 40 frames. */
  function loadDecisionFrameKind(kind, done) {
    const gen = ++dfJournalKindFetchGen;
    const q = [];
    const inst = wantedDeskInstrument() || lastDeskInstrument || "";
    const pb = viewPlaybookId();
    if (inst) q.push("instrument=" + encodeURIComponent(inst));
    if (pb && pb !== "both") q.push("playbook=" + encodeURIComponent(pb));
    if (kind) q.push("kind=" + encodeURIComponent(kind));
    q.push("limit=80");
    fetch("/api/trend/decision-frames?" + q.join("&"), {
      headers: { Accept: "application/json" },
      credentials: "include"
    }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (payload) {
      if (gen !== dfJournalKindFetchGen) return;
      if (payload && typeof payload === "object") {
        payload._kindFetch = kind || "";
      }
      done(null, payload);
    }).catch(function (err) {
      if (gen !== dfJournalKindFetchGen) return;
      done(err || new Error("fetch_failed"), null);
    });
  }

  function ensureDfJournalUi() {
    if (dfJournalUi) return dfJournalUi;
    if (!window.TrinityDecisionFrame || typeof TrinityDecisionFrame.mountJournal !== "function") {
      return null;
    }
    dfJournalUi = TrinityDecisionFrame.mountJournal({
      panel: "signal-df-journal",
      list: "signal-df-journal-list",
      meta: "signal-df-journal-meta",
      title: "signal-df-journal-title",
      filters: "signal-df-journal-filters",
      humanizeSummary: humanizeFrameSummary,
      shortTime: shortTime,
      onFactFocus: focusDecisionFact,
      onFrameOpen: reviewJournalFrame,
      loadKind: loadDecisionFrameKind
    });
    return dfJournalUi;
  }

  /** Drop legacy «pairs N%» from capital summaries (product desk has no pairs sleeve). */
  function scrubPairsFromSummary(text) {
    let s = String(text || "");
    if (!s) return s;
    s = s.replace(/\bpairs\s*\d+(?:[.,]\d+)?\s*%\s*·\s*/gi, "");
    s = s.replace(/\bpairs\s*\d+(?:[.,]\d+)?\s*%\s*/gi, "");
    s = s.replace(/Риск-лимиты\s*₽:\s*pairs\s*[\d.,]+\s*·\s*/gi, "Риск-лимиты ₽: ");
    s = s.replace(/\(\s*·\s*/g, "(");
    s = s.replace(/\s{2,}/g, " ").trim();
    return s;
  }

  /** Humanize English rationale tail inside an already-built frame summary. */
  function humanizeFrameSummary(text) {
    const s = scrubPairsFromSummary(String(text || ""));
    if (!s) return "—";
    const m = s.match(/^(.*?Робот\s+(?:пропускает|входит|ждёт|в позиции)[:：]\s*)(.+)$/i);
    if (m) {
      const ru = humanizeDeskReason(m[2]);
      return m[1] + (ru && ru !== m[2] ? ru : m[2]);
    }
    return humanizeDeskReason(s) || s;
  }

  let briefDensityBound = false;

  function briefDensity() {
    const root = $("signal-desk-brief");
    const fromDom = root && root.getAttribute("data-density");
    if (fromDom === "full" || fromDom === "brief") return fromDom;
    try {
      const s = localStorage.getItem("trinity.df.briefDensity");
      if (s === "full" || s === "brief") return s;
    } catch (_) {}
    return "brief";
  }

  function applyBriefDensity(next) {
    const root = $("signal-desk-brief");
    if (!root) return;
    const d = next === "full" ? "full" : "brief";
    root.setAttribute("data-density", d);
    root.classList.toggle("is-density-brief", d === "brief");
    root.classList.toggle("is-density-full", d === "full");
    root.querySelectorAll("[data-brief-density]").forEach(function (el) {
      el.classList.toggle("is-active", el.getAttribute("data-brief-density") === d);
    });
    const body = $("signal-desk-brief-body");
    if (body) body.classList.toggle("is-collapsed-dense", d === "brief");
    try { localStorage.setItem("trinity.df.briefDensity", d); } catch (_) {}
  }

  function bindBriefDensity() {
    if (briefDensityBound) return;
    const root = $("signal-desk-brief");
    if (!root) return;
    briefDensityBound = true;
    applyBriefDensity(briefDensity());
    root.addEventListener("click", function (ev) {
      const btn = ev.target && ev.target.closest
        ? ev.target.closest("[data-brief-density]")
        : null;
      if (!btn) return;
      applyBriefDensity(btn.getAttribute("data-brief-density") || "brief");
    });
  }

  function dfFrameForStatus(e) {
    const frame = (e && e.frame) ? Object.assign({}, e.frame) : (e || {});
    if (e && e.summary && !frame.summary) frame.summary = e.summary;
    if (e && e.robotStatus && frame.robot && !frame.robot.status) {
      frame.robot = Object.assign({}, frame.robot, { status: e.robotStatus });
    }
    return frame;
  }

  function dfBadge(eOrFrame) {
    const frame = dfFrameForStatus(eOrFrame);
    const entryStatus = eOrFrame && eOrFrame.robotStatus;
    const eff = (window.TrinityDecisionFrame && TrinityDecisionFrame.effectiveStatus)
      ? TrinityDecisionFrame.effectiveStatus(frame, entryStatus)
      : String((frame.robot && frame.robot.status) || entryStatus || "");
    const label = (window.TrinityDecisionFrame && TrinityDecisionFrame.statusRu)
      ? TrinityDecisionFrame.statusRu(eff, frame, entryStatus)
      : (eff || "—");
    return { status: eff, label: label };
  }

  function curtainBag(data) {
    const sit = (data && data.situation) || {};
    const hunt = (data && data.exclusiveHunt) || sit.exclusiveHunt || {};
    return (data && data.curtain) || sit.curtain || hunt.curtain || null;
  }

  const CURTAIN_FILTER_KEY = "trinity.curtain.filters";
  const CURTAIN_ALERT_KEY = "trinity.curtain.alerts";
  const CURTAIN_HIST_CAP = 40;
  const CURTAIN_HIST_SHOW = 12;
  let curtainPrefsBound = false;
  let microEdgePrev = { ice: false, absorb: false, pulled: false };
  let microEdgeReady = false;
  let microFlashTimer = 0;
  let microFlashState = null;
  let curtainHistPrev = null;
  let curtainHistInst = "";

  function defaultCurtainFilters() {
    return { iceberg: true, absorb: true, pulled: true, whale: true };
  }

  function defaultCurtainAlerts() {
    return { iceberg: true, absorb: true, pulled: true, native: false };
  }

  function loadCurtainFilters() {
    try {
      const raw = JSON.parse(localStorage.getItem(CURTAIN_FILTER_KEY) || "null");
      if (!raw || typeof raw !== "object") return defaultCurtainFilters();
      return Object.assign(defaultCurtainFilters(), {
        iceberg: raw.iceberg !== false,
        absorb: raw.absorb !== false,
        pulled: raw.pulled !== false,
        whale: raw.whale !== false
      });
    } catch (_) {
      return defaultCurtainFilters();
    }
  }

  function saveCurtainFilters(f) {
    try { localStorage.setItem(CURTAIN_FILTER_KEY, JSON.stringify(f)); } catch (_) {}
  }

  function loadCurtainAlerts() {
    try {
      const raw = JSON.parse(localStorage.getItem(CURTAIN_ALERT_KEY) || "null");
      if (!raw || typeof raw !== "object") return defaultCurtainAlerts();
      return Object.assign(defaultCurtainAlerts(), {
        iceberg: raw.iceberg !== false,
        absorb: raw.absorb !== false,
        pulled: raw.pulled !== false,
        native: !!raw.native
      });
    } catch (_) {
      return defaultCurtainAlerts();
    }
  }

  function saveCurtainAlerts(a) {
    try { localStorage.setItem(CURTAIN_ALERT_KEY, JSON.stringify(a)); } catch (_) {}
  }

  function curtainHistKey(inst) {
    const id = String(inst || lastDeskInstrument || "BR").trim().toUpperCase() || "BR";
    const scope = deskScope() === "positional" ? ".positional" : "";
    return "trinity.curtain.history." + id + scope;
  }

  function loadCurtainHistory(inst) {
    try {
      const raw = JSON.parse(localStorage.getItem(curtainHistKey(inst)) || "[]");
      return Array.isArray(raw) ? raw.slice(-CURTAIN_HIST_CAP) : [];
    } catch (_) {
      return [];
    }
  }

  function saveCurtainHistory(inst, rows) {
    try {
      localStorage.setItem(curtainHistKey(inst), JSON.stringify((rows || []).slice(-CURTAIN_HIST_CAP)));
    } catch (_) {}
  }

  function carrierRu(c) {
    const v = String(c || "").toUpperCase();
    if (v === "BUYER") return "покупатель";
    if (v === "SELLER") return "продавец";
    if (v === "MIXED") return "смешанный";
    return "тихо";
  }

  function bindCurtainPrefs() {
    if (curtainPrefsBound) return;
    const root = $("signal-curtain-prefs");
    if (!root) return;
    curtainPrefsBound = true;
    const filters = loadCurtainFilters();
    const alerts = loadCurtainAlerts();
    root.querySelectorAll("[data-curtain-filter]").forEach(function (inp) {
      const k = inp.getAttribute("data-curtain-filter");
      if (k && filters[k] != null) inp.checked = !!filters[k];
    });
    root.querySelectorAll("[data-curtain-alert]").forEach(function (inp) {
      const k = inp.getAttribute("data-curtain-alert");
      if (k && alerts[k] != null) inp.checked = !!alerts[k];
    });
    root.addEventListener("change", function (ev) {
      const t = ev.target;
      if (!t || !t.getAttribute) return;
      const fk = t.getAttribute("data-curtain-filter");
      if (fk) {
        const next = loadCurtainFilters();
        next[fk] = !!t.checked;
        saveCurtainFilters(next);
        if (lastDeskSnapshot) syncChartMicroMarks(lastDeskSnapshot);
        return;
      }
      const ak = t.getAttribute("data-curtain-alert");
      if (ak) {
        const next = loadCurtainAlerts();
        next[ak] = !!t.checked;
        if (ak === "native" && next.native && typeof Notification !== "undefined"
            && Notification.permission === "default") {
          try { Notification.requestPermission(); } catch (_) {}
        }
        saveCurtainAlerts(next);
      }
    });
  }

  function maybeCurtainNativeNotify(kinds, curtain) {
    const alerts = loadCurtainAlerts();
    if (!alerts.native) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const bits = [];
    if (kinds.indexOf("iceberg") >= 0 && alerts.iceberg) bits.push("айсберг");
    if (kinds.indexOf("absorb") >= 0 && alerts.absorb) bits.push("поглощение");
    if (kinds.indexOf("pulled") >= 0 && alerts.pulled) bits.push("спуф");
    if (!bits.length) return;
    const px = curtain && (curtain.wallPrice || curtain.absorptionPrice);
    const body = bits.join(" + ")
      + (px != null && isFinite(Number(px)) ? (" · " + Number(px).toFixed(2)) : "")
      + " · " + (lastDeskInstrument || "BR");
    try {
      new Notification("За ширмой · вспышка", {
        body: body,
        tag: "curtain-flash-" + bits.join("-"),
        requireInteraction: false
      });
    } catch (_) {}
  }

  function pushCurtainHistory(data, curtain) {
    if (!curtain || typeof curtain !== "object") return;
    const inst = String((data && data.instrument) || lastDeskInstrument || "").trim().toUpperCase();
    if (!inst) return;
    if (inst !== curtainHistInst) {
      curtainHistInst = inst;
      curtainHistPrev = null;
    }
    const wall = String(curtain.wall || "NONE").toUpperCase();
    const carrier = String(curtain.carrier || "QUIET").toUpperCase();
    const ice = !!curtain.icebergSuspect;
    const absorb = !!curtain.absorption;
    const pulled = wall === "PULLED";
    const px = ice && finitePrice(curtain.wallPrice) ? Number(curtain.wallPrice)
      : (absorb && finitePrice(curtain.absorptionPrice) ? Number(curtain.absorptionPrice)
        : (pulled && finitePrice(curtain.wallPrice) ? Number(curtain.wallPrice) : null));
    const sig = [carrier, ice ? "1" : "0", absorb ? "1" : "0", pulled ? "1" : "0",
      px != null ? px.toFixed(2) : ""].join("|");
    if (curtainHistPrev === sig) {
      paintCurtainHistory(inst);
      return;
    }
    const prev = curtainHistPrev;
    curtainHistPrev = sig;
    if (prev == null) {
      // Seed without writing a row on first sight.
      paintCurtainHistory(inst);
      return;
    }
    const now = new Date();
    const tLabel = now.toLocaleTimeString("ru-RU", {
      hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow"
    });
    const parts = [carrierRu(carrier)];
    if (ice) {
      parts.push("айсберг" + (px != null ? (" " + px.toFixed(2)) : ""));
    }
    if (absorb) {
      parts.push("поглощение" + (finitePrice(curtain.absorptionPrice)
        ? (" " + Number(curtain.absorptionPrice).toFixed(2)) : ""));
    }
    if (pulled) parts.push("спуф · сняли");
    const kind = ice ? "iceberg" : (absorb ? "absorb" : (pulled ? "pulled" : "carrier"));
    const nums = curtainAbsorbNums(data);
    const tape = curtain.tapeIceberg || {};
    const row = {
      t: now.toISOString(),
      tLabel: tLabel,
      text: parts.join(" · "),
      carrier: carrier,
      ice: ice,
      absorb: absorb,
      pulled: pulled,
      px: px,
      kind: kind,
      iceSource: curtain.icebergSource || null,
      tradedLots: tape.tradedLots != null ? tape.tradedLots : null,
      bookDropLots: tape.bookDropLots != null ? tape.bookDropLots : null,
      bookLotsNow: tape.bookLotsNow != null ? tape.bookLotsNow : null,
      absorbDelta: isFinite(nums.delta) ? nums.delta : null,
      absorbLots: isFinite(nums.lots) ? nums.lots : null,
      absorbPx: finitePrice(curtain.absorptionPrice) ? Number(curtain.absorptionPrice) : null,
      wallSide: curtain.wallSide || null,
      absorbSide: curtain.absorptionSide || null
    };
    rememberProxyMark(inst, row);
    const rows = loadCurtainHistory(inst);
    rows.push(row);
    saveCurtainHistory(inst, rows);
    paintCurtainHistory(inst);
  }

  function paintCurtainHistory(inst) {
    const wrap = $("signal-curtain-history");
    const list = $("signal-curtain-history-list");
    if (!wrap || !list) return;
    const stored = loadCurtainHistory(inst || curtainHistInst || lastDeskInstrument);
    // The same iceberg or absorption can return several times. Show it once,
    // at its latest time, with the number of repeats.
    const grouped = new Map();
    stored.forEach(function (r, idx) {
      if (!r) return;
      const kind = r.kind || (r.ice ? "iceberg" : (r.absorb ? "absorb" : (r.pulled ? "pulled" : "carrier")));
      const px = r.px != null && finitePrice(Number(r.px)) ? Number(r.px).toFixed(2) : "";
      const key = (kind === "carrier")
        ? ("carrier|" + String(r.text || ""))
        : (kind + "|" + px + "|" + (r.ice ? "i" : "") + (r.absorb ? "a" : "") + (r.pulled ? "p" : ""));
      const prev = grouped.get(key);
      grouped.set(key, {
        row: r,
        idx: idx,
        count: prev ? prev.count + 1 : 1
      });
    });
    const rows = Array.from(grouped.values())
      .sort(function (a, b) { return b.idx - a.idx; })
      .slice(0, CURTAIN_HIST_SHOW)
      .map(function (g) {
        const copy = Object.assign({}, g.row);
        copy.repeatCount = g.count;
        return copy;
      });
    if (!rows.length) {
      wrap.hidden = true;
      list.innerHTML = "";
      return;
    }
    wrap.hidden = false;
    const curtainNow = curtainBag(lastDeskSnapshot);
    list.innerHTML = rows.map(function (r) {
      const cls = r.ice ? "is-iceberg" : (r.absorb ? "is-absorb" : (r.pulled ? "is-pulled" : "is-carrier"));
      const kind = r.kind || (r.ice ? "iceberg" : (r.absorb ? "absorb" : (r.pulled ? "pulled" : "")));
      const px = r.px != null && finitePrice(Number(r.px)) ? Number(r.px) : null;
      const clickable = !!(kind && px != null && kind !== "carrier");
      const proof = clickable
        ? curtainProofRu(kind, curtainNow, lastDeskSnapshot, r)
        : "";
      return "<li class=\"signal-curtain-history-item " + cls
        + (clickable ? " is-clickable" : "") + "\""
        + (clickable
          ? (" data-curtain-kind=\"" + escAttr(kind) + "\" data-px=\"" + px.toFixed(2)
            + "\" data-at=\"" + escAttr(r.t || "") + "\" data-proof=\"" + escAttr(proof) + "\"")
          : "")
        + ">"
        + "<span class=\"signal-curtain-history-time\">" + escHtml(r.tLabel || "") + "</span>"
        + "<span class=\"signal-curtain-history-text\">" + escHtml(r.text || "")
        + (r.repeatCount > 1 ? (" · повторов: " + r.repeatCount) : "")
        + "</span>"
        + "</li>";
    }).join("");
  }

  function shelfBandForMicro(data) {
    const plan = (data && data.plan) || {};
    const st = (data && data.structure) || {};
    const range = plan.range || null;
    if (range && finitePrice(range.low) && finitePrice(range.high)) {
      return {
        lo: Math.min(Number(range.low), Number(range.high)),
        hi: Math.max(Number(range.low), Number(range.high))
      };
    }
    const top = st.zoneTop;
    const bot = st.zoneBottom;
    const close = lastSanitizedCandles.length
      ? Number(lastSanitizedCandles[lastSanitizedCandles.length - 1].close) : null;
    let z = null;
    if (top && bot && finitePrice(close)) {
      const tm = (Number(top.low) + Number(top.high)) / 2;
      const bm = (Number(bot.low) + Number(bot.high)) / 2;
      z = Math.abs(close - tm) <= Math.abs(close - bm) ? top : bot;
    } else {
      z = top || bot;
    }
    if (!z || !finitePrice(z.low) || !finitePrice(z.high)) return null;
    return {
      lo: Math.min(Number(z.low), Number(z.high)),
      hi: Math.max(Number(z.low), Number(z.high))
    };
  }

  /** Top-2 fat footprint levels near the active shelf (whale dots). */
  function pickWhaleDots(data) {
    const band = shelfBandForMicro(data);
    const fps = (data && Array.isArray(data.footprint) && data.footprint.length)
      ? data.footprint
      : (lastFootprint || []);
    if (!fps.length) return [];
    const pad = band ? Math.max((band.hi - band.lo) * 0.75, 0.05) : 0.25;
    const lo = band ? band.lo - pad : -Infinity;
    const hi = band ? band.hi + pad : Infinity;
    const byPx = Object.create(null);
    fps.slice(-8).forEach(function (fb) {
      (fb.levels || []).forEach(function (lv) {
        if (!lv || !finitePrice(lv.price)) return;
        const px = Number(lv.price);
        if (px < lo || px > hi) return;
        const buy = Number(lv.buy) || 0;
        const sell = Number(lv.sell) || 0;
        const tot = buy + sell;
        if (tot < 50) return;
        const key = px.toFixed(2);
        const prev = byPx[key];
        if (!prev || tot > prev.lots) {
          byPx[key] = {
            px: px,
            lots: tot,
            side: buy >= sell ? "BUY" : "SELL"
          };
        }
      });
    });
    return Object.keys(byPx).map(function (k) { return byPx[k]; })
      .sort(function (a, b) { return b.lots - a.lots; })
      .slice(0, 2);
  }

  function syncChartMicroMarks(data) {
    if (!chartFlow || typeof chartFlow.setMicroMarks !== "function") return;
    const curtain = curtainBag(data);
    if (!curtain || typeof curtain !== "object") {
      chartFlow.setMicroMarks(null);
      paintChartMarksStrip(null);
      microEdgePrev = { ice: false, absorb: false, pulled: false };
      microEdgeReady = false;
      return;
    }
    const sit = (data && data.situation) || {};
    const hunt = huntBag(data);
    const cluster = sit.cluster || {};
    const wall = String(curtain.wall || "NONE").toUpperCase();
    const delta = Number(
      hunt.delta != null ? hunt.delta
        : (cluster.delta != null ? cluster.delta : NaN)
    );
    const large = Number(
      hunt.largePrintLots != null ? hunt.largePrintLots
        : (cluster.largePrintLots != null ? cluster.largePrintLots : NaN)
    );
    const absorbLots = curtain.absorptionLots != null
      ? Number(curtain.absorptionLots)
      : (isFinite(large) ? large : null);
    const iceOn = !!curtain.icebergSuspect && finitePrice(curtain.wallPrice);
    const absOn = !!curtain.absorption && finitePrice(curtain.absorptionPrice);
    const pulledOn = wall === "PULLED" && (
      finitePrice(curtain.wallPrice) || !!shelfBandForMicro(data)
    );
    let pulledPx = null;
    if (pulledOn) {
      if (finitePrice(curtain.wallPrice)) pulledPx = Number(curtain.wallPrice);
      else {
        const b = shelfBandForMicro(data);
        if (b) pulledPx = (b.lo + b.hi) / 2;
      }
    }
    const filters = loadCurtainFilters();
    const alertPrefs = loadCurtainAlerts();
    const risingRaw = [];
    if (!microEdgeReady) {
      // First paint: seed edges, do not toast already-live states.
      microEdgeReady = true;
    } else {
      if (iceOn && !microEdgePrev.ice) risingRaw.push("iceberg");
      if (absOn && !microEdgePrev.absorb) risingRaw.push("absorb");
      if (pulledOn && !microEdgePrev.pulled) risingRaw.push("pulled");
    }
    microEdgePrev = { ice: iceOn, absorb: absOn, pulled: pulledOn };
    const rising = risingRaw.filter(function (k) {
      if (k === "iceberg") return !!alertPrefs.iceberg;
      if (k === "absorb") return !!alertPrefs.absorb;
      if (k === "pulled") return !!alertPrefs.pulled;
      return false;
    });
    if (rising.length) {
      const until = Date.now() + 4500;
      microFlashState = { kinds: rising, until: until };
      maybeCurtainNativeNotify(rising, curtain);
      if (microFlashTimer) clearTimeout(microFlashTimer);
      microFlashTimer = setTimeout(function () {
        microFlashState = null;
        microFlashTimer = 0;
        if (lastDeskSnapshot) syncChartMicroMarks(lastDeskSnapshot);
      }, 4600);
    } else if (microFlashState && Date.now() >= Number(microFlashState.until)) {
      microFlashState = null;
    }
    const whalesAll = pickWhaleDots(data);
    const whales = filters.whale ? whalesAll : [];
    const showIce = iceOn && filters.iceberg;
    const showAbs = absOn && filters.absorb;
    const showPulled = pulledOn && filters.pulled && pulledPx != null;
    const flashLive = !!(microFlashState && microFlashState.until
      && Date.now() < Number(microFlashState.until)
      && microFlashState.kinds && microFlashState.kinds.length);
    const marks = {
      absorbPx: showAbs ? Number(curtain.absorptionPrice) : null,
      absorbSide: curtain.absorptionSide || null,
      absorbLots: showAbs && absorbLots != null && isFinite(absorbLots) ? absorbLots : null,
      absorbDelta: showAbs && isFinite(delta) ? delta : null,
      icePx: showIce ? Number(curtain.wallPrice) : null,
      iceSide: curtain.wallSide || null,
      iceLots: showIce && curtain.wallLots != null ? Number(curtain.wallLots) : null,
      pulledPx: showPulled ? pulledPx : null,
      pulledSide: showPulled ? (curtain.wallSide || null) : null,
      whales: whales,
      flash: flashLive ? microFlashState : null
    };
    paintChartMarksStrip(marks);
    if (marks.absorbPx == null && marks.icePx == null && marks.pulledPx == null
        && !(whales && whales.length) && !flashLive) {
      chartFlow.setMicroMarks(null);
      return;
    }
    chartFlow.setMicroMarks(marks);
  }

  function paintChartMarksStrip(marks) {
    const box = $("signal-chart-marks");
    if (!box) return;
    const items = [];
    const sideRu = function (side) {
      const s = String(side || "").toUpperCase();
      if (s === "BUY" || s === "BID") return "спрос";
      if (s === "SELL" || s === "ASK") return "предл.";
      return "";
    };
    if (marks && isFinite(Number(marks.absorbPx)) && marks.absorbPx != null) {
      let t = "ПОГЛОЩЕНИЕ " + Number(marks.absorbPx).toFixed(2);
      const sd = sideRu(marks.absorbSide);
      if (sd) t += " · " + sd;
      if (marks.absorbDelta != null && isFinite(Number(marks.absorbDelta))) {
        const d = Math.round(Number(marks.absorbDelta));
        t += " · Δ" + (d >= 0 ? "+" : "") + d;
      }
      if (marks.absorbLots != null && isFinite(Number(marks.absorbLots))) {
        t += " · " + Math.round(Number(marks.absorbLots)) + "л";
      }
      items.push("<span class=\"signal-chart-mark is-absorb\">" + escHtml(t) + "</span>");
    }
    if (marks && isFinite(Number(marks.icePx)) && marks.icePx != null) {
      let t = "АЙСБЕРГ " + Number(marks.icePx).toFixed(2);
      const sd = sideRu(marks.iceSide);
      if (sd) t += " · " + sd;
      if (marks.iceLots != null && isFinite(Number(marks.iceLots))) {
        t += " · " + Math.round(Number(marks.iceLots)) + "л";
      }
      items.push("<span class=\"signal-chart-mark is-iceberg\">" + escHtml(t) + "</span>");
    }
    if (marks && isFinite(Number(marks.pulledPx)) && marks.pulledPx != null) {
      let t = "СПУФ · сняли " + Number(marks.pulledPx).toFixed(2);
      const sd = sideRu(marks.pulledSide);
      if (sd) t += " · " + sd;
      items.push("<span class=\"signal-chart-mark is-pulled\">" + escHtml(t) + "</span>");
    }
    ((marks && marks.whales) || []).slice(0, 2).forEach(function (w) {
      if (!w || !isFinite(Number(w.px))) return;
      const side = String(w.side || "").toUpperCase();
      const sell = side === "SELL" || side === "ASK";
      let t = "КИТ " + Number(w.px).toFixed(2);
      if (isFinite(Number(w.lots))) t += " · " + Math.round(Number(w.lots)) + "л";
      t += sell ? " · агрессивные продажи" : " · агрессивные покупки";
      items.push("<span class=\"signal-chart-mark is-whale " + (sell ? "is-sell" : "is-buy") + "\">"
        + escHtml(t) + "</span>");
    });
    box.innerHTML = items.join("");
    box.hidden = !items.length;
  }

  function sideDirection(side) {
    const s = String(side || "").toUpperCase();
    if (s === "BID" || s === "BUY") return "BUY";
    if (s === "ASK" || s === "SELL") return "SELL";
    return "";
  }

  /**
   * One reading of the sides of iceberg, absorption and whale marks.
   * Iceberg and absorption name the side of resting orders; a whale names
   * the side of large trades that already happened.
   */
  function microSideAgreement(data) {
    const curtain = curtainBag(data) || {};
    const filters = loadCurtainFilters();
    const items = [];
    if (curtain.icebergSuspect && filters.iceberg) {
      const dir = sideDirection(curtain.wallSide);
      items.push({
        kind: "iceberg",
        dir: dir,
        text: "айсберг"
          + (finitePrice(Number(curtain.wallPrice)) ? (" у " + fmtPx(Number(curtain.wallPrice))) : "")
          + (dir === "BUY" ? " — со стороны спроса" : (dir === "SELL" ? " — со стороны предложения" : ""))
      });
    }
    if (curtain.absorption && filters.absorb) {
      const dir = sideDirection(curtain.absorptionSide);
      items.push({
        kind: "absorb",
        dir: dir,
        text: "поглощение"
          + (finitePrice(Number(curtain.absorptionPrice)) ? (" у " + fmtPx(Number(curtain.absorptionPrice))) : "")
          + (dir === "BUY" ? " — со стороны спроса" : (dir === "SELL" ? " — со стороны предложения" : ""))
      });
    }
    if (filters.whale) {
      pickWhaleDots(data).slice(0, 2).forEach(function (w) {
        if (!w || !finitePrice(Number(w.px))) return;
        const dir = sideDirection(w.side);
        items.push({
          kind: "whale",
          dir: dir,
          text: "кит у " + fmtPx(Number(w.px))
            + (isFinite(Number(w.lots)) ? (" · " + Math.round(Number(w.lots)) + "л") : "")
            + (dir === "SELL" ? " — агрессивные продажи" : " — агрессивные покупки")
        });
      });
    }
    const dirs = items.map(function (it) { return it.dir; }).filter(Boolean);
    const hasBuy = dirs.indexOf("BUY") >= 0;
    const hasSell = dirs.indexOf("SELL") >= 0;
    const conflict = hasBuy && hasSell;
    let conclusion = "";
    if (items.length >= 2 && conflict) {
      conclusion = "Отметки смотрят в разные стороны, поэтому одного держателя цены сейчас нет.";
    } else if (items.length >= 2 && hasBuy) {
      conclusion = "Эти отметки смотрят в одну сторону — на покупателя.";
    } else if (items.length >= 2 && hasSell) {
      conclusion = "Эти отметки смотрят в одну сторону — на продавца.";
    }
    let text = "";
    if (items.length) {
      text = "Стороны отметок: " + items.map(function (it) { return it.text; }).join("; ") + ".";
      if (items.some(function (it) { return it.kind === "whale"; })
          && items.some(function (it) { return it.kind !== "whale"; })) {
        text += " Айсберг и поглощение показывают сторону стоящих заявок, кит — сторону крупных прошедших сделок.";
      }
      if (conclusion) text += " " + conclusion;
    }
    return { items: items, conflict: conflict && items.length >= 2, text: text, hasBuy: hasBuy, hasSell: hasSell };
  }

  function microConflictSentence(data) {
    const names = [];
    const kinds = microSideAgreement(data).items.map(function (it) { return it.kind; });
    if (kinds.indexOf("iceberg") >= 0) names.push("айсберг");
    if (kinds.indexOf("absorb") >= 0) names.push("поглощение");
    if (kinds.indexOf("whale") >= 0) names.push("кит");
    const list = names.length > 1
      ? names.slice(0, -1).join(", ") + " и " + names[names.length - 1]
      : (names[0] || "отметки");
    const verb = names.length === 1 ? "смотрит" : "смотрят";
    return list.charAt(0).toUpperCase() + list.slice(1) + " " + verb
      + " в разные стороны, поэтому по ним сейчас не выбираем направление.";
  }

  function paintCurtainSides(data) {
    const board = $("signal-curtain-board");
    if (!board) return;
    let el = $("signal-curtain-sides");
    if (!el) {
      el = document.createElement("p");
      el.id = "signal-curtain-sides";
      el.className = "signal-curtain-sides";
      const nowEl = $("signal-curtain-now");
      if (nowEl && nowEl.parentNode) nowEl.parentNode.insertBefore(el, nowEl.nextSibling);
      else board.appendChild(el);
    }
    const sides = microSideAgreement(data);
    el.textContent = sides.text;
    el.hidden = !sides.text;
    el.classList.toggle("is-conflict", !!sides.conflict);
  }

  function paintCurtainBoard(data) {
    const board = $("signal-curtain-board");
    if (!board) return;
    bindCurtainPrefs();
    bindCurtainEvidence();
    const curtain = curtainBag(data);
    const sit = (data && data.situation) || {};
    syncChartMicroMarks(data);
    if (!curtain || typeof curtain !== "object") {
      board.hidden = true;
      board.removeAttribute("data-carrier");
      board.removeAttribute("data-wall");
      return;
    }
    const wall = String(curtain.wall || "NONE").toUpperCase();
    const carrier = String(curtain.carrier || "QUIET").toUpperCase();
    const iceberg = !!curtain.icebergSuspect;
    const absorb = !!curtain.absorption;
    board.hidden = false;
    board.setAttribute("data-carrier", carrier);
    board.setAttribute("data-wall", wall);
    board.classList.toggle("is-iceberg", iceberg);
    board.classList.toggle("is-absorb", absorb);
    board.classList.toggle("is-pulled", wall === "PULLED");
    board.classList.toggle("is-holds", wall === "HOLDS");

    const asof = $("signal-curtain-asof");
    if (asof) {
      const raw = curtain.asOf || sit.domAsOf || "";
      let label = "";
      if (raw) {
        try {
          const d = new Date(raw);
          if (!isNaN(d.getTime())) {
            label = d.toLocaleTimeString("ru-RU", {
              hour: "2-digit", minute: "2-digit", second: "2-digit",
              timeZone: "Europe/Moscow"
            }) + " MSK";
          }
        } catch (_) {}
      }
      asof.textContent = label || "live";
    }

    const chips = $("signal-curtain-chips");
    if (chips) {
      const items = [];
      if (iceberg) {
        const src = curtain.icebergSource
          ? (" · " + String(curtain.icebergSource).replace("TAPE_BOOK", "лента+стакан")
            .replace("TAPE", "лента").replace("DOM", "стакан"))
          : "";
        const iceSideChip = String(curtain.wallSide || "").toUpperCase();
        items.push({ cls: "is-iceberg", kind: "iceberg",
          px: curtain.wallPrice != null ? Number(curtain.wallPrice) : null,
          text: "АЙСБЕРГ"
          + (iceSideChip === "BID" || iceSideChip === "BUY" ? " · спрос"
            : (iceSideChip === "ASK" || iceSideChip === "SELL" ? " · предложение" : ""))
          + (curtain.wallPrice != null ? (" · " + fmtPx(Number(curtain.wallPrice))) : "")
          + (curtain.wallLots != null ? (" · " + Math.round(Number(curtain.wallLots)) + "л") : "")
          + src });
      } else if (wall === "HOLDS") {
        items.push({ cls: "is-holds", kind: "holds",
          px: curtain.wallPrice != null ? Number(curtain.wallPrice) : null,
          text: "СТЕНА ДЕРЖИТСЯ"
          + (curtain.wallSide ? (" · " + String(curtain.wallSide).toLowerCase()) : "")
          + (curtain.wallPrice != null ? (" " + fmtPx(Number(curtain.wallPrice))) : "")
          + (curtain.wallLots != null ? (" · " + Math.round(Number(curtain.wallLots)) + "л") : "") });
      } else if (wall === "PULLED") {
        let pulledPx = curtain.wallPrice != null && finitePrice(Number(curtain.wallPrice))
          ? Number(curtain.wallPrice) : null;
        if (pulledPx == null) {
          const band = shelfBandForMicro(data);
          if (band) pulledPx = (band.lo + band.hi) / 2;
        }
        items.push({ cls: "is-pulled", kind: "pulled", px: pulledPx, text: "СПУФ · стену сняли" });
      } else {
        items.push({ cls: "is-quiet", text: "без стены" });
      }
      if (absorb) {
        const nums = curtainAbsorbNums(data);
        const dlt = nums.delta;
        const lots = nums.lots;
        items.push({ cls: "is-absorb", kind: "absorb",
          px: curtain.absorptionPrice != null ? Number(curtain.absorptionPrice) : null,
          text: "ПОГЛОЩЕНИЕ"
          + (curtain.absorptionSide === "BUY" ? " · спрос"
            : (curtain.absorptionSide === "SELL" ? " · предложение" : ""))
          + (curtain.absorptionPrice != null && isFinite(Number(curtain.absorptionPrice))
            ? (" · " + fmtPx(Number(curtain.absorptionPrice))) : "")
          + (isFinite(dlt) ? (" · Δ" + (dlt >= 0 ? "+" : "") + Math.round(dlt)) : "")
          + (isFinite(lots) ? (" · " + Math.round(lots) + "л") : "") });
      }
      const sidesNow = microSideAgreement(data);
      if (sidesNow.conflict) items.push({ cls: "is-mixed", text: "смешанный носитель" });
      else if (carrier === "BUYER") items.push({ cls: "is-buyer", text: "несёт покупатель" });
      else if (carrier === "SELLER") items.push({ cls: "is-seller", text: "несёт продавец" });
      else if (carrier === "MIXED") items.push({ cls: "is-mixed", text: "смешанный носитель" });
      else items.push({ cls: "is-quiet", text: "тихо · пауза" });

      const skew = Number(sit.domSkew);
      if (isFinite(skew) && Math.abs(skew) >= 40) {
        items.push({
          cls: skew > 0 ? "is-buyer" : "is-seller",
          text: "стакан " + (skew > 0 ? "спрос +" : "предложение +") + Math.round(Math.abs(skew))
        });
      }
      chips.innerHTML = items.map(function (it) {
        const clickable = !!(it.kind && it.px != null && isFinite(Number(it.px)) && Number(it.px) > 0);
        if (!clickable) {
          return "<span class=\"signal-curtain-chip " + it.cls + " is-inert\" role=\"listitem\">"
            + escHtml(it.text) + "</span>";
        }
        const proof = curtainProofRu(it.kind, curtain, data, null);
        const at = curtain.asOf || lastBarIso();
        return "<button type=\"button\" class=\"signal-curtain-chip " + it.cls + "\" role=\"listitem\""
          + " data-curtain-kind=\"" + escAttr(it.kind) + "\""
          + " data-px=\"" + Number(it.px).toFixed(2) + "\""
          + " data-at=\"" + escAttr(at) + "\""
          + " data-proof=\"" + escAttr(proof) + "\""
          + " title=\"Показать уровень и доказательство\">"
          + escHtml(it.text) + "</button>";
      }).join("");
    }

    const nowEl = $("signal-curtain-now");
    if (nowEl) {
      nowEl.textContent = String(curtain.nowRu || "Прямо сейчас: срез микро ещё собирается.")
        .replace(/перевесом bid\b/gi, "перевесом спроса")
        .replace(/перевесом ask\b/gi, "перевесом предложения")
        .replace(/перевес bid\b/gi, "перевес спроса")
        .replace(/перевес ask\b/gi, "перевес предложения")
        .replace(/стена на bid\b/gi, "стена на стороне спроса")
        .replace(/стена на ask\b/gi, "стена на стороне предложения")
        .replace(/топ-5 bid\b/gi, "ближние 5 уровней: спрос")
        .replace(/\/ ask\b/gi, "/ предложение");
    }
    const whyEl = $("signal-curtain-why");
    if (whyEl) {
      const w = String(curtain.whyRu || "")
        .replace(/\(источник TAPE_BOOK\)/g, "(источник: лента и стакан)")
        .replace(/\(источник TAPE\)/g, "(источник: лента)")
        .replace(/\(источник DOM\)/g, "(источник: стакан)")
        .replace(/перевес bid\b/gi, "перевес спроса")
        .replace(/перевес ask\b/gi, "перевес предложения")
        .replace(/стена на bid\b/gi, "стена на стороне спроса")
        .replace(/стена на ask\b/gi, "стена на стороне предложения")
        .replace(/и bid схлопнется/gi, "и спрос в стакане схлопнется")
        .replace(/\(DOM\)/g, "(стакан)");
      whyEl.textContent = w;
      whyEl.hidden = !w;
    }
    paintCurtainSides(data);
    const leadsEl = $("signal-curtain-leads");
    if (leadsEl) {
      let lead = String(curtain.leadsToRu || "")
        .replace(/и bid схлопнется/gi, "и спрос в стакане схлопнется")
        .replace(/и ask схлопнется/gi, "и предложение в стакане схлопнется")
        .replace(/стена на bid\b/gi, "стена на стороне спроса")
        .replace(/стена на ask\b/gi, "стена на стороне предложения")
        .replace(/ломиться лонгом/gi, "ломиться покупкой")
        .replace(/шортить в него/gi, "продавать в него")
        .replace(/шорт в узкий ход опасен/gi, "продажа в узкий ход опасна")
        .replace(/лонг в узкий ход опасен/gi, "покупка в узкий ход опасна")
        .replace(/шорт против перевеса/gi, "продажа против перевеса")
        .replace(/лонг против перевеса/gi, "покупка против перевеса");
      if (microSideAgreement(data).conflict) {
        lead = "К чему ведёт: " + microConflictSentence(data).replace(/^./, function (c) { return c.toLowerCase(); })
          + " Ждём, когда отметки сойдутся на одной стороне или встречная отметка исчезнет.";
      }
      leadsEl.textContent = lead;
      leadsEl.hidden = !lead;
    }
    paintCurtainRobotNote(data);
    pushCurtainHistory(data, curtain);
    paintCurtainQuality(data);
  }

  function paintCurtainRobotNote(data) {
    const el = $("signal-curtain-robot");
    if (!el) return;
    if (!isRangeDesk()) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    // Robot rules belong to the robot block. Beside the market, show only a pause
    // when the session is closed, on its own line.
    if (pictureSessionClosed(data)) {
      el.hidden = false;
      el.textContent = "Робот на паузе: сессия закрыта.";
      return;
    }
    el.textContent = "";
    el.hidden = true;
  }

  function proxyStoreKey(inst) {
    const id = String(inst || lastDeskInstrument || "BR").trim().toUpperCase() || "BR";
    const scope = deskScope() === "positional" ? ".positional" : "";
    return "trinity.curtain.proxy." + id + scope;
  }

  function loadProxyMarks(inst) {
    try {
      const raw = JSON.parse(localStorage.getItem(proxyStoreKey(inst)) || "[]");
      return Array.isArray(raw) ? raw.slice(-80) : [];
    } catch (_) {
      return [];
    }
  }

  function rememberProxyMark(inst, row) {
    if (!row || (!row.ice && !row.absorb)) return;
    const marks = loadProxyMarks(inst);
    function push(kind, px, side) {
      if (px == null || !isFinite(Number(px))) return;
      const last = marks.length ? marks[marks.length - 1] : null;
      if (last && last.kind === kind && Number(last.px) === Number(px)
          && String(last.t || "").slice(0, 16) === String(row.t || "").slice(0, 16)) {
        return;
      }
      marks.push({ t: row.t, kind: kind, px: Number(px), side: side || "" });
    }
    if (row.ice) push("iceberg", row.px, row.wallSide);
    if (row.absorb) push("absorb", row.absorbPx != null ? row.absorbPx : row.px, row.absorbSide);
    try { localStorage.setItem(proxyStoreKey(inst), JSON.stringify(marks.slice(-80))); } catch (_) {}
  }

  function proxyMarksForQuality(inst) {
    const stored = loadProxyMarks(inst);
    if (stored.length) return stored;
    const marks = [];
    loadCurtainHistory(inst).forEach(function (row) {
      if (!row) return;
      if (row.ice && row.px != null) {
        marks.push({ t: row.t, kind: "iceberg", px: Number(row.px), side: row.wallSide || "" });
      }
      if (row.absorb) {
        const px = row.absorbPx != null ? row.absorbPx : row.px;
        if (px != null) marks.push({ t: row.t, kind: "absorb", px: Number(px), side: row.absorbSide || "" });
      }
    });
    return marks.slice(-80);
  }

  function proxyVerdict(mark) {
    const sec = toChartTime(mark && mark.t);
    if (sec == null) return "wait";
    const bars = (lastBarsRaw || []).map(function (b) {
      const t = toChartTime(b && b.time);
      if (t == null || b.close == null || !isFinite(Number(b.close))) return null;
      return { t: t, close: Number(b.close) };
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
    if (!bars.length) return "wait";
    let idx = 0;
    let bestD = Math.abs(bars[0].t - sec);
    for (let i = 1; i < bars.length; i++) {
      const d = Math.abs(bars[i].t - sec);
      if (d < bestD) {
        bestD = d;
        idx = i;
      }
    }
    if (idx + 6 >= bars.length) return "wait";
    const pt = deskPointSize(lastDeskInstrument, 0.01) || 0.01;
    const move = (bars[idx + 6].close - bars[idx].close) / pt;
    const side = String(mark.side || "").toUpperCase();
    const bull = side === "BID" || side === "BUY";
    const bear = side === "ASK" || side === "SELL";
    if (!bull && !bear) return Math.abs(move) <= 2 ? "held" : "wait";
    if (bull) {
      if (move >= 3) return "ok";
      if (move <= -3) return "false";
      return "held";
    }
    if (move <= -3) return "ok";
    if (move >= 3) return "false";
    return "held";
  }

  function paintCurtainQuality(data) {
    const el = $("signal-curtain-quality");
    if (!el) return;
    const inst = String((data && data.instrument) || lastDeskInstrument || "").trim().toUpperCase();
    const marks = proxyMarksForQuality(inst);
    if (!marks.length) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    const tally = { iceberg: { ok: 0, bad: 0, held: 0, wait: 0 }, absorb: { ok: 0, bad: 0, held: 0, wait: 0 } };
    marks.forEach(function (m) {
      const bucket = m.kind === "absorb" ? tally.absorb : tally.iceberg;
      const v = proxyVerdict(m);
      if (v === "ok") bucket.ok += 1;
      else if (v === "false") bucket.bad += 1;
      else if (v === "held") bucket.held += 1;
      else bucket.wait += 1;
    });
    function line(name, b) {
      const n = b.ok + b.bad + b.held + b.wait;
      if (!n) return "";
      return name + ": подтвердились " + b.ok + ", ложные " + b.bad
        + ", у уровня " + b.held + ", ещё рано " + b.wait;
    }
    const text = [line("Айсберг", tally.iceberg), line("Поглощение", tally.absorb)].filter(Boolean).join(". ");
    el.hidden = !text;
    el.textContent = text
      ? ("Прокси за сессию, через 6 " + (deskScope() === "positional" ? "часовых свечей" : "свечей")
        + ". " + text + ". Это проверка чтения, не сигнал робота.")
      : "";
  }

  function paintBriefHero(data) {
    const hero = $("signal-desk-brief-hero");
    if (!hero) return;
    const sit = (data && data.situation) || {};
    const c = (data && data.commentary) || sit.commentary || {};
    const impulse = sit.impulse || {};
    // Context headline only — live curtain lives in #signal-curtain-board
    let lead = "";
    if (c.headline) {
      lead = (c.verdict ? (c.verdict + " — ") : "")
        + (userFacingStory(c.headline) || c.headline);
    } else if (impulse.active && impulse.headline) {
      lead = impulse.headline;
    } else if (sit.gapFill && sit.gapFill.present && sit.gapFill.title) {
      lead = sit.gapFill.title;
    } else if (sit.dayMovePoints != null && isFinite(Number(sit.dayMovePoints))) {
      const dm = Number(sit.dayMovePoints);
      lead = "День " + (dm >= 0 ? "+" : "") + dm + "п от открытия сессии";
    }
    if (deskScope() === "positional") {
      const bars = deskBars(data);
      const last = bars.length ? bars[bars.length - 1] : null;
      const close = last && typeof last.close === "number" ? last.close : null;
      const sitPos = (data && data.situation) || {};
      const stPos = (data && data.structure) || {};
      lead = positionalMarketLead(data, close, bars, sitPos.htf || stPos.htf || "?");
      hero.classList.remove("is-entry-open");
      hero.innerHTML = "<span class=\"signal-brief-hero-lead\">" + escHtml(lead) + "</span>";
      hero.hidden = !lead;
      return;
    }
    if (isRangeDesk()) {
      const picture = buildMarketPicture(data);
      lead = picture.text;
      hero.classList.remove("is-entry-open");
      hero.innerHTML = "<span class=\"signal-brief-hero-lead\">" + escHtml(lead) + "</span>";
      hero.hidden = false;
      return;
    }
    if (!lead) {
      hero.hidden = true;
      hero.innerHTML = "";
      hero.classList.remove("is-entry-open");
      return;
    }
    const entryOpen = String(c.verdict || "") === "Вход открыт"
      || sit.posture === "WAITING_FILL"
      || (!!data && data.actionable === true && sit.posture !== "IN_TRADE");
    hero.classList.toggle("is-entry-open", !!entryOpen);
    hero.innerHTML = "<span class=\"signal-brief-hero-lead\">" + escHtml(lead) + "</span>";
    hero.hidden = false;
  }

  function paintDecisionFrameJournal(payload) {
    const ui = ensureDfJournalUi();
    if (ui) ui.paint(payload);
  }

  function paintRobotChip(data) {
    const chip = $("sig-robot-chip");
    const el = $("sig-robot-status");
    if (!chip || !el) return;
    const sit = (data && data.situation) || {};
    const posture = sit.posture || "";
    if (deskScope() === "positional" && data && data.positionalAutoExecution === false) {
      el.textContent = "Пауза";
      const sub = $("sig-robot-detail");
      if (sub) {
        sub.textContent = "Робот выключен тумблером — график смотрим, paper-входов нет";
        sub.hidden = false;
      }
      chip.classList.remove("is-trade", "is-armed", "is-watch", "is-scan", "is-flat");
      chip.classList.add("is-scan");
      chip.title = "Позиционный робот выключен";
      return;
    }
    const copy = buildRobotFabCopy(data);
    let status = (copy && copy.status) ? copy.status : "Сканирует";
    let detail = (copy && copy.detail) ? copy.detail : "";
    const instRaw = (data && (data.robotInstrument || data.instrument)) || "";
    const inst = instRaw ? formatSecidWithMonth(instRaw) : "";
    if (inst && status !== "Сессия закрыта"
        && (posture === "WAITING_FILL" || posture === "IN_TRADE"
        || posture === "WATCHING_ZONE")) {
      status = status + " · " + inst;
      if (detail && detail.indexOf(instRaw) < 0 && detail.indexOf(inst) < 0) {
        detail = inst + " · " + detail;
      }
    }
    el.textContent = status;
    const sub = $("sig-robot-detail");
    if (sub) {
      sub.textContent = detail;
      sub.hidden = !detail;
    }
    chip.classList.remove("is-trade", "is-armed", "is-watch", "is-scan", "is-flat");
    // Prefer fab copy class (session-closed → is-flat) over raw posture (WATCHING_ZONE on weekend).
    const cls = (copy && copy.cls) ? copy.cls : "is-scan";
    chip.classList.add(cls === "is-flat" ? "is-scan" : cls);
    if (cls === "is-flat") chip.classList.add("is-flat");
    chip.title = detail ? (status + " · " + detail) : status;
  }
  function paintModeSwitch(tog, on, hintId, autoHint, manualHint) {
    if (!tog) return;
    tog.checked = !!on;
    tog.setAttribute("aria-checked", on ? "true" : "false");
    const sw = tog.closest(".mode-switch");
    if (sw) {
      sw.classList.toggle("is-auto", !!on);
      sw.classList.toggle("is-signal", !on);
    }
    const hint = $(hintId);
    if (hint) hint.textContent = on ? autoHint : manualHint;
    tog.dataset.hydrated = "1";
    tog.disabled = false;
  }
  function rangeAutoOn(data) {
    if (!data) return false;
    if (data.autoExecution != null) return !!data.autoExecution;
    const sit = data.situation || {};
    return !!sit.autoExecution;
  }
  function syncRangeAutoSwitch(data) {
    const wrap = $("range-auto-wrap");
    const tog = $("desk-range-auto-execution");
    const range = deskScope() === "range";
    if (wrap) wrap.hidden = !range;
    if (!tog || !range) return;
    paintModeSwitch(
      tog,
      rangeAutoOn(data),
      "range-mode-hint",
      "Авто: планы уходят в журнал песочницы.",
      "Ручная: клик по цене открывает пульт песочницы."
    );
    syncManualTicketAvailability();
  }
  function brmAutoFlag(data) {
    if (!data) return null;
    if (data.brmAutoExecution === true || data.brmAutoExecution === false) {
      return !!data.brmAutoExecution;
    }
    const sit = data.situation || {};
    if (sit.brmAutoExecution === true || sit.brmAutoExecution === false) {
      return !!sit.brmAutoExecution;
    }
    return null;
  }
  function syncBrmAutoSwitch(data) {
    const wrap = $("brm-auto-wrap");
    const tog = $("desk-brm-auto-execution");
    const brm = deskScope() === "brm";
    if (wrap) wrap.hidden = !brm;
    if (!tog || !brm) return;
    const on = brmAutoFlag(data);
    if (on == null && tog.dataset.hydrated === "1") return;
    paintModeSwitch(
      tog,
      !!on,
      "brm-mode-hint",
      "Авто: решения и сделки BRM пишутся в журнал и research-corpus.",
      "Ручная: клик по цене открывает пульт песочницы."
    );
    syncManualTicketAvailability();
  }
  function positionalAutoFlag(data) {
    if (!data) return null;
    if (data.positionalAutoExecution === true || data.positionalAutoExecution === false) {
      return !!data.positionalAutoExecution;
    }
    const sit = data.situation || {};
    if (sit.positionalAutoExecution === true || sit.positionalAutoExecution === false) {
      return !!sit.positionalAutoExecution;
    }
    return null;
  }
  function syncPositionalAutoSwitch(data) {
    const wrap = $("positional-auto-wrap");
    const tog = $("desk-positional-auto-execution");
    const pos = deskScope() === "positional";
    if (wrap) wrap.hidden = !pos;
    if (!tog) return;
    const on = positionalAutoFlag(data);
    if (on == null && tog.dataset.hydrated === "1") return;
    paintModeSwitch(
      tog,
      !!on,
      "positional-mode-hint",
      "Авто: чек-лист задаёт сторону, сетка в журнал.",
      "Ручная торговля: график есть, входов нет."
    );
  }
  async function hydrateDeskModeSwitches() {
    try {
      const res = await fetch("/api/trend/settings", { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const view = await res.json();
      syncRangeAutoSwitch(view);
      syncPositionalAutoSwitch(view);
      syncBrmAutoSwitch(view);
    } catch (_) {}
  }
  function bindRangeAutoSwitch() {
    const tog = $("desk-range-auto-execution");
    if (!tog || tog.dataset.bound === "1") return;
    tog.dataset.bound = "1";
    tog.addEventListener("change", function () {
      if (tog.dataset.hydrated !== "1") return;
      setRangeAutoFromDesk(tog.checked);
    });
  }
  function bindPositionalAutoSwitch() {
    const tog = $("desk-positional-auto-execution");
    if (!tog || tog.dataset.bound === "1") return;
    tog.dataset.bound = "1";
    tog.addEventListener("change", function () {
      if (tog.dataset.hydrated !== "1") return;
      setPositionalAutoFromDesk(tog.checked);
    });
  }
  function bindBrmAutoSwitch() {
    const tog = $("desk-brm-auto-execution");
    if (!tog || tog.dataset.bound === "1") return;
    tog.dataset.bound = "1";
    tog.addEventListener("change", function () {
      if (tog.dataset.hydrated !== "1") return;
      setBrmAutoFromDesk(tog.checked);
    });
  }
  async function setBrmAutoFromDesk(enabled) {
    const tog = $("desk-brm-auto-execution");
    if (tog) tog.disabled = true;
    try {
      let res = await fetch("/api/trend/settings/brm-auto-execution", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
        body: JSON.stringify({ enabled: !!enabled })
      });
      // Older builds without dedicated route — fall back to settings patch.
      if (res.status === 404) {
        res = await fetch("/api/trend/settings", {
          method: "POST",
          headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
          body: JSON.stringify({ brmAutoExecution: !!enabled })
        });
      }
      if (!res.ok) {
        const errBody = await res.json().catch(function () { return {}; });
        const msg = errBody.message || errBody.error || ("HTTP " + res.status);
        if (res.status === 401 || res.status === 403) {
          throw new Error(msg + "\nНужен вход в кабинет.");
        }
        throw new Error(msg);
      }
      const view = await res.json();
      syncBrmAutoSwitch({ brmAutoExecution: !!view.brmAutoExecution });
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
      await loadDesk(true);
    } catch (e) {
      alert("Не удалось переключить BRM: " + (e && e.message ? e.message : e));
      if (tog) tog.checked = !enabled;
    } finally {
      if (tog) tog.disabled = false;
    }
  }
  async function setRangeAutoFromDesk(enabled) {
    const tog = $("desk-range-auto-execution");
    if (tog) tog.disabled = true;
    try {
      const res = await fetch("/api/trend/settings/auto-execution", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
        body: JSON.stringify({ enabled: !!enabled })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(function () { return {}; });
        throw new Error(errBody.message || errBody.error || ("HTTP " + res.status));
      }
      const view = await res.json();
      syncRangeAutoSwitch({ autoExecution: !!view.autoExecution });
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
      await loadDesk(true);
    } catch (e) {
      alert("Не удалось переключить диапазонного робота: " + (e && e.message ? e.message : e)
        + "\nНужен вход в кабинет.");
      if (tog) tog.checked = !enabled;
    } finally {
      if (tog) tog.disabled = false;
    }
  }
  async function setPositionalAutoFromDesk(enabled) {
    const tog = $("desk-positional-auto-execution");
    if (tog) tog.disabled = true;
    try {
      const res = await fetch("/api/trend/settings/positional-auto-execution", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json", Accept: "application/json" }),
        body: JSON.stringify({ enabled: !!enabled })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(function () { return {}; });
        throw new Error(errBody.message || errBody.error || ("HTTP " + res.status));
      }
      const view = await res.json();
      syncPositionalAutoSwitch({ positionalAutoExecution: !!view.positionalAutoExecution });
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
      await loadDesk(true);
    } catch (e) {
      alert("Не удалось переключить позиционного робота: " + (e && e.message ? e.message : e)
        + "\nНужен вход в кабинет.");
      if (tog) tog.checked = !enabled;
    } finally {
      if (tog) tog.disabled = false;
    }
  }
  function deMark(s) {
    return String(s == null ? "" : s)
      .replace(/кроме\s*§\s*8\b/gi, "кроме ретеста")
      .replace(/сценари[йя]\s*§\s*8\b/gi, "ретест")
      .replace(/§\s*8\b/gi, "ретест")
      .replace(/§\s*14\b/gi, "")
      .replace(/§\s*\d+(?:\s*[\/–-]\s*\d+)*/g, "")
      .replace(/§\s*/g, "")
      .replace(/\bmanage\b/gi, "ведение")
      .replace(/\/view\/[^\s"'<>]*/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  function ruDeals(n) {
    const x = Math.abs(Number(n) || 0);
    const n10 = x % 10;
    const n100 = x % 100;
    if (n10 === 1 && n100 !== 11) return x + " сделка";
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return x + " сделки";
    return x + " сделок";
  }
  function userFacingStory(raw) {
    const src = String(raw == null ? "" : raw).trim();
    if (!src) return "";
    const engineLead = /§/.test(src) || looksTechnicalStatus(src)
      || /\bTREND_HI\b|\bTREND_LO\b|\bwaiting:\s/i.test(src);
    if (engineLead) {
      const ru = src.split(/(?<=[.!?])\s+/).filter(function (x) {
        return /[А-Яа-яЁё]/.test(x) && x.indexOf("§") < 0 && !looksTechnicalStatus(x);
      });
      if (ru.length) return ru.join(" ").replace(/\s+/g, " ").trim();
      return humanizeDeskReason(src);
    }
    const out = humanizeDeskReason(src);
    return looksTechnicalStatus(out) ? "" : out;
  }
  function escHtml(t) {
    return String(t == null ? "" : t)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function jwtUnexpired(token) {
    try {
      const parts = String(token || "").split(".");
      if (parts.length < 2) return false;
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
      const json = JSON.parse(atob(b64 + pad));
      if (!json || json.exp == null) return true;
      return Number(json.exp) * 1000 > Date.now() + 5000;
    } catch (_) {
      return false;
    }
  }
  function deskAuthHeaders(extra) {
    const headers = Object.assign({ Accept: "application/json" }, extra || {});
    try {
      const token = localStorage.getItem("trinity.supabase.access_token");
      if (token && jwtUnexpired(token)) {
        headers.Authorization = "Bearer " + token;
        return headers;
      }
      if (token && !jwtUnexpired(token)) {
        // Drop expired JWT so the desk cookie can authorize writes.
        try { localStorage.removeItem("trinity.supabase.access_token"); } catch (_) {}
      }
      const user = (localStorage.getItem("imoex.ops.user") || "").trim();
      const pass = localStorage.getItem("imoex.ops.pass") || "";
      if (user && pass && user.indexOf("@") < 0) {
        headers.Authorization = "Basic " + btoa(unescape(encodeURIComponent(user + ":" + pass)));
      }
    } catch (_) {}
    return headers;
  }
  function hasDeskWriteAuth() {
    try {
      const token = localStorage.getItem("trinity.supabase.access_token");
      if (token && jwtUnexpired(token)) return true;
      const user = (localStorage.getItem("imoex.ops.user") || "").trim();
      const pass = localStorage.getItem("imoex.ops.pass") || "";
      return !!(user && pass && user.indexOf("@") < 0);
    } catch (_) {
      return false;
    }
  }
  function readStoredInstrument() {
    try {
      const key = isRangeDesk() ? INST_STORE + ".range" : INST_STORE;
      return (localStorage.getItem(key) || "").trim();
    } catch (_) { return ""; }
  }
  function writeStoredInstrument(v) {
    try {
      const key = isRangeDesk() ? INST_STORE + ".range" : INST_STORE;
      if (v) localStorage.setItem(key, String(v).trim());
      else localStorage.removeItem(key);
    } catch (_) {}
  }
  function readStoredPlaybook() {
    try { return (localStorage.getItem(PB_STORE) || "").trim(); } catch (_) { return ""; }
  }
  function isMiniOilSecid(secid) {
    const u = String(secid || "").trim().toUpperCase();
    return /^(BM|BRM)[FGHJKMNQUVXZ]\d$/.test(u);
  }
  function instrumentFamily(secid) {
    const u = String(secid || "").trim();
    if (!u) return "";
    const up = u.toUpperCase();
    if (up === "GOLD" || up.indexOf("GD") === 0) return "GD";
    if (up === "MIX" || up.indexOf("MX") === 0) return "MX";
    if (up === "SI" || up === "USD" || up.indexOf("SI") === 0
        || (u.length >= 2 && u.charAt(0) === "S" && u.charAt(1) === "i")) {
      return "SI";
    }
    if (up === "RTS" || up === "RT" || up.indexOf("RI") === 0
        || (u.length >= 2 && u.charAt(0) === "R" && u.charAt(1) === "i")) {
      return "RI";
    }
    if (up.indexOf("NG") === 0) return "NG";
    if (up === "BRM" || isMiniOilSecid(up)) return "BRM";
    if (up.indexOf("BR") === 0) return "BR";
    return up.slice(0, 2);
  }
  function sameInstrumentFamily(a, b) {
    const fa = instrumentFamily(a);
    const fb = instrumentFamily(b);
    return !!(fa && fb && fa === fb);
  }
  function wantedDeskInstrument() {
    const instSel = $("sig-instrument");
    const fromSel = (instSel && instSel.value) ? instSel.value.trim() : "";
    let want = (deskInstrumentPinned || fromSel || "").trim();
    if (!want) return "";
    const fam = instrumentFamily(want);
    // Range = BR only; BRM = BRM mini; positional = BR/RI/NG/SI/GD/MX (never wipe pin).
    if (isRangeDesk()) {
      if (deskScope() === "brm" && fam !== "BRM") return "";
      if (deskScope() === "range" && fam !== "BR") return "";
    }
    return want;
  }
  function invalidateDeskFetch() {
    deskFetchGen += 1;
  }
  function writeStoredPlaybook(v) {
    try {
      if (v) localStorage.setItem(PB_STORE, String(v).trim());
    } catch (_) {}
  }
  /**
   * @param {boolean} [forceSecid=true] when true, family match rewrites option to secid
   *   (chart/server month). when false, keep live option value — stale pin must not
   *   paint BRV6 while the list already holds front-month BRX6.
   */
  function matchInstrumentOption(sel, secid, forceSecid) {
    if (!sel || !secid) return false;
    const force = forceSecid !== false;
    for (let i = 0; i < sel.options.length; i++) {
      if (String(sel.options[i].value || "").toUpperCase() === String(secid).toUpperCase()) {
        sel.value = sel.options[i].value;
        return true;
      }
    }
    const want = String(secid).toUpperCase();
    const fam = instrumentFamily(secid);
    for (let i = 0; i < sel.options.length; i++) {
      if (fam && instrumentFamily(sel.options[i].value) === fam) {
        if (force && String(sel.options[i].value || "").toUpperCase() !== want) {
          sel.options[i].value = secid;
          const label = sel.options[i].textContent || "";
          const nameBit = label.split(" · ")[0] || fam;
          sel.options[i].textContent = nameBit + " · " + formatSecidWithMonth(secid);
        }
        sel.value = sel.options[i].value;
        return true;
      }
    }
    return false;
  }
  /** After desk load: toolbar + pin must match the chart month (data.instrument). */
  function syncSelectorToChartInstrument(chartSecid) {
    if (!chartSecid) return;
    const instSel = $("sig-instrument");
    if (!instSel) return;
    const pin = deskInstrumentPinned || (instSel.value || "");
    if (pin && !sameInstrumentFamily(pin, chartSecid)) {
      // Positional pin on another family (GD while robot on BR) — leave pin alone.
      return;
    }
    if (matchInstrumentOption(instSel, chartSecid, true)) {
      deskInstrumentPinned = instSel.value || chartSecid;
      writeStoredInstrument(deskInstrumentPinned);
    }
  }
  function applyBootInstrumentFromStorage() {
    const instSel = $("sig-instrument");
    if (!instSel || instSel.options.length === 0) return;
    const fromLayout = deskLayoutDoc && deskLayoutDoc.desk && deskLayoutDoc.desk.instrument;
    let pick = deskInstrumentPinned || fromLayout || readStoredInstrument();
    if (isRangeDesk() && pick && !isOilInstrument(pick)) pick = "";
    // Family-only: do not rewrite live front-month back to a stale stored month.
    if (pick && matchInstrumentOption(instSel, pick, false)) {
      deskInstrumentPinned = instSel.value;
      writeStoredInstrument(instSel.value);
    }
    const pbSel = $("sig-playbook");
    const pbPick = (deskLayoutDoc && deskLayoutDoc.desk && deskLayoutDoc.desk.playbookId)
      || readStoredPlaybook();
    if (pbSel && pbPick && pbSel.options.length) {
      for (let i = 0; i < pbSel.options.length; i++) {
        if (pbSel.options[i].value === pbPick) {
          pbSel.value = pbPick;
          break;
        }
      }
    }
  }
  function applyUrlInstrumentOnce() {
    try {
      const inst = (new URLSearchParams(location.search).get("instrument") || "").trim();
      if (!inst) return;
      if (isRangeDesk() && !isOilInstrument(inst)) return;
      const instSel = $("sig-instrument");
      if (instSel && matchInstrumentOption(instSel, inst)) {
        deskInstrumentPinned = instSel.value;
        writeStoredInstrument(instSel.value);
        scheduleSaveDeskLayout();
      }
    } catch (_) {}
  }
  function fmtPot(v) {
    if (v == null || typeof v !== "number" || !isFinite(v)) return "—";
    return "~" + (v >= 0 ? "+" : "") + Math.round(v).toLocaleString("ru-RU") + " ₽";
  }
  function fmtPnl(v) {
    if (v == null || typeof v !== "number" || !isFinite(v)) return "—";
    const s = (v >= 0 ? "+" : "") + Math.round(v).toLocaleString("ru-RU") + " ₽";
    return s;
  }
  function shortTime(iso) {
    if (!iso) return "—";
    const m = String(iso).match(/T(\d{2}:\d{2})/);
    return m ? m[1] : iso;
  }
  /** Full when-clause: «в HH:mm» / «вчера в HH:mm» / «dd.MM в HH:mm». */
  function shortCloseWhen(iso) {
    if (!iso) return "";
    const hm = shortTime(iso);
    if (!hm || hm === "—") return "";
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})T/);
    if (!m) return "в " + hm;
    try {
      const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
      if (diff === 0) return "в " + hm;
      if (diff === 1) return "вчера в " + hm;
      return m[3] + "." + m[2] + " в " + hm;
    } catch (_) {
      return "в " + hm;
    }
  }
  function clockMeta(sit) {
    if (!sit) return "";
    const rb = sit.robotBar ? shortTime(sit.robotBar) : "";
    const cb = sit.chartBar ? shortTime(sit.chartBar) : "";
    if (rb && cb && rb !== cb) {
      return " · робот решает по закрытой свече " + rb + " · на графике текущая свеча " + cb + " · стоп по ходу бара";
    }
    if (rb) return " · робот " + rb + " · стоп по ходу бара";
    if (sit.fillModeRu) return " · " + String(sit.fillModeRu)
      .replace(/\bSL и TP\b/g, "Стоп и цель")
      .replace(/не ждать close\b/gi, "не ждать закрытия свечи");
    return "";
  }
  function lastCloseBit(sit, fp, pbId) {
    const lane = fp && fp.lanes && pbId ? fp.lanes[pbId] : null;
    const lc = (lane && lane.lastClose) || (sit && sit.lastClose) || null;
    if (!lc || !lc.exitReason) return "";
    const when = shortCloseWhen(lc.closedAt);
    const pnl = typeof lc.pnlRub === "number" ? (" " + fmtPnl(lc.pnlRub)) : "";
    const reasonRu = {
      PATH: "выход по ходу бара",
      SL: "стоп",
      TP: "цель",
      TP1: "цель 1",
      TP2: "цель 2",
      TP3: "цель 3"
    }[String(lc.exitReason).toUpperCase()] || lc.exitReason;
    return "Последняя: " + reasonRu
      + (lc.slKind === "SWEEP" ? " после выноса" : "")
      + pnl + (when ? (" " + when) : "");
  }
  function renderPaper(paper, desk) {
    const st = (paper && paper.statement) || {};
    const paperBook = st.paper || st;
    const liveBook = st.live || {};
    const todayEl = $("sig-paper-today");
    const totalEl = $("sig-paper-total");
    const laneRu = deskScope() === "positional" ? "поз."
      : (deskScope() === "brm" ? "BRM" : "диап.");
    if (todayEl) {
      todayEl.textContent = fmtPnl(paperBook.todayPnlRub);
      todayEl.title = "Сегодня · только " + laneRu + " (без смешения полос)";
      todayEl.classList.toggle("is-buy", (paperBook.todayPnlRub || 0) > 0);
      todayEl.classList.toggle("is-sell", (paperBook.todayPnlRub || 0) < 0);
    }
    if (totalEl) {
      const w = (paperBook.wins || 0) + "/" + (paperBook.losses || 0);
      const runsBook = st.research || {};
      const runsN = Number(runsBook.closedCount || 0);
      const liveN = Number(liveBook.closedCount || 0);
      const bits = [fmtPnl(paperBook.realizedPnlRub) + " " + laneRu + " · " + w];
      if (runsN > 0) bits.push(fmtPnl(runsBook.realizedPnlRub) + " прогоны");
      if (liveN > 0) bits.push(fmtPnl(liveBook.realizedPnlRub) + " боевая");
      totalEl.textContent = bits.join(" · ");
      totalEl.title = "Счёт этой полосы (" + laneRu + "), не сумма Exclusive+positional";
      totalEl.classList.toggle("is-buy", (paperBook.realizedPnlRub || 0) > 0);
      totalEl.classList.toggle("is-sell", (paperBook.realizedPnlRub || 0) < 0);
    }
    const panel = $("signal-paper-panel");
    const body = $("signal-paper-body");
    const meta = $("signal-paper-meta");
    const raw = (paper && (paper.todayTrades || paper.recentTrades)) || [];
    const today = mskTodayYmd();
    const wantInst = desk && desk.instrument;
    const wantPb = viewPlaybookId();
    const rows = raw.filter(function (t) {
      if (!isSameMskDay(t && (t.closedAt || t.openedAt), today)) return false;
      if (wantInst && t.instrument && !sameInstrumentFamily(t.instrument, wantInst)) return false;
      if (wantPb && wantPb !== "both") {
        const pb = playbookFromTrade(t);
        if (!pb || pb !== wantPb) return false;
      }
      const id = String((t && t.id) || "");
      if (id.indexOf("BRX6-2026-10-06T06-00") >= 0) return false;
      if (id.indexOf("BRX6-2026-10-09T16-45") >= 0) return false;
      return true;
    });
    const latest = paper && paper.latestClose;
    if (latest && latest.id && isSameMskDay(latest.closedAt, today)) {
      const latestPb = playbookFromTrade(latest);
      const samePb = !wantPb || wantPb === "both" || latestPb === wantPb;
      const has = rows.some(function (t) { return t && t.id === latest.id; });
      const voided = String(latest.id || "").indexOf("BRX6-2026-10-06T06-00") >= 0
          || String(latest.id || "").indexOf("BRX6-2026-10-09T16-45") >= 0;
      if (samePb && !has && !voided) {
        rows.unshift(latest);
      }
    }
    if (!panel || !body) return;
    if (!rows.length) {
      panel.hidden = true;
      body.innerHTML = "";
      if (meta) meta.textContent = "";
      scheduleFlushReadToPaper();
      return;
    }
    panel.hidden = false;
    if (meta) {
      const rowPnl = rows.reduce(function (sum, t) {
        const n = t && t.pnlRub;
        return sum + (typeof n === "number" ? n : 0);
      }, 0);
      const laneRu = deskScope() === "positional" ? "позиционная"
        : (deskScope() === "brm" ? "BRM мини" : "диапазонная");
      meta.textContent = "Сегодня · " + laneRu + " · " + ruDeals(rows.length)
        + " · результат " + fmtPnl(rowPnl)
        + " · полный журнал — «Отчёт» в меню";
    }
    body.innerHTML = rows.map(function (t) {
      const pnl = t.pnlRub;
      const cls = pnl > 0 ? "is-buy" : (pnl < 0 ? "is-sell" : "");
      return "<tr>"
        + "<td>" + shortDate(t.closedAt || t.openedAt) + "</td>"
        + "<td>" + shortTime(t.openedAt)
        + (t.entryPrice != null ? " · " + fmtPx(t.entryPrice) : "") + "</td>"
        + "<td>" + shortTime(t.closedAt)
        + (t.exitPrice != null ? " · " + fmtPx(t.exitPrice) : "") + "</td>"
        + "<td>" + (t.side === "BUY" ? "покупка" : (t.side === "SELL" ? "продажа" : (t.side || "—"))) + "</td>"
        + "<td>" + fmtQtyFilledPlanned(t) + "</td>"
        + "<td>" + escHtml(({
          PATH: "по ходу бара",
          SL: "стоп",
          TP: "цель",
          TP1: "цель 1",
          TP2: "цель 2",
          TP3: "цель 3"
        })[String(t.exitReason || "").toUpperCase()] || t.exitReason || "—") + "</td>"
        + "<td class='" + cls + "'>" + fmtPnl(pnl) + "</td>"
        + "<td>" + escHtml(String(t.tag || "—") === "SANDBOX_FAIR" ? "бумага" : (t.tag || "—")) + "</td>"
        + "</tr>";
    }).join("");
    scheduleFlushReadToPaper();
  }
  function sameInstrumentFamily(a, b) {
    if (!a || !b) return !a && !b;
    if (String(a).toUpperCase() === String(b).toUpperCase()) return true;
    function fam(x) {
      const s = String(x).toUpperCase();
      if (s === "BRM" || isMiniOilSecid(s)) return "BRM";
      if (s.indexOf("BR") === 0) return "BR";
      if (s.indexOf("RI") === 0 || s.indexOf("RTS") === 0) return "RI";
      if (s.indexOf("SI") === 0) return "SI";
      if (s.indexOf("NG") === 0) return "NG";
      if (s.indexOf("GD") === 0) return "GD";
      if (s.indexOf("MX") === 0 || s.indexOf("MIX") === 0) return "MX";
      return s.replace(/\d+$/, "");
    }
    return fam(a) === fam(b);
  }
  function playbookFromTrade(t) {
    const id = (t && t.id) ? String(t.id) : "";
    if (id.indexOf("retail-brm-m5") >= 0) return "retail-brm-m5";
    if (id.indexOf("positional-volume-h1") >= 0) return "positional-volume-h1";
    if (id.indexOf("levels-profile-br-m5") >= 0) return "levels-profile-br-m5";
    const notes = (t && t.notes) ? String(t.notes) : "";
    const m = notes.match(/playbook=([^\s.;]+)/);
    return m ? m[1] : null;
  }
  /** Filled lots vs armed grid — e.g. 1/3 when only one limit filled. */
  function fmtQtyFilledPlanned(t) {
    if (!t || t.qty == null) return "—";
    const filled = Number(t.qty);
    const planned = t.plannedQty != null ? Number(t.plannedQty) : NaN;
    if (Number.isFinite(planned) && planned > 0 && planned !== filled) {
      return filled + "/" + planned;
    }
    const notes = (t.notes && String(t.notes)) || "";
    const m = notes.match(/filled\s+(\d+)\s*\/\s*(\d+)/i);
    if (m) return m[1] + "/" + m[2];
    return String(filled);
  }
  function shortDate(iso) {
    if (!iso) return "—";
    const m = String(iso).match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + "." + m[2] + "." + m[1];
    return String(iso).slice(0, 10);
  }
  function mskTodayYmd() {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Moscow",
        year: "numeric", month: "2-digit", day: "2-digit"
      }).format(new Date());
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }
  function isSameMskDay(iso, ymd) {
    if (!iso || !ymd) return false;
    const s = String(iso);
    if (s.length >= 10 && s.slice(0, 10) === ymd) return true;
    try {
      const d = new Date(s);
      if (isNaN(d.getTime())) return false;
      const fmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Moscow",
        year: "numeric", month: "2-digit", day: "2-digit"
      });
      return fmt.format(d) === ymd;
    } catch (_) {
      return false;
    }
  }
  function fmtPx(v) {
    if (v == null || typeof v !== "number" || !isFinite(v)) return "—";
    return v.toFixed(2);
  }
  function microVisionPhrases(data) {
    const sit = (data && data.situation) || {};
    const positional = deskScope() === "positional" || (data && data.deskScope === "positional");
    const hunt = positional
      ? (data.positionalHunt || sit.positionalHunt || {})
      : (data.exclusiveHunt || sit.exclusiveHunt || {});
    if (!hunt || (typeof hunt !== "object")) return [];
    const lines = [];
    const wait = String(hunt.waitReason || "");
    const crowd = String(hunt.crowd || "").toUpperCase();
    const whale = String(hunt.whale || "").toUpperCase();
    const pattern = String(hunt.impulsePattern || "").toUpperCase();
    const direction = String(hunt.impulseDirection || "").toUpperCase();
    const fresh = !!hunt.impulseFresh;
    const spoof = !!hunt.spoofPull;
    const blocked = !!hunt.blocksNewArm;

    if (blocked) {
      if (/сбор лоев|swept.?low|SPIKE/i.test(wait) || (pattern === "STOP_HUNT" && direction === "SPIKE")) {
        lines.push("Сейчас в стакане и ленте похоже на ловушку: классический сбор лоев — дёрнули вниз, сняли стопы, цену вернули. Шорт в этот вынос не ставим.");
      } else if (/сбор хаёв|swept.?high/i.test(wait) || (pattern === "STOP_HUNT" && direction === "DUMP")) {
        lines.push("Сейчас в стакане и ленте похоже на ловушку: сбор хаёв — вынесли стопы сверху и закрыли ниже. Лонг в этот вынос не ставим.");
      } else if (/нож/i.test(wait) || pattern === "KNIFE") {
        lines.push("В ленте нож вниз: продажи каскадом. Покупку в этот удар не берём — сначала дождаться отбоя у полки.");
      } else if (/ракет|импульс вверх/i.test(wait) || pattern === "ROCKET") {
        lines.push("В ленте ракета вверх. Шорт в этот разгон не ставим — ждём отбой у верхней полки.");
      } else if (/футпринт|крупный объём|кит|whale/i.test(wait) || whale === "AGAINST") {
        lines.push("В ленте у полки крупный объём против нашей стороны — это ловушка. Вход откладываем, сторону плана не переворачиваем.");
      } else if (/стакане|толп|crowd/i.test(wait) || crowd === "AGAINST") {
        lines.push("В стакане у зоны толпа стоит против нашего отскока. Сейчас в сделку не входим.");
      } else if (/spoof|снята|стену/i.test(wait) || spoof) {
        lines.push("У полки сняли крупную заявку без опоры — стену в стакане не считаем якорем. Новый вход не ставим.");
      } else if (/фундамент/i.test(wait)) {
        lines.push("Фундамент и стакан против стороны часа — новый вход откладываем.");
      } else if (wait) {
        lines.push("Микро против входа: " + wait.replace(/^exclusive hunt:\s*/i, "").replace(/^positional hunt:\s*/i, ""));
      } else {
        lines.push("Сейчас в стакане и ленте ловушка против входа — робот вход не ставит.");
      }
      return lines;
    }

    // Clear / soft-ok view
    if (fresh && pattern === "STOP_HUNT" && direction === "SPIKE") {
      lines.push("Был сбор лоев (вынос вниз и возврат). Для покупки от нижней полки это не ловушка — для шорта было бы опасно.");
    } else if (fresh && pattern === "STOP_HUNT" && direction === "DUMP") {
      lines.push("Был сбор хаёв (вынос вверх и возврат). Для продажи от верхней полки это не ловушка — для лонга было бы опасно.");
    } else if (fresh && pattern === "KNIFE") {
      lines.push("Недавно в ленте был нож. Покупку в каскад робот не берёт — ждём отбой.");
    } else if (fresh && pattern === "ROCKET") {
      lines.push("Недавно в ленте была ракета. Шорт в разгон робот не берёт.");
    }

    if (whale === "WITH") {
      lines.push("В ленте у полки крупный объём с нашей стороны — профиль ленты вход не отменяет.");
    } else if (whale === "AGAINST") {
      lines.push("В профиле ленты у полки крупный объём против сетапа.");
    } else if (crowd === "AGAINST") {
      lines.push("В стакане у зоны толпа стоит против отскока.");
    } else if (whale === "NEUTRAL" && crowd === "NEUTRAL" && !lines.length) {
      lines.push("Сейчас в стакане и ленте явной ловушки против входа не видно.");
    } else if (crowd === "WITH") {
      lines.push("В стакане у зоны больше лотов с нашей стороны — толпа не против.");
    } else if (crowd === "NEUTRAL" && !lines.length) {
      lines.push("Сейчас в стакане и ленте явной ловушки против входа не видно.");
    } else if (!lines.length) {
      lines.push("Сейчас в стакане и ленте явной ловушки против входа не видно.");
    }

    if (spoof) {
      lines.push("У полки мелькала крупная заявка и снялась — стену проверяем осторожно.");
    }
    return lines;
  }

  /** Market lead only (no robot status) — used in «Что произошло». */
  function commentaryWhatHtml(data) {
    const c = (data && data.commentary) || ((data && data.situation) ? data.situation.commentary : null);
    if (!c || !c.headline) return "";
    const story = Array.isArray(c.story) ? c.story : [];
    let html = "<div class='signal-narration signal-narration--market'>";
    html += "<p class='signal-narration-head'>";
    if (c.verdict) html += "<strong>" + escHtml(c.verdict) + "</strong> — ";
    html += escHtml(userFacingStory(c.headline) || c.headline) + "</p>";
    story.forEach(function (p) {
      if (!p) return;
      const text = userFacingStory(p);
      if (!text) return;
      const u = text.toLowerCase();
      if (u.indexOf("очк") >= 0 || u.indexOf("чек-лист") >= 0 || u.indexOf("playbook") >= 0) return;
      if (u.indexOf("робот") >= 0 && (u.indexOf("вход") >= 0 || u.indexOf("ждёт") >= 0)) return;
      html += "<p class='signal-narration-p'>" + escHtml(text) + "</p>";
    });
    if (c.disclaimer) {
      html += "<p class='signal-narration-disc'>" + escHtml(c.disclaimer) + "</p>";
    }
    html += "</div>";
    return html;
  }

  /** Iceberg / DOM / tape — «Почему · кто несёт». */
  function commentaryWhyHtml(data) {
    const microLines = microVisionPhrases(data);
    const hunt = (deskScope() === "positional" || (data && data.deskScope === "positional"))
      ? ((data && data.positionalHunt) || ((data && data.situation) ? data.situation.positionalHunt : null) || {})
      : ((data && data.exclusiveHunt) || ((data && data.situation) ? data.situation.exclusiveHunt : null) || {});
    const ru = hunt && hunt.ru ? String(hunt.ru).trim() : "";
    if (!microLines.length && !ru) return "";
    let html = "<div class='signal-narration signal-narration--why'>";
    if (ru && microLines.indexOf(ru) < 0) {
      html += "<p class='signal-narration-p'>" + escHtml(ru) + "</p>";
    }
    microLines.forEach(function (line) {
      html += "<p class='signal-narration-p signal-narration-micro'>" + escHtml(line) + "</p>";
    });
    html += "</div>";
    return html;
  }

  function commentaryHtml(data) {
    return commentaryWhatHtml(data) + commentaryWhyHtml(data);
  }
  function contractExpiryBriefHtml(sit, esc) {
    const ex = sit && sit.contractExpiry;
    if (!ex || !ex.headline) return "";
    const cls = ex.isToday ? "signal-brief-expiry signal-brief-expiry--today" : "signal-brief-expiry";
    let html = "<p class='" + cls + "'><strong>" + esc(humanizeDeskReason(ex.headline)) + "</strong>";
    if (ex.detail) html += " — " + esc(humanizeDeskReason(ex.detail));
    html += "</p>";
    return html;
  }
  function isDeskEventUpcoming(e) {
    return e && (e.status === "UPCOMING" || e.status === "TODAY");
  }
  function positionalWindText() {
    const fab = $("signal-status-wind");
    if (!fab) return "";
    const text = String(fab.innerText || fab.textContent || "").replace(/\s+/g, " ").trim();
    const parts = [];
    const h1 = text.match(/час\s*[↑↓↔→←]?\s*([^\s,]+)/i);
    const h4 = text.match(/4ч\s*[↑↓↔→←]?\s*([^\s,]+)/i);
    const day = text.match(/день\s*[↑↓↔→←]?\s*([^\s,]+)/i);
    if (h1 && h1[1] && h1[1] !== "—") parts.push("час — " + h1[1]);
    if (h4 && h4[1] && h4[1] !== "—") parts.push("4 часа — " + h4[1]);
    if (day && day[1] && day[1] !== "—") parts.push("день — " + day[1]);
    return parts.join(", ");
  }

  function positionalMarketLead(data, close, bars, htf) {
    const name = (data && data.instrument) || "";
    const px = close != null ? fmtPx(close) : "—";
    let trend = "на часе нет направленного движения";
    if (htf === "UP") trend = "часовой тренд вверх";
    else if (htf === "DOWN") trend = "часовой тренд вниз";
    const last = bars && bars.length ? bars[bars.length - 1] : null;
    let bar = "";
    if (last && typeof last.open === "number" && typeof last.close === "number") {
      const diff = last.close - last.open;
      const dir = Math.abs(diff) < 0.005 ? "закрылась около открытия" : (diff > 0 ? "идёт вверх от открытия" : "идёт вниз от открытия");
      bar = " Текущая часовая свеча " + dir
        + (typeof last.low === "number" && typeof last.high === "number"
          ? ", её диапазон " + fmtPx(last.low) + "–" + fmtPx(last.high) : "") + ".";
    }
    return (name ? name + " " : "") + px + ": " + trend + "." + bar;
  }

  function positionalRecentBars(bars) {
    if (!bars || bars.length < 4) return "";
    const look = bars.slice(-6).filter(function (b) {
      return b && typeof b.high === "number" && typeof b.low === "number";
    });
    if (!look.length) return "";
    const hi = Math.max.apply(null, look.map(function (b) { return b.high; }));
    const lo = Math.min.apply(null, look.map(function (b) { return b.low; }));
    const first = look[0];
    const last = look[look.length - 1];
    let move = "";
    if (typeof first.close === "number" && typeof last.close === "number") {
      const pts = Math.round((last.close - first.close) / 0.01);
      if (pts > 3) move = " За эти часы закрытие поднялось на " + pts + " п.";
      else if (pts < -3) move = " За эти часы закрытие опустилось на " + Math.abs(pts) + " п.";
      else move = " За эти часы закрытие почти не изменилось.";
    }
    return "Последние " + look.length + " часовых свечей прошли диапазон " + fmtPx(lo) + "–" + fmtPx(hi) + "." + move;
  }

  function positionalVolumeNear(data, close) {
    const profile = (data && Array.isArray(data.profile)) ? data.profile : [];
    if (close == null || !profile.length) return "";
    const near = profile.filter(function (p) {
      return p && isFinite(Number(p.price)) && Math.abs(Number(p.price) - close) <= 0.8;
    });
    if (!near.length) return "";
    const below = near.filter(function (p) { return Number(p.price) < close - 0.005; })
      .sort(function (a, b) { return Number(b.volume || 0) - Number(a.volume || 0); })[0];
    const above = near.filter(function (p) { return Number(p.price) > close + 0.005; })
      .sort(function (a, b) { return Number(b.volume || 0) - Number(a.volume || 0); })[0];
    const parts = [];
    if (below) parts.push("ниже цены — у " + fmtPx(Number(below.price)));
    if (above) parts.push("выше цены — у " + fmtPx(Number(above.price)));
    if (!parts.length) return "";
    return "Ближайшие скопления объёма на профиле: " + parts.join(", ") + ".";
  }

  function positionalFlowText(data) {
    const sit = (data && data.situation) || {};
    const lines = [];
    if (sit.domBidLots5 != null && sit.domAskLots5 != null) {
      const bid = Math.round(Number(sit.domBidLots5));
      const ask = Math.round(Number(sit.domAskLots5));
      let balance = "спрос и предложение близки";
      if (bid > ask * 1.15) balance = "спроса больше";
      else if (ask > bid * 1.15) balance = "предложения больше";
        lines.push("Стакан, ближние 5 уровней: спрос " + bid + " / предложение " + ask + " — " + balance + ".");
    }
    const fps = (data && Array.isArray(data.footprint)) ? data.footprint : [];
    const last = fps.length ? fps[fps.length - 1] : null;
    if (last && Array.isArray(last.levels) && last.levels.length) {
      let buy = 0;
      let sell = 0;
      let big = null;
      last.levels.forEach(function (lv) {
        const b = Number(lv.buy) || 0;
        const s = Number(lv.sell) || 0;
        buy += b;
        sell += s;
        if (!big || b + s > (Number(big.buy) || 0) + (Number(big.sell) || 0)) big = lv;
      });
      if (buy + sell > 0) {
        const delta = Math.round(buy - sell);
        let line = "Лента текущей часовой свечи: покупки " + Math.round(buy) + " л, продажи " + Math.round(sell)
          + " л, дельта " + (delta >= 0 ? "+" : "") + delta
          + " — агрессор " + (delta > 0 ? "покупатель" : (delta < 0 ? "продавец" : "не выражен")) + ".";
        if (big) {
          const bb = Number(big.buy) || 0;
          const bs = Number(big.sell) || 0;
          line += " Самый крупный объём этой свечи у " + fmtPx(Number(big.price))
            + ": покупки " + Math.round(bb) + " × продажи " + Math.round(bs) + ".";
        }
        lines.push(line);
        const bid = Number(sit.domBidLots5);
        const ask = Number(sit.domAskLots5);
        if (isFinite(bid) && isFinite(ask) && sit.domBidLots5 != null && sit.domAskLots5 != null) {
          const bookSide = bid > ask * 1.15 ? "BUY" : (ask > bid * 1.15 ? "SELL" : "");
          const tapeSide = delta > 0 ? "BUY" : (delta < 0 ? "SELL" : "");
          if (bookSide && tapeSide && bookSide !== tapeSide) {
            lines.push("Стакан показывает заявки, которые стоят в очереди: там больше "
              + (bookSide === "BUY" ? "спроса" : "предложения")
              + ". Лента показывает уже прошедшие сделки: там агрессор "
              + (tapeSide === "BUY" ? "покупатель" : "продавец")
              + ". Сейчас они смотрят в разные стороны.");
          }
        }
      }
    }
    return lines;
  }

  function positionalMicroText(data) {
    const hunt = (data && data.positionalHunt) || ((data && data.situation) ? data.situation.positionalHunt : null) || {};
    const lines = [];
    if (hunt.spoofPull) {
      lines.push("У цены сняли крупную заявку без опоры — эту стену в стакане нельзя считать поддержкой.");
    }
    const impulse = ((data && data.situation) || {}).impulse || {};
    if (impulse.active && impulse.headline) {
      lines.push(String(impulse.headline));
    }
    const whale = String(hunt.whale || "").toUpperCase();
    if (whale === "WITH" || whale === "AGAINST") {
      lines.push("В профиле ленты у зоны есть крупный объём.");
    }
    return lines;
  }

  function buildPositionalBrief(data) {
    const esc = escHtml;
    const hasDf = !!(data && data.decisionFrame && data.decisionFrame.summary);
    const bars = deskBars(data);
    const last = bars.length ? bars[bars.length - 1] : null;
    const close = last && typeof last.close === "number" ? last.close : null;
    const sit = data.situation || {};
    const plan = data.plan || {};
    const st = data.structure || {};
    const sig = data.signal || {};
    const paperSt = (data.paper && data.paper.statement) || {};
    const events = data.events || [];
    const title = instrumentTitle(data);
    const tf = data.timeframe || "H1";
    const posture = sit.posture || "SCANNING";
    const postureRu = ({
      IN_TRADE: "В СДЕЛКЕ",
      WAITING_FILL: "ЖДЁТ ИСПОЛНЕНИЯ",
      WATCHING_ZONE: "СМОТРИТ ЗОНУ",
      NOT_IN_TRADE: "НЕ В СДЕЛКЕ",
      SCANNING: "СКАНИРУЕТ"
    })[posture] || posture;
    const reason = humanizeDeskReason(sit.why || data.summary || plan.rationale || "");
    const hunt = data.positionalHunt || sit.positionalHunt || {};
    const htf = sit.htf || st.htf || "?";
    const range = plan.range || {};
    const grid = plan.grid || {};

    let html = "<div class='signal-analytics'><section class='signal-analytics-sec' data-sec='what'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Что произошло</p>";
    html += "<p class='signal-analytics-lead'>" + esc(positionalMarketLead(data, close, bars, htf)) + "</p>";
    html += "<ul class='signal-brief-list'>";
    html += "<li>" + esc(title) + " · <strong>" + (close != null ? fmtPx(close) : "—")
      + "</strong> · " + (tf === "H1" ? "час" : esc(tf)) + "</li>";
    if (htf === "UP") {
      html += "<li>Тренд на часе <strong>вверх</strong>: максимумы и минимумы растут лесенкой.</li>";
    } else if (htf === "DOWN") {
      html += "<li>Тренд на часе <strong>вниз</strong>: максимумы и минимумы снижаются.</li>";
    } else {
      html += "<li>Максимумы и минимумы часа не выстроились в лесенку, цена ходит в стороны.</li>";
    }
    const windText = positionalWindText();
    if (windText) {
      html += "<li>Ветер: " + esc(windText) + ".</li>";
    }
    const recent = positionalRecentBars(bars);
    if (recent) {
      html += "<li>" + esc(recent) + "</li>";
    }
    const volumeNear = positionalVolumeNear(data, close);
    if (volumeNear) {
      html += "<li>" + esc(volumeNear) + "</li>";
    }
    const snPos = sit.sessionNorm || {};
    if (snPos.text) {
      html += "<li>" + esc(String(snPos.text)) + "</li>";
    }
    if (range.low != null && range.high != null) {
      html += "<li>Промежуточная полка объёма: " + fmtPx(range.low) + "–" + fmtPx(range.high)
        + (range.valid === false ? " · пока не рабочая" : "") + "</li>";
    }
    const levels = st.checklistLevels || [];
    if (levels.length) {
      html += "<li>Полки объёма: " + levels.map(function (l) {
        const role = l.role === "ENTRY_ZONE" ? "вход" : ("полка " + String(l.role || "").replace(/^HVN_?/i, ""));
        return esc(role) + " " + (l.rangeLow != null ? fmtPx(l.rangeLow) + "–" + fmtPx(l.rangeHigh) : fmtPx(l.price));
      }).join("; ") + "</li>";
    }
    const noteRu = humanizeDeskReason(st.note || "");
    if (noteRu && noteRu.indexOf("positional") < 0 && noteRu.indexOf("Структура позиционного входа") < 0 && /[А-Яа-я]/.test(noteRu)) {
      html += "<li>" + esc(noteRu) + "</li>";
    }
    const srcRu = h1SourceRu(data.h1Source);
    html += "<li>На графике " + (data.barCount || bars.length) + " часовых свечей"
      + (srcRu ? (" · " + esc(srcRu)) : "") + "</li>";
    html += "</ul></section>";

    html += "<section class='signal-analytics-sec' data-sec='why'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Почему · кто несёт</p>";
    const posFlow = positionalFlowText(data);
    if (posFlow.length) {
      posFlow.forEach(function (line) {
        html += "<p class='signal-brief-note'>" + esc(line) + "</p>";
      });
    }
    const posMicro = positionalMicroText(data);
    posMicro.forEach(function (line) {
      html += "<p class='signal-brief-note'>" + esc(line) + "</p>";
    });
    if (!posFlow.length && !posMicro.length) {
      html += "<p class='signal-brief-note'>Явного перевеса в стакане и ленте сейчас не видно.</p>";
    }
    if (hunt.fa) {
      const fa = String(hunt.fa).toUpperCase();
      const faRu = fa === "WITH" ? "с трендом часа"
        : (fa === "AGAINST" ? "против тренда часа" : "нейтрален");
      html += "<p class='signal-brief-note'>Фундамент (FA): <strong>" + esc(faRu) + "</strong>"
        + (hunt.faDriver ? (" · драйвер " + esc(String(hunt.faDriver))) : "")
        + ".</p>";
    }
    html += "</section>";

    html += "<section class='signal-analytics-sec' data-sec='expect'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Что ждать</p>";
    if (range.low != null && range.high != null) {
      html += "<p>Ждём подход к промежуточной полке " + fmtPx(range.low) + "–" + fmtPx(range.high)
        + " и подтверждение микро у зоны.</p>";
    } else if (htf === "UP" || htf === "DOWN") {
      html += "<p>Часовой тренд уже есть: " + (htf === "DOWN" ? "вниз" : "вверх")
        + ". Ждём подход к рабочей промежуточной полке объёма по стороне этого тренда.</p>";
    } else {
      html += "<p>Час пока без направления. Картина станет яснее, когда максимумы и минимумы часа выстроятся в лесенку и рядом с ценой соберётся промежуточная полка объёма.</p>";
    }
    html += "</section>";

    if (!hasDf) {
      html += "<p class='signal-brief-kicker signal-brief-kicker--robot"
        + (posture === "IN_TRADE" ? " is-in-trade" : "")
        + "'>Робот · " + esc(postureRu) + "</p>";
      html += "<p>" + esc(engineStateRu(plan.state || sit.engineState || data.engineState || "SCAN"));
      const side = (sit.setupLevels && sit.setupLevels.side) || plan.side || sig.side || "";
      if (side === "BUY") html += " · лонг";
      else if (side === "SELL") html += " · шорт";
      html += " · "
        + (sit.liveExecution || data.liveExecution ? "боевой счёт"
          : ((deskScope() === "positional"
              ? data.positionalAutoExecution
              : (sit.autoExecution || data.autoExecution)) ? "песочница (бумага на H1)" : "только сигнал"))
        + ".</p>";
      html += "<p>" + esc(reason || "Робот включён и смотрит час. По чеклисту входа сейчас нет.") + "</p>";
      html += "<p class='signal-brief-note'>" + esc(String(sit.fillModeRu || "Стоп и цель — по ходу бара, как у брокера.")
        .replace(/\bSL и TP\b/g, "Стоп и цель")
        .replace(/не ждать close\b/gi, "не ждать закрытия свечи")) + "</p>";
      if (grid && grid.totalQty) {
        html += "<p class='signal-brief-note'>Сетка усреднения 1:1:2:4, всего " + grid.totalQty + " лот."
          + (grid.avg != null ? (" Средняя " + fmtPx(grid.avg) + ".") : "")
          + (plan.stopLoss != null ? (" Стоп " + fmtPx(plan.stopLoss) + ".") : "")
          + (plan.tp1 != null ? (" Тейк " + fmtPx(plan.tp1) + ".") : "")
          + "</p>";
      }
      const fp = sit.fairPaper || {};
      if (fp.open) {
        const os = fp.open.side === "BUY" ? "лонг" : (fp.open.side === "SELL" ? "шорт" : (fp.open.side || ""));
        html += "<p class='signal-brief-note'><strong>В бумаге открыто:</strong> "
          + esc(os) + " по " + fmtPx(fp.open.avg) + ", " + fp.open.qty + " лот."
          + (fp.open.sl != null ? (" Стоп " + fmtPx(fp.open.sl) + ".") : "")
          + (fp.open.candleTrail
            ? " Стоп за закрытой свечой: с нами подтягиваем, против нас стоит."
            : " Пока сетка добирается, стоп в полке объёма.")
          + "</p>";
      } else if (fp.pending) {
        html += "<p class='signal-brief-note'>Лимитки выставлены, ждём исполнение"
          + (fp.pending.side ? (" (" + (fp.pending.side === "BUY" ? "лонг" : "шорт") + ")") : "")
          + ".</p>";
      }
      if (fp.lastClose && fp.lastClose.pnlRub != null) {
        html += "<p class='signal-brief-note'>Последнее закрытие: "
          + esc(({ SL: "стоп", TP: "тейк", TP1: "тейк-1", TP2: "тейк-2", TP3: "тейк-3",
              TP1_FULL: "тейк-1 (весь)", BE: "безубыток", BE_STOP: "стоп в БУ", TIME: "по времени" })[fp.lastClose.exitReason]
            || humanizeDeskReason(fp.lastClose.exitReason || "выход"))
          + " · "
          + (fp.lastClose.pnlRub >= 0 ? "+" : "") + Math.round(fp.lastClose.pnlRub) + " ₽.</p>";
      }
    }

    html += buildMarketMemorySection(data, esc) + buildDayReviewSection(data, esc);

    html += "<section class='signal-analytics-sec signal-brief-dense' data-sec='fa'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Фундамент</p>";
    html += contractExpiryBriefHtml(sit, esc);
    const expiryHeadline = sit.contractExpiry && sit.contractExpiry.headline
      ? String(sit.contractExpiry.headline).trim() : "";
    const upcoming = events.filter(isDeskEventUpcoming)
      .filter(function (e) {
        return !(expiryHeadline && String(e.title || "").trim() === expiryHeadline);
      })
      .slice(0, 3);
    if (upcoming.length) {
      html += "<p>Скоро: " + upcoming.map(function (e) {
        return "<strong>" + esc(e.title) + "</strong> " + esc(e.date || "") + " " + esc(e.time || "");
      }).join("; ") + ".</p>";
    } else {
      html += "<p class='signal-brief-note'>В календаре этого инструмента других ближайших событий нет.</p>";
    }
    if (sit.sessionBlock) {
      html += "<p class='signal-brief-note'>Сессия: " + esc(humanizeDeskReason(sit.sessionBlock)) + "</p>";
    }
    if (sit.newsDisclaimer && !/диапазонн|Exclusive/i.test(String(sit.newsDisclaimer))) {
      html += "<p class='signal-brief-note'>" + esc(humanizeDeskReason(sit.newsDisclaimer)) + "</p>";
    }
    html += "</section>";
    html += instrumentSelectBriefHtml(data, esc);
    html += "</div>";

    if (paperSt && typeof paperSt.todayPnlRub === "number") {
      html += "<div class='signal-brief-dense'><p class='signal-brief-kicker signal-brief-kicker--gold'>Счёт бумаги · позиционная</p>"
        + "<p>Сегодня <strong>" + ((paperSt.todayPnlRub >= 0 ? "+" : "")
          + Math.round(paperSt.todayPnlRub).toLocaleString("ru-RU")) + " ₽</strong>"
        + " · " + (paperSt.wins || 0) + "/" + (paperSt.losses || 0)
        + " по этому инструменту / плейбуку.</p></div>";
    }
    return html;
  }
  /** Strip engine prefixes from hunt soft/wait lines. */
  function cleanHuntReason(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    s = s.replace(/^exclusive hunt(?: soft)?\s*\[[^\]]+\]:\s*/i, "");
    s = s.replace(/^exclusive hunt:\s*/i, "");
    s = s.replace(/^positional hunt:\s*/i, "");
    s = s.replace(/\bsize\s*[×x]\s*0\.5\b/gi, "объём входа ×0.5");
    return s.replace(/\s+/g, " ").trim();
  }

  function huntBag(data) {
    const sit = (data && data.situation) || {};
    return (data && data.exclusiveHunt) || sit.exclusiveHunt || {};
  }

  function clarityCarrierLead(data) {
    const curtain = curtainBag(data);
    if (curtain && curtain.whyRu) {
      return String(curtain.whyRu);
    }
    if (curtain && curtain.nowRu) {
      return String(curtain.nowRu);
    }
    const sit = (data && data.situation) || {};
    const hunt = huntBag(data);
    const crowd = String(hunt.crowd || "").toUpperCase();
    const whale = String(hunt.whale || "").toUpperCase();
    const spoof = !!hunt.spoofPull;
    const skew = Number(sit.domSkew);
    const delta = Number(hunt.delta != null ? hunt.delta : ((sit.cluster && sit.cluster.delta) || 0));
    const large = Number(hunt.largePrintLots != null ? hunt.largePrintLots
      : ((sit.cluster && sit.cluster.largePrintLots) || 0));
    const parts = [];
    if (spoof) parts.push("у полки мелькнула и снялась стена (спуф) — якорем её не считаем");
    if (whale === "AGAINST") parts.push("в ленте крупный объём против стороны сетапа");
    else if (whale === "WITH") parts.push("в ленте крупный объём с нашей стороны");
    else if (large > 0) parts.push("у полки были крупные принты (~" + Math.round(large) + " лот)");
    if (crowd === "AGAINST") parts.push("толпа в стакане против отскока");
    else if (crowd === "WITH") parts.push("толпа в стакане на стороне отскока");
    if (isFinite(skew) && Math.abs(skew) >= 40) {
      parts.push(skew > 0
        ? ("стакан давит покупками (перевес спроса ~" + Math.round(skew) + " лот)")
        : ("стакан давит продажами (перевес предложения ~" + Math.round(Math.abs(skew)) + " лот)"));
    } else if (sit.domBidLots5 != null) {
      parts.push("стакан около баланса");
    }
    if (isFinite(delta) && Math.abs(delta) >= 30) {
      parts.push(delta > 0
        ? ("дельта у полки +" + Math.round(delta) + " — агрессор покупатель")
        : ("дельта у полки " + Math.round(delta) + " — агрессор продавец"));
    }
    if (!parts.length) {
      return "Прямо сейчас за ширмой тихо: ни стены, ни поглощения, ни жирного кита — пауза, не «пусто».";
    }
    return "Сейчас за ценой: " + parts.join("; ") + ".";
  }

  function pictureLevelName(z, top, grammatical) {
    const soft = isSoftZone(z);
    if (grammatical === "gen") {
      if (top) return soft ? "кандидата на верхнюю полку" : "верхней полки";
      return soft ? "кандидата на нижнюю полку" : "нижней полки";
    }
    if (grammatical === "inst") {
      if (top) return soft ? "кандидатом на верхнюю полку" : "верхней полкой";
      return soft ? "кандидатом на нижнюю полку" : "нижней полкой";
    }
    if (grammatical === "acc") {
      if (top) return soft ? "кандидата на верхнюю полку" : "верхнюю полку";
      return soft ? "кандидата на нижнюю полку" : "нижнюю полку";
    }
    if (top) return soft ? "кандидат на верхнюю полку" : "верхняя полка";
    return soft ? "кандидат на нижнюю полку" : "нижняя полка";
  }

  function pictureBand(z) {
    if (!z || !finitePrice(Number(z.low)) || !finitePrice(Number(z.high))) return "";
    return fmtPx(Number(z.low)) + "–" + fmtPx(Number(z.high));
  }

  function picturePoints(n) {
    const x = Math.abs(Math.round(n));
    const n10 = x % 10;
    const n100 = x % 100;
    if (n10 === 1 && n100 !== 11) return x + " пункт";
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return x + " пункта";
    return x + " пунктов";
  }

  function pictureSessionClosed(data) {
    const sit = (data && data.situation) || {};
    return sit.sessionTradable === false;
  }

  /**
   * One market picture for the first screen:
   * where price is, whether the level is a shelf or a candidate,
   * who holds price, and what would remove this picture.
   */
  function buildMarketPicture(data) {
    const bars = deskBars(data);
    const last = bars.length ? bars[bars.length - 1] : null;
    const close = last && typeof last.close === "number" ? last.close : null;
    const st = (data && data.structure) || {};
    const sit = (data && data.situation) || {};
    const top = st.zoneTop && finitePrice(Number(st.zoneTop.low)) ? st.zoneTop : null;
    const bot = st.zoneBottom && finitePrice(Number(st.zoneBottom.low)) ? st.zoneBottom : null;
    const pad = 0.12;
    const parts = [];
    let focus = "";
    let focusTop = false;
    let focusZone = null;

    if (close == null) {
      return { text: "Срез рынка ещё подгружается.", pause: "" };
    }

    const nearTop = top && close >= Number(top.low) - pad && close <= Number(top.high) + pad;
    const nearBot = bot && close >= Number(bot.low) - pad && close <= Number(bot.high) + pad;
    if (nearTop && nearBot) {
      const dt = Math.abs(close - (Number(top.low) + Number(top.high)) / 2);
      const db = Math.abs(close - (Number(bot.low) + Number(bot.high)) / 2);
      if (db <= dt) { focus = "BOT"; } else { focus = "TOP"; }
    } else if (nearTop) {
      focus = "TOP";
    } else if (nearBot) {
      focus = "BOT";
    } else if (top && close > Number(top.high) + pad) {
      focus = "ABOVE_TOP";
    } else if (bot && close < Number(bot.low) - pad) {
      focus = "BELOW_BOT";
    } else if (top || bot) {
      focus = "MID";
    }

    function place(z, isTop, relation) {
      const name = pictureLevelName(z, isTop, "gen");
      const band = pictureBand(z);
      if (relation === "inside") return "внутри " + name + " " + band;
      const edge = relation === "above" ? Number(z.high) : Number(z.low);
      const pts = Math.round(Math.abs(close - edge) / 0.01);
      return "на " + picturePoints(pts) + (relation === "above" ? " выше " : " ниже ") + name + " " + band;
    }

    if (focus === "TOP" || focus === "BOT") {
      focusTop = focus === "TOP";
      focusZone = focusTop ? top : bot;
      let relation = "inside";
      if (close > Number(focusZone.high)) relation = "above";
      else if (close < Number(focusZone.low)) relation = "below";
      parts.push("Цена " + fmtPx(close) + " — " + place(focusZone, focusTop, relation) + ".");
      parts.push(isSoftZone(focusZone)
        ? "Этот уровень ещё кандидат на полку: объём его пока не подтвердил."
        : "Этот уровень уже полка.");
    } else if (focus === "ABOVE_TOP") {
      focusTop = true;
      focusZone = top;
      parts.push("Цена " + fmtPx(close) + " — " + place(top, true, "above") + ".");
      parts.push(isSoftZone(top)
        ? "Верхний уровень ещё кандидат на полку: объём его пока не подтвердил."
        : "Верхний уровень уже полка.");
    } else if (focus === "BELOW_BOT") {
      focusZone = bot;
      parts.push("Цена " + fmtPx(close) + " — " + place(bot, false, "below") + ".");
      parts.push(isSoftZone(bot)
        ? "Нижний уровень ещё кандидат на полку: объём его пока не подтвердил."
        : "Нижний уровень уже полка.");
    } else if (focus === "MID") {
      let mid = "Цена " + fmtPx(close) + " — между уровнями дня";
      const edges = [];
      if (bot) edges.push((isSoftZone(bot) ? "кандидат на нижнюю полку " : "нижняя полка ") + pictureBand(bot));
      if (top) edges.push((isSoftZone(top) ? "кандидат на верхнюю полку " : "верхняя полка ") + pictureBand(top));
      if (edges.length) mid += ": " + edges.join(", ");
      parts.push(mid + ".");
    } else {
      parts.push("Цена " + fmtPx(close) + ". Уровни дня ещё не размечены.");
    }

    const curtain = curtainBag(data) || {};
    const holder = [];
    if (curtain.icebergSuspect) {
      const side = String(curtain.wallSide || "").toUpperCase();
      holder.push("айсберг-прокси"
        + (finitePrice(Number(curtain.wallPrice)) ? (" у " + fmtPx(Number(curtain.wallPrice))) : "")
        + (side === "BID" || side === "BUY" ? " со стороны спроса"
          : (side === "ASK" || side === "SELL" ? " со стороны предложения" : "")));
    }
    if (curtain.absorption) {
      const side = String(curtain.absorptionSide || "").toUpperCase();
      holder.push("поглощение"
        + (finitePrice(Number(curtain.absorptionPrice)) ? (" у " + fmtPx(Number(curtain.absorptionPrice))) : "")
        + (side === "BUY" ? " со стороны спроса"
          : (side === "SELL" ? " со стороны предложения" : "")));
    }
    const carrier = String(curtain.carrier || "").toUpperCase();
    if (!holder.length) {
      if (carrier === "BUYER") holder.push("покупатель");
      else if (carrier === "SELLER") holder.push("продавец");
      else if (carrier === "MIXED") holder.push("смешанный поток, явного хозяина цены нет");
      else {
        const skew = Number(sit.domSkew);
        if (isFinite(skew) && skew >= 40) holder.push("перевес заявок на покупку в стакане");
        else if (isFinite(skew) && skew <= -40) holder.push("перевес заявок на продажу в стакане");
      }
    }
    const iceSide = String(curtain.wallSide || "").toUpperCase();
    const absSide = String(curtain.absorptionSide || "").toUpperCase();
    const iceDemand = iceSide === "BID" || iceSide === "BUY";
    const iceSupply = iceSide === "ASK" || iceSide === "SELL";
    const absDemand = absSide === "BUY";
    const absSupply = absSide === "SELL";
    const oppositeMarks = curtain.icebergSuspect && curtain.absorption
      && ((iceDemand && absSupply) || (iceSupply && absDemand));
    const sideRead = microSideAgreement(data);
    const whaleTexts = sideRead.items.filter(function (it) { return it.kind === "whale"; })
      .map(function (it) { return it.text; });
    if (sideRead.conflict) {
      const seen = holder.concat(whaleTexts);
      parts.push("У цены одновременно видны " + (seen.length ? seen.join("; ") : "отметки разных сторон")
        + ". Эти отметки смотрят в разные стороны, поэтому одного держателя цены сейчас нет.");
    } else if (holder.length) {
      parts.push("Цену держит: " + holder.concat(whaleTexts).join("; ") + ".");
    } else if (whaleTexts.length) {
      parts.push("Крупные прошедшие сделки: " + whaleTexts.join("; ") + ".");
    } else {
      parts.push("Явного держателя цены сейчас не видно.");
    }

    let change = "";
    if (focusZone && (focus === "TOP" || focus === "ABOVE_TOP")) {
      if (focus === "ABOVE_TOP") {
        change = "Картину сменит возврат и закрытие пятиминутки ниже " + fmtPx(Number(focusZone.high)) + ".";
      } else {
        change = "Картину снимет закрытие пятиминутки выше " + fmtPx(Number(focusZone.high)) + ".";
      }
    } else if (focusZone && (focus === "BOT" || focus === "BELOW_BOT")) {
      if (focus === "BELOW_BOT") {
        change = "Картину сменит возврат и закрытие пятиминутки выше " + fmtPx(Number(focusZone.low)) + ".";
      } else {
        change = "Картину снимет закрытие пятиминутки ниже " + fmtPx(Number(focusZone.low)) + ".";
      }
    } else if (focus === "MID") {
      change = "Картина изменится, когда цена подойдёт к краю диапазона и там закроется свеча.";
    }
    if (change && curtain.icebergSuspect) {
      change = change.replace(/\.$/, "") + ", либо если пополнение айсберга-прокси прекратится.";
    }
    if (change) parts.push(change);

    let text = parts.join(" ");
    const closed = pictureSessionClosed(data);
    if (closed && deskScope() !== "positional") {
      text = "Последний снимок рынка. " + text;
    }
    const pause = closed && isRangeDesk() ? "Робот на паузе: сессия закрыта." : "";
    return { text: text, pause: pause, focus: focus };
  }

  function clarityWhatLead(data, close, peak1h, trough1h, pts) {
    const sit = (data && data.situation) || {};
    const impulse = sit.impulse || {};
    const gap = sit.gapFill || {};
    const bits = [];
    if (impulse.active && impulse.headline) {
      bits.push(String(impulse.headline).replace(/^Сейчас:\s*/i, "").replace(/^Недавно:\s*/i, ""));
    }
    if (gap.present) {
      bits.push(gap.filled ? "ночной гэп уже закрыт" : (gap.title || "ночной гэп ещё открыт"));
    }
    if (sit.dayMovePoints != null && isFinite(Number(sit.dayMovePoints))) {
      const dm = Number(sit.dayMovePoints);
      bits.push("день " + (dm >= 0 ? "+" : "") + Math.round(dm) + "п от открытия");
    }
    const drop1 = (peak1h != null && close != null && peak1h > close + 0.08) ? pts(peak1h, close) : null;
    const rally1 = (trough1h != null && close != null && close > trough1h + 0.08) ? pts(close, trough1h) : null;
    if (drop1 != null && (rally1 == null || drop1 >= rally1) && drop1 >= 25) {
      bits.push("за час срыв −" + drop1 + "п");
    } else if (rally1 != null && rally1 >= 25) {
      bits.push("за час отскок +" + rally1 + "п");
    }
    if (!bits.length) {
      return (close != null)
        ? ("Цена " + fmtPx(close) + " — спокойный участок без яркого импульса.")
        : "Срез рынка ещё подгружается.";
    }
    return bits[0].charAt(0).toUpperCase() + bits[0].slice(1)
      + (bits.length > 1 ? (" · " + bits.slice(1).join(" · ")) : "")
      + ".";
  }

  function consistentImpulseText(impulse, text) {
    let out = String(text || "");
    if (!impulse) return out;
    const head = String(impulse.headline || impulse.title || "");
    const down = /Шип\s*[−-]/.test(head) || (String(impulse.pattern || "").toUpperCase() === "SPIKE"
      && String(impulse.direction || "").toUpperCase() === "DUMP");
    const up = /Шип\s*\+/.test(head) || (String(impulse.pattern || "").toUpperCase() === "SPIKE"
      && String(impulse.direction || "").toUpperCase() === "SPIKE" && Number(impulse.rangePoints) > 0);
    if (down && out.indexOf("Шип вверх") >= 0) {
      out = out.replace(/Шип вверх/g, "Шип вниз");
    } else if (up && out.indexOf("Шип вниз") >= 0) {
      out = out.replace(/Шип вниз/g, "Шип вверх");
    }
    return out;
  }

  function eventWhenRu(e) {
    const title = String((e && e.title) || "");
    if (/через\s+\d+\s+(день|дня|дней)/i.test(title)) return "";
    if (!e || e.minutesTo == null || !isFinite(Number(e.minutesTo))) {
      return ((e && e.date) || "") + " " + ((e && e.time) || "");
    }
    const mins = Math.round(Number(e.minutesTo));
    const abs = Math.abs(mins);
    let span;
    if (abs >= 1440) {
      const days = Math.round(abs / 1440);
      const n10 = days % 10;
      const n100 = days % 100;
      const word = (n10 === 1 && n100 !== 11) ? "день"
        : ((n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) ? "дня" : "дней");
      span = days + " " + word;
    } else if (abs >= 60) {
      span = Math.round(abs / 60) + " ч";
    } else {
      span = abs + " мин";
    }
    return mins >= 0 ? ("через " + span) : (span + " назад");
  }

  function clarityExpectLines(data, close, nearZone, esc) {
    const sit = (data && data.situation) || {};
    const st = (data && data.structure) || {};
    const hunt = huntBag(data);
    const lines = [];
    const top = st.zoneTop;
    const bot = st.zoneBottom;
    const topNear = nearZone(top, close);
    const botNear = nearZone(bot, close);
    const curtainNow = curtainBag(data) || {};
    const iceSideNow = String(curtainNow.wallSide || "").toUpperCase();
    const iceSupplyNow = !!curtainNow.icebergSuspect && (iceSideNow === "ASK" || iceSideNow === "SELL");
    const iceDemandNow = !!curtainNow.icebergSuspect && (iceSideNow === "BID" || iceSideNow === "BUY");
    const icePxNow = finitePrice(Number(curtainNow.wallPrice)) ? fmtPx(Number(curtainNow.wallPrice)) : "";
    let leadsMerged = false;
    if (topNear && top) {
      let line = "У " + pictureLevelName(top, true, "gen") + " " + fmtPx(top.low) + "–" + fmtPx(top.high)
        + ": либо отбой вниз (продажа от края), либо закрепление выше "
        + fmtPx(top.high) + " — тогда этот уровень уже не держит.";
      if (iceDemandNow && close != null && finitePrice(Number(curtainNow.wallPrice))
          && !microSideAgreement(data).conflict) {
        line = "У " + pictureLevelName(top, true, "gen") + " " + fmtPx(top.low) + "–" + fmtPx(top.high)
          + " продажа от края ждёт закрытый отбой вниз. "
          + (icePxNow ? ("У " + icePxNow + " ") : "")
          + "айсберг-прокси со стороны спроса может удержать цену от снижения, пока объём пополняется. "
          + "Закрепление выше " + fmtPx(top.high) + " означает, что этот уровень уже не держит.";
        leadsMerged = true;
      }
      lines.push(line);
    } else if (botNear && bot) {
      let line = "У " + pictureLevelName(bot, false, "gen") + " " + fmtPx(bot.low) + "–" + fmtPx(bot.high)
        + ": либо отбой вверх (покупка от края), либо закрепление ниже "
        + fmtPx(bot.low) + " — тогда этот уровень уже не держит.";
      if (iceSupplyNow && close != null && finitePrice(Number(curtainNow.wallPrice))
          && !microSideAgreement(data).conflict) {
        const wallAbove = Number(curtainNow.wallPrice) >= close - 0.005;
        line = "У " + pictureLevelName(bot, false, "gen") + " " + fmtPx(bot.low) + "–" + fmtPx(bot.high)
          + " отбой вверх возможен, пока цена держится выше " + fmtPx(bot.low) + ". "
          + (icePxNow ? ((wallAbove ? "Выше, у " : "Рядом, у ") + icePxNow + ", ") : (wallAbove ? "Выше " : "Рядом "))
          + "стоит айсберг-прокси со стороны предложения: пока он пополняется, ход вверх может остановиться у него. "
          + "Закрытие пятиминутки ниже " + fmtPx(bot.low) + " снимает опору этого уровня.";
        leadsMerged = true;
      }
      lines.push(line);
    } else if (top || bot) {
      let mid = "Между уровнями дня";
      if (top && bot) mid += " (" + fmtPx(bot.high) + " … " + fmtPx(top.low) + ")";
      lines.push(mid + " — не середина как вход. Ждём подход к краю и закрытую свечу отбоя.");
    }
    const htf = sit.htf || st.htf || "";
    if (htf === "UP") {
      lines.push("Ветер часа вверх: с ветром смотрим покупки у низа; продажи только после сильного отбоя у верхней полки.");
    } else if (htf === "DOWN") {
      lines.push("Ветер часа вниз: с ветром смотрим продажи у верха; покупки только после сильного отбоя у нижней полки.");
    } else {
      lines.push("Час без ясного хода — приоритет отбоя у полок, не пробой «на эмоциях».");
    }
    const curtainEx = curtainBag(data);
    if (leadsMerged && !microSideAgreement(data).conflict) {
      // The shelf expectation above already includes this iceberg.
    } else if (leadsMerged) {
      if (microSideAgreement(data).conflict) {
        lines.push(microConflictSentence(data)
          + " Ждём, когда отметки сойдутся на одной стороне или встречная отметка исчезнет.");
      }
    } else if (curtainEx && curtainEx.leadsToRu) {
      if (microSideAgreement(data).conflict) {
        lines.push(microConflictSentence(data)
          + " Ждём, когда отметки сойдутся на одной стороне или встречная отметка исчезнет.");
      } else {
        lines.push(String(curtainEx.leadsToRu).replace(/^К чему ведёт:\s*/i, "")
          .replace(/и bid схлопнется/gi, "и спрос в стакане схлопнется"));
      }
    } else if (curtainEx && curtainEx.icebergSuspect) {
      lines.push("Пока айсберг/стена у уровня жива — не ломимся сквозь скрытый объём; ждём снятие или отбой с лентой.");
    } else if (curtainEx && curtainEx.absorption) {
      lines.push("Идёт поглощение у полки — ждём, кто уступит: узкий ход при большом объёме ещё не пробой.");
    }
    if (hunt.blocksNewArm) {
      const w = cleanHuntReason(hunt.waitReason) || "микро против входа";
      lines.push("Пока микро против: " + w + " — новый вход откладываем, сторону не крутим.");
    } else if (hunt.softReason) {
      lines.push("Микро мягко против (" + cleanHuntReason(hunt.softReason)
        + ") — если сетап соберётся, размер осторожнее.");
    } else if (!(curtainEx && (curtainEx.icebergSuspect || curtainEx.absorption))) {
      lines.push("Микро у полки не блокирует вход — решение по полке и отбою.");
    }
    if (sit.sessionPhaseRu) {
      lines.push(String(sit.sessionPhaseRu)
        + (sit.shelfLocal ? " · в фокусе ближняя полка" : "") + ".");
    }
    const upcoming = (data.events || []).filter(isDeskEventUpcoming).slice(0, 1);
    if (upcoming.length) {
      const e = upcoming[0];
      const when = eventWhenRu(e).trim();
      lines.push("На горизонте: " + (e.title || "событие") + (when ? (" (" + when + ")") : "")
        + (e.inBlackout ? " — уже в blackout" : "") + ".");
    }
    return lines;
  }

  function clarityFaHtml(data, esc) {
    const sit = (data && data.situation) || {};
    const oil = sit.usOil || {};
    const lead = (data && data.leadLag) || sit.leadLag || {};
    const events = data.events || [];
    let html = "<section class='signal-analytics-sec signal-brief-dense' data-sec='fa'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Фундамент · как стыкуется</p>";

    // Verdict line: does FA agree with price action?
    const dir = String(oil.direction || "").toUpperCase();
    const dm = sit.dayMovePoints;
    let verdict = "";
    if (oil.ok !== false && dir && dm != null && isFinite(Number(dm))) {
      const brUp = Number(dm) > 15;
      const brDn = Number(dm) < -15;
      const clUp = dir === "UP";
      const clDn = dir === "DOWN";
      if ((clUp && brUp) || (clDn && brDn)) {
        verdict = "CL и BR сегодня смотрят в одну сторону — фон подтверждает ход нефти на Мосбирже.";
      } else if ((clUp && brDn) || (clDn && brUp)) {
        verdict = "CL и BR сейчас расходятся: внешний фон и локальная цена не в одной лодке — вход только от полки, не «догоняем CL».";
      } else {
        verdict = "CL задаёт фон, BR пока без сильного дневного хода — фундамент контекст, не сигнал сам по себе.";
      }
    }
    if (verdict) {
      html += "<p class='signal-analytics-lead'>" + esc(verdict) + "</p>";
    }

    if (oil.brief) {
      html += "<p>" + esc(String(oil.brief)
        .replace(/\bprev close\b/gi, "вчерашнего закрытия")
        .replace(/\bUP\b/g, "вверх")
        .replace(/\bDOWN\b/g, "вниз")
        .replace(/\bExclusive\b/g, "диапазонный робот")
        .replace(/\s+/g, " ").trim()) + "</p>";
    }
    if (oil.changePct != null && isFinite(Number(oil.changePct))) {
      const pct = Number(oil.changePct);
      html += "<p class='signal-brief-note'>WTI/CL: <strong>"
        + (oil.last != null ? esc(String(oil.last)) : "—") + "</strong> ("
        + (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%). "
        + esc(oil.exclusiveNote
          || "Сторону сетапа CL не переворачивает — это контекст гэпа и открытия.")
        + "</p>";
    }
    if (oil.eiaLine) {
      html += "<p class='signal-brief-note'>" + esc(String(oil.eiaLine)) + "</p>";
    }
    if (oil.waitReason) {
      html += "<p class='signal-brief-note'>" + esc(humanizeDeskReason(oil.waitReason)) + "</p>";
    }

    if (lead.text || lead.summary) {
      html += "<p class='signal-brief-kicker signal-brief-kicker--gold' style='margin-top:0.65rem'>Связка BR · Si · RI</p>";
      if (lead.summary) {
        html += "<p class='signal-analytics-lead'>" + esc(String(lead.summary)) + "</p>";
      }
      if (lead.text && lead.text !== lead.summary) {
        html += "<p class='signal-brief-note'>" + esc(String(lead.text)) + "</p>";
      }
    }

    html += contractExpiryBriefHtml(sit, esc);
    const upcoming = events.filter(isDeskEventUpcoming).slice(0, 3);
    const recent = events.filter(function (e) { return e && e.status === "PAST"; }).slice(0, 2);
    if (sit.eventBlackout) {
      html += "<p><strong>Blackout сейчас:</strong> " + esc(sit.eventBlock || "окно события") + "</p>";
    }
    if (upcoming.length) {
      html += "<p>Календарь: " + upcoming.map(function (e) {
        return "<strong>" + esc(e.title) + "</strong>"
          + (e.time ? (" " + esc(e.time)) : "")
          + (eventWhenRu(e).trim() ? (" · " + eventWhenRu(e).trim()) : "");
      }).join("; ") + ".</p>";
    } else if (!events.length) {
      html += "<p class='signal-brief-note'>Рядом нет EIA/API в горизонте desk — живой RSS сюда не подмешивается.</p>";
    }
    if (recent.length && sit.dayMovePoints != null && Math.abs(Number(sit.dayMovePoints)) >= 40) {
      html += "<p class='signal-brief-note'>После недавних событий в цене уже импульс "
        + (Number(sit.dayMovePoints) >= 0 ? "+" : "")
        + Math.round(Number(sit.dayMovePoints)) + "п — возможная реакция (прокси, не факт surprise).</p>";
    }
    html += "<p class='signal-brief-note'>"
      + esc(humanizeDeskReason(sit.newsDisclaimer || "Фундамент: CL, календарь и связка соседних рынков."))
      + "</p>";
    html += "</section>";
    return html;
  }

  /**
   * Market clarity brief — Word canon:
   * что произошло → почему (кто несёт) → что ждать → фундамент.
   * Robot decision stays in Decision Frame parallel below.
   */
  function buildMarketClarityBrief(data) {
    const esc = escHtml;
    const hasDf = !!(data && data.decisionFrame && data.decisionFrame.summary);
    const bars = deskBars(data);
    const last = bars.length ? bars[bars.length - 1] : null;
    const close = last && typeof last.close === "number" ? last.close : null;
    const look1h = bars.slice(Math.max(0, bars.length - 12));
    const lookSession = bars.slice(Math.max(0, bars.length - 80));
    let peak1h = null, trough1h = null;
    look1h.forEach(function (b) {
      if (!b) return;
      if (typeof b.high === "number") peak1h = peak1h == null ? b.high : Math.max(peak1h, b.high);
      if (typeof b.low === "number") trough1h = trough1h == null ? b.low : Math.min(trough1h, b.low);
    });
    let peakS = null, troughS = null;
    lookSession.forEach(function (b) {
      if (!b) return;
      if (typeof b.high === "number") peakS = peakS == null ? b.high : Math.max(peakS, b.high);
      if (typeof b.low === "number") troughS = troughS == null ? b.low : Math.min(troughS, b.low);
    });
    const pts = function (a, b) {
      if (a == null || b == null || !isFinite(a) || !isFinite(b)) return null;
      return Math.round(Math.abs(a - b) / 0.01);
    };
    const nearZone = function (z, px) {
      if (!z || px == null) return false;
      const pad = 0.12;
      return px >= (z.low - pad) && px <= (z.high + pad);
    };
    const relZone = function (z, px, name) {
      if (!z || px == null) return "";
      if (px > z.high + 0.05) return "выше " + pictureLevelName(z, name === "TOP", "gen") + " (+" + pts(px, z.high) + "п)";
      if (px < z.low - 0.05) return "ниже " + pictureLevelName(z, name === "TOP", "gen") + " (−" + pts(z.low, px) + "п)";
      const isTop = name === "TOP";
      if (px >= z.low && px <= z.high) {
        return "внутри " + pictureLevelName(z, isTop, "gen") + " (" + fmtPx(z.low) + "–" + fmtPx(z.high) + ")";
      }
      return "рядом с " + pictureLevelName(z, isTop, "inst") + " (" + fmtPx(z.low) + "–" + fmtPx(z.high) + ")";
    };

    const sit = (data && data.situation) || {};
    const st = (data && data.structure) || {};
    const hunt = huntBag(data);
    const impulse = sit.impulse || {};
    const gap = sit.gapFill || {};
    const htf = sit.htf || st.htf || "?";
    const mkt = sit.marketState || st.marketState || "?";
    const tapeLive = (data.barsSource === "tape")
      || String(data.barsSource || "").indexOf("tape") >= 0;
    const paperSt = (data.paper && data.paper.statement) || {};

    // ——— 1. Что произошло ———
    let what = "<section class='signal-analytics-sec' data-sec='what'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Что произошло</p>"
      + "<p class='signal-analytics-lead'>" + esc(clarityWhatLead(data, close, peak1h, trough1h, pts)) + "</p>"
      + "<ul class='signal-brief-list'>";

    if (sit.contractExpiry && sit.contractExpiry.headline) {
      what += "<li><strong class='signal-brief-expiry-inline'>" + esc(humanizeDeskReason(sit.contractExpiry.headline))
        + "</strong>" + (sit.contractExpiry.detail ? (" — " + esc(humanizeDeskReason(sit.contractExpiry.detail))) : "") + "</li>";
    }
    let priceLine = esc(instrumentTitle(data)) + " <strong>" + (close != null ? fmtPx(close) : "—") + "</strong>";
    const topRel = relZone(st.zoneTop, close, "TOP");
    const botRel = relZone(st.zoneBottom, close, "BOT");
    if (topRel && nearZone(st.zoneTop, close)) priceLine += " — " + topRel;
    else if (botRel && nearZone(st.zoneBottom, close)) priceLine += " — " + botRel;
    else if (topRel && botRel) priceLine += " — между зонами: " + topRel + ", " + botRel;
    else if (topRel || botRel) priceLine += " — " + (topRel || botRel);
    what += "<li>" + priceLine + "</li>";

    if (impulse.active) {
      let imp = "<strong>" + esc(impulse.headline || impulse.title || "Импульс") + "</strong>";
      if (impulse.body) imp += " — " + esc(consistentImpulseText(impulse, impulse.body));
      if (impulse.cause === "CL_OVERNIGHT") imp += " <em>(связь с ночным CL)</em>";
      else if (impulse.cause === "ZONE_SWEEP") imp += " <em>(вынос зоны)</em>";
      else if (impulse.cause === "EVENT") imp += " <em>(событие)</em>";
      else if (impulse.cause === "SESSION_OPEN") imp += " <em>(открытие)</em>";
      what += "<li>" + imp + "</li>";
    }
    if (gap.present) {
      let g = "<strong>" + esc(gap.title || (gap.filled ? "Ночной гэп — закрыт" : "Ночной гэп")) + "</strong>";
      if (gap.gapPoints != null) g += " · " + Math.round(Number(gap.gapPoints)) + "п";
      if (gap.remainingPoints != null && !gap.filled) {
        g += " · осталось ~" + Math.round(Number(gap.remainingPoints)) + "п";
      }
      if (gap.priorClose != null) g += " · вчера " + fmtPx(gap.priorClose);
      if (gap.note) g += ". " + esc(deMark(gap.note));
      what += "<li>" + g + "</li>";
    }
    if (sit.dayMovePoints != null) {
      const dm = Number(sit.dayMovePoints);
      let dayLine = "День " + (dm >= 0 ? "+" : "") + Math.round(dm) + "п от открытия";
      if (dm <= -80) dayLine += " — сильный слив";
      else if (dm >= 80) dayLine += " — сильный разгон";
      what += "<li>" + esc(dayLine) + "</li>";
    }
    const drop1 = (peak1h != null && close != null && peak1h > close + 0.08) ? pts(peak1h, close) : null;
    const rally1 = (trough1h != null && close != null && close > trough1h + 0.08) ? pts(close, trough1h) : null;
    if (drop1 != null && (rally1 == null || drop1 >= rally1)) {
      what += "<li>За ~1ч срыв с " + fmtPx(peak1h) + " (−" + drop1 + "п)</li>";
    } else if (rally1 != null) {
      what += "<li>За ~1ч отскок от " + fmtPx(trough1h) + " (+" + rally1 + "п)</li>";
    }
    if (peakS != null && troughS != null && close != null) {
      const span = pts(peakS, troughS);
      if (span != null && span >= 40) {
        what += "<li>Диапазон сессии ~" + span + "п (" + fmtPx(troughS) + "–" + fmtPx(peakS) + ")</li>";
      }
    }
    let mktRu = "в диапазоне";
    if (mkt === "TREND_UP") mktRu = "тренд вверх";
    else if (mkt === "TREND_DOWN") mktRu = "тренд вниз";
    let htfRu = "час без явного направления";
    if (htf === "UP") htfRu = "час смотрит вверх";
    else if (htf === "DOWN") htfRu = "час смотрит вниз";
    what += "<li>Рынок " + mktRu + ". " + htfRu
      + (sit.htfSource === "H1" ? " (по закрытым часовым)" : (sit.htfSource === "M15" ? " (по 15-минуткам)" : ""))
      + ".</li>";
    const sn = sit.sessionNorm || {};
    if (sn.text) {
      what += "<li>" + esc(String(sn.text)) + "</li>";
    } else {
      what += "<li>Лента " + (tapeLive ? "живая" : "из архива") + " · M5 с открытия сессии.</li>";
    }
    what += "</ul></section>";

    // ——— 2. Почему · кто несёт ———
    const curtain = curtainBag(data);
    // Curtain facts live in #signal-curtain-board — here only DOM/tape detail under «Почему»
    let why = "<section class='signal-analytics-sec' data-sec='why'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Почему · детали стакана и ленты</p>"
      + "<ul class='signal-brief-list'>";

    if (curtain && curtain.icebergSuspect) {
      why += "<li><strong>Айсберг:</strong> уровень "
        + (curtain.wallPrice != null ? fmtPx(Number(curtain.wallPrice)) : "у полки")
        + " пополняется — это не разовая стена. Новичку: «заявку докладывают». "
        + "Профи: якорь держим, пока заявку продолжают пополнять.</li>";
    }

    if (sit.domBidLots5 != null) {
      const skew = Number(sit.domSkew) || 0;
      let pressure = "баланс";
      if (skew > 40) pressure = "давление покупателей";
      else if (skew < -40) pressure = "давление продавцов";
      why += "<li class='signal-dom-pressure " + (skew > 40 ? "is-bid" : (skew < -40 ? "is-ask" : "is-flat"))
        + "' id='signal-dom-pressure'>Стакан, ближние 5 уровней: спрос <strong>" + Math.round(sit.domBidLots5)
        + "</strong> / предложение <strong>" + Math.round(sit.domAskLots5 || 0)
        + "</strong> — " + pressure + ".</li>";
    }

    const cluster = sit.cluster || {};
    if (cluster.ru && !/очков нет|чек-лист/i.test(String(cluster.ru))) {
      let clusterText = String(cluster.ru);
      const clusterDelta = Number(cluster.delta);
      const skewCluster = Number(sit.domSkew) || 0;
      const clusterDiffers = isFinite(clusterDelta)
        && ((skewCluster > 40 && clusterDelta < 0) || (skewCluster < -40 && clusterDelta > 0));
      if (String(hunt.whale || "").toUpperCase() === "AGAINST") {
        clusterText = clusterText
          .replace(" — это может быть крупный игрок, но по одной сделке «кита» не объявляем.", ". Сама по себе одна сделка кита не определяет; отметка «Кит против» ниже смотрит на объём профиля ленты у полки.")
          .replace("лента сетап не усиливает и не отменяет", "очки кластера сетап не усиливают");
      }
      if (clusterDiffers) {
        clusterText += " Стакан показывает заявки, которые стоят в очереди, а дельта — уже прошедшие сделки; сейчас они смотрят в разные стороны.";
      }
      why += "<li>" + esc(clusterText) + "</li>";
    } else {
      const delta = Number(hunt.delta != null ? hunt.delta : cluster.delta);
      const large = Number(hunt.largePrintLots != null ? hunt.largePrintLots : cluster.largePrintLots);
      if (isFinite(delta) && Math.abs(delta) >= 20) {
        const skewNow = Number(sit.domSkew) || 0;
        const bookAndTapeDiffer = (skewNow > 40 && delta < 0) || (skewNow < -40 && delta > 0);
        why += "<li>Дельта у полки: <strong>" + (delta > 0 ? "+" : "") + Math.round(delta)
          + "</strong> — агрессор " + (delta > 0 ? "покупатель" : "продавец") + "."
          + (bookAndTapeDiffer
            ? " Стакан показывает заявки, которые стоят в очереди, а дельта — уже прошедшие сделки; сейчас они смотрят в разные стороны."
            : "")
          + "</li>";
      }
      if (isFinite(large) && large > 0) {
        why += "<li>Крупные принты у полки: ~" + Math.round(large) + " лот.</li>";
      }
    }

    if (hunt.spoofPull && !(curtain && String(curtain.wall || "").toUpperCase() === "PULLED")) {
      why += "<li><strong>Спуф / стена:</strong> крупную заявку у полки поставили и сняли. "
        + "Для новичка: это «ложная стена» — за ней не было реального интереса. "
        + "Профи: не якорим объём, ждём повтор касания с лентой.</li>";
    }
    const whale = String(hunt.whale || "").toUpperCase();
    if (whale === "AGAINST") {
      why += "<li><strong>Кит против:</strong> в профиле ленты у полки крупный объём против сетапа — "
        + "не догоняем, сторону часа не переворачиваем.</li>";
    } else if (whale === "WITH") {
      why += "<li><strong>Кит с нами:</strong> крупный объём в ленте поддерживает сторону отскока.</li>";
    }
    const crowd = String(hunt.crowd || "").toUpperCase();
    if (crowd === "AGAINST") {
      const skewCrowd = Number(sit.domSkew) || 0;
      const setupBuy = hunt.buy !== false;
      const top5With = setupBuy ? skewCrowd > 40 : skewCrowd < -40;
      why += "<li><strong>Толпа в стакане против</strong> отскока — вход от полки сейчас слабее."
        + (top5With
          ? " На ближних пяти уровнях стакана перевес на стороне отскока: эти две строки считают разные участки стакана."
          : "")
        + "</li>";
    } else if (crowd === "WITH") {
      const skewCrowd = Number(sit.domSkew) || 0;
      const setupBuy = hunt.buy !== false;
      const top5Against = setupBuy ? skewCrowd < -40 : skewCrowd > 40;
      const top5With = setupBuy ? skewCrowd > 40 : skewCrowd < -40;
      why += "<li><strong>Толпа в стакане с нами</strong> — в полосе у зоны перевес лотов на стороне отскока."
        + (top5Against
          ? " На ближних пяти уровнях стакана перевес на другой стороне: эти две строки считают разные участки стакана."
          : (top5With ? "" : ""))
        + "</li>";
    }

    microVisionPhrases(data).forEach(function (line) {
      // avoid duplicating lead/spoof if already covered
      const u = String(line || "").toLowerCase();
      if (hunt.spoofPull && /снял|спуф|стен/.test(u)) return;
      if (whale === "AGAINST" && /кит|крупный объём|явной ловушки/.test(u)) return;
      if (crowd === "AGAINST" && /явной ловушки/.test(u)) return;
      why += "<li>" + esc(line) + "</li>";
    });

    if (st.zoneTop || st.zoneBottom) {
      let z = "Уровни дня: ";
      if (st.zoneTop) {
        z += pictureLevelName(st.zoneTop, true, "nom") + " " + fmtPx(st.zoneTop.low) + "–" + fmtPx(st.zoneTop.high);
      }
      if (st.zoneBottom) {
        z += (st.zoneTop ? "; " : "") + pictureLevelName(st.zoneBottom, false, "nom")
          + " " + fmtPx(st.zoneBottom.low) + "–" + fmtPx(st.zoneBottom.high);
      }
      if (st.lookbackHigh != null) z += ". Максимум и минимум дня " + fmtPx(st.lookbackHigh) + " / " + fmtPx(st.lookbackLow);
      why += "<li>" + z + ".</li>";
    }
    if (sit.structureNote && !isRangeDesk()) {
      why += "<li>" + esc(humanizeDeskReason(sit.structureNote)) + "</li>";
    }
    why += "</ul></section>";

    // ——— 3. Что ждать ———
    let expect = "<section class='signal-analytics-sec' data-sec='expect'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Что ждать</p>";
    const expectLines = clarityExpectLines(data, close, nearZone, esc);
    if (expectLines.length) {
      expect += "<p class='signal-analytics-lead'>" + esc(expectLines[0]) + "</p>";
      if (expectLines.length > 1) {
        expect += "<ul class='signal-brief-list'>";
        expectLines.slice(1).forEach(function (ln) {
          expect += "<li>" + esc(ln) + "</li>";
        });
        expect += "</ul>";
      }
    }
    // Bridge to robot — same moment, parallel decision
    if (hasDf) {
      const frame = data.decisionFrame;
      const badge = dfBadge(frame);
      const detail = cleanHuntReason(((window.TrinityDecisionFrame && TrinityDecisionFrame.robotDetailText)
        ? TrinityDecisionFrame.robotDetailText(frame)
        : humanizeFrameSummary(frame.summary))
        .replace(/exclusive hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, "")
        .replace(/positional hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, ""));
      expect += "<p class='signal-analytics-robot-echo'>На этом же срезе <strong>робот: "
        + esc(badge.label || "—") + "</strong>"
        + (detail ? (" — " + esc(detail)) : "")
        + " <span class='signal-brief-note'>(блок «Робот · параллель» ниже)</span>.</p>";
    }
    expect += "</section>";

    const memory = buildMarketMemorySection(data, esc) + buildDayReviewSection(data, esc);

    // ——— 4. Фундамент ———
    const fa = clarityFaHtml(data, esc);

    let paperHtml = "";
    if (paperSt && typeof paperSt.todayPnlRub === "number") {
      const tag = (paperSt.todayPnlRub >= 0 ? "+" : "")
        + Math.round(paperSt.todayPnlRub).toLocaleString("ru-RU") + " ₽";
      paperHtml = "<div class='signal-brief-dense'><p class='signal-brief-kicker signal-brief-kicker--gold'>Счёт (paper)</p>"
        + "<p>Сегодня <strong>" + tag + "</strong>"
        + " · " + (paperSt.wins || 0) + "/" + (paperSt.losses || 0) + "</p></div>";
    }

    // Fallback robot essay only if DF missing
    let robotBlock = "";
    if (!hasDf) {
      const posture = sit.posture || "SCANNING";
      const reason = humanizeDeskReason(sit.why || data.summary || "");
      robotBlock = "<p class='signal-brief-kicker signal-brief-kicker--robot'>Робот</p>"
        + "<p>" + esc(engineStateRu(sit.engineState || data.engineState || ""))
        + (reason ? (" — " + esc(reason)) : "") + "</p>";
    }

    return "<div class=\"signal-brief-keep-brief signal-analytics\">"
      + what + why + expect + memory + robotBlock
      + "</div>" + fa + paperHtml;
  }

  let marketMemory = null;
  let marketMemoryAt = 0;
  let marketMemoryKey = "";
  let marketMemoryInFlight = false;
  let marketMemoryBound = false;

  function marketMemoryStamp(data) {
    const bars = deskBars(data);
    const last = bars.length ? bars[bars.length - 1] : null;
    return [
      (data && data.instrument) || "",
      viewPlaybookId(),
      (last && last.time) || "",
      deskScope()
    ].join("|");
  }

  function marketMemoryMatches(data) {
    if (!marketMemory || !data) return false;
    const inst = String(data.instrument || "").toUpperCase();
    const memInst = String(marketMemory.instrument || "").toUpperCase();
    if (inst && memInst && inst !== memInst) return false;
    const pb = String(data.playbookId || viewPlaybookId());
    const memPb = String(marketMemory.playbookId || "");
    if (pb && memPb && pb !== memPb) return false;
    return true;
  }

  function buildMarketMemorySection(data, esc) {
    let html = "<section class='signal-analytics-sec signal-memory' data-sec='memory'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Память рынка</p>";
    if (!marketMemoryMatches(data)) {
      html += "<p class='signal-analytics-lead'>"
        + (deskScope() === "positional"
          ? "Считаем прошлые случаи позиционной истории этого инструмента…"
          : "Считаем прошлые случаи по этой полке…")
        + "</p></section>";
      return html;
    }
    const mem = marketMemory;
    if (mem.shown === false) {
      return "";
    }
    if (mem.error) {
      html += "<p class='signal-analytics-lead'>" + esc(mem.error) + "</p></section>";
      return html;
    }
    const n = Number(mem.n) || 0;
    if (mem.positional) {
      html += "<p class='signal-analytics-lead'>" + esc(String(mem.leadRu || "")) + "</p>";
      if (mem.verdictRu && !(mem.even && n > 0)) {
        html += "<p class='signal-analytics-lead signal-memory-verdict'>" + esc(String(mem.verdictRu)) + "</p>";
      }
      html += "<ul class='signal-brief-list'>";
      html += "<li>" + esc(mem.note || "Счёт прошлых случаев. Это не прогноз и не сигнал робота.") + "</li>";
      if (mem.weak && n > 0) {
        html += "<li>Случаев мало — смотрите каждый отдельно и не считайте долю.</li>";
      }
      const posOutcomes = mem.outcomes && typeof mem.outcomes === "object" ? mem.outcomes : {};
      const posKeys = Object.keys(posOutcomes);
      if (n > 0 && posKeys.length) {
        html += "<li>Через " + (mem.horizonBars || 8) + " часовых свечей: "
          + esc(posKeys.map(function (k) { return k + " — " + posOutcomes[k]; }).join("; ")) + ".</li>";
      }
      if (mem.contextRu) {
        html += "<li>" + esc(String(mem.contextRu)) + "</li>";
      }
      html += "</ul>";
      html += memoryCasesHtml(mem, esc);
      html += "</section>";
      return html;
    }
    const shelf = mem.shelfRu || "полка";
    const where = shelf === "верхняя полка" ? "верхнего уровня"
      : (shelf === "нижняя полка" ? "нижнего уровня"
        : (shelf === "между полками" ? "середины между уровнями" : shelf));
    const matched = Array.isArray(mem.matchedBy) ? mem.matchedBy.map(function (m) {
      return String(m).replace(/^верхняя полка$/, "верхний уровень")
        .replace(/^нижняя полка$/, "нижний уровень")
        .replace(/^между полками$/, "между уровнями");
    }).join(", ") : shelf;
    const n10 = n % 10;
    const n100 = n % 100;
    const caseWord = (n10 === 1 && n100 !== 11) ? "прошлый случай"
      : ((n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) ? "прошлых случая" : "прошлых случаев");
    const distanceRu = String(mem.distanceRu || "");
    const outsideBand = /выше полосы|ниже полосы/.test(distanceRu);
    let placeLead;
    if (shelf === "между полками") {
      placeLead = "Цена между уровнями" + (distanceRu ? ", " + distanceRu.replace(/^цена\s+/, "") : "") + ".";
    } else if (outsideBand) {
      const far = /дальше\s+(\d+)/.exec(distanceRu);
      const farPts = far ? Number(far[1]) : 0;
      const levelName = shelf === "верхняя полка" ? "верхнего уровня" : "нижнего уровня";
      placeLead = (farPts > 10 ? "Цена относительно " : "Цена рядом с ")
        + levelName.replace("уровня", "уровнем")
        + ": " + distanceRu.replace(/^цена\s+/, "") + ".";
    } else {
      placeLead = "Цена у " + where + (distanceRu === "цена внутри полосы" ? ", внутри полосы" : "") + ".";
    }
    let lead = placeLead + " " + (n === 0 ? "Не нашлось" : "Нашлось " + n) + " " + caseWord
      + " с той же частью сессии и тем же расстоянием до уровня";
    if (matched) lead += ". Совпало: " + matched;
    lead += ".";
    if (mem.even && n > 0) {
      lead += " Исходы после этих случаев разошлись почти поровну, поэтому память не выделяет одно направление.";
    }
    html += "<p class='signal-analytics-lead'>" + esc(lead) + "</p>";
    if (mem.verdictRu && !(mem.even && n > 0)) {
      html += "<p class='signal-analytics-lead signal-memory-verdict'>" + esc(String(mem.verdictRu)) + "</p>";
    }
    html += "<ul class='signal-brief-list'>";
    html += "<li>" + esc(mem.note || "Счёт прошлых случаев. Это не прогноз и не сигнал робота.") + "</li>";
    if (mem.weak && n > 0) {
      html += "<li>Случаев мало — смотрите каждый отдельно и не считайте долю.</li>";
    }
    const outcomes = mem.outcomes && typeof mem.outcomes === "object" ? mem.outcomes : {};
    const keys = Object.keys(outcomes);
    if (n > 0 && keys.length) {
      let bits = [];
      keys.forEach(function (k) {
        bits.push(k + " — " + outcomes[k]);
      });
      html += "<li>Через " + (mem.horizonBars || 8) + " свечей: " + esc(bits.join("; ")) + ".</li>";
    }
    if (mem.contextRu) {
      html += "<li>" + esc(String(mem.contextRu)) + "</li>";
    }
    html += "</ul>";
    html += memoryCasesHtml(mem, esc);
    html += "</section>";
    return html;
  }

  function memoryCasesHtml(mem, esc) {
    let html = "";
    const cases = Array.isArray(mem.cases) ? mem.cases : [];
    if (cases.length) {
      html += "<div class='signal-memory-cases'>";
      cases.forEach(function (c) {
        if (!c || !c.barTime) return;
        const when = formatChartTimeMsk(toChartTime(c.barTime)) || String(c.barTime).slice(0, 16).replace("T", " ");
        const px = c.close != null ? fmtPx(Number(c.close)) : "—";
        const move = (typeof c.movePts === "number")
          ? ((c.movePts > 0 ? "+" : "") + c.movePts + "п")
          : "";
        const instLabel = String(c.instrument || "").toUpperCase().replace(/^BRM([FGHJKMNQUVXZ]\d)$/, "BM$1");
        const label = when + " · " + instLabel + " · " + px
          + " · " + (c.outcomeRu || "")
          + (move ? (" · " + move) : "");
        html += "<button type='button' class='signal-memory-case' data-memory-at='"
          + esc(String(c.barTime)) + "' data-memory-inst='" + esc(String(c.instrument || "")) + "'>"
          + esc(label) + "</button>";
      });
      html += "</div>";
      html += "<p class='signal-brief-note' id='signal-memory-seek-note'>Случай открывает свечу, если она есть на текущем графике.</p>";
    }
    return html;
  }

  function buildDayReviewSection(data, esc) {
    let html = "<section class='signal-analytics-sec signal-day-review' data-sec='day-review'>"
      + "<p class='signal-brief-kicker signal-brief-kicker--gold'>Разбор прошлого торгового дня</p>";
    if (!marketMemoryMatches(data)) {
      return html + "<p class='signal-analytics-lead'>Собираем чтение прошлого дня…</p></section>";
    }
    if (marketMemory.error) {
      return html + "<p class='signal-analytics-lead'>Разбор прошлого дня сейчас не собрался.</p></section>";
    }
    const review = marketMemory.dayReview;
    if (!review || review.shown === false) {
      return "";
    }
    html += "<p class='signal-analytics-lead'>" + esc(review.lead || "За прошлый торговый день нет записанного чтения у полки.") + "</p>";
    const episodes = Array.isArray(review.episodes) ? review.episodes : [];
    if (episodes.length) {
      html += "<div class='signal-memory-cases'>";
      episodes.forEach(function (ep) {
        if (!ep) return;
        const label = (ep.time || "") + " · " + (ep.instrument || "")
          + ". " + (ep.reading || "") + " " + (ep.result || "");
        html += "<button type='button' class='signal-memory-case signal-day-review-case' data-memory-at='"
          + esc(String(ep.barTime || "")) + "' data-memory-inst='" + esc(String(ep.instrument || "")) + "'>"
          + esc(label.trim()) + "</button>";
      });
      html += "</div>";
    }
    if (review.note) {
      html += "<p class='signal-brief-note'>" + esc(String(review.note)) + "</p>";
    }
    html += "</section>";
    return html;
  }

  function bindMarketMemoryClicks() {
    if (marketMemoryBound) return;
    const root = $("signal-desk-brief");
    if (!root) return;
    marketMemoryBound = true;
    root.addEventListener("click", function (ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest("[data-memory-at]") : null;
      if (!btn) return;
      const iso = btn.getAttribute("data-memory-at");
      const inst = String(btn.getAttribute("data-memory-inst") || "").toUpperCase();
      const cur = String((lastDeskSnapshot && lastDeskSnapshot.instrument) || "").toUpperCase();
      const sec = toChartTime(iso);
      const times = barTimesSorted();
      const note = $("signal-memory-seek-note");
      let onChart = false;
      if (sec != null && times.length && (!inst || !cur || inst === cur)) {
        const near = nearestBarTime(sec);
        onChart = Math.abs(near - sec) <= (deskScope() === "positional" ? 1800 : 180);
      }
      if (!onChart) {
        if (note) note.textContent = "Эта свеча не на открытом графике: другой день или контракт.";
        return;
      }
      seekChartToBarIso(iso, {
        kind: "FACT",
        title: "Прошлый случай",
        mark: "·",
        text: btn.textContent || iso,
        color: "#c4a35a"
      });
      if (note) note.textContent = "График отмечен на свече прошлого случая.";
    });
  }

  function repaintBriefFromMemory() {
    const briefBody = $("signal-desk-brief-body");
    if (!briefBody || !lastDeskSnapshot) return;
    briefBody.innerHTML = buildOperatorBrief(lastDeskSnapshot);
    briefBody.classList.toggle("is-collapsed-dense", briefDensity() === "brief");
  }

  function memoryStoreKey() {
    return "trinity.marketMemory." + deskScope() + "." + viewPlaybookId();
  }

  function restoreStoredMemory(data) {
    if (marketMemory || !data) return false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(memoryStoreKey()) || "null");
      if (!saved || !saved.payload || saved.stamp !== marketMemoryStamp(data)) return false;
      marketMemory = saved.payload;
      marketMemoryAt = Number(saved.at) || 0;
      marketMemoryKey = saved.stamp;
      return marketMemoryMatches(data);
    } catch (_) {
      return false;
    }
  }

  function storeMemory(stamp) {
    try {
      if (!marketMemory || marketMemory.error) return;
      sessionStorage.setItem(memoryStoreKey(), JSON.stringify({
        stamp: stamp,
        at: Date.now(),
        payload: marketMemory
      }));
    } catch (_) {}
  }

  async function loadMarketMemory(data) {
    if (!data) return;
    bindMarketMemoryClicks();
    if (restoreStoredMemory(data)) repaintBriefFromMemory();
    const key = marketMemoryStamp(data);
    const now = Date.now();
    const sameInst = marketMemoryMatches(data);
    if (marketMemoryInFlight) return;
    if (sameInst && key === marketMemoryKey && marketMemory && now - marketMemoryAt < 30000) return;
    if (sameInst && marketMemory && now - marketMemoryAt < 8000 && key !== marketMemoryKey) return;
    marketMemoryInFlight = true;
    const inst = data.instrument || wantedDeskInstrument() || "";
    const q = [];
    if (inst) q.push("instrument=" + encodeURIComponent(inst));
    q.push("playbook=" + encodeURIComponent(viewPlaybookId()));
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, DESK_FETCH_MS) : null;
      const res = await fetch("/api/trend/market-memory?" + q.join("&"), {
        headers: { Accept: "application/json" },
        signal: ctrl ? ctrl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const payload = await res.json();
      const prev = marketMemory ? JSON.stringify({
        n: marketMemory.n, shelf: marketMemory.shelf, cases: marketMemory.cases, contextRu: marketMemory.contextRu,
        relaxed: marketMemory.relaxed, verdictRu: marketMemory.verdictRu, dayReview: marketMemory.dayReview
      }) : "";
      marketMemory = payload || { error: "Пустой ответ памяти рынка." };
      marketMemoryAt = Date.now();
      marketMemoryKey = key;
      storeMemory(key);
      const next = JSON.stringify({
        n: marketMemory.n, shelf: marketMemory.shelf, cases: marketMemory.cases, contextRu: marketMemory.contextRu,
        relaxed: marketMemory.relaxed, verdictRu: marketMemory.verdictRu, dayReview: marketMemory.dayReview
      });
      if (prev !== next) repaintBriefFromMemory();
    } catch (err) {
      marketMemory = {
        shown: true,
        instrument: inst,
        playbookId: viewPlaybookId(),
        error: "Прошлые случаи сейчас не посчитались."
      };
      marketMemoryAt = Date.now();
      marketMemoryKey = key;
      repaintBriefFromMemory();
    } finally {
      marketMemoryInFlight = false;
    }
  }

  function buildOperatorBrief(data) {
    // Analytics first (что / почему / ждать / FA). Robot lives in Decision Frame parallel.
    if (deskScope() === "positional" || (data && data.deskScope === "positional")) {
      return buildPositionalBrief(data);
    }
    return buildMarketClarityBrief(data);
  }
  function paintImpulseBanner(impulse) {
    const el = $("signal-impulse-banner");
    if (!el) return;
    if (!impulse || !impulse.active || !impulse.headline) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.classList.toggle("is-spike", impulse.direction === "SPIKE" || impulse.pattern === "ROCKET");
    el.innerHTML = "<strong>" + escHtml(impulse.headline) + "</strong>"
      + escHtml(consistentImpulseText(impulse, impulse.body || ""))
      + (impulse.wait ? ("<em>" + escHtml(impulse.wait) + "</em>") : "");
  }
  function refreshImpulseUi(candles) {
    const kit = window.TrinityChartKit;
    if (!kit || typeof kit.classifyImpulseSeries !== "function") return;
    const r = kit.classifyImpulseSeries(candles || [], {
      pointSize: deskPointSize(lastDeskInstrument, 0),
      structure: overlayStructure || {},
      sessionOpenHour: 10,
      positional: deskScope() === "positional",
      getFootprint: function (t) {
        return lookupFootprint(typeof t === "number" ? t : toChartTime(t));
      }
    });
    if (chartTools && typeof chartTools.setImpulseNotes === "function") {
      chartTools.setImpulseNotes(r.notes || {});
    }
    if (!r.latest) {
      paintImpulseBanner({ active: false });
      return;
    }
    paintImpulseBanner({
      active: true,
      direction: r.latest.direction,
      pattern: r.latest.pattern,
      headline: (r.fresh ? "Сейчас: " : "Недавно: ") + r.latest.headline,
      body: r.latest.why || r.latest.banner || r.latest.hover || "",
      wait: r.latest.wait || ""
    });
  }
  function familyRu(code) {
    const u = String(code || "").toUpperCase();
    if (u === "BR") return "нефть (BR)";
    if (u === "RI") return "RTS (RI)";
    if (u === "NG") return "газ (NG)";
    if (u === "SI") return "Si (доллар)";
    if (u === "GD") return "золото (GD)";
    if (u === "MX") return "MIX (MX)";
    return code || "?";
  }

  /** §1 rotation — always show in brief (DF short path used to hide this). */
  function instrumentSelectBriefHtml(data, esc) {
    if (!(deskScope() === "positional" || (data && data.deskScope === "positional"))) {
      return "";
    }
    const escFn = esc || escHtml;
    const sel = (data && data.instrumentSelect) || {};
    const cands = sel.candidates || [];
    let html = "";
    if (!cands.length) {
      html += "<p class='signal-brief-kicker signal-brief-kicker--gold'>Выбор инструмента</p>";
      html += "<p class='signal-brief-note'>Сравнение семей BR, RI, NG, SI, GD и MX ещё считается. "
        + "Результат появится при следующем обновлении.</p>";
      return html;
    }
    const reasons = cands.map(function (c) { return humanizeDeskReason(c.reason || ""); });
    const allFail = cands.every(function (c) { return !c.pass; });
    const allSame = reasons.length > 1 && reasons.every(function (r) { return r && r === reasons[0]; });
    html += "<p class='signal-brief-kicker signal-brief-kicker--gold'>Выбор инструмента</p>";
    if (allFail && allSame) {
      html += "<p class='signal-brief-note'>"
        + escFn(reasons[0] || "нет сетапа")
        + " Смотрели все семьи: "
        + cands.map(function (c) { return familyRu(c.family); }).join(", ")
        + ".</p>";
    } else {
      html += "<p class='signal-brief-note'>В работу берём одну семью:</p>";
      html += "<ul class='signal-brief-list'>";
      cands.forEach(function (c) {
        const why = c.pass ? "проходит" : humanizeDeskReason(c.reason || "нет сетапа");
        html += "<li>" + escFn(familyRu(c.family)) + (c.pass ? " — " : " — не берём: ")
          + escFn(why) + "</li>";
      });
      html += "</ul>";
    }
    if (data.robotInstrument) {
      html += "<p class='signal-brief-note'>Победитель ротации: <strong>"
        + escFn(data.robotInstrument) + "</strong>"
        + (data.robotFamily ? (" · " + escFn(familyRu(data.robotFamily))) : "")
        + ".</p>";
    } else if (allFail) {
      html += "<p class='signal-brief-note'>Победителя нет — робот #2 никого не берёт.</p>";
    }
    if (data.robotInstrument && data.instrument
        && String(data.robotInstrument).toUpperCase() !== String(data.instrument).toUpperCase()) {
      html += "<p class='signal-brief-note'>На графике " + escFn(data.instrument)
        + ", робот выбрал " + escFn(data.robotInstrument)
        + " — смените инструмент в селекте сверху, чтобы смотреть его H1.</p>";
    }
    return html;
  }
  function h1SourceRu(src) {
    const s = String(src || "").trim();
    if (!s) return "";
    return s
      .replace(/disk-archive-h1/gi, "часовой архив")
      .replace(/disk-archive/gi, "архив")
      .replace(/broker-h1/gi, "брокерский H1")
      .replace(/iss-h1/gi, "ISS H1")
      .replace(/\biss\b/gi, "ISS")
      .replace(/interval-guard/gi, "проверка шага")
      .replace(/aggregate/gi, "сборка из M5")
      .replace(/\+/g, " + ");
  }
  function engineStateRu(st) {
    const u = String(st || "").toUpperCase();
    if (u === "NO_TRADE") return "без входа";
    if (u === "SCAN") return "сканирует";
    if (u === "ARMED_BOUNCE") return "сетка выставлена";
    if (u === "ZONE_READY") return "зона готова — ждём подход цены";
    if (u === "IN_POSITION" || u === "IN_TRADE") return "в позиции";
    if (u === "ABORT") return "сброс сетапа";
    if (u === "WORKING_ORDERS") return "заявки выставлены";
    if (u === "ARMED_RETEST") return "ждём возврата к полке";
    if (u === "ARMED_GAP_FILL") return "ждём закрытия гэпа";
    if (u === "MANAGE") return "ведём позицию";
    if (u === "FLAT") return "без позиции";
    return st || "";
  }
  function translateStaleShelfReason(text) {
    let s = String(text || "");
    const side = (v) => (/buy/i.test(v) ? "покупку" : "продажу");
    const mode = (v) => (/retest/i.test(v) ? "ретеста" : "отскока");
    const shelf = (v) => (/top/i.test(v) ? "Верхняя" : "Нижняя");
    const shelfGen = (v) => (/top/i.test(v) ? "верхней" : "нижней");
    s = s.replace(/cancel stale §8 (BUY|SELL) RETEST\s*[—-]\s*close back inside (TOP|BOT)(?: \([^)]*\))?\.?/gi,
      (m, sd, sh) => "Прежняя заявка на " + side(sd) + " от ретеста отменена: цена закрылась обратно внутри " + shelfGen(sh) + " полки.");
    s = s.replace(/day (TOP|BOT) shelf cleared(?: after break)?\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)\.?/gi,
      (m, sh, sd, md) => shelf(sh) + " полка дня снята — прежняя заявка на " + side(sd) + " от " + mode(md) + " отменена.");
    s = s.replace(/day (TOP|BOT) re-locked elsewhere\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)(?: \([^)]*\))?\.?/gi,
      (m, sh, sd, md) => shelf(sh) + " полка дня перенесена на другой уровень — прежняя заявка на " + side(sd) + " от " + mode(md) + " отменена.");
    s = s.replace(/day (HI|LO) superseded locked (TOP|BOT)\s*[—-]\s*cancel stale (BUY|SELL) (BOUNCE|RETEST)(?: \([^)]*\))?\.?/gi,
      (m, ext, sh, sd, md) => (ext.toUpperCase() === "HI" ? "Максимум дня" : "Минимум дня")
        + " ушёл дальше " + shelfGen(sh) + " полки — прежняя заявка на " + side(sd) + " от " + mode(md) + " отменена.");
    return s;
  }
  function humanizeDeskReason(raw) {
    let s = deMark(raw || "");
    if (!s) return "";
    s = s.replace(/exclusive hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, "");
    s = s.replace(/positional hunt(?: soft)?\s*\[[^\]]+\]:\s*/ig, "");
    s = s.replace(/soft lesson:\s*похожий LOSS в истории\s*\([^)]*\)\s*—\s*/ig,
      "В истории есть похожий убыточный случай — ");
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
    s = translateStaleShelfReason(s);
    s = s.replace(/Полка\s+POS_SHORT\b/gi, "Полка для шорта");
    s = s.replace(/Полка\s+POS_LONG\b/gi, "Полка для лонга");
    s = s.replace(/\bPOS_SHORT\b/g, "полка для шорта");
    s = s.replace(/\bPOS_LONG\b/g, "полка для лонга");
    s = s.replace(/\/стакана\/футпринта/g, "/стакана/профиля ленты");
    s = s.replace(/объём футпринта/gi, "объём профиля ленты");
    s = s.replace(/в футпринте/gi, "в профиле ленты");
    s = s.replace(/Полка BOT\b/g, "Нижняя полка");
    s = s.replace(/Полка TOP\b/g, "Верхняя полка");
    s = s.replace(/\(LIQUIDITY\)/g, "(ликвидность)");
    s = s.replace(/Пауза после стопа \(cooldown\)/g, "Пауза после стопа");
    s = s.replace(/и bid схлопнется/gi, "и спрос в стакане схлопнется");
    s = s.replace(/\bfront-month\b/gi, "ближайший контракт");
    s = s.replace(/без Exclusive M5 \/ CL/g, "без диапазонной стратегии и контекста CL");
    s = s.replace(/^\s*:\s*/, "");
    s = s.replace(/§1:\s*playbook #1 is BR futures only \(got ([^)]+)\)/gi,
      "диапазонная стратегия рассчитана на фьючерс BR, а здесь передан контракт $1");
    s = s.replace(/§1:\s*playbook BRM is mini futures only \(got ([^)]+)\)/gi,
      "стратегия BRM рассчитана на мини-контракт, а здесь передан контракт $1");
    s = s.replace(/ракета в ленте — не шортить в импульс вверх/gi, "ракета в ленте — не продавать в импульс вверх");
    s = s.replace(/плейбук рассчитан только на фьючерс на нефть BR/gi,
      "эта запись осталась от диапазонного расчёта, который принимает только полный фьючерс BR");
    s = s.replace(/нужен ясный часовой тренд \(серия повышающихся или понижающихся экстремумов\)/gi,
      "лесенка экстремумов на окне позиционного входа пока не подтверждена");
    s = s.replace(/На часе нет явного тренда[^.]*\.[^.]*\./gi,
      "Лесенка экстремумов на окне позиционного входа пока не подтверждена.");
    s = s.replace(/\bSL и TP\b/g, "Стоп и цель");
    const u = s.toUpperCase();
    // Exclusive M5 session edge (English from TrendSessionEdge) — never show raw to operator.
    if (u.indexOf("SESSION EDGE") >= 0) {
      if (u.indexOf("WEEKEND") >= 0) {
        return "Выходные — диапазонный робот не торгует, только пишет историю. Новые входы с понедельника.";
      }
      if (u.indexOf("BEFORE CLOSE") >= 0) {
        return "Основная сессия закончена — новых входов сегодня нет. Зону увидим завтра после открытия.";
      }
      if (u.indexOf("BEFORE OPEN") >= 0) {
        return "До открытия основной сессии — робот не ставит новые лимитки.";
      }
      if (u.indexOf("AFTER OPEN") >= 0) {
        return "Слишком рано после открытия — ждём прогрев сессии, потом снова смотрим зону.";
      }
      return "Вне торгового окна основной сессии — новых входов нет.";
    }
    // Positional H1 gap-fill arm skips (English rationale from PositionalH1GapStrategy).
    if (u.indexOf("GAP STRATEGY") >= 0) {
      if (u.indexOf("2 H1") >= 0 || u.indexOf("≥2") >= 0 || u.indexOf(">=2") >= 0) {
        return "Гэп: нужно ≥2 часовых бара после 07:00 в сторону вчерашнего закрытия "
          + "(последний бар должен закрыться с заполнением гэпа).";
      }
      if (u.indexOf("VOLUME AGAINST") >= 0 || u.indexOf("CONFIRM-WINDOW") >= 0) {
        return "Гэп: в окне подтверждения объём шёл против заполнения — вход не берём.";
      }
      if (u.indexOf("HARD MICRO") >= 0 || u.indexOf("NEED MICRO") >= 0) {
        return "Гэп: до 10:00 нужен жёсткий микро-confirm (DOM + лента) — пока не подтверждаем.";
      }
      if (u.indexOf("AFTER 10:00") >= 0 || u.indexOf("MAIN SESSION") >= 0) {
        return "Гэп: после 10:00 руки на заполнение гэпа уже не ставим.";
      }
      if (u.indexOf("BREAKAWAY") >= 0 || u.indexOf("OUTSIDE PRIOR") >= 0) {
        return "Гэп: открытие вне вчерашнего диапазона — breakaway, на заполнение не торгуем.";
      }
      if (u.indexOf("LARGE GAP") >= 0 || u.indexOf("VS ATR") >= 0) {
        return "Гэп слишком большой относительно ATR — на заполнение не берём.";
      }
      if (u.indexOf("ICEBERG") >= 0 || u.indexOf("SPOOF") >= 0) {
        return "Гэп: в стакане айсберг/споф против заполнения — пропуск.";
      }
      if (u.indexOf("DOM CROWD") >= 0) {
        return "Гэп: толпа в стакане против заполнения — пропуск.";
      }
      if (u.indexOf("TAPE") >= 0 || u.indexOf("FOOTPRINT") >= 0) {
        return "Гэп: лента против заполнения — пропуск.";
      }
      if (u.indexOf("BOUNCE SLEEPS") >= 0 || u.indexOf("NO ARM") >= 0) {
        return "Гэп ещё открыт — обычный отскок от полки спит, пока гэп не закроют.";
      }
      if (u.indexOf("NO CHASE") >= 0 || u.indexOf("REMAINING") >= 0) {
        return "Гэп: до вчерашнего закрытия осталось мало пунктов — не догоняем.";
      }
      return "Фильтр заполнения ночного гэпа — вход сейчас не берём.";
    }
    if (u.indexOf("GAP-FILL") >= 0 || u.indexOf("GAP FILL") >= 0 || u.indexOf("НОЧН") >= 0 && u.indexOf("ГЭП") >= 0) {
      if (u.indexOf("AGAINST") >= 0 || u.indexOf("NO BUY") >= 0 || u.indexOf("NO SELL") >= 0
          || u.indexOf("ПРОТИВ ЗАПОЛН") >= 0) {
        return "Открыт ночной (утренний) гэп: сделку против его закрытия сейчас не берём. "
          + "Ждём касание вчерашнего закрытия или ретест после пробоя и закрепления полки.";
      }
      if (u.indexOf("HTF") >= 0 || u.indexOf("ПРОПУЩЕН") >= 0 || u.indexOf("SKIP") >= 0) {
        return "Ночной гэп ещё открыт, но час смотрит не в сторону закрытия — "
          + "отдельную сделку «на закрытие гэпа» пропускаем. Отскок от полок и ретест после пробоя живут по своим правилам.";
      }
      return "Сработал фильтр ночного гэпа — смотри блок «Ночной гэп» в разделе «Рынок сейчас».";
    }
    if (u.indexOf("LATE H1") >= 0 || u.indexOf("OVERNIGHT GAP") >= 0 || u.indexOf("NO NEW ENTRY") >= 0) {
      return "После 16:00 новый вход не ставим — чтобы не ловить гэп на ночь. Если пирамида уже открыта, добор по часовым барам идёт дальше. Свежий вход — завтра до 16:00.";
    }
    if (u.indexOf("POSITIONAL HUNT") >= 0 || u.indexOf("HUNT:") >= 0) {
      if (u.indexOf("СНЯТ") >= 0 || u.indexOf("СТЕН") >= 0 || u.indexOf("СПОФ") >= 0) {
        return "У полки поставили крупную заявку и сняли — ложная стена. Якорем не считаем, новый вход откладываем. Сторону часа не меняем.";
      }
      if (u.indexOf("КИТ") >= 0 || u.indexOf("КРУПНЫЙ ОБЪЁМ") >= 0 || u.indexOf("КРУПНЫЙ ОБЪЕМ") >= 0) {
        return "В ленте крупный объём против стороны часа — кита не догоняем, ждём. Сторону не переворачиваем.";
      }
      return "Перед входом сверили фундамент, толпу в стакане и крупный объём. Сейчас они против стороны часа — новый вход не ставим, сторону не переворачиваем.";
    }
    if (u.indexOf("SIZE=") >= 0 || (u.indexOf("NEED") >= 0 && u.indexOf("4 LOT") >= 0)
        || (u.indexOf("1:1:2:4") >= 0 && u.indexOf("< 4") >= 0)) {
      return "Рукав 1% не тянет сетку 1:1:2:4 (нужно минимум 4 лота). На этом стопе/инструменте объём не набирается — не режем сетку до одного лота.";
    }
    const narrow = s.match(/too narrow\s+([\d.]+)\s*pts\s*<\s*([\d.]+)/i);
    if (narrow) {
      return "Промежуточная полка объёма слишком узкая (" + narrow[1]
        + " п., нужно от " + narrow[2] + " п.) — сетку ставить некуда. Ждём нормальный диапазон, не вход в тик.";
    }
    const wide = s.match(/too wide\s+([\d.]+)\s*pts\s*>\s*([\d.]+)/i);
    if (wide) {
      return "Промежуточная полка слишком широкая (" + wide[1]
        + " п., потолок " + wide[2] + " п.) — это уже не зона входа, а каша. Ждём более собранный объём.";
    }
    if (u.indexOf("ZERO-WIDTH") >= 0 || u.indexOf("ZERO WIDTH") >= 0) {
      return "Полка объёма схлопнулась в одну цену — диапазона нет, сетку не ставим.";
    }
    if (u.indexOf("NO VOLUME SHELF") >= 0 || u.indexOf("SHELF FOR SL") >= 0) {
      return "Нет соседней полки объёма под стоп — стоп в пустоту по плейбуку не ставим.";
    }
    if (u.indexOf("RISK") >= 0 && u.indexOf("BUDGET") >= 0) {
      return "Риск сделки больше выделенного 1% рукава — объём не проходит, вход не берём.";
    }
    if (u.indexOf("FALLBACK RR") >= 0 || (u.indexOf("RR") >= 0 && u.indexOf("MIN") >= 0)) {
      return "До следующего экстремума далеко, запасной тейк даёт слабый RR — сделку пропускаем.";
    }
    if (u.indexOf("BOOK GUARD") >= 0 || u.indexOf("STREAK PAUSE") >= 0) {
      return "Книга сделок на паузе: серия стопов или просадка. Новых входов нет, открытое не режем.";
    }
    if (u.indexOf("COOLDOWN UNTIL") >= 0) {
      const d = s.match(/until\s+(\d{4}-\d{2}-\d{2})/i);
      return "После стопа по этой семье пауза"
        + (d ? (" до " + d[1]) : "") + " — не мстим рынку сразу тем же инструментом.";
    }
    if (u.indexOf("INSUFFICIENT H1") >= 0 || u.indexOf("NEED MORE BARS") >= 0) {
      return "Структура позиционного входа по выбранному инструменту пока не собрана.";
    }
    if (u.indexOf("STRUCTURE") >= 0 && u.indexOf("MIN") >= 0) {
      return "Тренд на часе слабоват (лесенка хаёв/лоёв нечёткая) — в ротацию эту семью не берём.";
    }
    if (u.indexOf("BEST SCORE") >= 0 || (u.indexOf("SCORE") >= 0 && u.indexOf("NO ARM") >= 0)) {
      return "Даже лучшая семья не дотянула по качеству сетапа — сегодня без нового входа.";
    }
    if (u.indexOf("OUTRANKED") >= 0) {
      const m = s.match(/outranked by\s+([A-Z]{2})/i);
      return "Сетап есть, но слабее " + familyRu(m ? m[1] : "")
        + " — в работу берём одну семью, эту пропускаем.";
    }
    if (u.indexOf("INSUFFICIENT") >= 0) {
      return "На часе мало структуры: нет явного тренда и/или трёх полок объёма. Сторону не выдумываем, ждём лесенку хаёв и лоёв.";
    }
    if (u.indexOf("EMPTY") >= 0 && u.indexOf("PYRAMID") >= 0) {
      return "Сетка 1:1:2:4 не собралась — входа нет.";
    }
    if (u.indexOf("SL COINCIDES") >= 0) {
      return "Стоп совпал со входом — так не торгуем.";
    }
    if (u === "PASS" || u.indexOf("PASS") === 0) {
      return "проходит — кандидат на вход";
    }
    if (u.indexOf("HH/HL") >= 0 || u.indexOf("LH/LL") >= 0 || u.indexOf("NEED CLEAR H1") >= 0) {
      return "Плашка ветра показывает направление текущего часа, четырёх часов и дня. Для позиционного входа отдельно проверяется лесенка экстремумов на его окне, и она пока не подтверждена, поэтому вход по этому инструменту не берём.";
    }
    if (u.indexOf("VOLUME RANGE") >= 0 || (u.indexOf("POSITIONAL") >= 0 && u.indexOf("NEED") >= 0)) {
      return "Нужен явный тренд на часе и минимум три полки объёма. Пока этого нет — сетапа нет.";
    }
    const exclusiveDesk = deskScope() !== "positional";
    if (exclusiveDesk && (u.indexOf("TOP+BOT") >= 0 || u.indexOf("IN PLAY") >= 0 || u.indexOf("MONITOR") >= 0)) {
      // Do not match the word TOP inside "TOP+BOT" — role is after nearest/focus.
      const nearestRole = (u.match(/(?:NEAREST|FOCUS)\s+(TREND_HI|TREND_LO|TOP|BOT)\b/) || [])[1] || "";
      const nearTop = nearestRole === "TREND_HI" || nearestRole === "TOP";
      const nearBot = nearestRole === "TREND_LO" || nearestRole === "BOT";
      if (nearTop) {
        if (u.indexOf("MID-ZONE") >= 0 || u.indexOf("NO BOUNCE") >= 0) {
          return "Цена у верхнего уровня. Ждём закрытый отбой, вход с одного касания не берём.";
        }
        if (u.indexOf("PRICE BELOW TOP") >= 0 || u.indexOf("WAITING RETURN") >= 0) {
          return "Цена под верхним уровнем. Продажа только если цена вернётся к нему и отобьётся закрытой свечой.";
        }
        return "Ближе к цене сейчас верхний уровень дня.";
      }
      if (nearBot) {
        if (u.indexOf("PRICE ABOVE BOT") >= 0 || u.indexOf("WAITING RETURN") >= 0) {
          return "Цена над нижним уровнем. Покупка только если цена вернётся к нему и отобьётся закрытой свечой.";
        }
        return "Ближе к цене сейчас нижний уровень дня.";
      }
      return "Цена между уровнями дня. Вход только от ближайшего уровня с подтверждением.";
    }
    if (exclusiveDesk && u.indexOf("HTF UP") >= 0 && (u.indexOf("ШОРТ") >= 0 || u.indexOf("ВЫНОСА ИЗ ЗОНЫ") >= 0)) {
      return "Час смотрит вверх — продавать от верха можно только после сильного отбоя: свеча закрылась обратно ниже зоны.";
    }
    if (exclusiveDesk && u.indexOf("HTF DOWN") >= 0 && (u.indexOf("ЛОНГ") >= 0 || u.indexOf("ВЫНОСА ИЗ ЗОНЫ") >= 0)) {
      return "Час смотрит вниз — покупать от низа можно только после сильного отбоя: свеча закрылась обратно выше зоны.";
    }
    if (exclusiveDesk && (u.indexOf("WAITING RETEST FROM BELOW") >= 0 || (u.indexOf("TREND_HI") >= 0 && u.indexOf("RETEST") >= 0))) {
      const m = s.match(/(\d+[.,]\d+)\s*[–-]\s*(\d+[.,]\d+)/);
      const zone = m ? ("TOP " + m[1] + "–" + m[2]) : "верхней зоне дня (TOP)";
      return "Цена под верхней зоной (" + zone + "). Ждём возврат снизу к TOP после пробоя низа — без касания зоны новый вход не ставим.";
    }
    if (exclusiveDesk && (u.indexOf("WAITING RETEST FROM ABOVE") >= 0 || (u.indexOf("TREND_LO") >= 0 && u.indexOf("RETEST") >= 0))) {
      const m = s.match(/(\d+[.,]\d+)\s*[–-]\s*(\d+[.,]\d+)/);
      const zone = m ? ("BOT " + m[1] + "–" + m[2]) : "нижней зоне дня (BOT)";
      return "Цена над нижней зоной (" + zone + "). Ждём возврат сверху к BOT после пробоя верха.";
    }
    if (exclusiveDesk && u.indexOf("BOUNCE") >= 0 && u.indexOf("WAITING") >= 0 && u.indexOf("REJECTION") >= 0) {
      return "Цена у зоны — ждём закрытую свечу-отбой (rejection), чтобы подтвердить bounce.";
    }
    if (exclusiveDesk && (u.indexOf("WAITING RETURN TO SHELF") >= 0 || u.indexOf("PRICE ABOVE BOT") >= 0)) {
      return "Цена ещё не в нижней полке — ждём возврат к полке для входа.";
    }
    if (exclusiveDesk && u.indexOf("PRICE BELOW TOP") >= 0) {
      return "Цена ещё не в верхней полке — ждём возврат к полке для входа.";
    }
    if (u.indexOf("MAX SETUPS") >= 0 || u.indexOf("MAX FILLS") >= 0) {
      return "Дневной лимит сделок исчерпан — новых входов сегодня не будет.";
    }
    if (u.indexOf("MAX DAY LOSS") >= 0) {
      return "Сработал лимит убытка за день — робот на паузе до завтра.";
    }
    if (u.indexOf("NO VALID PROFILE") >= 0) {
      return exclusiveDesk
        ? "Нет рабочего объёмного профиля на активном уровне — ждём касание TOP/BOT с объёмом."
        : "Нет трёх полок объёма на часе — позиционный вход без них не ставим.";
    }
    if (u.indexOf("MACRO") >= 0 || u.indexOf("KNIFE") >= 0 || u.indexOf("NO BUY") >= 0) {
      return exclusiveDesk
        ? "Фильтр дня/тренда режет покупку против сильного дампа (не ловим нож)."
        : "Сильный дамп против тренда H1 — не ловим нож, ждём полку по стороне часа.";
    }
    if (u.indexOf("SESSION") >= 0) {
      return exclusiveDesk
        ? "Вне торгового окна — новые входы закрыты."
        : "После 16:00 МСК новых входов нет — уже открытую пирамиду не рвём.";
    }
    if (u.indexOf("EVENT") >= 0 || u.indexOf("BLACKOUT") >= 0) {
      return exclusiveDesk
        ? "Календарный blackout вокруг события — ждём окончания окна."
        : "Календарь Exclusive (EIA и т.п.) на позиционную пирамиду не действует.";
    }
    if (u.indexOf("COOLDOWN") >= 0) {
      return "Пауза после стопа (cooldown) — ждём таймер.";
    }
    if (u.indexOf("ZONE_READY") >= 0 || u.indexOf("WAITING") >= 0) {
      return "Зона размечена, сетап ещё не подтверждён — наблюдаем, без входа.";
    }
    // fallback: strip jargon tokens, keep readable chunk
    if (exclusiveDesk) {
      return s
        .replace(/\bTREND_HI\b/gi, "верхняя полка")
        .replace(/\bTREND_LO\b/gi, "нижняя полка")
        .replace(/\bACCUM\b/gi, "накопление")
        .replace(/\bNO_TRADE\b/gi, "без входа")
        .replace(/\bZONE_READY\b/gi, "зона готова")
        .replace(/\bwaiting:\s*/gi, "ждём: ")
        .replace(/\bmid-zone\b/gi, "середина зоны")
        .replace(/\bno bounce confirm yet\b/gi, "отбоя ещё нет")
        .replace(/\bin play\b/gi, "")
        .replace(/\bfocus\b/gi, "смотрим")
        .replace(/\s*\|\s*/g, ". ")
        .replace(/\s+/g, " ");
    }
    return s
      .replace(/\bACCUM\b/gi, "накопление")
      .replace(/\bNO_TRADE\b/gi, "без входа")
      .replace(/\bZONE_READY\b/gi, "зона готова")
      .replace(/\s*\|\s*/g, ". ");
  }
  function complianceRows(data) {
    const cc = data && data.checklistCompliance;
    if (Array.isArray(cc)) return cc;
    if (cc && Array.isArray(cc.items)) return cc.items;
    return [];
  }
  function renderCompliance(data) {
    const el = $("signal-compliance-meta");
    if (!el) return;
    const rows = complianceRows(data);
    if (!rows || typeof rows.forEach !== "function") return;
    let core = 0, ext = 0;
    rows.forEach(function (r) {
      if (!r) return;
      if (r.status === "IMPLEMENTED") core++;
      else if (r.status === "EXTENSION") ext++;
    });
    const cc = data.checklistCompliance;
    if (cc && !Array.isArray(cc) && cc.implemented != null && cc.total != null) {
      core = Number(cc.implemented) || core;
    }
    const lines = [];
    lines.push(deskScope() === "positional"
      ? "Правила: вход от промежуточной полки объёма по стороне часового тренда."
      : "Правила: вход только от полок дня. Против часа — только после сильного отбоя.");
    const fills = data.setupsToday != null ? data.setupsToday : (data.situation && data.situation.setupsToday);
    if (fills != null) {
      const max = (data.situation && data.situation.maxSetupsPerDay) || 0;
      lines.push(max > 0
        ? ("Сделок сегодня: " + fills + " из " + max + ".")
        : ("Сделок сегодня: " + fills + "."));
    }
    const block = data.blockReason || (data.situation && data.situation.why) || data.summary;
    if (block && data.actionable === false) {
      lines.push("Почему без входа: " + humanizeDeskReason(block));
    } else if (data.actionable) {
      lines.push("Есть рабочий сигнал — смотрите сторону и зону выше.");
    }
    el.innerHTML = lines.map(function (line) {
      return "<span class='signal-compliance-line'>" + escHtml(line) + "</span>";
    }).join("");
  }
  let priceLineLabels = [];
  function clearLines() {
    if (!candleSeries) return;
    priceLines.forEach(function (l) { try { candleSeries.removePriceLine(l); } catch (_) {} });
    priceLines = [];
    priceLineLabels = [];
  }
  function addLine(price, color, title, opts) {
    if (!candleSeries || !(price > 0)) return;
    const o = opts || {};
    const line = candleSeries.createPriceLine({
      price: price,
      color: color,
      lineWidth: o.lineWidth != null ? o.lineWidth : 1,
      lineStyle: o.lineStyle != null ? o.lineStyle : 2,
      // Titles are drawn inside the chart. On the price axis they covered neighbouring prices.
      axisLabelVisible: false,
      title: ""
    });
    priceLines.push(line);
    if (title) priceLineLabels.push({ price: price, color: color, title: title });
  }
  function layoutPriceLineLabels() {
    const chartEl = $("signal-chart");
    if (!chartEl || !candleSeries) return;
    let layer = $("signal-line-labels");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "signal-line-labels";
      layer.className = "signal-line-labels";
      chartEl.appendChild(layer);
    }
    const plotW = chart && chart.timeScale ? (chart.timeScale().width() || chartEl.clientWidth) : chartEl.clientWidth;
    const chartH = chartEl.clientHeight || 0;
    const placed = [];
    const items = priceLineLabels
      .map(function (item) {
        return { item: item, y: candleSeries.priceToCoordinate(item.price) };
      })
      .filter(function (row) { return row.y != null && row.y >= 0 && row.y <= chartH; })
      .sort(function (a, b) { return a.y - b.y; });
    layer.innerHTML = "";
    items.forEach(function (row) {
      const el = document.createElement("span");
      el.className = "signal-line-label";
      el.textContent = row.item.title + " " + Number(row.item.price).toFixed(2);
      el.style.color = row.item.color;
      el.style.borderColor = row.item.color;
      layer.appendChild(el);
      const h = el.offsetHeight || 16;
      let top = row.y - h - 2;
      if (top < 0) top = row.y + 2;
      for (let i = 0; i < placed.length; i++) {
        const prev = placed[i];
        if (top < prev.bottom + 2 && top + h > prev.top - 2) {
          top = prev.bottom + 2;
        }
      }
      if (top + h > chartH) top = Math.max(0, chartH - h);
      placed.push({ top: top, bottom: top + h });
      el.style.top = top + "px";
      el.style.right = Math.max(6, chartEl.clientWidth - plotW + 8) + "px";
    });
  }
  function finitePrice(v) {
    return typeof v === "number" && isFinite(v) && v > 0;
  }
  function isPositionalChart() {
    return deskScope() === "positional"
      || (lastDeskSnapshot && lastDeskSnapshot.deskScope === "positional");
  }
  function lastCloseOf(candles) {
    if (!candles || !candles.length) return NaN;
    return Number(candles[candles.length - 1].close);
  }
  function candleSpanOf(candles) {
    let lo = Infinity;
    let hi = -Infinity;
    (candles || []).forEach(function (c) {
      if (!c) return;
      const l = Number(c.low);
      const h = Number(c.high);
      if (l < lo) lo = l;
      if (h > hi) hi = h;
    });
    if (!isFinite(lo) || !isFinite(hi) || hi < lo) return null;
    return { lo: lo, hi: hi };
  }
  function visibleCandleSpan() {
    const all = lastSanitizedCandles;
    if (!all || !all.length) return null;
    if (!chart) return candleSpanOf(all);
    try {
      const vr = chart.timeScale().getVisibleLogicalRange();
      if (!vr) return candleSpanOf(all);
      const from = Math.max(0, Math.floor(vr.from));
      const to = Math.min(all.length - 1, Math.ceil(vr.to));
      if (to < from) return candleSpanOf(all);
      return candleSpanOf(all.slice(from, to + 1)) || candleSpanOf(all);
    } catch (_) {
      return candleSpanOf(all);
    }
  }
  /** Overlay is on-screen if it sits near visible candles — not 2-month GOLD extrema. */
  function nearVisiblePrice(px, candles, slack) {
    if (!finitePrice(px)) return false;
    const span = candleSpanOf(candles) || visibleCandleSpan();
    const last = lastCloseOf(candles);
    if (!span && !finitePrice(last)) return true;
    const ref = finitePrice(last) ? last : (span ? (span.lo + span.hi) / 2 : px);
    const width = span ? Math.max(span.hi - span.lo, Math.abs(ref) * 0.002) : Math.abs(ref) * 0.02;
    const pad = Math.max(width * (slack || 3), Math.abs(ref) * 0.06, 1);
    const lo = span ? span.lo - pad : ref - pad;
    const hi = span ? span.hi + pad : ref + pad;
    return px >= lo && px <= hi;
  }
  function pricesNearlyEqual(a, b, ref) {
    const x = Number(a);
    const y = Number(b);
    if (!finitePrice(x) || !finitePrice(y)) return false;
    const scale = Math.abs(ref || x) || 1;
    return Math.abs(x - y) <= Math.max(scale * 0.0002, 0.05);
  }
  function plausibleLivePx(ref, px) {
    if (!(px > 0)) return false;
    if (!(ref > 0)) return true;
    return Math.abs(px - ref) <= Math.max(Math.abs(ref) * 0.006, ref >= 1000 ? Math.abs(ref) * 0.003 : 0.12);
  }
  function fitPriceToVisibleCandles() {
    if (!candleSeries || priceScaleLocked) return;
    const span = visibleCandleSpan();
    if (!span) return;
    const pad = Math.max((span.hi - span.lo) * 0.12, Math.abs(span.hi) * 0.003, 0.01);
    const minV = span.lo - pad;
    const maxV = span.hi + pad;
    if (!(maxV > minV)) return;
    try {
      candleSeries.applyOptions({
        autoscaleInfoProvider: function () {
          return { priceRange: { minValue: minV, maxValue: maxV } };
        }
      });
      candleSeries.priceScale().applyOptions({ autoScale: true });
    } catch (_) {}
  }
  /** Desk band title: day-lock vs soft map-only (must match engine shelves, not HI/HIST). */
  function isSoftZone(z) {
    if (!z) return false;
    const src = String(z.source || "");
    return z.validForEntry === false || /SOFT/i.test(src);
  }
  /** Soft shelves far from last look like broken day-locks — hide overlay/lines/brief. */
  function softFarFromLast(z, lastClose, pointSize) {
    if (!isSoftZone(z) || !finitePrice(lastClose)) return false;
    const mid = (Number(z.high) + Number(z.low)) / 2;
    if (!finitePrice(mid)) return false;
    const pt = finitePrice(pointSize) && pointSize > 0 ? Number(pointSize) : 0.01;
    const maxDist = Math.max(2.0, pt * 200); // BR ~2.0; scales for RI/NG
    return Math.abs(mid - lastClose) > maxDist;
  }
  function zoneBandTitle(role, z) {
    if (!z) return role;
    const side = role === "TOP" ? "верхняя полка" : (role === "BOT" ? "нижняя полка" : role);
    if (isSoftZone(z)) return side + " · кандидат";
    const src = String(z.source || "");
    if (/\+DAY|\bDAY\b|PRIOR/i.test(src)) return side + " · день";
    return side;
  }
  function ensureZoneOverlay() {
    const el = $("signal-chart");
    if (!el) return null;
    let ov = $("signal-zone-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "signal-zone-overlay";
      ov.className = "signal-zone-overlay";
      el.appendChild(ov);
    }
    return ov;
  }
  function layoutZoneBands() {
    const ov = ensureZoneOverlay();
    if (!ov || !candleSeries) return;
    const st = overlayStructure || {};
    const positional = isPositionalChart();
    const items = [];
    if (positional) {
      const hvn = st.checklistLevels || [];
      hvn.forEach(function (l, i) {
        if (!l) return;
        const lo = Number(l.rangeLow);
        const hi = Number(l.rangeHigh);
        if (!finitePrice(lo) || !finitePrice(hi)) return;
        if (pricesNearlyEqual(lo, hi, hi)) return;
        const roleName = String(l.role || "");
        const hvnNum = roleName.match(/^HVN_(\d+)$/);
        const tag = roleName === "ENTRY_ZONE" ? "полка входа"
          : (hvnNum ? ("полка " + hvnNum[1]) : (roleName === "POS_SHORT" ? "полка для шорта"
            : (roleName === "POS_LONG" ? "полка для лонга" : (roleName || "полка объёма"))));
        items.push({
          z: { low: Math.min(lo, hi), high: Math.max(lo, hi) },
          role: "hvn-" + i,
          kind: "hvn",
          title: tag
        });
      });
    } else {
      if (st.zoneTop) {
        items.push({
          z: st.zoneTop,
          role: "top",
          kind: "top",
          soft: isSoftZone(st.zoneTop),
          title: zoneBandTitle("TOP", st.zoneTop)
        });
      }
      if (st.zoneBottom) {
        items.push({
          z: st.zoneBottom,
          role: "bot",
          kind: "bot",
          soft: isSoftZone(st.zoneBottom),
          title: zoneBandTitle("BOT", st.zoneBottom)
        });
      }
    }
    const chartEl = $("signal-chart");
    const chartH = chartEl ? (chartEl.clientHeight || 0) : 0;
    const lastClose = lastSanitizedCandles.length
      ? Number(lastSanitizedCandles[lastSanitizedCandles.length - 1].close)
      : null;
    const seen = {};
    items.forEach(function (item) {
      if (!finitePrice(item.z.high) || !finitePrice(item.z.low)) return;
      // Soft map ghosts far from the market (e.g. LO soft at 100 while price ~107) —
      // don't paint a floating pink shelf that looks like a day-lock bug.
      if (item.soft && softFarFromLast(item.z, lastClose, deskPointSize(lastDeskInstrument, 0))) return;
      let y1 = candleSeries.priceToCoordinate(item.z.high);
      let y2 = candleSeries.priceToCoordinate(item.z.low);
      if (positional && (y1 == null || y2 == null)) return;
      // Off-scale Exclusive zone (zoom missed morning BOT) — clamp so the band never vanishes
      if (y1 == null && y2 == null && chartH > 0) {
        const mid = (Number(item.z.high) + Number(item.z.low)) / 2;
        const yMid = candleSeries.priceToCoordinate(mid);
        if (yMid == null) {
          const last = candleSeries.priceToCoordinate(
            finitePrice(st.lookbackLow) ? st.lookbackLow : Number(item.z.low)
          );
          if (last == null) return;
          y1 = Math.max(0, Math.min(chartH - 8, last - 4));
          y2 = y1 + 8;
        } else {
          y1 = 0;
          y2 = chartH;
        }
      } else {
        if (y1 == null) y1 = Number(item.z.high) > Number(item.z.low) ? 0 : chartH;
        if (y2 == null) y2 = Number(item.z.high) > Number(item.z.low) ? chartH : 0;
      }
      const top = Math.min(y1, y2);
      const height = Math.max(4, Math.abs(y2 - y1));
      seen[item.role] = true;
      let band = ov.querySelector('.signal-zone-band[data-zone="' + item.role + '"]');
      if (!band) {
        band = document.createElement("div");
        band.className = "signal-zone-band is-" + (item.kind || item.role);
        band.dataset.zone = item.role;
        const label = document.createElement("span");
        label.className = "signal-zone-label";
        band.appendChild(label);
        ov.appendChild(band);
      }
      band.className = "signal-zone-band is-" + (item.kind || item.role)
        + (item.soft ? " is-soft" : "");
      band.style.top = top + "px";
      band.style.height = height + "px";
      const labelEl = band.querySelector(".signal-zone-label");
      if (labelEl) {
        labelEl.textContent = item.title;
        labelEl.title = item.title + " "
          + Number(item.z.low).toFixed(2) + "–" + Number(item.z.high).toFixed(2)
          + absorbShelfSuffix(item.z);
        labelEl.hidden = height < 10;
      }
    });
    Array.prototype.slice.call(ov.querySelectorAll(".signal-zone-band")).forEach(function (el) {
      const role = el.dataset.zone || "";
      if (!seen[role]) el.parentNode.removeChild(el);
    });
    if (factFocusState && factFocusState.source === "shelf") {
      flashZoneBandsForFocus();
    }
  }
  function absorbShelfSuffix(z) {
    const curtain = curtainBag(lastDeskSnapshot);
    if (!curtain || !curtain.absorption || !finitePrice(curtain.absorptionPrice) || !z) return "";
    const px = Number(curtain.absorptionPrice);
    const lo = Math.min(Number(z.low), Number(z.high));
    const hi = Math.max(Number(z.low), Number(z.high));
    if (!(px >= lo - 0.05 && px <= hi + 0.05)) return "";
    const nums = curtainAbsorbNums(lastDeskSnapshot);
    let s = " · погл.";
    if (isFinite(nums.delta)) s += " Δ" + (nums.delta >= 0 ? "+" : "") + Math.round(nums.delta);
    if (isFinite(nums.lots)) s += " · " + Math.round(nums.lots) + "л";
    return s;
  }
  function ensureProfileOverlay() {
    const el = $("signal-chart");
    if (!el) return null;
    let ov = $("signal-profile-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "signal-profile-overlay";
      ov.className = "signal-profile-overlay";
      el.appendChild(ov);
    }
    return ov;
  }
  function layoutProfile(levels) {
    const host = $("signal-chart");
    if (host) host.classList.toggle("is-session-profile", !!showProfile);
    // Prefer kit flow profile: densest of day-tape / footprint / OHLC (ATAS-like).
    if (chartFlow && typeof chartFlow.setProfile === "function") {
      if (levels && levels.length) lastProfile = levels;
      chartFlow.setProfile(lastProfile || []);
      if (typeof chartFlow.setShowProfile === "function") {
        chartFlow.setShowProfile(!!showProfile);
      }
      const legacy = $("signal-profile-overlay");
      if (legacy) {
        legacy.innerHTML = "";
        legacy.hidden = true;
      }
      if (typeof chartFlow.layout === "function") chartFlow.layout();
      return;
    }
    const ov = ensureProfileOverlay();
    if (!ov || !candleSeries) return;
    ov.innerHTML = "";
    ov.hidden = !showProfile;
    if (!showProfile || !levels || !levels.length) return;
    const maxW = 84;
    const rowPx = 3;
    const bins = Object.create(null);
    levels.forEach(function (lvl) {
      if (!finitePrice(lvl.price) || !(lvl.volume > 0)) return;
      const y = candleSeries.priceToCoordinate(lvl.price);
      if (y == null) return;
      const key = String(Math.round(y / rowPx) * rowPx);
      let b = bins[key];
      if (!b) b = bins[key] = { y: Number(key), vol: 0, price: Number(lvl.price), _best: 0 };
      b.vol += Number(lvl.volume);
      if (Number(lvl.volume) >= b._best) {
        b.price = Number(lvl.price);
        b._best = Number(lvl.volume);
      }
    });
    const rows = Object.keys(bins).map(function (k) { return bins[k]; });
    if (!rows.length) return;
    let maxVol = 1;
    let total = 0;
    rows.forEach(function (r) {
      if (r.vol > maxVol) maxVol = r.vol;
      total += r.vol;
    });
    const ranked = rows.slice().sort(function (a, b) { return b.vol - a.vol; });
    const va = Object.create(null);
    let acc = 0;
    ranked.forEach(function (r, i) {
      if (acc < total * 0.7) va[r.y] = true;
      acc += r.vol;
      if (i === 0) r.poc = true;
    });
    rows.forEach(function (r) {
      const bar = document.createElement("div");
      bar.className = "signal-vap-bar"
        + (r.poc ? " is-poc" : va[r.y] ? " is-va" : "");
      bar.style.top = (r.y - 1) + "px";
      bar.style.width = Math.max(3, Math.round((r.vol / maxVol) * maxW)) + "px";
      bar.title = Number(r.price).toFixed(2) + " · vol " + Math.round(r.vol)
        + (r.poc ? " · POC" : "");
      ov.appendChild(bar);
    });
  }
  function ensureFootprintOverlay() {
    const el = $("signal-chart");
    if (!el) return null;
    let ov = $("signal-footprint-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "signal-footprint-overlay";
      ov.className = "signal-footprint-overlay";
      el.appendChild(ov);
    }
    return ov;
  }
  function indexFootprints(fps) {
    // Always replace so instrument switches cannot keep foreign levels.
    const next = {};
    (fps || []).forEach(function (fb) {
      const t = toChartTime(fb.time);
      if (t != null) next[t] = fb;
    });
    footprintByTime = next;
  }
  function fpSnapTolSec() {
    return lastChartTf === "H1" ? 1800 : 150;
  }
  function lookupFootprint(timeSec) {
    if (timeSec == null) return null;
    if (footprintByTime[timeSec]) return footprintByTime[timeSec];
    let best = null;
    let bestD = Infinity;
    Object.keys(footprintByTime).forEach(function (k) {
      const d = Math.abs(Number(k) - timeSec);
      if (d < bestD) {
        bestD = d;
        best = footprintByTime[k];
      }
    });
    return bestD <= fpSnapTolSec() ? best : null;
  }
  function barTimesSorted() {
    const out = [];
    (lastBarsRaw || []).forEach(function (b) {
      const t = toChartTime(b.time);
      if (t != null) out.push(t);
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }
  function nearestBarTime(timeSec) {
    const times = barTimesSorted();
    if (!times.length || timeSec == null) return timeSec;
    let best = times[0];
    let bestD = Math.abs(times[0] - timeSec);
    for (let i = 1; i < times.length; i++) {
      const d = Math.abs(times[i] - timeSec);
      if (d < bestD) {
        bestD = d;
        best = times[i];
      }
    }
    return best;
  }
  function timesInFpRange(fromSec, toSec) {
    if (fromSec == null || toSec == null) return [];
    const a = Math.min(fromSec, toSec);
    const b = Math.max(fromSec, toSec);
    return barTimesSorted().filter(function (t) { return t >= a && t <= b; });
  }
  function applyFpRange(fromSec, toSec) {
    const a = nearestBarTime(fromSec);
    const b = nearestBarTime(toSec);
    fpRangeFrom = Math.min(a, b);
    fpRangeTo = Math.max(a, b);
    fpPinned = timesInFpRange(fpRangeFrom, fpRangeTo);
    if (fpPinned.length > FP_PIN_MAX) {
      // Keep evenly spaced sample so overlay stays readable.
      const step = Math.ceil(fpPinned.length / FP_PIN_MAX);
      const kept = [];
      for (let i = 0; i < fpPinned.length; i += step) kept.push(fpPinned[i]);
      const last = fpPinned[fpPinned.length - 1];
      if (kept[kept.length - 1] !== last) kept.push(last);
      fpPinned = kept.slice(0, FP_PIN_MAX);
    }
    fpAnchor = null;
    fpHoverTime = null;
    fpSelected = true;
    layoutFootprint();
  }
  function setToolPressed(id, on) {
    const btn = $(id);
    if (!btn) return;
    btn.classList.toggle("is-active", !!on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function syncChartCursor() {
    const el = $("signal-chart");
    if (el) el.classList.toggle("is-fp-tool", fpToolActive);
  }
  function toggleFpTool() {
    fpToolActive = !fpToolActive;
    if (!fpToolActive) {
      fpHoverTime = null;
      fpAnchor = null;
      fpDragEnd = null;
    }
    setToolPressed("tool-footprint", fpToolActive);
    syncChartCursor();
    layoutFootprint();
    if (fpToolActive && chartNav && typeof chartNav.setMeasureMode === "function") {
      chartNav.setMeasureMode(false);
      setToolPressed("tool-measure", false);
    }
  }
  function clearFpPins() {
    fpPinned = [];
    fpHoverTime = null;
    fpAnchor = null;
    fpRangeFrom = null;
    fpRangeTo = null;
    fpSelected = false;
    fpDragEnd = null;
    layoutFootprint();
  }
  function bindFpHostHandlers() {
    const el = $("signal-chart");
    if (!el || fpHostBound) return;
    fpHostBound = true;
    el.addEventListener("pointerdown", function (ev) {
      if (fpRangeFrom == null || fpRangeTo == null || !chart) return;
      if (ev.button != null && ev.button !== 0) return;
      if (fpAnchor != null) return;
      const rect = el.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const xs = fpRangeXs();
      if (!xs) return;
      const hit = 14;
      if (Math.abs(x - xs.left) <= hit) fpDragEnd = "from";
      else if (Math.abs(x - xs.right) <= hit) fpDragEnd = "to";
      else return;
      try { el.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
      ev.stopPropagation();
    }, true);
    el.addEventListener("pointermove", function (ev) {
      if (!fpDragEnd || !chart) return;
      const rect = el.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      let t = null;
      try { t = chart.timeScale().coordinateToTime(x); } catch (_) {}
      if (typeof t !== "number") return;
      t = nearestBarTime(t);
      if (fpDragEnd === "from") {
        if (t === fpRangeFrom) return;
        applyFpRange(t, fpRangeTo);
      } else {
        if (t === fpRangeTo) return;
        applyFpRange(fpRangeFrom, t);
      }
      ev.preventDefault();
      ev.stopPropagation();
    }, true);
    el.addEventListener("pointerup", function (ev) {
      if (!fpDragEnd) return;
      fpDragEnd = null;
      try { el.releasePointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
      ev.stopPropagation();
    }, true);
  }
  function fpRangeXs() {
    if (fpRangeFrom == null || fpRangeTo == null || !chart) return null;
    let x1 = null;
    let x2 = null;
    try {
      x1 = chart.timeScale().timeToCoordinate(fpRangeFrom);
      x2 = chart.timeScale().timeToCoordinate(fpRangeTo);
    } catch (_) {}
    if (x1 == null || x2 == null) return null;
    let barW = 8;
    try {
      const spacing = chart.timeScale().options().barSpacing;
      if (spacing > 0) barW = spacing;
    } catch (_) {}
    return {
      left: Math.min(x1, x2) - barW * 0.35,
      right: Math.max(x1, x2) + barW * 0.55
    };
  }
  function emaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    const k = 2 / (period + 1);
    let prev = null;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null || !isFinite(v)) continue;
      if (prev == null) {
        if (i < period - 1) continue;
        let s = 0;
        let ok = true;
        for (let j = i - period + 1; j <= i; j++) {
          if (values[j] == null || !isFinite(values[j])) { ok = false; break; }
          s += values[j];
        }
        if (!ok) continue;
        prev = s / period;
      } else {
        prev = v * k + prev * (1 - k);
      }
      out[i] = prev;
    }
    return out;
  }
  function computeMacd(bars) {
                    const closes = (bars || []).map(function (b) { return b.close; });
                    const times = (bars || []).map(function (b) { return toChartTime(b.time); });
                    const emaFast = emaSeries(closes, MACD_FAST);
                    const emaSlow = emaSeries(closes, MACD_SLOW);
                    const macd = closes.map(function (_, i) {
                      if (emaFast[i] == null || emaSlow[i] == null) return null;
                      return emaFast[i] - emaSlow[i];
                    });
                    const signal = emaSeries(macd, MACD_SIGNAL);
                    const hist = [];
                    const line = [];
                    const sig = [];
                    for (let i = 0; i < closes.length; i++) {
                      if (times[i] == null) continue;
                      if (macd[i] != null && signal[i] != null) {
                        const h = macd[i] - signal[i];
                        hist.push({
                          time: times[i],
                          value: h,
                          color: h >= 0 ? "rgba(22, 163, 74, 0.55)" : "rgba(220, 38, 38, 0.5)"
                        });
                        line.push({ time: times[i], value: macd[i] });
                        sig.push({ time: times[i], value: signal[i] });
                      } else {
                        hist.push({ time: times[i], value: 0, color: "rgba(0,0,0,0)" });
                        line.push({ time: times[i] });
                        sig.push({ time: times[i] });
                      }
                    }
                    return { hist: hist, line: line, signal: sig, macdRaw: macd, times: times, closes: closes };
                  }
  function findDivergences(bars, macdRaw, times) {
    const markers = [];
    const n = bars.length;
    const pivot = 3;
    const highs = [];
    const lows = [];
    for (let i = pivot; i < n - pivot; i++) {
      let isHi = true, isLo = true;
      for (let k = 1; k <= pivot; k++) {
        if (!(bars[i].high > bars[i - k].high && bars[i].high >= bars[i + k].high)) isHi = false;
        if (!(bars[i].low < bars[i - k].low && bars[i].low <= bars[i + k].low)) isLo = false;
      }
      if (isHi && macdRaw[i] != null) highs.push(i);
      if (isLo && macdRaw[i] != null) lows.push(i);
    }
    for (let j = 1; j < highs.length; j++) {
      const a = highs[j - 1], b = highs[j];
      if (b - a < 5 || b - a > 80) continue;
      if (bars[b].high > bars[a].high && macdRaw[b] < macdRaw[a] && times[b] != null) {
        markers.push({
          time: times[b],
          position: "aboveBar",
          color: "#c4a35a",
          shape: "arrowDown",
          text: "расх."
        });
      }
    }
    for (let j = 1; j < lows.length; j++) {
      const a = lows[j - 1], b = lows[j];
      if (b - a < 5 || b - a > 80) continue;
      if (bars[b].low < bars[a].low && macdRaw[b] > macdRaw[a] && times[b] != null) {
        markers.push({
          time: times[b],
          position: "belowBar",
          color: "#16a34a",
          shape: "arrowUp",
          text: "расх."
        });
      }
    }
    return markers.slice(-12);
  }
  function timelineMarkersFromDesk(data) {
    const raw = (data && data.chartMarkers) || [];
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const m = raw[i];
      if (!m) continue;
      const t = toChartTime(m.time);
      if (t == null) continue;
      out.push({
        time: t,
        kind: m.kind || "",
        position: m.position || "belowBar",
        color: m.color || "#6366f1",
        shape: m.shape || "circle",
        text: m.text || m.kind || "•",
        title: m.title || "",
        detail: m.detail || "",
        _kind: m.kind || "",
        _title: m.title || "",
        _detail: m.detail || ""
      });
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out.slice(-48);
  }
  let deskTimelineRail = null;
  function ensureDeskTimelineRail() {
    const host = document.querySelector(".signal-chart-main") || $("signal-chart");
    if (!host || !chart) return null;
    if (deskTimelineRail) return deskTimelineRail;
    const kit = window.TrinityChartKit;
    if (kit && typeof kit.attachTimelineRail === "function") {
      deskTimelineRail = kit.attachTimelineRail({ hostEl: host, chart: chart });
      return deskTimelineRail;
    }
    return null;
  }
  function layoutTimelineMarkers() {
    const rail = ensureDeskTimelineRail();
    if (!rail) return;
    rail.setMarkers(lastTimelineMarkers || []);
  }
  function lwMarker(m) {
    if (!m || m.time == null) return null;
    const t = nearestBarTime(m.time);
    if (t == null) return null;
    return {
      time: t,
      position: m.position || "belowBar",
      color: m.color || "#6366f1",
      shape: m.shape || "circle",
      text: m.text || ""
    };
  }
  function mergeChartMarkers(groups) {
    // LW 3.x: one marker per bar time — timeline beats MACD div beats live signal.
    const byTime = {};
    const rank = { signal: 1, div: 2, timeline: 3 };
    groups.forEach(function (g) {
      const r = rank[g.kind] || 0;
      (g.items || []).forEach(function (raw) {
        const m = lwMarker(raw);
        if (!m) return;
        const prev = byTime[m.time];
        if (!prev || r >= prev._rank) {
          m._rank = r;
          byTime[m.time] = m;
        }
      });
    });
    return Object.keys(byTime).sort(function (a, b) { return Number(a) - Number(b); })
      .map(function (k) {
        const m = byTime[k];
        return { time: m.time, position: m.position, color: m.color, shape: m.shape, text: m.text };
      })
      .slice(-64);
  }
  function applyCombinedMarkers() {
    if (!candleSeries) return;
    // Timeline (roll/gap/calendar) → top-edge overlay; candles keep signal + MACD div only.
    const all = mergeChartMarkers([
      { kind: "signal", items: lastSignalMarkers || [] },
      { kind: "div", items: showMacd ? (lastDivMarkers || []) : [] }
    ]);
    try { candleSeries.setMarkers(all); } catch (err) {
      if (typeof console !== "undefined") console.warn("setMarkers", err);
    }
    layoutTimelineMarkers();
  }
  let macdRangeSyncing = false;
                  function syncMacdTimeScale() {
                    if (!chart || !macdChart || !showMacd || macdRangeSyncing) return;
                    macdRangeSyncing = true;
                    try {
                      try {
                        macdChart.timeScale().applyOptions({
                          rightOffset: currentRightOffset(),
                          barSpacing: (chart && chart.timeScale().options().barSpacing) || 8
                        });
                      } catch (_) {}
                      const lr = chart.timeScale().getVisibleLogicalRange();
                      if (lr) {
                        macdChart.timeScale().setVisibleLogicalRange(lr);
                      } else {
                        const tr = chart.timeScale().getVisibleRange();
                        if (tr && tr.from != null && tr.to != null) {
                          macdChart.timeScale().setVisibleRange(tr);
                        }
                      }
                    } catch (_) {
                    } finally {
                      macdRangeSyncing = false;
                    }
                  }
                  function ensureMacdChart() {
                    const wrap = $("signal-macd-wrap");
                    const el = $("signal-macd");
                    if (!wrap || !el) return;
                    wrap.hidden = !showMacd;
                    if (!showMacd) return;
                    if (macdChart) {
                      macdChart.applyOptions({ width: el.clientWidth || ($("signal-chart") || {}).clientWidth || 600 });
                      syncMacdTimeScale();
                      bindChartSlavePanes();
                      return;
                    }
                    const tc = deskChartTheme();
                    macdChart = LightweightCharts.createChart(el, {
                      width: el.clientWidth || ($("signal-chart") && $("signal-chart").clientWidth) || 600,
                      height: 120,
                      layout: { backgroundColor: tc.background, textColor: tc.text },
                      grid: { vertLines: { color: tc.grid }, horzLines: { color: tc.grid } },
                      rightPriceScale: { borderColor: tc.border },
                      timeScale: {
                        borderColor: tc.border,
                        visible: false,
                        rightOffset: currentRightOffset(),
                        barSpacing: 8,
                        lockVisibleTimeRangeOnResize: true
                      },
                      handleScroll: false,
                      handleScale: false,
                      crosshair: {
                        mode: (window.LightweightCharts && LightweightCharts.CrosshairMode
                          ? LightweightCharts.CrosshairMode.Normal : 0)
                      }
                    });
                    macdHistSeries = macdChart.addHistogramSeries({
                      priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
                      priceScaleId: "right"
                    });
                    macdLineSeries = macdChart.addLineSeries({
                      color: "#2563eb", lineWidth: 1, title: "MACD", lastValueVisible: false
                    });
                    macdSignalSeries = macdChart.addLineSeries({
                      color: "#c4a35a", lineWidth: 1, title: "сигнал", lastValueVisible: false
                    });
                    if (chart && !macdSynced) {
                      macdSynced = true;
                      chart.timeScale().subscribeVisibleLogicalRangeChange(function () {
                        syncMacdTimeScale();
                      });
                    }
                    bindChartSlavePanes();
                  }
                  function updateMacd(bars) {
                    if (!showMacd) {
                      lastDivMarkers = [];
                      lastDivMarkersKey = "";
                      applyCombinedMarkers();
                      return;
                    }
                    ensureMacdChart();
                    if (!macdHistSeries || !bars || !bars.length) return;
                    const m = computeMacd(bars);
                    try { macdHistSeries.setData(m.hist); } catch (_) {}
                    try { macdLineSeries.setData(m.line); } catch (_) {}
                    try { macdSignalSeries.setData(m.signal); } catch (_) {}
                    requestAnimationFrame(function () {
                      syncMacdTimeScale();
                      requestAnimationFrame(syncMacdTimeScale);
                    });
                    const markers = findDivergences(bars, m.macdRaw, m.times);
                    const key = markers.map(function (x) { return x.time + x.text; }).join("|");
                    if (key !== lastDivMarkersKey) {
                      lastDivMarkersKey = key;
                      lastDivMarkers = markers;
                      applyCombinedMarkers();
                    }
                  }
  let chartExpanded = false;
  let lastLadderCols = [];

  function fpLadderTime(sec) {
    const d = new Date(Number(sec) * 1000);
    if (!isFinite(d.getTime())) return "";
    try {
      return d.toLocaleString("ru-RU", {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
        timeZone: "Europe/Moscow"
      });
    } catch (_) {
      return "";
    }
  }

  function paintFootprintLadder(cols) {
    lastLadderCols = cols || [];
    const box = $("signal-fp-ladder");
    const stage = document.querySelector(".signal-chart-stage");
    if (!box) return;
    const show = chartExpanded && lastLadderCols.length > 0;
    box.hidden = !show;
    if (stage) stage.classList.toggle("has-fp-ladder", show);
    if (!show) {
      box.innerHTML = "";
      return;
    }
    const html = ["<div class=\"signal-fp-ladder-head\"><b>Кластеры</b><span>покупка × продажа</span></div>"];
    html.push("<div class=\"signal-fp-ladder-cols\">");
    lastLadderCols.forEach(function (col) {
      html.push("<div class=\"signal-fp-ladder-col\">");
      html.push("<div class=\"signal-fp-ladder-time\">" + escHtml(fpLadderTime(col.time)) + "</div>");
      html.push("<div class=\"signal-fp-ladder-row is-head\"><span>цена</span><span>покупка × продажа</span><span>Δ</span></div>");
      if (!col.rows.length) {
        html.push("<div class=\"signal-fp-ladder-empty\">нет уровней</div>");
      }
      col.rows.forEach(function (r) {
        const delta = r.buy - r.sell;
        let cls = "signal-fp-ladder-row";
        let tag = "";
        if (r.absorb) { cls += " is-absorb"; tag = "погл."; }
        else if (r.iceberg) { cls += " is-iceberg"; tag = "айсб."; }
        if (r.focus) cls += " is-focus";
        if (delta > 0) cls += " is-buy";
        else if (delta < 0) cls += " is-sell";
        html.push("<div class=\"" + cls + "\" title=\"" + escAttr(r.price.toFixed(2)
          + " · покупка " + r.buy + " × продажа " + r.sell + (tag ? " · " + tag : "")) + "\">"
          + "<span class=\"px\">" + r.price.toFixed(2) + (tag ? "<i>" + tag + "</i>" : "") + "</span>"
          + "<span class=\"pair\"><b>" + r.buy + "</b><i>×</i><em>" + r.sell + "</em></span>"
          + "<span class=\"d\">" + (delta > 0 ? "+" : "") + delta + "</span>"
          + "</div>");
      });
      html.push("</div>");
    });
    html.push("</div>");
    box.innerHTML = html.join("");
  }

  let clusterScaleBefore = null;
  function rememberScaleBeforeClusters() {
    if (!chart || clusterScaleBefore) return;
    try {
      const ts = chart.timeScale();
      clusterScaleBefore = {
        spacing: ts.options().barSpacing,
        rightOffset: ts.options().rightOffset,
        range: ts.getVisibleLogicalRange()
      };
    } catch (_) {
      clusterScaleBefore = null;
    }
  }
  function restoreScaleAfterClusters() {
    const saved = clusterScaleBefore;
    clusterScaleBefore = null;
    if (!chart || !saved) return;
    try {
      const ts = chart.timeScale();
      const opts = {};
      if (saved.spacing > 0) opts.barSpacing = saved.spacing;
      if (saved.rightOffset != null) opts.rightOffset = saved.rightOffset;
      ts.applyOptions(opts);
      if (saved.range) ts.setVisibleLogicalRange(saved.range);
    } catch (_) {}
  }

  function setChartExpanded(on) {
    const wrap = document.querySelector(".signal-chart-wrap");
    const btn = $("signal-chart-expand");
    const wasExpanded = chartExpanded;
    if (on && !wasExpanded && chartFlow && typeof chartFlow.getShowClusters === "function"
        && chartFlow.getShowClusters()) {
      rememberScaleBeforeClusters();
    }
    chartExpanded = !!on;
    if (wrap) wrap.classList.toggle("is-chart-expanded", chartExpanded);
    document.body.classList.toggle("signal-chart-is-expanded", chartExpanded);
    if (btn) {
      btn.setAttribute("aria-pressed", chartExpanded ? "true" : "false");
      const label = chartExpanded ? "Вернуть обычный размер графика" : "Развернуть график на весь экран";
      btn.title = label;
      btn.setAttribute("aria-label", label);
    }
    paintFootprintLadder(lastLadderCols);
    requestAnimationFrame(function () {
      resizeChartToHost();
      layoutMarketOverlays();
      if (chartExpanded && fpPinned.length && userPinned) {
        scrollChartToBarSec(fpPinned[fpPinned.length - 1]);
      } else if (chartExpanded && chartFlow && typeof chartFlow.getShowClusters === "function"
          && chartFlow.getShowClusters()) {
        try {
          const sp = chart.timeScale().options().barSpacing || 0;
          if (typeof chartFlow.zoomForClusters === "function") chartFlow.zoomForClusters();
          else if (sp < 76) chart.timeScale().applyOptions({ barSpacing: 76 });
        } catch (_) {}
      }
      requestAnimationFrame(function () {
        resizeChartToHost();
        layoutMarketOverlaysNow();
        if (!chartExpanded && wasExpanded) restoreScaleAfterClusters();
      });
    });
  }

  function clustersShownOnChart() {
    const mode = !!(chartFlow && typeof chartFlow.getShowClusters === "function" && chartFlow.getShowClusters());
    return mode || fpPinned.length > 0 || fpRangeFrom != null || fpToolActive;
  }

  function syncClearClustersButton() {
    const btn = $("signal-chart-clear-clusters");
    if (!btn) return;
    btn.hidden = !clustersShownOnChart();
  }

  function clearClustersFromChart() {
    fpToolActive = false;
    setToolPressed("tool-footprint", false);
    syncChartCursor();
    clearFpPins();
    if (chartFlow && typeof chartFlow.getShowClusters === "function"
        && chartFlow.getShowClusters() && typeof chartFlow.setShowClusters === "function") {
      chartFlow.setShowClusters(false);
      setToolPressed("tool-clusters", false);
    }
    clearFactFocusVisuals();
    const board = $("signal-curtain-board");
    if (board) {
      board.querySelectorAll(".is-on").forEach(function (n) { n.classList.remove("is-on"); });
    }
    showCurtainProof("");
    paintFootprintLadder([]);
    syncClearClustersButton();
  }

  function bindChartExpand() {
    const btn = $("signal-chart-expand");
    if (btn && btn.dataset.bound !== "1") {
      btn.dataset.bound = "1";
      btn.addEventListener("click", function () {
        setChartExpanded(!chartExpanded);
      });
    }
    const clearBtn = $("signal-chart-clear-clusters");
    if (clearBtn && clearBtn.dataset.bound !== "1") {
      clearBtn.dataset.bound = "1";
      clearBtn.addEventListener("click", function () {
        clearClustersFromChart();
      });
    }
    syncClearClustersButton();
    bindCandleNoteDock();
  }

  function bindCandleNoteDock() {
    const host = $("signal-chart");
    const note = $("signal-candle-note");
    if (!host || !note || host.dataset.noteDock === "1") return;
    host.dataset.noteDock = "1";
    const sync = function () {
      const tip = host.querySelector(".trinity-candle-ohlc-tip");
      const text = tip && !tip.hidden ? tip.innerHTML : "";
      if (!text || !tip.querySelector(".trinity-ohlc-note")) {
        note.hidden = true;
        note.innerHTML = "";
        return;
      }
      if (note.innerHTML !== text) note.innerHTML = text;
      note.className = "signal-candle-note " + (tip.classList.contains("is-bull") ? "is-bull" : "")
        + (tip.classList.contains("is-bear") ? " is-bear" : "");
      note.hidden = false;
    };
    const obs = new MutationObserver(sync);
    obs.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
    sync();
  }

  function layoutFootprint() {
    const ov = ensureFootprintOverlay();
    if (!ov || !candleSeries || !chart) return;
    ov.innerHTML = "";
    bindFpHostHandlers();

    // Range highlight (preview while drawing, or committed selection).
    let rangeA = fpAnchor;
    let rangeB = fpHoverTime;
    if (rangeA == null && fpRangeFrom != null && fpRangeTo != null) {
      rangeA = fpRangeFrom;
      rangeB = fpRangeTo;
    }
    if (rangeA != null && rangeB != null) {
      const xs = (function () {
        let x1 = null;
        let x2 = null;
        try {
          x1 = chart.timeScale().timeToCoordinate(Math.min(rangeA, rangeB));
          x2 = chart.timeScale().timeToCoordinate(Math.max(rangeA, rangeB));
        } catch (_) {}
        if (x1 == null || x2 == null) return null;
        let barW = 8;
        try {
          const spacing = chart.timeScale().options().barSpacing;
          if (spacing > 0) barW = spacing;
        } catch (_) {}
        return {
          left: Math.min(x1, x2) - barW * 0.35,
          right: Math.max(x1, x2) + barW * 0.55
        };
      })();
      if (xs) {
        const band = document.createElement("div");
        band.className = "signal-fp-range" + (fpAnchor != null ? " is-preview" : "")
          + (fpSelected && fpAnchor == null ? " is-selected" : "");
        band.style.left = xs.left + "px";
        band.style.width = Math.max(2, xs.right - xs.left) + "px";
        ov.appendChild(band);
        if (fpSelected && fpAnchor == null) {
          ["from", "to"].forEach(function (end) {
            const h = document.createElement("div");
            h.className = "signal-fp-handle";
            h.dataset.end = end;
            h.style.left = ((end === "from" ? xs.left : xs.right) - 6) + "px";
            ov.appendChild(h);
          });
        }
      }
    } else if (fpAnchor != null) {
      try {
        const ax = chart.timeScale().timeToCoordinate(fpAnchor);
        if (ax != null) {
          const edge = document.createElement("div");
          edge.className = "signal-fp-range-edge";
          edge.style.left = ax + "px";
          ov.appendChild(edge);
        }
      } catch (_) {}
    }

    const times = {};
    fpPinned.forEach(function (t) { times[t] = "pin"; });
    if (fpToolActive && fpHoverTime != null && !times[fpHoverTime] && fpAnchor == null) {
      times[fpHoverTime] = "hover";
    }
    // While drawing preview, also show columns for bars in the tentative range.
    if (fpAnchor != null && fpHoverTime != null) {
      timesInFpRange(fpAnchor, fpHoverTime).forEach(function (t) {
        if (!times[t]) times[t] = "preview";
      });
    }
    const keys = Object.keys(times).map(Number).sort(function (a, b) { return a - b; });
    if (!keys.length && !ov.children.length) {
      ov.hidden = true;
      paintFootprintLadder([]);
      syncClearClustersButton();
      return;
    }
    ov.hidden = false;
    const ts = chart.timeScale();
    let spacing = 8;
    try { spacing = ts.options().barSpacing || 8; } catch (_) {}
    const singleCol = keys.length <= 1;
    const colW = singleCol
      ? Math.max(64, Math.min(92, Math.round(Math.max(spacing, 64) * 0.92)))
      : Math.max(28, Math.min(spacing * 0.92, 72));
    const fpCount = Object.keys(footprintByTime).length;
    let emptyCols = 0;
    let painted = 0;
    const ladderCols = [];
    keys.forEach(function (t) {
      const fb = lookupFootprint(t);
      const x = ts.timeToCoordinate(t);
      if (x == null) return;
      const col = document.createElement("div");
      col.className = "signal-fp-col"
        + (times[t] === "hover" ? " is-hover" : "")
        + (times[t] === "pin" ? " is-pinned" : "")
        + (times[t] === "preview" ? " is-preview" : "");
      col.style.left = (x - colW / 2) + "px";
      col.style.width = colW + "px";
      if (!fb || !(fb.levels || []).length) {
        emptyCols += 1;
        ov.appendChild(col);
        return;
      }
      const curtain = curtainBag(lastDeskSnapshot);
      const absorbPx = curtain && curtain.absorption && finitePrice(curtain.absorptionPrice)
        ? Number(curtain.absorptionPrice) : null;
      const icePx = curtain && curtain.icebergSuspect && finitePrice(curtain.wallPrice)
        ? Number(curtain.wallPrice) : null;
      const markTol = 0.015;
      const levels = (fb.levels || []).filter(function (lv) { return lv && finitePrice(lv.price); });
      const ladderRows = levels.map(function (lv) {
        const px = Number(lv.price);
        return {
          price: px,
          buy: Math.round(Number(lv.buy) || 0),
          sell: Math.round(Number(lv.sell) || 0),
          absorb: absorbPx != null && Math.abs(px - absorbPx) <= markTol,
          iceberg: icePx != null && Math.abs(px - icePx) <= markTol,
          focus: curtainFocusPx != null && Math.abs(px - curtainFocusPx) <= markTol
        };
      }).sort(function (a, b) { return b.price - a.price; });
      if (times[t] !== "hover" || fpPinned.length === 0) {
        ladderCols.push({ time: t, rows: ladderRows });
      }
      const ROW_H = 16;
      const placed = levels.map(function (lv) {
        return { lv: lv, y: candleSeries.priceToCoordinate(lv.price) };
      }).filter(function (r) { return r.y != null && isFinite(r.y); })
        .sort(function (a, b) { return a.y - b.y; });
      const groups = [];
      placed.forEach(function (r) {
        const last = groups[groups.length - 1];
        if (last && r.y - last.anchorY < ROW_H) {
          last.items.push(r);
        } else {
          groups.push({ anchorY: r.y, items: [r] });
        }
      });
      groups.forEach(function (g) {
        let buy = 0;
        let sell = 0;
        let ySum = 0;
        let mark = "";
        const prices = [];
        g.items.forEach(function (r) {
          const px = Number(r.lv.price);
          buy += Number(r.lv.buy) || 0;
          sell += Number(r.lv.sell) || 0;
          ySum += r.y;
          prices.push(px.toFixed(2));
          if (absorbPx != null && Math.abs(px - absorbPx) <= markTol) mark = " is-absorb";
          else if (!mark && icePx != null && Math.abs(px - icePx) <= markTol) mark = " is-iceberg";
          if (curtainFocusPx != null && Math.abs(px - curtainFocusPx) <= markTol) mark += " is-df-focus";
        });
        buy = Math.round(buy);
        sell = Math.round(sell);
        const cell = document.createElement("div");
        cell.className = "signal-fp-cell" + mark + (g.items.length > 1 ? " is-grouped" : "");
        cell.style.top = (ySum / g.items.length - ROW_H / 2) + "px";
        cell.style.height = (ROW_H - 2) + "px";
        cell.title = (prices.length > 1 ? (prices[prices.length - 1] + "–" + prices[0]) : prices[0])
          + " · покупка " + buy + " × продажа " + sell
          + (mark.indexOf("absorb") >= 0 ? " · поглощение" : "")
          + (mark.indexOf("iceberg") >= 0 ? " · айсберг" : "");
        if (colW >= 46) {
          cell.innerHTML = "<span class=\"b\">" + buy + "</span>"
            + "<span class=\"x\">×</span>"
            + "<span class=\"s\">" + sell + "</span>";
        } else {
          cell.innerHTML = "<span class=\"t\">" + (buy + sell) + "</span>";
        }
        col.appendChild(cell);
      });
      painted += 1;
      ov.appendChild(col);
    });
    paintFootprintLadder(ladderCols);
    syncClearClustersButton();
    if (!painted && emptyCols > 0) {
      const miss = document.createElement("div");
      miss.className = "charts-flow-miss";
      miss.textContent = fpCount ? "нет уровней в диапазоне" : "нет ленты";
      ov.appendChild(miss);
    }
  }
  let lastChartSize = { w: 0, h: 0 };
  let overlayRaf = 0;
  function layoutMarketOverlaysNow() {
    layoutZoneBands();
    layoutPriceLineLabels();
    layoutProfile(lastProfile);
    layoutTimelineMarkers();
    if (chartTools) {
      chartTools.layoutStretchedVap();
      if (typeof chartTools.layoutTrendLines === "function") chartTools.layoutTrendLines();
    }
    if (chartFlow && typeof chartFlow.layout === "function") chartFlow.layout();
    if (fpToolActive || fpPinned.length || fpRangeFrom != null || fpAnchor != null) {
      layoutFootprint();
    } else {
      const fpOv = $("signal-footprint-overlay");
      if (fpOv && !fpOv.children.length) paintFootprintLadder([]);
    }
    syncClearClustersButton();
  }
  function layoutMarketOverlays() {
    if (overlayRaf) return;
    overlayRaf = requestAnimationFrame(function () {
      overlayRaf = 0;
      layoutMarketOverlaysNow();
    });
  }
  function deskOverlayPosture() {
    const sit = (lastDeskSnapshot && lastDeskSnapshot.situation) || {};
    return sit.posture || "";
  }
  /** Prefer live open; if posture says IN_TRADE but open lagged a poll, re-read lane. */
  function resolveChartTradeOpen(open) {
    if (open && (Number(open.avg) > 0 || Number(open.qty) > 0)) return open;
    const sit = (lastDeskSnapshot && lastDeskSnapshot.situation) || {};
    if ((sit.posture === "IN_TRADE" || sit.inTrade) && lastDeskSnapshot) {
      return deskOpenTrade(lastDeskSnapshot) || open || null;
    }
    return open || null;
  }
  function overlayKey(plan, sig, st, open, posture) {
    const zt = st && st.zoneTop ? (st.zoneTop.low + "/" + st.zoneTop.high) : "";
    const zb = st && st.zoneBottom ? (st.zoneBottom.low + "/" + st.zoneBottom.high) : "";
    const lv = (st && st.checklistLevels || []).map(function (l) {
      return l ? (l.role + ":" + l.rangeLow + "-" + l.rangeHigh) : "";
    }).join(",");
    return [
      posture || "",
      st && st.lookbackHigh, st && st.lookbackLow,
      st && st.historicalHigh, st && st.historicalLow, st && st.previousZeroPoint,
      zt, zb, lv,
      plan && plan.side, plan && plan.entry, plan && plan.stopLoss,
      plan && plan.tp1, plan && plan.tp2, plan && plan.tp3,
      plan && plan.actionable, sig && sig.side,
      open && open.avg, open && open.sl, open && open.tp1, open && open.tp2,
      open && open.tp3,
      open && open.tp1Done, open && open.tp2Done, open && open.tp3Done,
      open && open.qty, open && open.side
    ].join("|");
  }
  function applyOverlays(plan, sig, candles, structure, open) {
    const st = structure || {};
    overlayStructure = st;
    const posture = deskOverlayPosture();
    const tradeOpen = resolveChartTradeOpen(open);
    const key = overlayKey(plan, sig, st, tradeOpen, posture);
    if (key !== lastOverlayKey) {
      lastOverlayKey = key;
      clearLines();
      const positionalChart = isPositionalChart();
      // §3 historical — dashed gray. Skip on positional (2-month GOLD extrema crush the pane).
      // Exclusive: only if near visible candles — never the tradable TOP/BOT shelf.
      if (!positionalChart && finitePrice(st.historicalHigh)
          && st.historicalHigh !== st.lookbackHigh
          && nearVisiblePrice(st.historicalHigh, candles)) {
        addLine(st.historicalHigh, "#94a3b8", "история ↑", { lineWidth: 1, lineStyle: 2 });
      }
      if (!positionalChart && finitePrice(st.historicalLow)
          && st.historicalLow !== st.lookbackLow
          && nearVisiblePrice(st.historicalLow, candles)) {
        addLine(st.historicalLow, "#94a3b8", "история ↓", { lineWidth: 1, lineStyle: 2 });
      }
      // §4 Exclusive ZERO — playbook #2 has no session zero point
      if (!positionalChart && finitePrice(st.previousZeroPoint) && nearVisiblePrice(st.previousZeroPoint, candles)) {
        addLine(st.previousZeroPoint, "#ca8a04", "ноль", { lineWidth: 1, lineStyle: 2 });
      }
      // §5 Exclusive: day HI/LO. Playbook #2 has no daily min/max overlay — only HVN.
      if (!positionalChart && finitePrice(st.lookbackHigh)) {
        addLine(st.lookbackHigh, HI_LO_COLOR, "макс.", { lineWidth: 2, lineStyle: 0 });
      }
      if (!positionalChart && finitePrice(st.lookbackLow)) {
        addLine(st.lookbackLow, HI_LO_COLOR, "мин.", { lineWidth: 2, lineStyle: 0 });
      }
      // Zone edges as thin purple guides (fill = HTML band)
      if (positionalChart) {
        const hvn = st.checklistLevels || [];
        const drawn = [];
        hvn.forEach(function (l) {
          if (!l) return;
          const lo = Number(l.rangeLow);
          const hi = Number(l.rangeHigh);
          const roleName = String(l.role || "");
          const hvnNum = roleName.match(/^HVN_(\d+)$/);
          const tag = roleName === "ENTRY_ZONE" ? "полка входа"
            : (hvnNum ? ("полка " + hvnNum[1]) : (roleName === "POS_SHORT" ? "полка для шорта"
              : (roleName === "POS_LONG" ? "полка для лонга" : "полка объёма")));
          if (finitePrice(hi) && finitePrice(lo) && pricesNearlyEqual(lo, hi, hi)) {
            if (nearVisiblePrice(hi, candles)) {
              addLine((lo + hi) / 2, ZONE_EDGE, tag, { lineWidth: 1, lineStyle: 0 });
            }
            drawn.push((lo + hi) / 2);
            return;
          }
          if (finitePrice(hi) && nearVisiblePrice(hi, candles)) {
            addLine(hi, ZONE_EDGE, tag + "↑", { lineWidth: 1, lineStyle: 0 });
            drawn.push(hi);
          }
          if (finitePrice(lo) && !pricesNearlyEqual(lo, hi, hi) && nearVisiblePrice(lo, candles)) {
            addLine(lo, ZONE_EDGE, tag + "↓", { lineWidth: 1, lineStyle: 0 });
            drawn.push(lo);
          }
        });
        if (plan && plan.range) {
          const already = function (px) {
            return drawn.some(function (d) { return pricesNearlyEqual(d, px, px); });
          };
          if (finitePrice(plan.range.high) && !already(plan.range.high)
              && nearVisiblePrice(plan.range.high, candles)) {
            addLine(plan.range.high, ZONE_EDGE, "вход↑", { lineWidth: 1, lineStyle: 2 });
          }
          if (finitePrice(plan.range.low) && !already(plan.range.low)
              && !pricesNearlyEqual(plan.range.low, plan.range.high, plan.range.high)
              && nearVisiblePrice(plan.range.low, candles)) {
            addLine(plan.range.low, ZONE_EDGE, "вход↓", { lineWidth: 1, lineStyle: 2 });
          }
        }
      } else {
      const lastPx = candles && candles.length ? Number(candles[candles.length - 1].close) : null;
      const pt = deskPointSize(lastDeskInstrument, 0);
      if (st.zoneTop && !softFarFromLast(st.zoneTop, lastPx, pt)) {
        if (finitePrice(st.zoneTop.high) && (!isSoftZone(st.zoneTop) || nearVisiblePrice(st.zoneTop.high, candles))) {
          addLine(st.zoneTop.high, ZONE_EDGE, "", { lineWidth: 1, lineStyle: 0, axisLabelVisible: false });
        }
        if (finitePrice(st.zoneTop.low) && (!isSoftZone(st.zoneTop) || nearVisiblePrice(st.zoneTop.low, candles))) {
          addLine(st.zoneTop.low, ZONE_EDGE, "", { lineWidth: 1, lineStyle: 0, axisLabelVisible: false });
        }
      }
      if (st.zoneBottom && !softFarFromLast(st.zoneBottom, lastPx, pt)) {
        if (finitePrice(st.zoneBottom.high) && (!isSoftZone(st.zoneBottom) || nearVisiblePrice(st.zoneBottom.high, candles))) {
          addLine(st.zoneBottom.high, ZONE_EDGE, "", { lineWidth: 1, lineStyle: 0, axisLabelVisible: false });
        }
        if (finitePrice(st.zoneBottom.low) && (!isSoftZone(st.zoneBottom) || nearVisiblePrice(st.zoneBottom.low, candles))) {
          addLine(st.zoneBottom.low, ZONE_EDGE, "", { lineWidth: 1, lineStyle: 0, axisLabelVisible: false });
        }
      }
      }
      // Open position vs waiting fill — never label live intent as «план» (sounds like draft).
      const working = tradeOpen && (Number(tradeOpen.avg) > 0 || Number(tradeOpen.qty) > 0);
      const waitingFill = !working && !!(plan && plan.actionable);
      if (working || waitingFill) {
        const buy = working
          ? tradeOpen.side === "BUY"
          : (plan.buy === true || (sig && sig.side === "BUY"));
        const entry = working
          ? Number(tradeOpen.avg)
          : (plan.entry || (plan.grid && plan.grid.avg));
        const sl = working ? Number(tradeOpen.sl) : plan.stopLoss;
        const tp1 = working
          ? (tradeOpen.tp1Done ? NaN : Number(tradeOpen.tp1))
          : plan.tp1;
        const tp2 = working
          ? (tradeOpen.tp2Done ? NaN : Number(tradeOpen.tp2))
          : plan.tp2;
        const tp3 = working
          ? (tradeOpen.tp3Done ? NaN : Number(tradeOpen.tp3))
          : plan.tp3;
        const sideTag = buy ? "BUY" : "SELL";
        const qtyTag = working && Number(tradeOpen.qty) > 0
          ? ("×" + Number(tradeOpen.qty))
          : "";
        if (finitePrice(entry)) {
          addLine(entry, "#0f766e",
            working ? ("в сделке " + (buy ? "покупка" : "продажа") + qtyTag) : ("ждём " + (buy ? "покупку" : "продажу")),
            { lineWidth: 2, lineStyle: 0 });
        }
        if (finitePrice(sl)) {
          addLine(sl, "#b91c1c", working ? "стоп" : "ждём стоп", { lineWidth: 1, lineStyle: 2 });
        }
        if (finitePrice(tp1)) {
          addLine(tp1, "#16a34a", working ? "цель 1" : "ждём цель 1", { lineWidth: 1, lineStyle: 2 });
        }
        if (finitePrice(tp2)) {
          addLine(tp2, "#15803d", working ? "цель 2" : "ждём цель 2", { lineWidth: 1, lineStyle: 2 });
        }
        if (finitePrice(tp3)) {
          addLine(tp3, "#166534", working ? "цель 3" : "ждём цель 3", { lineWidth: 1, lineStyle: 2 });
        }
      }
      // A waiting order belongs to its entry price line. A marker on the latest candle
      // put «ждём BUY» beside the current price, above the lower shelf.
      if (working && candles && candles.length) {
        const last = candles[candles.length - 1];
        const buy = working
          ? tradeOpen.side === "BUY"
          : (plan.buy === true || (sig && sig.side === "BUY"));
        const sideTag = buy ? "BUY" : "SELL";
        lastSignalMarkers = [{
          time: last.time,
          position: buy ? "belowBar" : "aboveBar",
          color: buy ? "#16a34a" : "#dc2626",
          shape: buy ? "arrowUp" : "arrowDown",
          text: working ? ("в сделке " + (buy ? "покупка" : "продажа")) : ("ждём " + (buy ? "покупку" : "продажу"))
        }];
      } else {
        lastSignalMarkers = [];
      }
      applyCombinedMarkers();
    }
    fitPriceToVisibleCandles();
    layoutMarketOverlays();
    if (factFocusState && factFocusState.lines && factFocusState.lines.length) {
      repaintFactFocusLines();
    }
  }
  function ensureVolumeChart() {
    const wrap = $("signal-volume-wrap");
    const el = $("signal-volume");
    if (!el || !wrap) return;
    wrap.hidden = !showVolume;
    if (!showVolume) return;
    if (volumeChart) {
      volumeChart.applyOptions({ width: el.clientWidth });
      bindChartSlavePanes();
      return;
    }
    const tc = deskChartTheme();
    volumeChart = LightweightCharts.createChart(el, {
      width: el.clientWidth,
      height: 120,
      layout: { backgroundColor: tc.background, textColor: tc.text },
      grid: { vertLines: { color: tc.grid }, horzLines: { color: tc.grid } },
      rightPriceScale: { borderColor: tc.border },
      timeScale: { borderColor: tc.border, visible: false },
      handleScroll: false,
      handleScale: false
    });
    volumeSeries = volumeChart.addHistogramSeries({
      color: "rgba(2, 132, 199, 0.45)",
      priceFormat: { type: "volume" }
    });
    if (chart) {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
        if (range && volumeChart) {
          try {
            volumeChart.timeScale().applyOptions({
              rightOffset: currentRightOffset(),
              barSpacing: (chart.timeScale().options().barSpacing) || 8
            });
            volumeChart.timeScale().setVisibleLogicalRange(range);
          } catch (_) {}
        }
      });
    }
    bindChartSlavePanes();
  }
  function updateVolume(bars) {
    if (!showVolume) return;
    ensureVolumeChart();
    if (!volumeSeries || !bars || !bars.length) return;
    const data = bars.map(function (b) {
      const t = toChartTime(b.time);
      if (t == null) return null;
      const up = b.close >= b.open;
      return {
        time: t,
        value: b.volume || 0,
        color: up ? "rgba(22, 163, 74, 0.45)" : "rgba(220, 38, 38, 0.4)"
      };
    }).filter(Boolean);
    volumeSeries.setData(data);
    if (chart) {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (range) {
        try { volumeChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
      }
    }
  }
  function atRightEdge() {
    if (!chart) return true;
    try {
      const ts = chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      if (!range) return true;
      const barsInfo = candleSeries.barsInLogicalRange(range);
      if (!barsInfo) return true;
      return barsInfo.barsAfter != null && barsInfo.barsAfter <= currentRightOffset() + 3;
    } catch (_) {
      return true;
    }
  }
  function clampBarSpacing(s) {
    const n = Number(s);
    if (!(n > 0) || !isFinite(n)) return DEFAULT_BAR_SPACING;
    return Math.max(3, Math.min(MAX_BAR_SPACING, n));
  }
  function logicalSpan(lr) {
    if (!lr) return 0;
    const a = Number(lr.from);
    const b = Number(lr.to);
    if (!isFinite(a) || !isFinite(b)) return 0;
    return Math.abs(b - a);
  }
  function sanitizeScaleRow(row) {
    if (!row || !(row.barSpacing > 0)) return null;
    // Legacy rows without user:true were often poisoned by click/cluster/layout races.
    // Restore only explicit user zooms so refresh does not re-enlarge the chart.
    if (row.user !== true && row.userIntent !== true) return null;
    const logical = (row.logical && logicalSpan(row.logical) >= MIN_KEEP_LOGICAL) ? row.logical : null;
    return { barSpacing: clampBarSpacing(row.barSpacing), logical: logical, user: true };
  }
  function snapshotTimeScale() {
    if (!chart) return null;
    try {
      const opt = chart.timeScale().options();
      return {
        barSpacing: opt && opt.barSpacing,
        logical: chart.timeScale().getVisibleLogicalRange()
      };
    } catch (_) {
      return null;
    }
  }
  function scaleStoreKey(instrument) {
    return String(instrument || lastDeskInstrument || "_").toUpperCase();
  }
  function loadScaleLocal(instrument) {
    try {
      const all = JSON.parse(localStorage.getItem(SCALE_STORE) || "{}");
      const key = scaleStoreKey(instrument);
      const raw = all[key];
      const sane = sanitizeScaleRow(raw);
      // Drop legacy poisoned rows (saved without explicit user zoom).
      if (raw && !sane) {
        delete all[key];
        localStorage.setItem(SCALE_STORE, JSON.stringify(all));
      }
      return sane;
    } catch (_) {}
    return null;
  }
  function saveScaleLocal(instrument) {
    if (!userScaleIntent) return;
    const snap = snapshotTimeScale();
    const raw = (lockedBarSpacing > 0)
      ? lockedBarSpacing
      : (snap && snap.barSpacing > 0 ? snap.barSpacing : 0);
    if (!(raw > 0)) return;
    const spacing = clampBarSpacing(raw);
    if (raw > MAX_BAR_SPACING) {
      lockedBarSpacing = spacing;
      lockedLogical = null;
    }
    try {
      const all = JSON.parse(localStorage.getItem(SCALE_STORE) || "{}");
      const logical = lockedLogical && logicalSpan(lockedLogical) >= MIN_KEEP_LOGICAL
        ? lockedLogical
        : ((snap && logicalSpan(snap.logical) >= MIN_KEEP_LOGICAL) ? snap.logical : null);
      all[scaleStoreKey(instrument)] = { barSpacing: spacing, logical: logical, user: true };
      localStorage.setItem(SCALE_STORE, JSON.stringify(all));
    } catch (_) {}
  }
  function clearScaleLocal(instrument) {
    try {
      const all = JSON.parse(localStorage.getItem(SCALE_STORE) || "{}");
      delete all[scaleStoreKey(instrument)];
      localStorage.setItem(SCALE_STORE, JSON.stringify(all));
    } catch (_) {}
  }
  function unlockScale() {
    scaleLocked = false;
    lockedBarSpacing = null;
    lockedLogical = null;
    clearTimeout(scaleRememberTimer);
    userScaleGesture = false;
    userScaleIntent = false;
    unlockPriceScale();
    clearScaleLocal(lastDeskInstrument);
    if (deskLayoutDoc && deskLayoutDoc.desk) {
      delete deskLayoutDoc.desk.scale;
    }
    scheduleSaveDeskLayout();
  }
  function adoptSavedScale(instrument) {
    const saved = loadScaleLocal(instrument);
    if (!saved) return false;
    scaleLocked = true;
    userScaleIntent = true;
    lockedBarSpacing = saved.barSpacing;
    lockedLogical = saved.logical || null;
    return true;
  }
  function freezePriceScale() {
    if (!candleSeries) return;
    priceScaleLocked = true;
    try { candleSeries.priceScale().applyOptions({ autoScale: false }); } catch (_) {}
    try {
      if (chart && typeof chart.priceScale === "function") {
        chart.priceScale("right").applyOptions({ autoScale: false });
      }
    } catch (_) {}
    syncPriceLockBtn();
  }
  function unlockPriceScale() {
    priceScaleLocked = false;
    try {
      if (candleSeries) candleSeries.priceScale().applyOptions({ autoScale: true });
    } catch (_) {}
    try {
      if (chart && typeof chart.priceScale === "function") {
        chart.priceScale("right").applyOptions({ autoScale: true });
      }
    } catch (_) {}
    syncPriceLockBtn();
  }
  function rememberUserScale() {
    if (applyingScale || !chart) return;
    const snap = snapshotTimeScale();
    if (!snap || !(snap.barSpacing > 0)) return;
    scaleLocked = true;
    lockedBarSpacing = clampBarSpacing(snap.barSpacing);
    const edge = atRightEdge();
    if (followLive && edge) {
      lockedLogical = null;
      userPinned = false;
    } else {
      lockedLogical = snap.logical;
      userPinned = true;
    }
    // Persist only after real zoom/pinch — pan/click must not poison refresh.
    if (userScaleIntent) {
      saveScaleLocal(lastDeskInstrument);
      scheduleSaveDeskLayout();
    }
    syncGoLiveBtn();
  }
  function scheduleRememberUserScale(fromUserZoom) {
    if (applyingScale) return;
    if (fromUserZoom) userScaleIntent = true;
    clearTimeout(scaleRememberTimer);
    scaleRememberTimer = setTimeout(rememberUserScale, 120);
  }
  function restoreTimeScale(follow) {
    if (!chart) return;
    const nested = applyingScale;
    applyingScale = true;
    try {
      const spacing = clampBarSpacing(lockedBarSpacing);
      lockedBarSpacing = spacing;
      chart.timeScale().applyOptions({ barSpacing: spacing });
      if (followLive && !userPinned) {
        chart.timeScale().applyOptions({ rightOffset: currentRightOffset() });
        chart.timeScale().scrollToRealTime();
      } else if (lockedLogical && logicalSpan(lockedLogical) >= MIN_KEEP_LOGICAL) {
        chart.timeScale().setVisibleLogicalRange(lockedLogical);
      } else {
        chart.timeScale().applyOptions({ rightOffset: currentRightOffset() });
        chart.timeScale().scrollToRealTime();
      }
      if (priceScaleLocked) freezePriceScale();
    } catch (_) {}
    if (!nested) applyingScale = false;
  }
  function healInsaneZoom(n) {
    if (!chart || !(n >= 16)) return;
    let spacing = DEFAULT_BAR_SPACING;
    let vis = 0;
    try {
      spacing = chart.timeScale().options().barSpacing || DEFAULT_BAR_SPACING;
      vis = logicalSpan(chart.timeScale().getVisibleLogicalRange());
    } catch (_) {}
    // ONLY snap a poisoned one-candle fill (resume / bad localStorage).
    // Never reset just because spacing is "large" — that undoes mouse wheel zoom.
    const oneCandle = vis > 0 && vis < 2.5;
    const absurd = spacing > 200;
    if (!oneCandle && !absurd) return;
    applyingScale = true;
    try {
      const use = DEFAULT_BAR_SPACING;
      scaleLocked = true;
      lockedBarSpacing = use;
      lockedLogical = null;
      chart.timeScale().applyOptions({ barSpacing: use, rightOffset: currentRightOffset() });
      chart.timeScale().scrollToRealTime();
    } catch (_) {}
    applyingScale = false;
  }
  function bindUserScaleCapture(el) {
    if (!el || el._trinityScaleBound) return;
    el._trinityScaleBound = true;
    // Wheel / pinch = zoom intent. Plain click/drag pan must not write scale to storage.
    el.addEventListener("wheel", function () {
      scheduleRememberUserScale(true);
    }, { passive: true, capture: true });
    el.addEventListener("mousedown", function (ev) {
      userScaleGesture = true;
      const rect = el.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      let priceW = 56;
      let timeH = 28;
      try {
        if (chart && typeof chart.priceScale === "function") {
          priceW = chart.priceScale("right").width() || 56;
        }
      } catch (_) {}
      if (x > rect.width - priceW - 4) {
        freezePriceScale();
        userScaleIntent = true; // drag on price axis
      } else if (y > rect.height - timeH - 2) {
        userScaleIntent = true; // drag on time axis = scale
      }
    });
    el.addEventListener("touchstart", function () { userScaleGesture = true; }, { passive: true });
    const endGesture = function () {
      if (!userScaleGesture) return;
      userScaleGesture = false;
      // Update live lock/pin state; persist only if zoom intent was set above / by wheel.
      scheduleRememberUserScale(false);
      syncPriceLockBtn();
    };
    window.addEventListener("mouseup", endGesture);
    window.addEventListener("touchend", endGesture, { passive: true });
  }
  function currentRightOffset() {
    const base = rightPadOn ? RIGHT_PAD_ON : RIGHT_PAD_OFF;
    if (!chart) return base;
    let spacing = 8;
    try { spacing = chart.timeScale().options().barSpacing || 8; } catch (_) {}
    // Right padding is counted in bars. With wide cluster columns, 22 bars would
    // push the candles off the left edge and leave the plot empty.
    if (spacing >= 30) {
      const maxBars = Math.max(2, Math.floor(150 / spacing));
      return Math.min(base, maxBars);
    }
    return base;
  }
  function syncPadButtons() {
    const deskBtn = $("signal-desk-pad");
    const chartBtn = $("signal-chart-pad");
    [deskBtn, chartBtn].forEach(function (btn) {
      if (!btn) return;
      btn.setAttribute("aria-pressed", rightPadOn ? "true" : "false");
      btn.classList.toggle("is-on", rightPadOn);
      btn.classList.toggle("is-active", rightPadOn);
    });
    if (deskBtn) {
      deskBtn.textContent = rightPadOn ? "Автоотступ · вкл" : "Автоотступ";
    }
  }
  function limitWideRightOffset() {
    if (!chart) return;
    try {
      const opt = chart.timeScale().options();
      const spacing = opt.barSpacing || 8;
      if (spacing < 30) return;
      const want = currentRightOffset();
      if (Number(opt.rightOffset) > want + 0.1) {
        chart.timeScale().applyOptions({ rightOffset: want });
      }
    } catch (_) {}
  }
  function syncPriceLockBtn() {
    const btn = $("signal-chart-price-lock");
    if (!btn) return;
    btn.hidden = !priceScaleLocked;
    btn.setAttribute("aria-pressed", priceScaleLocked ? "true" : "false");
    btn.classList.toggle("is-on", priceScaleLocked);
  }
  function syncGoLiveBtn() {
    if (chartNav && typeof chartNav.syncGoLive === "function") {
      chartNav.syncGoLive();
      return;
    }
    const btn = $("signal-chart-live");
    if (!btn) return;
    btn.hidden = !chart || atRightEdge();
  }
  function setMeasureTool(on) {
    if (!chartNav || typeof chartNav.setMeasureMode !== "function") return;
    if (on) {
      if (fpToolActive) toggleFpTool();
      if (chartTools && chartTools.getMode()) {
        chartTools.setMode(null);
        syncDrawToolButtons();
      }
    }
    chartNav.setMeasureMode(!!on);
    setToolPressed("tool-measure", !!on);
  }
  function bindChartSlavePanes() {
    if (!chartNav || typeof chartNav.bindSlavePane !== "function") return;
    const macdEl = $("signal-macd");
    const volEl = $("signal-volume");
    if (macdEl && macdChart) chartNav.bindSlavePane(macdEl, macdChart);
    if (volEl && volumeChart) chartNav.bindSlavePane(volEl, volumeChart);
  }
  function goLive() {
    followLive = true;
    userPinned = false;
    const follow = $("signal-desk-follow");
    if (follow) follow.checked = true;
    if (chart) applyRightPad(true);
    syncGoLiveBtn();
  }
  function setChartLegendSymbol(inst, tf) {
    const el = $("signal-legend-sym");
    if (!el) return;
    const tfl = tf === "H1" ? "H1" : (tf || lastChartTf || "M5");
    el.textContent = formatSecidWithMonth(inst || lastDeskInstrument || "—") + " · " + tfl;
  }
  function paintChartOhlc() {
    if (chartTools && typeof chartTools.paintOhlc === "function") chartTools.paintOhlc();
    syncGoLiveBtn();
  }
  function applyRightPad(scrollLive) {
    if (!chart) return;
    applyingScale = true;
    try {
      chart.timeScale().applyOptions({ rightOffset: currentRightOffset() });
      if (lockedBarSpacing > 0) {
        chart.timeScale().applyOptions({ barSpacing: lockedBarSpacing });
      }
    } catch (_) {}
    if (scrollLive !== false) {
      try { chart.timeScale().scrollToRealTime(); } catch (_) {}
      if (!scaleLocked) userPinned = false;
    }
    applyingScale = false;
    syncPadButtons();
    syncMacdTimeScale();
  }
  function toggleRightPad() {
    rightPadOn = !rightPadOn;
    applyRightPad(true);
  }
  function ensureChartHud() {
    const main = document.querySelector(".signal-chart-main");
    const host = $("signal-chart");
    if (!main || !host) return;
    if (!$("signal-chart-legend")) {
      const legend = document.createElement("div");
      legend.id = "signal-chart-legend";
      legend.className = "signal-chart-legend";
      legend.innerHTML = '<span class="signal-legend-sym" id="signal-legend-sym">—</span>'
        + '<span class="signal-legend-ohlc" id="signal-legend-ohlc"></span>';
      main.insertBefore(legend, host);
    }
    if (!$("signal-chart-live")) {
      const b = document.createElement("button");
      b.type = "button";
      b.id = "signal-chart-live";
      b.className = "signal-chart-live-btn";
      b.hidden = true;
      b.title = "К последней свече (End)";
      b.setAttribute("aria-label", "К последней свече");
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h11M12 6l8 6-8 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      host.appendChild(b);
    }
    if (!$("signal-chart-price-lock")) {
      const b = document.createElement("button");
      b.type = "button";
      b.id = "signal-chart-price-lock";
      b.className = "signal-chart-lock-btn";
      b.hidden = true;
      b.title = "Цена закреплена — двойной клик по графику вернёт автомасштаб";
      b.setAttribute("aria-label", "Сбросить масштаб цены");
      b.textContent = "🔒";
      host.appendChild(b);
    }
  }
  function deskPointSize(secid, fromApi) {
    if (fromApi > 0) return fromApi;
    if (window.TrinityChartKit && typeof TrinityChartKit.pointSizeFor === "function") {
      return TrinityChartKit.pointSizeFor(secid);
    }
    return 0.01;
  }
  function ensureChart(secid, pointSize) {
    const el = $("signal-chart");
    if (!el) return;
    ensureChartHud();
    if (chart) {
      if (chartTools && typeof chartTools.setPointSize === "function") {
        chartTools.setPointSize(deskPointSize(secid, pointSize));
      }
      return;
    }
    const tc = deskChartTheme();
    chart = LightweightCharts.createChart(el, {
      width: el.clientWidth || el.offsetWidth || 600,
      height: Math.max(el.clientHeight || 0, 420),
      layout: {
        backgroundColor: tc.background,
        textColor: tc.text
      },
      grid: {
        vertLines: { color: tc.grid },
        horzLines: { color: tc.grid }
      },
      localization: {
        locale: "ru-RU",
        timeFormatter: formatChartTimeMsk
      },
      crosshair: {
        // 0 = Normal: lines track the pointer exactly (Magnet=1 snaps to OHLC and drifts)
        mode: (window.LightweightCharts && LightweightCharts.CrosshairMode
          ? LightweightCharts.CrosshairMode.Normal : 0),
        vertLine: {
          color: tc.crosshair,
          labelBackgroundColor: tc.crosshairLabel,
          width: 1,
          style: 0
        },
        horzLine: {
          color: tc.crosshair,
          labelBackgroundColor: tc.crosshairLabel,
          width: 1,
          style: 0
        }
      },
      rightPriceScale: { borderColor: tc.border, autoScale: true },
      timeScale: {
        borderColor: tc.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: currentRightOffset(),
        barSpacing: 8,
        lockVisibleTimeRangeOnResize: true,
        shiftVisibleRangeOnNewBar: true
      },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
    });
    syncPadButtons();
    candleSeries = chart.addCandlestickSeries({
      upColor: tc.up, downColor: tc.down,
      borderUpColor: tc.up, borderDownColor: tc.down,
      wickUpColor: tc.up, wickDownColor: tc.down
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(function () {
      fitPriceToVisibleCandles();
      layoutMarketOverlays();
      syncMacdTimeScale();
      syncGoLiveBtn();
      if (!followLive) {
        userPinned = true;
        return;
      }
      userPinned = !atRightEdge();
    });
    chart.subscribeClick(function (param) {
      if (chartTools && chartTools.getMode()) return; // vap/trend handled in kit
      if (!fpToolActive || fpDragEnd || !param || param.time == null) return;
      const t = typeof param.time === "number" ? nearestBarTime(param.time) : null;
      if (t == null) return;
      if (fpAnchor == null) {
        fpAnchor = t;
        fpHoverTime = t;
        fpSelected = false;
        layoutFootprint();
        return;
      }
      applyFpRange(fpAnchor, t);
    });
    if (window.TrinityChartKit && !chartTools) {
      chartTools = TrinityChartKit.attachTools({
        chart: chart,
        candleSeries: candleSeries,
        hostEl: el,
        pointSize: deskPointSize(secid, pointSize),
        barSec: lastChartTf === "H1" ? 3600 : 300,
        overlayId: "signal-vap-stretch",
        getBars: function () {
          return (lastBarsRaw || []).map(function (b) {
            return {
              time: toChartTime(b.time),
              open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume
            };
          }).filter(function (b) { return b.time != null; });
        },
        onChange: scheduleSaveDeskLayout,
        onScaleLayout: layoutMarketOverlays,
        onIdleClick: function (param) {
          if (!manualTicketAllowed()) return;
          if (!param || !param.point || !candleSeries) return;
          let px = null;
          try { px = candleSeries.coordinateToPrice(param.point.y); } catch (_) {}
          if (!(px > 0)) return;
          openManualTicket(px, null);
        },
        freezePrice: false,
        legendEl: $("signal-chart-legend")
      });
      if (typeof TrinityChartKit.attachFlowOverlays === "function" && !chartFlow) {
        chartFlow = TrinityChartKit.attachFlowOverlays({
          chart: chart,
          series: candleSeries,
          hostEl: el,
          barSec: function () { return lastChartTf === "H1" ? 3600 : 300; },
          pointSize: deskPointSize(secid, pointSize),
          timeOf: toChartTime,
          getBars: function () {
            return (lastBarsRaw || []).map(function (b) {
              return {
                time: toChartTime(b.time),
                open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume
              };
            }).filter(function (b) { return b.time != null; });
          },
          isDrawing: function () {
            return !!(chartTools && chartTools.getMode()) || !!fpToolActive;
          },
          onChange: function () {
            setToolPressed("tool-clusters", !!(chartFlow && chartFlow.getShowClusters && chartFlow.getShowClusters()));
            scheduleSaveDeskLayout();
          }
        });
      }
      loadDeskLayoutOnce();
    }
    chart.subscribeCrosshairMove(function (param) {
      if (!fpToolActive) {
        if (fpHoverTime != null && fpAnchor == null) {
          fpHoverTime = null;
          layoutFootprint();
        }
        return;
      }
      const t = param && typeof param.time === "number" ? nearestBarTime(param.time) : null;
      if (t === fpHoverTime) return;
      fpHoverTime = t;
      layoutFootprint();
    });
    let overlayRoTimer = null;
    function scheduleOverlayLayout() {
      if (overlayRoTimer) return;
      overlayRoTimer = setTimeout(function () {
        overlayRoTimer = null;
        resizeChartToHost();
        layoutMarketOverlays();
        scheduleFlushReadToPaper();
        scheduleFitDeskRight();
      }, 80);
    }
    window.addEventListener("resize", scheduleOverlayLayout);
    try {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function () {
        limitWideRightOffset();
      });
    } catch (_) {}
    if (typeof ResizeObserver !== "undefined" && !el._trinityRo) {
      el._trinityRo = new ResizeObserver(scheduleOverlayLayout);
      el._trinityRo.observe(el);
    }
    ensureZoneOverlay();
    ensureProfileOverlay();
    ensureFootprintOverlay();
    bindUserScaleCapture(el);
    if (window.TrinityChartKit && typeof TrinityChartKit.bindTradingViewNav === "function" && !chartNav) {
      chartNav = TrinityChartKit.bindTradingViewNav({
        chart: chart,
        series: candleSeries,
        hostEl: el,
        goLiveBtn: $("signal-chart-live"),
        lockBtn: $("signal-chart-price-lock"),
        barSec: lastChartTf === "H1" ? 3600 : 300,
        isDrawing: function () {
          return !!(fpToolActive || (chartTools && chartTools.getMode()));
        },
        atRightEdge: atRightEdge,
        getPointSize: function () { return deskPointSize(lastDeskInstrument); },
        onTimeGesture: function () {
          // Pan / programmatic — pin live edge only; wheel handler marks user zoom.
          scheduleRememberUserScale(false);
          layoutMarketOverlays();
        },
        onPriceLock: function (locked) {
          if (locked) freezePriceScale();
          else {
            unlockPriceScale();
            fitPriceToVisibleCandles();
          }
        },
        onGoLive: goLive,
        onMeasureMode: function (on) {
          setToolPressed("tool-measure", !!on);
        }
      });
      bindChartSlavePanes();
    }
    if (!scaleLocked) adoptSavedScale(secid);
  }
  function formatChartTimeMsk(t) {
    const sec = typeof t === "number" ? t : (t && t.timestamp);
    if (sec == null || !isFinite(Number(sec))) return "";
    const d = new Date(Number(sec) * 1000);
    try {
      return new Intl.DateTimeFormat("ru-RU", {
        timeZone: "Europe/Moscow",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).format(d);
    } catch (_) {
      return d.toISOString().slice(11, 16);
    }
  }
  function toChartTime(iso) {
    if (!iso) return null;
    let s = String(iso).trim();
    // LocalDateTime often serializes as 2026-08-13T18:00+03:00 (no seconds).
    // Safari / some engines reject that — normalize to …T18:00:00+03:00.
    s = s.replace(
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})([Zz]|[+-]\d{2}:?\d{2})?$/,
      function (_, hm, off) { return hm + ":00" + (off || ""); }
    );
    if (s.indexOf("T") < 0) s = s.replace(" ", "T");
    const d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return Math.floor(d.getTime() / 1000);
  }
  function medianBarMinutes(bars) {
    if (!bars || bars.length < 3) return null;
    const ds = [];
    let prev = null;
    for (let i = 0; i < bars.length; i++) {
      const t = toChartTime(bars[i] && bars[i].time);
      if (t == null) continue;
      if (prev != null) {
        const m = (t - prev) / 60;
        if (m > 0 && m < 24 * 60) ds.push(m);
      }
      prev = t;
    }
    if (ds.length < 2) return null;
    ds.sort(function (a, b) { return a - b; });
    return ds[Math.floor(ds.length / 2)];
  }
  function resizeChartToHost() {
    const el = $("signal-chart");
    if (!chart || !el) return;
    const w = Math.round(el.clientWidth || el.offsetWidth || 0);
    const h = Math.round(Math.max(el.clientHeight || 0, 420));
    if (w >= 40 && (w !== lastChartSize.w || h !== lastChartSize.h)) {
      lastChartSize = { w: w, h: h };
      applyingScale = true;
      try { chart.applyOptions({ width: w, height: h }); } catch (_) {}
      applyingScale = false;
      if (w >= 40) chartNeedsFit = false;
    }
    if (volumeChart) {
      const vEl = $("signal-volume");
      if (vEl && vEl.clientWidth >= 40) {
        try { volumeChart.applyOptions({ width: vEl.clientWidth }); } catch (_) {}
      }
    }
    if (macdChart) {
      const mEl = $("signal-macd");
      if (mEl && (mEl.clientWidth || el.clientWidth) >= 40) {
        try { macdChart.applyOptions({ width: mEl.clientWidth || el.clientWidth }); } catch (_) {}
      }
    }
  }
  function sanitizeCandles(raw) {
    const out = [];
    let prev = null;
    (raw || []).forEach(function (c) {
      if (!c || c.time == null) return;
      const t = c.time;
      let o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
      if (![o, h, l, cl].every(Number.isFinite)) return;
      if (prev != null && t <= prev) return;
      // Drop absurd wicks (live DOM / stale IndexedDB used to pin lows to ZERO ~1pt away).
      const bodyLo = Math.min(o, cl);
      const bodyHi = Math.max(o, cl);
      const maxWick = Math.max(0.30, (bodyHi - bodyLo) * 4 + 0.08);
      if (h < bodyHi) h = bodyHi;
      if (l > bodyLo) l = bodyLo;
      if (h - bodyHi > maxWick) h = bodyHi + maxWick;
      if (bodyLo - l > maxWick) l = bodyLo - maxWick;
      const mid = Math.abs(cl) || Math.abs(o);
      if (mid > 0 && (h - l) > mid * 0.25) {
        h = bodyHi;
        l = bodyLo;
      }
      out.push({ time: t, open: o, high: h, low: l, close: cl });
      prev = t;
    });
    return out;
  }
  function applyTimeSnap(snap) {
    if (!chart || !snap) return;
    const spacing = clampBarSpacing(snap.barSpacing);
    try { chart.timeScale().applyOptions({ barSpacing: spacing }); } catch (_) {}
    if (snap.logical && logicalSpan(snap.logical) >= MIN_KEEP_LOGICAL) {
      try { chart.timeScale().setVisibleLogicalRange(snap.logical); } catch (_) {}
    }
  }
  function replaceDataKeepView(candles) {
    const snap = snapshotTimeScale();
    applyingScale = true;
    try {
      candleSeries.setData(candles);
      applyTimeSnap(snap);
      if (priceScaleLocked) freezePriceScale();
    } finally {
      applyingScale = false;
    }
    requestAnimationFrame(function () {
      applyingScale = true;
      applyTimeSnap(snap);
      if (priceScaleLocked) freezePriceScale();
      applyingScale = false;
      applyCombinedMarkers();
    });
  }
  function sameSanitizedBar(a, b) {
    return !!a && !!b && a.time === b.time
      && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;
  }
  /** True when only the forming last (or a newly rolled bar) changed — TV-style update(). */
  function canIncrementalUpdate(prev, next) {
    if (!prev || !next || prev.length < 1 || next.length < 1) return false;
    if (next.length < prev.length || next.length - prev.length > 1) return false;
    const closed = next.length === prev.length ? next.length - 1 : next.length - 2;
    for (let i = 0; i < closed; i++) {
      if (!sameSanitizedBar(prev[i], next[i])) return false;
    }
    if (next.length === prev.length + 1) {
      return prev[prev.length - 1].time === next[next.length - 2].time;
    }
    return next[next.length - 1].time === prev[prev.length - 1].time;
  }
  /**
   * @param {boolean} forceFit fit content / unlock
   * @param {boolean} [fromServer] desk poll — rewrite only when older bars actually changed
   */
  function updateCandles(candles, forceFit, fromServer) {
    candles = sanitizeCandles(candles);
    const prevSanitized = lastSanitizedCandles;
    lastSanitizedCandles = candles;
    if (!candleSeries || !candles.length) return;
    resizeChartToHost();
    const last = candles[candles.length - 1];
    const prevBar = candles.length >= 2 ? candles[candles.length - 2] : null;
    const firstPaint = lastCandleTime == null;
    const sameLast = !firstPaint && last.time === lastCandleTime;
    const newBar = !firstPaint && prevBar && prevBar.time === lastCandleTime;
    const incremental = !firstPaint && (sameLast || newBar)
      && (!fromServer || canIncrementalUpdate(prevSanitized, candles));

    if (fromServer && !forceFit && !firstPaint && !incremental) {
      replaceDataKeepView(candles);
      lastCandleTime = last.time;
      lastCandlesLen = candles.length;
      if (priceScaleLocked) freezePriceScale();
      requestAnimationFrame(function () {
        if (priceScaleLocked) freezePriceScale();
        else fitPriceToVisibleCandles();
        layoutMarketOverlays();
        syncMacdTimeScale();
        paintChartOhlc();
      });
      return;
    }

    if (!forceFit && !firstPaint) {
      if (sameLast || newBar) {
        applyingScale = true;
        try {
          if (newBar && prevBar) {
            candleSeries.update(prevBar);
          }
          candleSeries.update(last);
        } catch (_) {
          replaceDataKeepView(candles);
        }
        applyingScale = false;
      } else {
        replaceDataKeepView(candles);
      }
      lastCandleTime = last.time;
      lastCandlesLen = candles.length;
      if (priceScaleLocked) freezePriceScale();
      requestAnimationFrame(function () {
        if (priceScaleLocked) freezePriceScale();
        else fitPriceToVisibleCandles();
        layoutMarketOverlays();
        syncMacdTimeScale();
        paintChartOhlc();
      });
      return;
    }

    applyingScale = true;
    try {
      candleSeries.setData(candles);
      lastCandleTime = last.time;
      lastCandlesLen = candles.length;
      if (scaleLocked) {
        restoreTimeScale(followLive && !userPinned);
      } else {
        // Never fitContent: 1 bar fills the pane, 400 bars squash to pins.
        try { candleSeries.priceScale().applyOptions({ autoScale: true }); } catch (_) {}
        try {
          chart.timeScale().applyOptions({
            barSpacing: DEFAULT_BAR_SPACING,
            rightOffset: currentRightOffset()
          });
          chart.timeScale().scrollToRealTime();
        } catch (_) {}
        scaleLocked = true;
        lockedBarSpacing = DEFAULT_BAR_SPACING;
        lockedLogical = null;
      }
    } catch (err) {
      try {
        candleSeries.setData(candles);
        lastCandleTime = last.time;
        lastCandlesLen = candles.length;
      } catch (e2) {
        if (typeof console !== "undefined") console.warn("chart setData failed", e2);
      }
    }
    applyingScale = false;
    healInsaneZoom(candles.length);
    requestAnimationFrame(function () {
      resizeChartToHost();
      healInsaneZoom(candles.length);
      fitPriceToVisibleCandles();
      layoutMarketOverlays();
      syncMacdTimeScale();
      paintChartOhlc();
    });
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

  function applyDeskChartTheme() {
    const tc = deskChartTheme();
    const opts = {
      layout: { backgroundColor: tc.background, textColor: tc.text },
      grid: { vertLines: { color: tc.grid }, horzLines: { color: tc.grid } },
      rightPriceScale: { borderColor: tc.border },
      timeScale: { borderColor: tc.border }
    };
    try { if (chart) chart.applyOptions(Object.assign({}, opts, {
      crosshair: {
        vertLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel },
        horzLine: { color: tc.crosshair, labelBackgroundColor: tc.crosshairLabel }
      }
    })); } catch (_) {}
    try {
      if (candleSeries) {
        candleSeries.applyOptions({
          upColor: tc.up, downColor: tc.down,
          borderUpColor: tc.up, borderDownColor: tc.down,
          wickUpColor: tc.up, wickDownColor: tc.down
        });
      }
    } catch (_) {}
    try { if (macdChart) macdChart.applyOptions(opts); } catch (_) {}
    try { if (volumeChart) volumeChart.applyOptions(opts); } catch (_) {}
  }

  function livePxFromBook(book) {
    if (!book) return null;
    const bids = book.bids || [];
    const asks = book.asks || [];
    const bb = bids.length ? Number(bids[0].p) : NaN;
    const ba = asks.length ? Number(asks[0].p) : NaN;
    if (bb > 0 && ba > 0) return (bb + ba) / 2;
    if (bb > 0) return bb;
    if (ba > 0) return ba;
    return null;
  }
  let lastTapePx = 0;
  let lastTapeAt = 0;
  let tapeWsWant = "";
  let tapeBound = false;
  function liveCandlePx(book) {
    if (lastTapePx > 0 && (Date.now() - lastTapeAt) < 15000) return lastTapePx;
    return null;
  }
  function appendDeskTape(msg) {
    const el = $("signal-tape");
    if (!el) return;
    const row = document.createElement("div");
    const sell = String(msg.side || "").toUpperCase() === "SELL";
    row.className = "signal-tape-row " + (sell ? "is-sell" : "is-buy");
    const px = Number(msg.px);
    row.innerHTML = "<span>" + (px > 0 ? px.toFixed(2) : "—") + "</span><span>×"
      + (msg.qty || "") + "</span>";
    el.insertBefore(row, el.firstChild);
    while (el.childNodes.length > 80) el.removeChild(el.lastChild);
  }
  function tapeSubscribe(inst) {
    const next = String(inst || wantedDeskInstrument() || lastDeskInstrument || "").trim().toUpperCase();
    if (next && next !== tapeWsWant) {
      lastDomBook = null;
      domFollowMid = true;
    }
    tapeWsWant = next;
    const kit = window.TrinityChartKit;
    if (kit && kit.tape) kit.tape.subscribe(tapeWsWant ? [tapeWsWant] : []);
  }
  function ingestDeskFootprint(px, qty, side) {
    const price = Number(px);
    const lots = Number(qty);
    if (!(price > 0) || !(lots > 0) || !lastCandleTime) return;
    const t = lastCandleTime;
    let fb = footprintByTime[t];
    if (!fb) {
      fb = { time: t, levels: [] };
      footprintByTime[t] = fb;
    }
    const step = deskPointSize(lastDeskInstrument, null) || 0.01;
    const rounded = Math.round(price / step) * step;
    let lv = null;
    for (let i = 0; i < fb.levels.length; i++) {
      if (Math.abs(Number(fb.levels[i].price) - rounded) < step * 0.51) {
        lv = fb.levels[i];
        break;
      }
    }
    if (!lv) {
      lv = { price: rounded, buy: 0, sell: 0 };
      fb.levels.push(lv);
    }
    if (String(side || "").toUpperCase() === "SELL") lv.sell += lots;
    else lv.buy += lots;
    if (fpToolActive || fpPinned.length || fpRangeFrom != null) layoutFootprint();
  }
  function bindTape() {
    const kit = window.TrinityChartKit;
    if (!kit || !kit.tape || tapeBound) return;
    tapeBound = true;
    kit.tape.onTrade(function (msg) {
      const inst = String(msg.instrument || "");
      if (tapeWsWant && inst && kit.sameTapeInstrument
          && !kit.sameTapeInstrument(tapeWsWant, inst)) return;
      const px = Number(msg.px);
      if (!(px > 0)) return;
      if (typeof kit.quotesMatchInstrument === "function"
          && tapeWsWant && !kit.quotesMatchInstrument(tapeWsWant, px)) return;
      lastTapePx = px;
      lastTapeAt = Date.now();
      paintLastCandle(px, null);
      appendDeskTape(msg);
      if (chartFlow && typeof chartFlow.ingestPrint === "function") {
        chartFlow.ingestPrint(px, msg.qty || 1, msg.side, Math.floor(Date.now() / 1000));
      }
      ingestDeskFootprint(px, msg.qty || 1, msg.side);
    });
    kit.tape.onBook(function (book) {
      const inst = String(book.instrument || "");
      if (tapeWsWant && inst && kit.sameTapeInstrument
          && !kit.sameTapeInstrument(tapeWsWant, inst)) return;
      renderDom(book);
    });
    kit.tape.connect();
  }
  function currentBucketUnix(minutes) {
    const step = Math.max(1, minutes || 5) * 60 * 1000;
    const msk = Date.now() + 3 * 3600 * 1000;
    return Math.floor((msk - (msk % step) - 3 * 3600 * 1000) / 1000);
  }
  function lastRawIsCurrentBucket(raw) {
    const t = raw && raw.time != null
      ? (typeof raw.time === "number" && raw.time < 1e12 ? raw.time : toChartTime(raw.time))
      : lastCandleTime;
    if (t == null) return false;
    return t === currentBucketUnix(lastChartTf === "H1" ? 60 : 5);
  }
  function paintLastCandle(px, book) {
    if (!candleSeries || !(px > 0) || !(lastBarsRaw && lastBarsRaw.length)) return;
    const minutes = lastChartTf === "H1" ? 60 : 5;
    const kit = window.TrinityChartKit;
    applyingScale = true;
    let ok = false;
    try {
      if (kit && typeof kit.applyTradeToCandle === "function") {
        ok = kit.applyTradeToCandle(candleSeries, lastBarsRaw, px, minutes);
      }
    } catch (_) { ok = false; }
    applyingScale = false;
    if (!ok) return;
    const raw = lastBarsRaw[lastBarsRaw.length - 1];
    const t = raw && raw.time != null
      ? (typeof raw.time === "number" && raw.time < 1e12 ? raw.time : toChartTime(raw.time))
      : null;
    if (t != null) lastCandleTime = t;
    if (t != null && lastSanitizedCandles && lastSanitizedCandles.length) {
      const sc = lastSanitizedCandles[lastSanitizedCandles.length - 1];
      if (sc && sc.time === t) {
        sc.high = Math.max(Number(sc.high), px);
        sc.low = Math.min(Number(sc.low), px);
        sc.close = px;
      } else if (!sc || sc.time < t) {
        lastSanitizedCandles.push({
          time: t,
          open: Number(raw.open),
          high: Number(raw.high),
          low: Number(raw.low),
          close: px
        });
      }
    }
    if (priceScaleLocked) freezePriceScale();
    applyLiveManage(px, book);
    paintChartOhlc();
  }
  function bookTouchPx(open, book, mid) {
    const bb = book && book.bids && book.bids[0] ? Number(book.bids[0].p) : NaN;
    const ba = book && book.asks && book.asks[0] ? Number(book.asks[0].p) : NaN;
    const xs = [mid, bb, ba].filter(function (v) { return v > 0; });
    if (!xs.length) return mid;
    if (open && open.side === "BUY") return Math.max.apply(null, xs);
    return Math.min.apply(null, xs);
  }
  function liveTouchedLevel(open, px, key) {
    if (!open || !(px > 0)) return false;
    const lvl = Number(open[key]);
    if (!(lvl > 0)) return false;
    return open.side === "BUY" ? px >= lvl : px <= lvl;
  }
  function liveWouldExit(open, px) {
    if (!open || !(px > 0)) return false;
    if (liveTouchedLevel(open, px, "tp2")) return true;
    const sl = Number(open.sl);
    if (!(sl > 0)) return false;
    return open.side === "BUY" ? px <= sl : px >= sl;
  }
  function applyLiveManage(px, book) {
    if (!lastWorkingOpen || !(px > 0)) return;
    const open = lastWorkingOpen;
    const touch = bookTouchPx(open, book, px);
    // Exit is server-authoritative (fair-paper). Client only advances TP1 visuals —
    // otherwise SELL/BUY overlays flicker when mid briefly kisses BE/SL.
    if (liveTouchedLevel(open, touch, "tp2") || liveWouldExit(open, touch)) {
      return;
    }
    if (!open.tp1Done && liveTouchedLevel(open, touch, "tp1")) {
      const qty = Number(open.qty) || 0;
      const frac = (Number(open.tp1Fraction) > 0 && Number(open.tp1Fraction) < 1)
        ? Number(open.tp1Fraction) : (1 / 3);
      let q1 = Math.round(qty * frac);
      if (q1 >= qty) q1 = qty - 1;
      if (q1 < 0) q1 = 0;
      if (q1 > 0) open.qty = qty - q1;
      open.tp1Done = true;
      // GAP_FILL: leave SL to server (structural, then H1 candle-trail). Exclusive → BE here.
      const gapFill = String(open.mode || "").toUpperCase() === "GAP_FILL";
      if (!gapFill && Number(open.avg) > 0) open.sl = Number(open.avg);
      liveTp1Until = Date.now() + 60000;
      lastOverlayKey = "";
      applyOverlays(lastOverlayPlan, lastOverlaySig, lastOverlayCandles, overlayStructure, open);
      if (lastDeskSnapshot) {
        try { syncStatusRail(lastDeskSnapshot); } catch (_) {}
      }
    }
  }
  function flattenWorking() {
    lastWorkingOpen = null;
    liveFlatUntil = Date.now() + 60000;
    liveTp1Until = 0;
    lastOverlayKey = "";
    applyOverlays(
      Object.assign({}, lastOverlayPlan, { actionable: false }),
      lastOverlaySig,
      lastOverlayCandles,
      overlayStructure,
      null
    );
    if (lastDeskSnapshot) {
      const snap = lastDeskSnapshot;
      if (snap.situation) {
        snap.situation = Object.assign({}, snap.situation, {
          inTrade: false,
          posture: "WATCHING_ZONE"
        });
      }
      if (snap.fairPaper) {
        snap.fairPaper = Object.assign({}, snap.fairPaper, { open: null, openPlaybookId: null });
      }
      try { syncStatusRail(snap); } catch (_) {}
    }
  }
  function centerDomOnSpread(body) {
    if (!body) return false;
    const mid = body.querySelector(".dom-spread");
    if (!mid || !(body.clientHeight > 0)) return false;
    const bodyBox = body.getBoundingClientRect();
    const midBox = mid.getBoundingClientRect();
    const y = midBox.top - bodyBox.top + body.scrollTop;
    domScrollProgrammatic = true;
    body.scrollTop = Math.max(0, y - body.clientHeight / 2 + midBox.height / 2);
    requestAnimationFrame(function () { domScrollProgrammatic = false; });
    return true;
  }
  function renderDom(book) {
    const body = $("signal-dom-body");
    const meta = $("signal-dom-meta");
    const imb = $("signal-dom-imbalance");
    const imbBid = $("signal-dom-imb-bid");
    const imbAsk = $("signal-dom-imb-ask");
    if (!body) return;
    if (!domScrollBound) {
      domScrollBound = true;
      body.addEventListener("scroll", function () {
        // Ignore programmatic center — otherwise first paint kills mid-follow and bids fall below the fold.
        if (domScrollProgrammatic) return;
        domFollowMid = false;
      }, { passive: true });
    }
    const kit = window.TrinityChartKit;
    const instOf = function (b) {
      return (b && (b.instrumentId || b.instrument)) || "";
    };
    const wantDom = String(tapeWsWant || wantedDeskInstrument() || lastDeskInstrument || "").trim();
    if (wantDom && instOf(book) && kit && typeof kit.sameTapeInstrument === "function"
        && !kit.sameTapeInstrument(wantDom, instOf(book))) {
      // Wrong FORTS month (e.g. RIH7 while chart is RIZ6) — do not paint.
      return;
    }
    if (lastDomBook && book && kit && typeof kit.sameTapeInstrument === "function"
        && instOf(book) && instOf(lastDomBook)
        && !kit.sameTapeInstrument(instOf(book), instOf(lastDomBook))) {
      lastDomBook = null;
    }
    if (kit && typeof kit.mergeDomBook === "function") {
      book = kit.mergeDomBook(lastDomBook, book);
    }
    if (!book || ((!book.bids || !book.bids.length) && (!book.asks || !book.asks.length))) {
      body.innerHTML = "<div class=\"signal-dom-empty\">Нет DOM</div>";
      if (meta) meta.textContent = book && book.summary ? book.summary : "—";
      if (imb) imb.hidden = true;
      return;
    }
    lastDomBook = book;
    const prevScroll = body.scrollTop;
    const firstPaint = !body.querySelector(".dom-row");
    const bids = (book.bids || []).filter(function (lv) { return lv && Number(lv.p) > 0; }).slice(0, DOM_DEPTH);
    const asks = (book.asks || []).filter(function (lv) { return lv && Number(lv.p) > 0; }).slice(0, DOM_DEPTH);
    const tape = book.tapeByPrice || {};
    const bestBid = bids.length ? Number(bids[0].p) : null;
    const bestAsk = asks.length ? Number(asks[0].p) : null;
    if (imb && imbBid && imbAsk) {
      imb.hidden = false;
      imbBid.style.width = "50%";
      imbAsk.style.width = "50%";
      imbBid.title = "Bid";
      imbAsk.title = "Ask";
    }
    if (meta) {
      const age = book.asOf ? " · онлайн" : "";
      const spr = (bestBid != null && bestAsk != null)
        ? (" · спред " + (bestAsk - bestBid).toFixed(2))
        : "";
      meta.textContent = (book.instrumentId || book.instrument || "BR")
        + " · спрос " + bids.length + " · предложение " + asks.length
        + spr + age;
    }
    let maxQ = 1;
    bids.forEach(function (b) { maxQ = Math.max(maxQ, Number(b.q) || 0); });
    asks.forEach(function (a) { maxQ = Math.max(maxQ, Number(a.q) || 0); });
    Object.keys(tape).forEach(function (k) {
      const t = tape[k];
      if (t && t.total) maxQ = Math.max(maxQ, Number(t.total) || 0);
    });
    const pxKey = function (p) {
      return (Math.round(Number(p) * 100) / 100).toFixed(2);
    };
    const barW = function (q) {
      return Math.max(4, Math.round(100 * (Number(q) || 0) / maxQ));
    };
    let html = "";
    for (let i = asks.length - 1; i >= 0; i--) {
      const a = asks[i];
      const p = Number(a.p);
      const q = Number(a.q) || 0;
      const key = pxKey(p);
      const t = tape[key] || {};
      const buy = Number(t.buy) || 0;
      const sell = Number(t.sell) || 0;
      const isBest = bestAsk != null && Math.abs(p - bestAsk) < 1e-9;
      html += "<div class=\"dom-row dom-ask" + (isBest ? " is-best" : "") + "\" data-px=\"" + p.toFixed(2) + "\">"
        + "<span class=\"dom-bid-px\"></span>"
        + "<span class=\"dom-bid-q\"></span>"
        + "<span class=\"dom-px\">" + p.toFixed(2) + "</span>"
        + "<span class=\"dom-ask-q\"><i style=\"width:" + barW(q) + "%\"></i><em>" + q + "</em></span>"
        + "<span class=\"dom-ask-px\">" + p.toFixed(2) + "</span>"
        + "<span class=\"dom-tape\">"
        + (buy || sell
          ? ("<b class=\"b\">" + buy + "</b><i>×</i><b class=\"s\">" + sell + "</b>")
          : "")
        + "</span>"
        + "</div>";
    }
    if (bestBid != null && bestAsk != null) {
      const mid = ((bestBid + bestAsk) / 2).toFixed(2);
      const spr = (bestAsk - bestBid).toFixed(2);
      html += "<div class=\"dom-row dom-spread\">"
        + "<span class=\"dom-spread-label\">спред " + spr + " · середина " + mid + "</span>"
        + "</div>";
    }
    for (let i = 0; i < bids.length; i++) {
      const b = bids[i];
      const p = Number(b.p);
      const q = Number(b.q) || 0;
      const key = pxKey(p);
      const t = tape[key] || {};
      const buy = Number(t.buy) || 0;
      const sell = Number(t.sell) || 0;
      const isBest = bestBid != null && Math.abs(p - bestBid) < 1e-9;
      html += "<div class=\"dom-row dom-bid" + (isBest ? " is-best" : "") + "\" data-px=\"" + p.toFixed(2) + "\">"
        + "<span class=\"dom-bid-px\">" + p.toFixed(2) + "</span>"
        + "<span class=\"dom-bid-q\"><i style=\"width:" + barW(q) + "%\"></i><em>" + q + "</em></span>"
        + "<span class=\"dom-px\">" + p.toFixed(2) + "</span>"
        + "<span class=\"dom-ask-q\"></span>"
        + "<span class=\"dom-ask-px\"></span>"
        + "<span class=\"dom-tape\">"
        + (buy || sell
          ? ("<b class=\"b\">" + buy + "</b><i>×</i><b class=\"s\">" + sell + "</b>")
          : "")
        + "</span>"
        + "</div>";
    }
    body.innerHTML = html;
    body.classList.toggle("is-manual-armed", manualTicketAllowed());
    const tapePx = liveCandlePx(book);
    if (tapePx > 0) paintLastCandle(tapePx, book);
    if (firstPaint || domFollowMid) {
      centerDomOnSpread(body);
      requestAnimationFrame(function () {
        centerDomOnSpread(body);
        requestAnimationFrame(function () { centerDomOnSpread(body); });
      });
    } else {
      body.scrollTop = prevScroll;
    }
    reapplyFactFocusAfterPaint();
  }
  function deskInstrumentQuery() {
    let inst = wantedDeskInstrument() || lastDeskInstrument;
    const snapInst = lastDeskSnapshot && lastDeskSnapshot.instrument
      ? String(lastDeskSnapshot.instrument).trim().toUpperCase() : "";
    if (isRangeDesk()) {
      const wantFam = deskScope() === "brm" ? "BRM" : "BR";
      if (!inst || instrumentFamily(inst) !== wantFam) {
        inst = (snapInst && instrumentFamily(snapInst) === wantFam) ? snapInst : wantFam;
      }
    }
    return inst ? ("?instrument=" + encodeURIComponent(inst)) : "";
  }
  async function loadBook() {
    const body = $("signal-dom-body");
    const meta = $("signal-dom-meta");
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, BOOK_FETCH_MS) : null;
      const res = await fetch("/api/marketdata/book" + deskInstrumentQuery(),
        { headers: { Accept: "application/json" }, signal: ctrl ? ctrl.signal : undefined });
      if (timer) clearTimeout(timer);
      if (!res.ok) {
        if (body && !body.querySelector(".dom-row")) {
          body.innerHTML = "<div class=\"signal-dom-empty\">DOM HTTP " + res.status + "</div>";
        }
        if (meta) meta.textContent = "ошибка " + res.status;
        return;
      }
      renderDom(await res.json());
      Promise.resolve(loadBookChanges()).catch(function () {});
      Promise.resolve(loadBookSession(false)).catch(function () {});
    } catch (err) {
      if (body && !body.querySelector(".dom-row")) {
        const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err)));
        body.innerHTML = "<div class=\"signal-dom-empty\">"
          + (aborted ? "DOM таймаут — обновлю ещё раз" : "Нет DOM")
          + "</div>";
      }
      if (meta) meta.textContent = "нет стакана";
    }
  }
  let deskInFlight = false;
  let deskReloadQueued = false;
  async function loadDesk(forceFit) {
    if (deskInFlight) {
      deskReloadQueued = true;
      deskQueuedForceFit = deskQueuedForceFit || !!forceFit;
      return;
    }
    deskInFlight = true;
    const gen = ++deskFetchGen;
    const meta = $("signal-desk-meta");
    const wantInst = wantedDeskInstrument();
    const startedAt = Date.now();
    const dfUi = ensureDecisionFrameUi();
    if (dfUi) dfUi.markUpdating();
    if (meta && (!meta.textContent || meta.textContent.indexOf("Загрузка") === 0
        || meta.textContent.indexOf("локальный архив") === 0
        || meta.textContent.indexOf("Ошибка") === 0
        || meta.textContent.indexOf("грузим") === 0)) {
      meta.textContent = "грузим экран… " + formatSecidWithMonth(wantInst || "BR");
    }
    try {
      const q = [];
      if (wantInst) q.push("instrument=" + encodeURIComponent(wantInst));
      q.push("playbook=" + encodeURIComponent(viewPlaybookId()));
      try {
        const sp = localStorage.getItem("trinity.df.syncPreset");
        if (sp === "index-oil" || sp === "oil") syncPreset = sp;
      } catch (_) {}
      if (syncPreset) q.push("syncPreset=" + encodeURIComponent(syncPreset));
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, DESK_FETCH_MS) : null;
      const res = await fetch("/api/trend/desk?" + q.join("&"), {
        headers: { Accept: "application/json" },
        signal: ctrl ? ctrl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (gen !== deskFetchGen) return;
      const stillWant = wantedDeskInstrument() || wantInst;
      if (deskScope() === "positional"
          && stillWant && data.instrument
          && !sameInstrumentFamily(stillWant, data.instrument)) {
        // Keep operator pin (золото/Si/…) — do not snap select to server rotation.
        const instSel = $("sig-instrument");
        if (instSel) matchInstrumentOption(instSel, stillWant, true);
        deskInstrumentPinned = stillWant;
        writeStoredInstrument(stillWant);
      }
      if (meta) {
        meta.textContent = (data.playbookName || data.playbookId || "стратегия")
          + " · " + formatSecidWithMonth(data.instrument || "BR")
          + " · " + (data.timeframe || "M5")
          + " · свечей " + (data.barCount || 0)
          + " · " + h1SourceRu(String(data.barsSource || "").replace(/broker-tail/gi, "брокер").replace(/tape/gi, "лента"))
          + " · " + engineStateRu(data.engineState || "")
          + (followLive && !userPinned ? " · следим за свечой" : " · масштаб зафиксирован")
          + clockMeta((data.situation) || {})
          + " · " + Math.round((Date.now() - startedAt) / 100) / 10 + "s";
      }
      fillDeskSelects(data);
      if (data.instrument) syncSelectorToChartInstrument(data.instrument);
      paintRobotChip(data);
      paintDecisionFrame(data);
      paintSyncPanel(data.syncContext);
      paintCapitalPanel(data.capitalWeights);
      paintDecisionFrameJournal(data.decisionFrames);
      if (deskScope() === "positional") {
        syncPositionalAutoSwitch(data);
      } else {
        syncRangeAutoSwitch(data);
      }
      const oilBanWrap = $("us-oil-banner");
      if (oilBanWrap) oilBanWrap.hidden = deskScope() === "positional";
      const oilBan = $("us-oil-banner-text");
      const oil = (data.situation && data.situation.usOil) || {};
      if (oilBan) {
        const parts = [];
        if (oil.brief) parts.push(oil.brief);
        if (oil.waitReason) parts.push(oil.waitReason);
        const full = (parts.length
          ? parts.join(" ")
          : "Ночной ход CL часто уже сидит в утреннем гэпе BR. Диапазонный робот: нижняя полка — покупка, верхняя полка — продажа. CL сторону не переворачивает.")
          .replace(/к prev close\b/gi, "к вчерашнему закрытию")
          .replace(/\bprev close\b/gi, "вчерашнее закрытие")
          .replace(/\bUP\b/g, "вверх")
          .replace(/\bDOWN\b/g, "вниз")
          .replace(/\bExclusive сторону не меняем\b/gi, "Диапазонный робот сторону не меняет")
          .replace(/\bExclusive\b/g, "Диапазонный робот")
          .replace(/диапазонный робот сторону не меняем/gi, "Диапазонный робот сторону не меняет");
        oilBan.textContent = full;
        if (oilBanWrap) oilBanWrap.setAttribute("title", full);
      }
      const deliveryRaw = String(data.delivery || "");
      const deliveryRu = {
        SIGNAL_ONLY: "только сигнал",
        SANDBOX_FAIR: "бумажная торговля",
        PAPER: "бумажная торговля"
      }[deliveryRaw.toUpperCase()] || deliveryRaw;
      $("sig-delivery").textContent = deliveryRu || "—";
      const sig = data.signal || {};
      const plan = data.plan || {};
      const openChip = deskOpenTrade(data);
      const sideChip = (openChip && openChip.side)
        || ((sig.side && sig.side !== "NONE") ? sig.side : null)
        || ((plan.side && plan.side !== "NONE") ? plan.side : null)
        || "—";
      const modeChip = (openChip && openChip.mode)
        || sig.mode
        || plan.mode
        || "—";
      $("sig-side").textContent = sideChip === "BUY" ? "покупка" : (sideChip === "SELL" ? "продажа" : sideChip);
      $("sig-mode").textContent = String(modeChip).toUpperCase() === "BOUNCE" ? "отбой"
        : (String(modeChip).toUpperCase() === "BREAKOUT" ? "пробой" : modeChip);
      let potVal = data.potentialPnlRub;
      if ((potVal == null || !isFinite(Number(potVal))) && openChip) {
        potVal = openRemainingPotentialRub(openChip, data);
      }
      $("sig-potential").textContent = fmtPot(potVal);
      $("sig-side").classList.toggle("is-buy", sideChip === "BUY");
      $("sig-side").classList.toggle("is-sell", sideChip === "SELL");
      const chartInst = data.instrument || "—";
      const chartLabel = $("signal-chart-label");
      const paperTitle = $("signal-paper-title");
      if (paperTitle) {
        const laneTitle = deskScope() === "positional" ? "позиционная"
          : (deskScope() === "brm" ? "BRM" : "диапазонная");
        paperTitle.textContent = "Сделки сегодня · " + laneTitle + " · "
          + formatSecidWithMonth(chartInst)
          + (data.robotInstrument && data.robotInstrument !== chartInst
            ? (" · робот: " + formatSecidWithMonth(data.robotInstrument)) : "");
      }
      renderPaper(data.paper, data);
      bindBriefDensity();
      paintCurtainBoard(data);
      paintBriefHero(data);
      const briefBody = $("signal-desk-brief-body");
      if (briefBody) {
        briefBody.innerHTML = buildOperatorBrief(data);
        briefBody.classList.toggle("is-collapsed-dense", briefDensity() === "brief");
        bindMarketMemoryClicks();
        loadMarketMemory(data);
      }
      applyBriefDensity(briefDensity());
      syncDomPressureFab(data);

      ensureChart(data.instrument, data.pointSize);
      resizeChartToHost();
      // Positional desk evaluates on H1 — prefer barsH1 for the candle pane.
      const wantH1 = (data.timeframe === "H1" || data.playbookId === "positional-volume-h1");
      const useH1 = wantH1 && Array.isArray(data.barsH1) && data.barsH1.length > 0;
      let rawBars = useH1 ? data.barsH1 : (data.bars || []);
      // Fallback: positional wire may send empty M5 `bars` — never leave the pane blank if H1 exists.
      if ((!rawBars || !rawBars.length) && Array.isArray(data.barsH1) && data.barsH1.length) {
        rawBars = data.barsH1;
      }
      // Label must match what we actually paint (not server intent alone).
      let chartTf = (useH1 || rawBars === data.barsH1) ? "H1" : "M5";
      let chartSource = (chartTf === "H1") ? (data.h1Source || "") : "";
      const medianMin = medianBarMinutes(rawBars);
      if (chartTf === "H1" && medianMin != null && medianMin <= 15) {
        chartTf = "M5";
        chartSource = "interval-guard";
        if (meta) {
          meta.textContent = (meta.textContent || "")
            + " · на часовом графике пришли пятиминутные свечи (~" + medianMin + " мин)";
        }
      }
      lastChartTf = chartTf;
      setChartLegendSymbol(chartInst, chartTf);
      if (chartInst && chartInst !== "—") tapeSubscribe(chartInst);
      if (chartLabel) {
        chartLabel.textContent = "График · " + formatSecidWithMonth(chartInst) + " "
          + (chartTf === "H1" ? "час" : chartTf)
          + (chartSource ? (" · " + h1SourceRu(chartSource)) : "");
      }
      const instrumentChanged = !!chartInst && chartInst !== lastDeskInstrument;
      if (instrumentChanged) {
        lastDeskInstrument = chartInst;
        Promise.resolve(loadBook()).catch(function () {});
        Promise.resolve(loadBookChanges()).catch(function () {});
        Promise.resolve(loadBookSession(true)).catch(function () {});
        lastOverlayKey = "";
        lastCandleTime = null;
        lastCandlesLen = 0;
        footprintByTime = {};
        lastFootprint = [];
        lastProfile = [];
        fpPinned = [];
        fpRangeFrom = null;
        fpRangeTo = null;
        fpAnchor = null;
        fpHoverTime = null;
        if (chartFlow && typeof chartFlow.setFootprints === "function") {
          chartFlow.setFootprints([]);
        }
        if (chartFlow && typeof chartFlow.setProfile === "function") {
          chartFlow.setProfile([]);
        }
        scaleLocked = false;
        lockedBarSpacing = null;
        lockedLogical = null;
        unlockPriceScale();
        const hadSaved = adoptSavedScale(chartInst);
        chartNeedsFit = !hadSaved;
        clearLines();
        if (!hadSaved) {
          try {
            if (candleSeries) candleSeries.priceScale().applyOptions({ autoScale: true });
          } catch (_) {}
        }
      }
      const candles = rawBars.map(function (b) {
        const t = toChartTime(b.time);
        if (t == null) return null;
        return { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      }).filter(Boolean);
      const livePx = livePxFromBook(data.book);
      if (meta && rawBars.length && !candles.length) {
        meta.textContent = (meta.textContent || "") + " · время свечей на графике не распознано";
      }
      const sit = data.situation || {};
      const fp = sit.fairPaper || data.fairPaper || {};
      const overlayPb = sit.playbookId
        || viewPlaybookId()
        || (data.parallelPlaybooks ? "levels-profile-br-m5" : data.playbookId)
        || "";
      let overlayOpen = sit.inTrade ? fairPaperLaneOpen(fp, overlayPb) : null;
      if (!overlayOpen && sit.inTrade && fp && fp.open) {
        overlayOpen = fp.open;
      }
      const touchPx = bookTouchPx(overlayOpen || lastWorkingOpen, data.book, livePx);
      // Server open wins: never hide working overlays on transient live SL/TP ticks.
      if (overlayOpen) {
        liveFlatUntil = 0;
        if (liveTp1Until > Date.now() && !overlayOpen.tp1Done
            && liveTouchedLevel(overlayOpen, touchPx, "tp1")) {
          const gapFill = String(overlayOpen.mode || "").toUpperCase() === "GAP_FILL";
          overlayOpen = Object.assign({}, overlayOpen, {
            tp1Done: true,
            sl: (!gapFill && Number(overlayOpen.avg) > 0) ? overlayOpen.avg : overlayOpen.sl
          });
        } else if (overlayOpen.tp1Done) {
          liveTp1Until = 0;
        }
      } else if (liveFlatUntil > Date.now()) {
        // keep client-flat only while server already reports flat
      } else {
        liveFlatUntil = 0;
      }
      lastWorkingOpen = overlayOpen;
      lastOverlayPlan = plan;
      lastOverlaySig = sig;
      lastOverlayCandles = candles;
      lastDeskSnapshot = data;
      scheduleFitDeskRight();
      lastTimelineMarkers = timelineMarkersFromDesk(data);
      lastBarsRaw = rawBars;
      if (candles.length) {
        updateCandles(candles, !!forceFit, true);
        const planForOv = (!overlayOpen && liveFlatUntil > Date.now())
          ? Object.assign({}, plan, { actionable: false })
          : plan;
        applyOverlays(planForOv, sig, candles, data.structure || {}, overlayOpen);
        const liveNow = liveCandlePx(data.book);
        if (liveNow > 0) {
          paintLastCandle(liveNow, data.book);
          applyLiveManage(liveNow, data.book);
        } else if (livePx > 0) {
          applyLiveManage(livePx, data.book);
        }
        refreshImpulseUi(candles);
      } else if (instrumentChanged && candleSeries) {
        // Don't leave the previous instrument's candles on screen.
        try { candleSeries.setData([]); } catch (_) {}
        lastOverlayKey = "";
        applyOverlays({}, {}, [], {}, null);
      }
      lastProfile = data.profile || [];
      lastFootprint = data.footprint || [];
      indexFootprints(lastFootprint);
      if (chartFlow) {
        if (typeof chartFlow.setProfile === "function") chartFlow.setProfile(lastProfile);
        if (typeof chartFlow.setFootprints === "function") chartFlow.setFootprints(lastFootprint);
        syncChartMicroMarks(data);
      }
      updateVolume(lastBarsRaw);
      updateMacd(lastBarsRaw);
      // setData on desk poll clears LW markers unless we re-apply every refresh.
      applyCombinedMarkers();
      layoutMarketOverlays();
      if (candles.length && window.TrinityChartKit && typeof TrinityChartKit.barCachePut === "function") {
        // Cache server OHLC only (no live mid stretch) so IndexedDB cannot re-poison wicks.
        const cacheBars = rawBars.map(function (b) {
          const t = toChartTime(b.time);
          if (t == null) return null;
          return { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
        }).filter(Boolean);
        TrinityChartKit.barCachePut(chartInst, chartTf, {
          instrument: chartInst,
          tf: chartTf,
          pointSize: data.pointSize,
          bars: cacheBars,
          raw: rawBars
        });
      }
      if (data.book) renderDom(data.book);
      // After chart: compliance shape differs for positional (object+items) vs BR (array).
      try { renderCompliance(data); } catch (compErr) {
        if (typeof console !== "undefined") console.warn("renderCompliance", compErr);
      }
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err && err.message || err)));
      const failMsg = aborted
        ? ("Таймаут desk (" + (DESK_FETCH_MS / 1000) + "с) — жми Обновить")
        : ("Ошибка desk: " + (err && err.message ? err.message : err));
      if (meta) meta.textContent = failMsg;
      const dfFail = ensureDecisionFrameUi();
      if (dfFail) dfFail.markStale(aborted ? "таймаут desk" : "ошибка desk");
      const brief = $("signal-brief");
      if (brief && (/Загрузка|грузим/i.test(brief.textContent || "") || !brief.textContent)) {
        brief.textContent = failMsg;
      }
      const chartLabel = $("signal-chart-label");
      if (chartLabel && /загрузка/i.test(chartLabel.textContent || "")) {
        chartLabel.textContent = "График · " + formatSecidWithMonth(wantedDeskInstrument() || lastDeskInstrument || "BR")
          + " · " + (aborted ? "таймаут" : "ошибка");
      }
      const domEl = $("signal-dom-body");
      if (domEl && /грузим|Загрузка/i.test(domEl.textContent || "")) {
        domEl.innerHTML = "<div class=\"signal-dom-empty\">" + failMsg + "</div>";
      }
    } finally {
      deskInFlight = false;
      if (deskReloadQueued) {
        deskReloadQueued = false;
        const again = deskQueuedForceFit;
        deskQueuedForceFit = false;
        loadDesk(!!forceFit || again);
      }
    }
  }
  const btn = $("signal-desk-refresh");
  if (btn) btn.addEventListener("click", function () { loadDesk(false); });
  bindRangeAutoSwitch();
  bindPositionalAutoSwitch();
  bindBrmAutoSwitch();
  bindManualTicket();
  hydrateDeskModeSwitches();
  const fitBtn = $("signal-desk-fit");
  if (fitBtn) fitBtn.addEventListener("click", function () {
    unlockScale();
    userPinned = false;
    followLive = true;
    const follow = $("signal-desk-follow");
    if (follow) follow.checked = true;
    if (chart) {
      applyingScale = true;
      try {
        chart.timeScale().applyOptions({
          barSpacing: DEFAULT_BAR_SPACING,
          rightOffset: currentRightOffset()
        });
        chart.timeScale().scrollToRealTime();
      } catch (_) {}
      applyingScale = false;
      applyRightPad(true);
    }
    loadDesk(true);
    syncGoLiveBtn();
    syncPriceLockBtn();
  });
  const padBtn = $("signal-desk-pad");
  if (padBtn) padBtn.addEventListener("click", toggleRightPad);
  const chartPadBtn = $("signal-chart-pad");
  if (chartPadBtn) chartPadBtn.addEventListener("click", toggleRightPad);
  syncPadButtons();
  const follow = $("signal-desk-follow");
  if (follow) {
    follow.checked = true;
    follow.addEventListener("change", function () {
      followLive = !!follow.checked;
      if (followLive) {
        userPinned = false;
        if (chart) {
          applyRightPad(true);
        }
      }
      syncGoLiveBtn();
    });
  }
  const volToggle = $("signal-desk-volume");
  if (volToggle) {
    volToggle.addEventListener("change", function () {
      showVolume = !!volToggle.checked;
      ensureVolumeChart();
      if (showVolume) updateVolume(lastBarsRaw);
      else if ($("signal-volume-wrap")) $("signal-volume-wrap").hidden = true;
    });
  }
  const toolFp = $("tool-footprint");
  if (toolFp) toolFp.addEventListener("click", toggleFpTool);
  const toolClusters = $("tool-clusters");
  if (toolClusters) {
    toolClusters.addEventListener("click", function () {
      if (!chartFlow || typeof chartFlow.setShowClusters !== "function") return;
      const turnOn = !chartFlow.getShowClusters();
      if (turnOn) rememberScaleBeforeClusters();
      if (!turnOn && !chartExpanded) restoreScaleAfterClusters();
      chartFlow.setShowClusters(turnOn);
      setToolPressed("tool-clusters", chartFlow.getShowClusters());
      syncClearClustersButton();
      // Cluster cells are drawn only on the fullscreen chart, so the ordinary chart keeps its candles readable.
      if (turnOn && !chartExpanded) setChartExpanded(true);
      // Cluster auto-zoom must not poison persisted time-scale (refresh would re-enlarge).
    });
  }
  const toolMacd = $("tool-macd");
  if (toolMacd) {
    setToolPressed("tool-macd", showMacd);
    const macdWrapInit = $("signal-macd-wrap");
    if (macdWrapInit) macdWrapInit.hidden = !showMacd;
    toolMacd.addEventListener("click", function () {
      showMacd = !showMacd;
      setToolPressed("tool-macd", showMacd);
      const wrap = $("signal-macd-wrap");
      if (wrap) wrap.hidden = !showMacd;
      if (!showMacd) {
        lastDivMarkers = [];
        lastDivMarkersKey = "";
        applyCombinedMarkers();
      }
      updateMacd(lastBarsRaw);
      scheduleSaveDeskLayout();
    });
  }
  const toolProf = $("tool-profile");
  if (toolProf) {
    setToolPressed("tool-profile", showProfile);
    toolProf.addEventListener("click", function () {
      showProfile = !showProfile;
      setToolPressed("tool-profile", showProfile);
      layoutProfile(lastProfile);
      if (chartTools) chartTools.refreshOverlays();
    });
  }
  document.addEventListener("keydown", function (ev) {
    const tag = (ev.target && ev.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (ev.key === "End" && chart) {
      ev.preventDefault();
      goLive();
      return;
    }
    if (ev.key === "Escape") {
      const gate = $("signal-guide-modal");
      if (gate && !gate.hidden) {
        closeStrategyGuide();
        return;
      }
      const ticket = document.querySelector(".manual-ticket");
      if (chartExpanded && !(ticket && !ticket.hidden)) {
        setChartExpanded(false);
        return;
      }
      if (clustersShownOnChart() && !(chartNav && typeof chartNav.getMeasureMode === "function" && chartNav.getMeasureMode())
          && !(chartTools && chartTools.getMode())) {
        clearClustersFromChart();
        return;
      }
      if (chartNav && typeof chartNav.getMeasureMode === "function" && chartNav.getMeasureMode()) {
        setMeasureTool(false);
        return;
      }
      if (chartTools && chartTools.getMode()) {
        chartTools.setMode(null);
        syncDrawToolButtons();
        return;
      }
      if (fpToolActive || fpPinned.length || fpRangeFrom != null) {
        fpToolActive = false;
        setToolPressed("tool-footprint", false);
        syncChartCursor();
        clearFpPins();
      }
      return;
    }
    if ((ev.key === "Backspace" || ev.key === "Delete")
        && (fpSelected || fpPinned.length || fpRangeFrom != null)) {
      const tag = (ev.target && ev.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      clearFpPins();
      ev.preventDefault();
    }
  });
  let guideLastFocus = null;
    function openStrategyGuide() {
    applyDeskChrome();
    const gate = $("signal-guide-modal");
    const dialog = gate && gate.querySelector(".signal-guide-modal");
    if (!gate || !dialog) return;
    guideLastFocus = document.activeElement;
    gate.hidden = false;
    gate.setAttribute("aria-hidden", "false");
    requestAnimationFrame(function () {
      gate.classList.add("is-open");
      dialog.focus();
    });
  }
  function closeStrategyGuide() {
    const gate = $("signal-guide-modal");
    if (!gate || gate.hidden) return;
    gate.classList.remove("is-open");
    gate.setAttribute("aria-hidden", "true");
    window.setTimeout(function () {
      gate.hidden = true;
      if (guideLastFocus && typeof guideLastFocus.focus === "function") {
        guideLastFocus.focus();
      }
      guideLastFocus = null;
    }, 220);
  }
  const guideOpen = $("signal-guide-open");
  if (guideOpen) guideOpen.addEventListener("click", openStrategyGuide);
  const guideGate = $("signal-guide-modal");
  if (guideGate) {
    guideGate.querySelectorAll("[data-guide-close]").forEach(function (el) {
      el.addEventListener("click", closeStrategyGuide);
    });
    guideGate.querySelectorAll(".signal-guide-toc a").forEach(function (a) {
      a.addEventListener("click", function (ev) {
        const id = (a.getAttribute("href") || "").replace(/^#/, "");
        const target = id && document.getElementById(id);
        const body = guideGate.querySelector(".signal-guide-body");
        if (!target || !body) return;
        ev.preventDefault();
        const top = target.offsetTop - 8;
        body.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      });
    });
  }
  let pressureFabObserver = null;
  let pressureTargetVisible = true;

  function fmtStatusPx(v) {
    if (v == null || typeof v !== "number" || !isFinite(v)) return "—";
    const a = Math.abs(v);
    if (a >= 1000) return v.toFixed(0);
    if (a >= 100) return v.toFixed(2);
    return v.toFixed(2);
  }
  function sideRu(side) {
    if (side === "BUY") return "покупку";
    if (side === "SELL") return "продажу";
    return "";
  }
  function modeRu(mode) {
    const m = String(mode || "").toUpperCase();
    if (m === "BOUNCE") return "отскок";
    if (m === "RETEST") return "ретест";
    if (m === "BREAKOUT" || m === "BREAK") return "пробой";
    if (m === "GAP_FILL") return "закрытие гэпа";
    return "";
  }
  function deskRubPerPoint(data, instrument) {
    const direct = data && Number(data.rubPerPoint);
    if (direct > 0) return direct;
    const inst = instrument || (data && data.instrument) || "";
    const list = (data && data.instruments) || [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      if (!row) continue;
      if (row.secid === inst || row.hintSecid === inst || row.family === inst) {
        const r = Number(row.rubPerPoint);
        if (r > 0) return r;
      }
    }
    if (/^BR/i.test(inst)) return 7;
    return 0;
  }
  function deskPointSizeOf(data, instrument) {
    const direct = data && Number(data.pointSize);
    if (direct > 0) return direct;
    return deskPointSize(instrument || (data && data.instrument), 0.01);
  }
  /** Open fair-paper for the desk playbook (lane-aware). */
  function deskOpenTrade(data) {
    const sit = (data && data.situation) || {};
    if (!sit.inTrade) return null;
    const fp = sit.fairPaper || ((data && data.fairPaper) || {});
    const pbId = sit.playbookId
      || viewPlaybookId()
      || (data && data.parallelPlaybooks ? "levels-profile-br-m5" : (data && data.playbookId))
      || "";
    return fairPaperLaneOpen(fp, pbId) || (fp && fp.open) || null;
  }
  function openRemainingPotentialRub(open, data) {
    if (!open) return null;
    const avg = Number(open.avg);
    const qty = Number(open.qty);
    if (!(avg > 0) || !(qty > 0)) return null;
    const tp1Done = !!open.tp1Done;
    const tp2Done = !!open.tp2Done;
    const tp3Done = !!open.tp3Done;
    const tp1 = Number(open.tp1);
    const tp2 = Number(open.tp2);
    const tp3 = Number(open.tp3);
    let target;
    if (!tp1Done && tp1 > 0) target = tp1;
    else if (!tp2Done && tp2 > 0) target = tp2;
    else if (tp3 > 0) target = tp3;
    else if (tp2 > 0) target = tp2;
    else return null;
    const buy = open.side === "BUY";
    if (buy && !(target > avg)) return null;
    if (!buy && !(target < avg)) return null;
    const point = deskPointSizeOf(data, open.instrument || (data && data.instrument));
    const rub = deskRubPerPoint(data, open.instrument || (data && data.instrument));
    if (!(point > 0) || !(rub > 0)) return null;
    return Math.abs(target - avg) / point * qty * rub;
  }
  function nextOpenTpLabel(open) {
    if (!open) return "TP1";
    if (open.tp2Done) return "TP3";
    if (open.tp1Done) return "TP2";
    return "TP1";
  }
  /** Compact human line for chip/fab + brief while IN_TRADE. */
  function formatOpenTradeDetail(open, data) {
    if (!open) return "";
    const bits = [];
    const scope = (data && (data.deskScope || (data.situation && data.situation.deskScope))) || deskScope();
    if (scope === "positional") bits.push("позиционный");
    else if (scope === "brm") bits.push("BRM мини");
    else bits.push("диапазонный");
    if (open.side === "BUY") bits.push("покупка");
    else if (open.side === "SELL") bits.push("продажа");
    const modeWord = modeRu(open.mode) || String(open.mode || "").toUpperCase();
    if (modeWord) bits.push(modeWord);
    if (open.avg != null) bits.push("средняя " + fmtStatusPx(open.avg));
    if (open.qty != null) {
      const pq = open.plannedQty != null ? ("/" + open.plannedQty) : "";
      bits.push("лотов " + open.qty + pq);
    }
    const hasTp3 = Number(open.tp3) > 0;
    if (open.tp1Done) {
      bits.push(open.tp2Done ? "цель 2, осталось ядро 75%" : "цель 1 снята");
      if (open.sl != null) {
        const gapFill = String(open.mode || "").toUpperCase() === "GAP_FILL";
        const trailed = !!open.candleTrail;
        const nearBe = Number(open.avg) > 0 && Math.abs(Number(open.sl) - Number(open.avg)) < 1e-6;
        const slLabel = trailed
          ? "стоп по ходу бара "
          : (gapFill && !nearBe ? "стоп " : "стоп в безубытке ");
        bits.push(slLabel + fmtStatusPx(open.sl));
      }
      if (!open.tp2Done && open.tp2 != null) bits.push("цель 2 " + fmtStatusPx(open.tp2));
      else if (hasTp3 && open.tp3 != null) bits.push("цель 3, хвост " + fmtStatusPx(open.tp3));
      else if (open.tp2 != null) bits.push("цель 2 " + fmtStatusPx(open.tp2));
    } else {
      if (open.sl != null) bits.push("стоп " + fmtStatusPx(open.sl));
      if (open.tp1 != null) bits.push("цель 1 " + fmtStatusPx(open.tp1));
      if (open.tp2 != null) bits.push("цель 2 " + fmtStatusPx(open.tp2));
      if (hasTp3) bits.push("цель 3 " + fmtStatusPx(open.tp3));
    }
    const pot = openRemainingPotentialRub(open, data);
    if (pot != null) {
      const nextTarget = ({ TP1: "цели 1", TP2: "цели 2", TP3: "цели 3" })[nextOpenTpLabel(open)] || "цели";
      bits.push("до " + nextTarget + " ~"
        + (pot >= 0 ? "+" : "") + Math.round(pot).toLocaleString("ru-RU") + " ₽");
    }
    const realized = Number(open.realizedPnlRub);
    if (isFinite(realized) && Math.abs(realized) >= 1) {
      bits.push("уже " + (realized >= 0 ? "+" : "") + Math.round(realized).toLocaleString("ru-RU") + " ₽");
    }
    return bits.join(" · ");
  }
  function zoneRu(lock, lv) {
    if (lock && lock.low != null && lock.high != null) {
      return fmtStatusPx(lock.low) + "–" + fmtStatusPx(lock.high);
    }
    if (lv && lv.entry != null) return "около " + fmtStatusPx(lv.entry);
    return "";
  }
  function looksTechnicalStatus(s) {
    const t = String(s || "");
    return /htf\s*=|htfSrc\s*=|§\d|grid\s*=|DOM@|size\s*[×x]|stopQty|ZERO\s*BARS|RANGE\s*:|BUY\s+\d+\s*\/\s*SELL/i.test(t);
  }
  function layoutStatusFabs() {
    const wind = $("signal-status-wind");
    const robot = $("signal-status-robot");
    const book = $("signal-pressure-fab");
    const gap = 10;
    const base = 20; // ~1.25rem
    let bottom = base;
    if (book && !book.hidden) {
      bottom += Math.max(book.getBoundingClientRect().height || 0, 48) + gap;
    }
    if (robot) {
      if (!book || book.hidden) robot.classList.add("is-solo");
      else robot.classList.remove("is-solo");
      robot.style.bottom = bottom + "px";
      bottom += Math.max(robot.getBoundingClientRect().height || 0, 64) + gap;
    }
    if (wind) {
      if (!book || book.hidden) wind.classList.add("is-solo-low");
      else wind.classList.remove("is-solo-low");
      wind.style.bottom = bottom + "px";
    }
  }
  function layoutRobotFab() {
    layoutStatusFabs();
  }
  function paintWindLeg(el, leg) {
    if (!el) return;
    const tf = (leg && leg.tf) || "—";
    const arrow = (leg && leg.arrow) || "↔";
    const label = (leg && leg.label) || "боковик";
    const tone = (leg && leg.tone) || "flat";
    el.classList.remove("is-gold", "is-black", "is-flat");
    el.classList.add(tone === "gold" ? "is-gold" : (tone === "black" ? "is-black" : "is-flat"));
    el.innerHTML = "<span class=\"k\">" + tf + "</span> " + arrow + " " + label;
  }
  function syncWindFab(data) {
    const windFab = $("signal-status-wind");
    if (!windFab) return;
    const sit = (data && data.situation) || {};
    const wind = sit.wind || {};
    paintWindLeg($("signal-wind-h1"), wind.h1);
    paintWindLeg($("signal-wind-h4"), wind.h4);
    paintWindLeg($("signal-wind-day"), wind.day);
    const sub = $("signal-status-wind-sub");
    const explain = wind.explain || "Ветер по часу / 4ч / дню ещё считается…";
    if (sub) sub.textContent = explain;
    windFab.title = explain;
    layoutStatusFabs();
  }
  function fairPaperLaneOpen(fp, pbId) {
    if (!fp) return null;
    if (fp.lanes && pbId && fp.lanes[pbId]) {
      return fp.lanes[pbId].open || null;
    }
    if (fp.lanes && pbId) return null;
    const open = fp.open || null;
    if (!open) return null;
    if (pbId && open.playbookId && open.playbookId !== pbId) return null;
    if (pbId && fp.playbookId && fp.playbookId !== pbId && fp.playbookId !== "both") return null;
    return open;
  }
  function buildRobotFabCopy(data) {
    const sit = (data && data.situation) || {};
    const plan = (data && data.plan) || {};
    const sig = (data && data.signal) || {};
    const fp = sit.fairPaper || ((data && data.fairPaper) || {});
    // Server posture is source of truth — do not override with a stale top-level fp.open.
    const posture = sit.posture || "SCANNING";
    const pbId = sit.playbookId
      || viewPlaybookId()
      || (data && data.parallelPlaybooks ? "levels-profile-br-m5" : (data && data.playbookId))
      || "";
    const laneOpen = fairPaperLaneOpen(fp, pbId);
    const lv = sit.setupLevels || {};
    const side = lv.side || sig.side || plan.side || "";
    const mode = lv.mode || plan.mode || sig.mode || "";
    const sideWord = sideRu(side);
    const modeWord = modeRu(mode);
    const zone = zoneRu(sit.activeLock, lv);
    const phase = sit.sessionPhaseRu || "";
    const rawWhy = sit.why || data.summary || plan.rationale || "";
    const whyHuman = humanizeDeskReason(rawWhy);
    const usableWhy = (whyHuman && !looksTechnicalStatus(whyHuman)) ? whyHuman : "";
    const comm = (data && data.commentary) || sit.commentary || {};
    const head = comm.headline || "";
    // Prefer server flag. Why-heuristic only when flag missing — broad «сесси/окна/открытия»
    // false-positived «Сессия закрыта» on gap/EIA copy and even on positional.
    const sessionClosed = sit.sessionTradable === false
      || (sit.sessionTradable == null && usableWhy && (
        usableWhy.indexOf("Выходные") >= 0
        || usableWhy.indexOf("Вне торгового окна") >= 0
        || usableWhy.indexOf("вне торгового окна") >= 0
        || usableWhy.indexOf("До открытия основной") >= 0
        || usableWhy.indexOf("Основная сессия закончена") >= 0
        || usableWhy.indexOf("Слишком рано после открытия") >= 0
      ));

    let cls = "is-scan";
    let status = "Сканирует";
    let detail = "Ищет сетап на графике";

    if (posture === "IN_TRADE") {
      cls = "is-trade";
      status = "В сделке";
      const open = laneOpen || deskOpenTrade(data) || {};
      const story = formatOpenTradeDetail(open, data);
      detail = story || "Позиция открыта — ведём до SL/TP";
    } else if (posture === "WAITING_FILL") {
      cls = "is-armed";
      status = "Ждёт исполнения";
      const bits = ["ещё не в сделке"];
      if (sideWord) bits.push("лимитки на " + sideWord);
      if (modeWord) bits.push(modeWord);
      if (lv.near != null) bits.push("от " + fmtStatusPx(lv.near));
      else if (lv.entry != null) bits.push("около " + fmtStatusPx(lv.entry));
      if (lv.stop != null) bits.push("стоп " + fmtStatusPx(lv.stop));
      detail = bits.join(" · ");
    } else if (sessionClosed && deskScope() !== "positional") {
      // Weekend / out-of-window: never show «Смотрит зону» on Exclusive even if posture lagged.
      cls = "is-flat";
      status = "Сессия закрыта";
      detail = head || usableWhy || "Окно диапазонной сессии сейчас закрыто";
    } else if (posture === "WATCHING_ZONE") {
      cls = "is-watch";
      status = "Смотрит зону";
      if (head) {
        detail = head;
      } else if (usableWhy) {
        detail = usableWhy;
      } else {
        const bits = [];
        if (sideWord) bits.push("готовит " + sideWord + (modeWord ? (" (" + modeWord + ")") : ""));
        else if (modeWord) bits.push(modeWord);
        if (zone) bits.push("зона " + zone);
        if (phase) bits.push("фаза: " + phase);
        detail = bits.join(" · ") || "Ждёт касание рабочей полки";
      }
    } else if (posture === "NOT_IN_TRADE") {
      cls = "is-flat";
      status = sessionClosed ? "Сессия закрыта" : "Не в сделке";
      detail = head || usableWhy || "Нового сетапа сейчас нет";
    } else {
      cls = "is-scan";
      status = "Сканирует";
      if (head) {
        detail = head;
      } else if (usableWhy) {
        detail = usableWhy;
      } else {
        const bits = [];
        if (sideWord && modeWord) bits.push(modeWord + " на " + sideWord);
        else if (modeWord) bits.push(modeWord);
        if (zone) bits.push("зона " + zone);
        if (phase) bits.push("фаза: " + phase);
        detail = bits.length ? bits.join(" · ") : "Ищет сетап на графике";
      }
    }
    if (posture !== "IN_TRADE") {
      const closed = lastCloseBit(sit, fp, pbId);
      if (closed) detail = closed + " · " + detail;
    }
    if (detail.length > 320) detail = detail.slice(0, 318) + "…";
    return { cls: cls, status: status, detail: detail };
  }
  function syncStatusRail(data) {
    const robot = $("signal-status-robot");
    if (!robot) return;
    const copy = buildRobotFabCopy(data);
    const title = $("signal-status-robot-title");
    const sub = $("signal-status-robot-sub");
    robot.classList.remove("is-bid", "is-ask", "is-flat", "is-trade", "is-armed", "is-watch", "is-scan");
    robot.classList.add(copy.cls);
    if (title) title.textContent = copy.status;
    if (sub) sub.textContent = copy.detail;
    robot.title = copy.status + " — " + copy.detail;
    layoutRobotFab();
  }

  let pressureFabWasHidden = null;
  function syncDomPressureFab(data) {
    const fab = $("signal-pressure-fab");
    const fabText = $("signal-pressure-fab-text");
    const target = $("signal-dom-pressure");
    if (!fab) return;
    function notifyLayoutIfHiddenChanged() {
      const nowHidden = !!fab.hidden;
      if (pressureFabWasHidden === nowHidden) return;
      pressureFabWasHidden = nowHidden;
      if (window.TrinityPlaques && typeof window.TrinityPlaques.layout === "function") {
        window.TrinityPlaques.layout();
      } else {
        layoutRobotFab();
      }
    }
    if (!target) {
      fab.hidden = true;
      notifyLayoutIfHiddenChanged();
      return;
    }
    const sit = (data && data.situation) || {};
    const skew = sit.domSkew || 0;
    let cls = "is-flat";
    let label = "Баланс стакана";
    if (skew > 40) {
      cls = "is-bid";
      label = "Давление покупателей";
    } else if (skew < -40) {
      cls = "is-ask";
      label = "Давление продавцов";
    }
    fab.classList.remove("is-bid", "is-ask", "is-flat");
    fab.classList.add(cls);
    if (fabText && fabText.textContent !== label) fabText.textContent = label;
    fab.hidden = pressureTargetVisible;
    notifyLayoutIfHiddenChanged();
    if (!pressureFabObserver && typeof IntersectionObserver === "function") {
      pressureFabObserver = new IntersectionObserver(function (entries) {
        const e = entries[0];
        pressureTargetVisible = !!(e && e.isIntersecting && e.intersectionRatio > 0.15);
        const f = $("signal-pressure-fab");
        const t = $("signal-dom-pressure");
        if (!f) return;
        f.hidden = !t || pressureTargetVisible;
        notifyLayoutIfHiddenChanged();
      }, { root: null, threshold: [0, 0.15, 0.4] });
      pressureFabObserver.observe(target);
    } else if (pressureFabObserver && target && !target._plaqueObserved) {
      target._plaqueObserved = true;
      pressureFabObserver.observe(target);
    }
  }

  const statusWind = $("signal-status-wind");
  if (statusWind) {
    statusWind.addEventListener("click", function () {
      const brief = $("signal-desk-brief");
      if (brief && brief.scrollIntoView) brief.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  const statusRobot = $("signal-status-robot");
  if (statusRobot) {
    statusRobot.addEventListener("click", function () {
      const brief = $("signal-desk-brief");
      if (brief && brief.scrollIntoView) brief.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  const pressureFab = $("signal-pressure-fab");
  if (pressureFab) {
    pressureFab.addEventListener("click", function () {
      const target = $("signal-dom-pressure") || $("signal-desk-brief");
      if (!target || typeof target.scrollIntoView !== "function") return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  let deskSelectsWired = false;
  let deskSaveInFlight = false;
  function fillDeskSelects(data) {
    const pbSel = $("sig-playbook");
    const instSel = $("sig-instrument");
    if (!pbSel || !instSel) return;
    const playbooks = data.playbooks || [];
    const instruments = data.instruments || [];
    const activePb = data.playbookId || "";
    const activeInst = data.instrument || "";
    if (pbSel.options.length === 0 && playbooks.length) {
      playbooks.forEach(function (p) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.name || p.id;
        pbSel.appendChild(opt);
      });
    }
    if (instruments.length) {
      // Rebuild when empty or count drifted — never patch by secid prefix:
      // family.slice(0,2) turned BRM→"BR" and overwrote Нефть (BRZ6) with BRMZ6.
      let oilPolluted = false;
      for (let i = 0; i < instSel.options.length; i++) {
        const of = String(instSel.options[i].dataset.family || "").toUpperCase();
        const ov = String(instSel.options[i].value || "");
        if (of === "BR" && instrumentFamily(ov) === "BRM") {
          oilPolluted = true;
          break;
        }
      }
      const needRebuild = instSel.options.length === 0
          || instSel.options.length !== instruments.length
          || oilPolluted;
      if (needRebuild) {
        instSel.innerHTML = "";
        instruments.forEach(function (o) {
          if (!o || !o.secid) return;
          const opt = document.createElement("option");
          opt.value = o.secid;
          opt.textContent = (o.name || o.family) + " · " + formatSecidWithMonth(o.secid);
          opt.dataset.playbookIds = (o.playbookIds || []).join(",");
          opt.dataset.family = String(o.family || "").toUpperCase();
          instSel.appendChild(opt);
        });
      } else {
        instruments.forEach(function (o) {
          if (!o || !o.secid) return;
          const fam = String(o.family || "").toUpperCase();
          for (let i = 0; i < instSel.options.length; i++) {
            const optFam = String(instSel.options[i].dataset.family || "").toUpperCase();
            if (fam && optFam === fam) {
              instSel.options[i].value = o.secid;
              instSel.options[i].textContent = (o.name || o.family) + " · " + formatSecidWithMonth(o.secid);
              instSel.options[i].dataset.playbookIds = (o.playbookIds || []).join(",");
              break;
            }
          }
        });
      }
    }
    // Don't clobber the select while a save is in flight (poll would snap back to "both").
    if (!deskSaveInFlight) {
      if (activePb) pbSel.value = activePb;
      // Chart month wins when same family — syncSelectorToChartInstrument runs right after.
      if (activeInst) {
        const pin = deskInstrumentPinned;
        if (!pin || sameInstrumentFamily(pin, activeInst) || isRangeDesk()) {
          matchInstrumentOption(instSel, activeInst, true);
        } else if (pin) {
          matchInstrumentOption(instSel, pin, false);
        }
      } else if (deskInstrumentPinned) {
        matchInstrumentOption(instSel, deskInstrumentPinned, false);
      }
    }
    const wantPb = viewPlaybookId();
    for (let i = 0; i < instSel.options.length; i++) {
      const ids = (instSel.options[i].dataset.playbookIds || "").split(",");
      const ok = !ids[0] || ids.indexOf(wantPb) >= 0;
      instSel.options[i].hidden = !ok;
      instSel.options[i].disabled = !ok;
    }
    const cur = instSel.options[instSel.selectedIndex];
    if (cur && (cur.hidden || cur.disabled)) {
      if (!isRangeDesk() && deskInstrumentPinned) {
        // false: do not rewrite live front-month option back to a stale pin month.
        matchInstrumentOption(instSel, deskInstrumentPinned, false);
      }
      const still = instSel.options[instSel.selectedIndex];
      if (still && (still.hidden || still.disabled)) {
        for (let i = 0; i < instSel.options.length; i++) {
          if (!instSel.options[i].hidden && !instSel.options[i].disabled) {
            instSel.value = instSel.options[i].value;
            if (isRangeDesk()) deskInstrumentPinned = instSel.value;
            break;
          }
        }
      }
    }
    if (!deskSelectsWired) {
      deskSelectsWired = true;
      instSel.addEventListener("change", function () {
        invalidateDeskFetch();
        lastDeskInstrument = "";
        lastDomBook = null;
        lastOverlayKey = "";
        deskInstrumentPinned = instSel.value;
        writeStoredInstrument(instSel.value);
        scheduleSaveDeskLayout();
        try { if (candleSeries) candleSeries.setData([]); } catch (_) {}
        const tfHint = deskScope() === "positional" ? "H1" : "M5";
        setChartLegendSymbol(instSel.value, tfHint);
        const lab = $("signal-chart-label");
        if (lab) lab.textContent = "График · " + formatSecidWithMonth(instSel.value) + " · загрузка…";
        const persist = saveDeskSelection({ instrumentId: instSel.value }, { quiet: true });
        Promise.resolve(persist).finally(function () {
          loadDesk(true);
        });
      });
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
    }
  }
  async function saveDeskSelection(patch, opts) {
    opts = opts || {};
    const quiet = !!opts.quiet;
    deskSaveInFlight = true;
    try {
      if (!hasDeskWriteAuth()) {
        if (patch.instrumentId) {
          deskInstrumentPinned = patch.instrumentId;
          writeStoredInstrument(patch.instrumentId);
        }
        if (patch.playbookId) writeStoredPlaybook(patch.playbookId);
        scheduleSaveDeskLayout();
        if (!quiet) {
          console.warn("saveDeskSelection: нет сессии — сохранено локально (instrument/playbook)");
        }
        return false;
      }
      const body = {};
      if (patch.playbookId) body.playbookId = patch.playbookId;
      if (patch.instrumentId) body.instrumentId = patch.instrumentId;
      if (!body.playbookId && !body.instrumentId) return false;
      const res = await fetch("/api/trend/settings", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const errBody = await res.json().catch(function () { return {}; });
        throw new Error(errBody.message || errBody.error || ("HTTP " + res.status));
      }
      if (window.TrinityPlaques && typeof window.TrinityPlaques.refresh === "function") {
        window.TrinityPlaques.refresh();
      }
      return true;
    } catch (e) {
      console.warn("saveDeskSelection failed", e);
      if (!quiet) {
        alert("Не удалось сменить плейбук/инструмент: " + (e && e.message ? e.message : e)
          + "\nВойдите в кабинет (/view) — POST /api/trend/settings требует авторизацию.");
      }
      return false;
    } finally {
      deskSaveInFlight = false;
    }
  }


  function scheduleSaveDeskLayout() {
    if (!window.TrinityChartKit) return;
    clearTimeout(deskLayoutTimer);
    deskLayoutTimer = setTimeout(persistDeskLayout, 500);
  }
  async function loadDeskLayoutOnce() {
    if (!window.TrinityChartKit) return;
    try {
      deskLayoutDoc = await TrinityChartKit.loadLayouts();
      const desk = deskLayoutDoc.desk || {};
      if (desk.instrument) {
        if (!isRangeDesk() || isOilInstrument(desk.instrument)) {
          deskInstrumentPinned = desk.instrument;
        }
      }
      const st = desk.tools || null;
      if (chartTools && st) chartTools.setState(st);
      const sc = desk.scale;
      const saneScale = sanitizeScaleRow(sc);
      if (sc && !saneScale && deskLayoutDoc && deskLayoutDoc.desk) {
        // Strip legacy poison (click/cluster/layout) so refresh stops re-enlarging.
        delete deskLayoutDoc.desk.scale;
        scheduleSaveDeskLayout();
      }
      if (!scaleLocked && lastCandleTime == null && saneScale
          && (!sc.instrument || sc.instrument === lastDeskInstrument)) {
        scaleLocked = true;
        userScaleIntent = true;
        lockedBarSpacing = saneScale.barSpacing;
        lockedLogical = saneScale.logical || null;
        restoreTimeScale(followLive && !userPinned);
      }
      if (chartFlow && desk.flow && typeof chartFlow.setState === "function") {
        chartFlow.setState(desk.flow);
      } else if (chartFlow && deskScope() === "positional"
          && !(desk.flow && desk.flow.showClusters === false)) {
        chartFlow.setShowClusters(true);
      }
      if (scaleLocked && lockedBarSpacing > 0) {
        restoreTimeScale(followLive && !userPinned);
      }
      if (chartFlow && typeof chartFlow.zoomForClusters === "function") {
        chartFlow.zoomForClusters();
        setTimeout(function () {
          if (!userPinned && chartFlow && typeof chartFlow.zoomForClusters === "function") chartFlow.zoomForClusters();
        }, 1200);
      }
      setToolPressed("tool-clusters", !!(chartFlow && chartFlow.getShowClusters && chartFlow.getShowClusters()));
    } catch (e) {
      console.warn("chart layout load", e);
    }
  }
  async function persistDeskLayout() {
    if (!window.TrinityChartKit || !chartTools) return;
    try {
      const cur = deskLayoutDoc || await TrinityChartKit.loadLayouts();
      cur.desk = cur.desk || {};
      cur.desk.tools = chartTools.getState();
      if (chartFlow && typeof chartFlow.getState === "function") {
        cur.desk.flow = chartFlow.getState();
      }
      if (!isRangeDesk()) {
        cur.desk.instrument = ($("sig-instrument") && $("sig-instrument").value) || null;
        cur.desk.playbookId = ($("sig-playbook") && $("sig-playbook").value) || null;
      }
      if (userScaleIntent && scaleLocked && lockedBarSpacing > 0) {
        cur.desk.scale = {
          instrument: lastDeskInstrument || null,
          barSpacing: clampBarSpacing(lockedBarSpacing),
          logical: (lockedLogical && logicalSpan(lockedLogical) >= MIN_KEEP_LOGICAL) ? lockedLogical : null,
          user: true
        };
      } else {
        // Drop accidental / legacy scale so the next refresh opens at default spacing.
        delete cur.desk.scale;
      }
      deskLayoutDoc = await TrinityChartKit.saveLayouts(cur);
    } catch (e) {
      console.warn("chart layout save", e);
    }
  }
  function syncDrawToolButtons() {
    const mode = chartTools ? chartTools.getMode() : null;
    setToolPressed("tool-vap-stretch", mode === "vap");
    setToolPressed("tool-trendline", mode === "trend");
    setToolPressed("tool-measure", !!(chartNav && chartNav.getMeasureMode && chartNav.getMeasureMode()));
  }


  const toolVap = $("tool-vap-stretch");
  if (toolVap) {
    toolVap.addEventListener("click", function () {
      if (!chartTools) return;
      const on = chartTools.getMode() !== "vap";
      if (on && fpToolActive) toggleFpTool();
      if (on) setMeasureTool(false);
      chartTools.setMode(on ? "vap" : null);
      syncDrawToolButtons();
    });
  }
  const toolTl = $("tool-trendline");
  if (toolTl) {
    toolTl.addEventListener("click", function () {
      if (!chartTools) return;
      const on = chartTools.getMode() !== "trend";
      if (on && fpToolActive) toggleFpTool();
      if (on) setMeasureTool(false);
      chartTools.setMode(on ? "trend" : null);
      syncDrawToolButtons();
    });
  }
  const toolMeasure = $("tool-measure");
  if (toolMeasure) {
    toolMeasure.addEventListener("click", function () {
      const on = !(chartNav && chartNav.getMeasureMode && chartNav.getMeasureMode());
      setMeasureTool(on);
    });
  }
  const toolMa = $("tool-ma");
  if (toolMa) {
    toolMa.addEventListener("click", function () {
      if (!chartTools || !window.TrinityChartKit) return;
      const cfg = TrinityChartKit.promptMaConfig({ type: "SMA", period: 20 });
      if (!cfg) return;
      chartTools.upsertMa(cfg);
      setToolPressed("tool-ma", true);
      scheduleSaveDeskLayout();
    });
    toolMa.addEventListener("contextmenu", function (ev) {
      ev.preventDefault();
      if (!chartTools) return;
      if (window.confirm("Убрать все скользящие средние с графика?")) {
        chartTools.clearMas();
        setToolPressed("tool-ma", false);
        scheduleSaveDeskLayout();
      }
    });
  }

  async function paintCachedChart() {
    if (!window.TrinityChartKit || typeof TrinityChartKit.barCacheGet !== "function") return false;
    const instSel = $("sig-instrument");
    const want = (instSel && instSel.value) || deskInstrumentPinned || readStoredInstrument() || "";
    const tf = deskScope() === "positional" ? "H1" : "M5";
    const row = await TrinityChartKit.barCacheGet(want || "_last", tf);
    if (!row || !row.bars || !row.bars.length) return false;
    const inst = row.instrument || want || "BR";
    if (isRangeDesk() && inst && !isOilInstrument(inst)) return false;
    if (want && inst && typeof sameInstrumentFamily === "function" && !sameInstrumentFamily(want, inst)) {
      return false;
    }
    ensureChart(inst, row.pointSize);
    const candles = row.bars.map(function (b) {
      if (!b || b.time == null) return null;
      if (typeof b.time === "number") {
        return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
      }
      const t = toChartTime(b.time);
      if (t == null) return null;
      return { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
    }).filter(Boolean);
    if (!candles.length) return false;
    if (inst && inst !== lastDeskInstrument) {
      lastDeskInstrument = inst;
      adoptSavedScale(inst);
    }
    lastChartTf = row.tf || tf || "M5";
    setChartLegendSymbol(inst, lastChartTf);
    if (row.raw && row.raw.length) lastBarsRaw = row.raw;
    lastCandlesLen = 0;
    lastCandleTime = null;
    updateCandles(candles, false);
    refreshImpulseUi(candles);
    const chartLabel = $("signal-chart-label");
    if (chartLabel) {
      chartLabel.textContent = "График · " + formatSecidWithMonth(inst) + " " + lastChartTf + " · локальный архив";
    }
    const meta = $("signal-desk-meta");
    if (meta) {
      meta.textContent = "локальный архив · " + candles.length + " свечей · ждём сервер…";
    }
    return true;
  }

  async function applyUrlPlaybookOnce() {
    try {
      const q = new URLSearchParams(location.search);
      const pb = (q.get("playbook") || "").trim();
      if (!pb || pb === "pairs-daily") return;
      if (pb.indexOf("levels-profile") < 0 && pb.indexOf("positional") < 0 && pb !== "both") return;
      if (deskScope() === "positional") {
        return;
      }
      if (pb.indexOf("positional") >= 0) {
        location.replace("/view/trend-positional");
        return;
      }
      // Hard refresh with ?playbook= must not pop auth modal — persist only when session exists.
      // Dedicated desks keep fair-paper on `both`; do not persist levels-only.
      if (pb === "both") {
        await saveDeskSelection({ playbookId: pb }, { quiet: true });
      }
    } catch (_) {}
  }

  async function bootDesk() {
    applyDeskChrome();
    hydrateDeskModeSwitches();
    const metaBoot = $("signal-desk-meta");
    if (metaBoot) metaBoot.textContent = "грузим экран… " + formatSecidWithMonth(wantedDeskInstrument() || "BR");
    const domBody = $("signal-dom-body");
    if (domBody && domBody.textContent && domBody.textContent.indexOf("Загрузка DOM") >= 0) {
      domBody.innerHTML = "<div class=\"signal-dom-empty\">грузим стакан…</div>";
    }
    try {
      if (window.TrinityChartKit) {
        await loadDeskLayoutOnce();
      }
    } catch (_) {}
    if (!deskInstrumentPinned) {
      const ls = readStoredInstrument();
      if (ls) deskInstrumentPinned = ls;
    }
    if (isRangeDesk() && deskInstrumentPinned && !isOilInstrument(deskInstrumentPinned)) {
      deskInstrumentPinned = null;
    }
    applyUrlInstrumentOnce();
    applyBootInstrumentFromStorage();
    bindTape();
    tapeSubscribe(wantedDeskInstrument() || lastDeskInstrument);
    // DOM after pin/subscribe — exact SECID filter rejects other FORTS months.
    Promise.resolve(loadBook()).catch(function () {});
    Promise.resolve(loadBookChanges()).catch(function () {});
    Promise.resolve(loadBookSession(true)).catch(function () {});
    const hadCache = await paintCachedChart();
    try {
      await applyUrlPlaybookOnce();
    } catch (_) {}
    await loadDesk(!hadCache);
    loadBook();
    (function pollDeskLoop() {
      setTimeout(function () {
        loadDesk(false).finally(pollDeskLoop);
      }, (lastWorkingOpen || liveFlatUntil > Date.now()) ? DESK_LIVE_MS : DESK_MS);
    })();
    (function pollBookLoop() {
      setTimeout(function () {
        Promise.resolve(loadBook()).finally(pollBookLoop);
      }, (lastWorkingOpen || liveFlatUntil > Date.now()) ? BOOK_LIVE_MS : BOOK_MS);
    })();
  }

  window.addEventListener("pagehide", function () {
    try {
      saveScaleLocal(lastDeskInstrument);
      persistDeskLayout();
    } catch (_) {}
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      try {
        saveScaleLocal(lastDeskInstrument);
        persistDeskLayout();
      } catch (_) {}
    }
  });

  document.addEventListener("trinity:theme", function () {
    applyDeskChartTheme();
  });
  function manualLaneAutoOn() {
    if (deskScope() === "brm") {
      const tog = $("desk-brm-auto-execution");
      return !!(tog && tog.checked);
    }
    if (deskScope() === "range") {
      const tog = $("desk-range-auto-execution");
      return !!(tog && tog.checked);
    }
    return true;
  }
  function manualTicketAllowed() {
    return isRangeDesk() && !manualLaneAutoOn();
  }
  function manualInstrument() {
    return String(wantedDeskInstrument() || lastDeskInstrument || "").trim().toUpperCase();
  }
  let manualTicketSide = "BUY";
  let manualTicketType = "LIMIT";
  let manualTicketArmed = false;
  let manualBookSnap = null;
  function syncManualTicketAvailability() {
    const root = $("manual-ticket");
    if (!manualTicketAllowed() && root && !root.hidden) closeManualTicket();
    const body = $("signal-dom-body");
    if (body) body.classList.toggle("is-manual-armed", manualTicketAllowed());
  }
  function closeManualTicket() {
    const root = $("manual-ticket");
    if (root) root.hidden = true;
    manualTicketArmed = false;
  }
  function paintManualTicketState() {
    const state = $("manual-ticket-state");
    const cancelBtn = $("manual-ticket-cancel-order");
    const flatBtn = $("manual-ticket-flatten");
    const snap = manualBookSnap || {};
    const bits = [];
    if (snap.open) {
      bits.push((snap.open.side === "BUY" ? "Лонг " : "Шорт ")
        + snap.open.qty + " · вход " + Number(snap.open.entryPrice).toFixed(2)
        + (snap.unrealizedRub != null ? (" · " + Number(snap.unrealizedRub).toFixed(0) + " ₽") : ""));
    } else if (snap.working) {
      bits.push("Лимит " + (snap.working.side === "BUY" ? "покупка " : "продажа ")
        + snap.working.qty + " по " + Number(snap.working.price).toFixed(2));
    } else {
      bits.push("Позиции нет");
    }
    if (snap.bid || snap.ask) {
      bits.push("bid " + (snap.bid != null ? Number(snap.bid).toFixed(2) : "—")
        + " · ask " + (snap.ask != null ? Number(snap.ask).toFixed(2) : "—"));
    }
    if (state) state.textContent = bits.join(" · ");
    if (cancelBtn) cancelBtn.hidden = !snap.working;
    if (flatBtn) flatBtn.hidden = !snap.open;
  }
  function paintManualTicketControls() {
    document.querySelectorAll("#manual-ticket [data-side]").forEach(function (btn) {
      btn.classList.toggle("is-on", btn.getAttribute("data-side") === manualTicketSide);
    });
    document.querySelectorAll("#manual-ticket [data-type]").forEach(function (btn) {
      btn.classList.toggle("is-on", btn.getAttribute("data-type") === manualTicketType);
    });
    const price = $("manual-ticket-price");
    if (price) price.disabled = manualTicketType === "MARKET";
    const submit = $("manual-ticket-submit");
    if (submit) submit.textContent = manualTicketArmed ? "Подтвердить" : "Проверить";
  }
  async function refreshManualBook() {
    const inst = manualInstrument();
    if (!inst || !isRangeDesk()) return;
    try {
      const res = await fetch("/api/trend/manual?instrument=" + encodeURIComponent(inst), {
        headers: deskAuthHeaders()
      });
      if (!res.ok) return;
      manualBookSnap = await res.json();
      if ($("manual-ticket") && !$("manual-ticket").hidden) paintManualTicketState();
    } catch (_) {}
  }
  function openManualTicket(price, sideHint) {
    if (!manualTicketAllowed()) return;
    const root = $("manual-ticket");
    if (!root) return;
    const inst = manualInstrument();
    $("manual-ticket-title").textContent = inst || "Приказ";
    if (sideHint === "BUY" || sideHint === "SELL") manualTicketSide = sideHint;
    manualTicketType = "LIMIT";
    manualTicketArmed = false;
    const px = $("manual-ticket-price");
    if (px && price > 0) px.value = Number(price).toFixed(2);
    const err = $("manual-ticket-error");
    const conf = $("manual-ticket-confirm");
    if (err) { err.hidden = true; err.textContent = ""; }
    if (conf) { conf.hidden = true; conf.textContent = ""; }
    root.hidden = false;
    paintManualTicketControls();
    paintManualTicketState();
    refreshManualBook();
  }
  function manualTicketError(msg) {
    const err = $("manual-ticket-error");
    if (!err) return;
    err.hidden = !msg;
    err.textContent = msg || "";
  }
  async function submitManualTicket() {
    manualTicketError("");
    const priceEl = $("manual-ticket-price");
    const qtyEl = $("manual-ticket-qty");
    const qty = Math.round(Number(qtyEl && qtyEl.value));
    const price = Number(priceEl && priceEl.value);
    if (!(qty >= 1)) {
      manualTicketError("Укажите лоты");
      return;
    }
    if (manualTicketType === "LIMIT" && !(price > 0)) {
      manualTicketError("Укажите цену лимита");
      return;
    }
    const sideRu = manualTicketSide === "BUY" ? "покупка" : "продажа";
    const typeRu = manualTicketType === "MARKET" ? "рынок" : ("лимит " + price.toFixed(2));
    if (!manualTicketArmed) {
      manualTicketArmed = true;
      const conf = $("manual-ticket-confirm");
      if (conf) {
        conf.hidden = false;
        conf.textContent = "Песочница: " + sideRu + " " + qty + " лот. · " + typeRu
          + " · " + manualInstrument() + ". Брокер не вызывается.";
      }
      paintManualTicketControls();
      return;
    }
    if (!hasDeskWriteAuth()) {
      manualTicketError("Нужен вход в кабинет, чтобы записать приказ.");
      return;
    }
    try {
      const res = await fetch("/api/trend/manual/order", {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          instrument: manualInstrument(),
          side: manualTicketSide,
          type: manualTicketType,
          price: manualTicketType === "LIMIT" ? price : null,
          qty: qty,
          confirm: true
        })
      });
      const body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.message || ("HTTP " + res.status));
      manualBookSnap = body;
      manualTicketArmed = false;
      const conf = $("manual-ticket-confirm");
      if (conf) {
        conf.hidden = false;
        conf.textContent = body.open
          ? "Исполнено в песочнице."
          : "Лимит стоит в песочнице и ждёт цену.";
      }
      paintManualTicketControls();
      paintManualTicketState();
    } catch (e) {
      manualTicketArmed = false;
      paintManualTicketControls();
      manualTicketError(e && e.message ? e.message : String(e));
    }
  }
  async function postManualAction(path) {
    manualTicketError("");
    if (!hasDeskWriteAuth()) {
      manualTicketError("Нужен вход в кабинет.");
      return;
    }
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: deskAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ instrument: manualInstrument() })
      });
      const body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.message || ("HTTP " + res.status));
      manualBookSnap = body;
      paintManualTicketState();
    } catch (e) {
      manualTicketError(e && e.message ? e.message : String(e));
    }
  }
  function bindManualTicket() {
    const root = $("manual-ticket");
    if (!root || root.dataset.bound === "1") return;
    root.dataset.bound = "1";
    $("manual-ticket-close").addEventListener("click", closeManualTicket);
    root.addEventListener("click", function (ev) {
      if (ev.target === root) closeManualTicket();
    });
    root.querySelectorAll("[data-side]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        manualTicketSide = btn.getAttribute("data-side");
        manualTicketArmed = false;
        paintManualTicketControls();
      });
    });
    root.querySelectorAll("[data-type]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        manualTicketType = btn.getAttribute("data-type");
        manualTicketArmed = false;
        paintManualTicketControls();
      });
    });
    $("manual-ticket-submit").addEventListener("click", function () { submitManualTicket(); });
    $("manual-ticket-cancel-order").addEventListener("click", function () {
      postManualAction("/api/trend/manual/cancel");
    });
    $("manual-ticket-flatten").addEventListener("click", function () {
      postManualAction("/api/trend/manual/close");
    });
    const dom = $("signal-dom-body");
    if (dom && dom.dataset.manualBound !== "1") {
      dom.dataset.manualBound = "1";
      dom.addEventListener("click", function (ev) {
        if (!manualTicketAllowed()) return;
        const row = ev.target.closest(".dom-row[data-px]");
        if (!row) return;
        const px = Number(row.getAttribute("data-px"));
        if (!(px > 0)) return;
        const side = row.classList.contains("dom-ask") ? "SELL"
          : (row.classList.contains("dom-bid") ? "BUY" : null);
        openManualTicket(px, side);
      });
    }
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") closeManualTicket();
    });
  }
  function startManualTicketPoll() {
    setInterval(function () {
      if (!isRangeDesk()) return;
      if (!manualTicketAllowed() && !(manualBookSnap && (manualBookSnap.open || manualBookSnap.working))) return;
      refreshManualBook();
    }, 2000);
  }

  bindChartExpand();
  bootDesk();
  startManualTicketPoll();
  window.addEventListener("resize", scheduleFlushReadToPaper);
  window.addEventListener("resize", scheduleFitDeskRight);
  if (typeof ResizeObserver !== "undefined") {
    const paperRo = $("signal-paper-panel");
    if (paperRo) {
      new ResizeObserver(scheduleFlushReadToPaper).observe(paperRo);
    }
    const headRo = document.querySelector(".signal-desk-head");
    if (headRo) {
      new ResizeObserver(scheduleFitDeskRight).observe(headRo);
    }
  }
  setTimeout(scheduleFlushReadToPaper, 0);
  setTimeout(scheduleFlushReadToPaper, 400);
  setTimeout(scheduleFitDeskRight, 0);
  setTimeout(scheduleFitDeskRight, 400);
})();