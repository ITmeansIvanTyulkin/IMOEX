package com.moex.cointegration.controller;

import com.moex.cointegration.service.CapitalWeightService;
import com.moex.cointegration.service.DecisionFrameJournalService;
import com.moex.cointegration.service.OperatorTradeToastService;
import com.moex.cointegration.service.MarketMemoryService;
import com.moex.cointegration.service.TrendDeskService;
import com.moex.cointegration.service.TrendExecutionBridge;
import com.moex.cointegration.service.TrendPaperJournalService;
import com.moex.cointegration.service.TrendSandboxStopService;
import com.moex.cointegration.service.TrendSettingsService;
import com.moex.trinity.trend.LimitGridPlan;
import com.moex.trinity.trend.MergedVolumeRange;
import com.moex.trinity.trend.TrendAccountContext;
import com.moex.trinity.trend.TrendBar;
import com.moex.trinity.trend.TrendBarSeries;
import com.moex.trinity.trend.TrendRegimeContext;
import com.moex.trinity.trend.TrendResearchService;
import com.moex.trinity.trend.TrendRobotEngine;
import com.moex.trinity.trend.TrendRobotPlan;
import com.moex.trinity.trend.TrendSignal;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Trend robot API — evaluate playbook + sandbox journal submit.
 */
@RestController
@RequestMapping("/api/trend")
@ConditionalOnProperty(prefix = "imoex.strategies.trend", name = "enabled", havingValue = "true")
public class TrendRobotController {

    private final TrendResearchService researchService;
    private final TrendRobotEngine engine;
    private final TrendExecutionBridge bridge;
    private final TrendSettingsService trendSettings;
    private final OperatorTradeToastService tradeToasts;
    private final TrendDeskService deskService;
    private final TrendPaperJournalService paperJournal;
    private final DecisionFrameJournalService decisionFrameJournal;
    private final CapitalWeightService capitalWeights;
    private final com.moex.cointegration.ops.LiveExecutionGate liveGate;
    private final TrendSandboxStopService sandboxStop;
    private final MarketMemoryService marketMemory;

    public TrendRobotController(
            TrendResearchService researchService,
            TrendRobotEngine engine,
            TrendExecutionBridge bridge,
            TrendSettingsService trendSettings,
            OperatorTradeToastService tradeToasts,
            TrendDeskService deskService,
            TrendPaperJournalService paperJournal,
            DecisionFrameJournalService decisionFrameJournal,
            CapitalWeightService capitalWeights,
            com.moex.cointegration.ops.LiveExecutionGate liveGate,
            @org.springframework.beans.factory.annotation.Autowired(required = false)
            TrendSandboxStopService sandboxStop,
            MarketMemoryService marketMemory
    ) {
        this.researchService = researchService;
        this.engine = engine;
        this.bridge = bridge;
        this.trendSettings = trendSettings;
        this.tradeToasts = tradeToasts;
        this.deskService = deskService;
        this.paperJournal = paperJournal;
        this.decisionFrameJournal = decisionFrameJournal;
        this.capitalWeights = capitalWeights;
        this.liveGate = liveGate;
        this.sandboxStop = sandboxStop;
        this.marketMemory = marketMemory;
    }

    /** Past shelf analogs for the analytics block. Not a robot gate. */
    @GetMapping("/market-memory")
    public Map<String, Object> marketMemory(
            @RequestParam(name = "instrument", required = false) String instrument,
            @RequestParam(name = "playbook", required = false) String playbook
    ) {
        return marketMemory.memory(instrument, playbook);
    }

    @GetMapping("/settings")
    public TrendSettingsService.View settings() {
        return trendSettings.view();
    }

    @PostMapping("/settings")
    public ResponseEntity<?> saveSettings(@RequestBody TrendSettingsService.UpdateRequest request) {
        boolean enablingLive = request != null
                && Boolean.TRUE.equals(request.liveExecution())
                && !trendSettings.liveExecution();
        if (enablingLive) {
            String block = liveGate.blockEnableLiveReason();
            if (block != null) {
                return ResponseEntity.badRequest().body(Map.of(
                        "error", "live_gate_blocked",
                        "message", block,
                        "gate", liveGate.checklist()
                ));
            }
        }
        return ResponseEntity.ok(trendSettings.save(request));
    }

    /** One-click toggle: signal-only ↔ auto-execution (sandbox journal). */
    @PostMapping("/settings/auto-execution")
    public TrendSettingsService.View toggleAutoExecution(@RequestBody(required = false) ToggleBody body) {
        boolean next = body != null && body.enabled() != null
                ? body.enabled()
                : !trendSettings.autoExecution();
        return trendSettings.setAutoExecution(next);
    }

    /** Independent positional paper switch — does not change Exclusive playbookId. */
    @PostMapping("/settings/positional-auto-execution")
    public TrendSettingsService.View togglePositionalAutoExecution(
            @RequestBody(required = false) ToggleBody body
    ) {
        boolean next = body != null && body.enabled() != null
                ? body.enabled()
                : !trendSettings.positionalAutoExecution();
        return trendSettings.setPositionalAutoExecution(next);
    }

    /** BRM mini fair-paper — own lane/corpus; independent of Exclusive / positional. */
    @PostMapping("/settings/brm-auto-execution")
    public TrendSettingsService.View toggleBrmAutoExecution(
            @RequestBody(required = false) ToggleBody body
    ) {
        boolean next = body != null && body.enabled() != null
                ? body.enabled()
                : !trendSettings.brmAutoExecution();
        return trendSettings.setBrmAutoExecution(next);
    }

    /** DF-6: user sleeve weights + live rebalance status / risk impact. */
    @GetMapping("/capital/weights")
    public Map<String, Object> capitalWeights() {
        return capitalWeights.view();
    }

    @PostMapping("/capital/weights")
    public Map<String, Object> setCapitalWeights(@RequestBody(required = false) CapitalWeightsBody body) {
        if (body == null) {
            return capitalWeights.view();
        }
        return capitalWeights.setUserWeights(
                body.pairs(), body.trendM5(), body.positional(), body.arb(), body.liveRebalance());
    }

    @PostMapping("/capital/live-rebalance")
    public Map<String, Object> toggleCapitalLiveRebalance(@RequestBody(required = false) ToggleBody body) {
        boolean next = body != null && body.enabled() != null
                ? body.enabled()
                : !capitalWeights.liveRebalanceEnabled();
        return capitalWeights.setLiveRebalance(next);
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("enabled", true);
        m.put("delivery", bridge.liveExecution() ? "LIVE_GATED"
                : (bridge.autoExecution() ? "SANDBOX_FAIR" : "SIGNAL_ONLY"));
        m.put("autoExecution", bridge.autoExecution());
        m.put("liveExecution", bridge.liveExecution());
        m.put("engineState", engine.state().name());
        m.put("kickCountToday", engine.kickCountToday());
        m.put("playbooks", researchService.playbooks().stream().map(p -> Map.of(
                "id", p.id(),
                "name", p.displayName(),
                "when", p.whenApplicable()
        )).toList());
        m.put("journalEntries", bridge.journal().entries().size());
        bridge.lastPlan().ifPresent(p -> m.put("lastJournalPlan", summarize(p, true)));
        engine.lastPlan().ifPresent(p -> {
            m.put("lastEnginePlan", summarize(p, bridge.autoExecution()));
            m.put("signal", TrendSignal.from(p));
        });
        return m;
    }

    /**
     * Operator signal desk: M5 bars (tape + ISS warmup), DOM, full plan markers.
     */
    @GetMapping("/desk")
    public Map<String, Object> desk(
            @RequestParam(name = "instrument", required = false) String instrument,
            @RequestParam(name = "playbook", required = false) String playbook,
            @RequestParam(name = "study", defaultValue = "false") boolean study,
            @RequestParam(name = "syncPreset", required = false) String syncPreset
    ) {
        return deskService.desk(instrument, playbook, study, syncPreset);
    }

    /**
     * Kick stuck robot: soft = clear arm/spent/cooldown; hard (default) = also wipe day shelves
     * and re-discover levels. Does not touch paper statement.
     */
    @PostMapping("/kick")
    public Map<String, Object> kick(
            @RequestParam(defaultValue = "hard") String mode,
            @RequestParam(required = false) String reason
    ) {
        Map<String, Object> result = "soft".equalsIgnoreCase(mode)
                ? engine.kickSoft(reason == null ? "api-soft" : reason)
                : engine.kickAwake(reason == null ? "api-hard" : reason);
        // Re-evaluate desk immediately so UI sees fresh plan
        Map<String, Object> desk = deskService.desk();
        result.put("deskState", desk.get("plan") instanceof Map<?, ?> p ? p.get("state") : null);
        result.put("deskSummary", desk.get("summary"));
        result.put("actionable", desk.get("actionable"));
        return result;
    }

    /**
     * Compact operator signal: ticker + BUY/SELL (+ mode). Always available; no orders.
     */
    @GetMapping("/signal")
    public ResponseEntity<?> signal() {
        return engine.lastPlan()
                .<ResponseEntity<?>>map(p -> ResponseEntity.ok(TrendSignal.from(p)))
                .orElseGet(() -> ResponseEntity.ok(Map.of(
                        "ticker", null,
                        "side", "NONE",
                        "summary", "no evaluated plan — POST /api/trend/evaluate first"
                )));
    }

    @PostMapping("/evaluate")
    public ResponseEntity<?> evaluate(
            @RequestBody EvaluateRequest req,
            @RequestParam(name = "full", defaultValue = "false") boolean full
    ) {
        if (req == null || req.bars() == null || req.bars().isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "bars required"));
        }
        List<TrendBar> bars = new ArrayList<>();
        for (BarDto b : req.bars()) {
            bars.add(new TrendBar(
                    b.time() == null ? LocalDateTime.now() : b.time(),
                    b.open(), b.high(), b.low(), b.close(), b.volume()
            ));
        }
        TrendBarSeries series = new TrendBarSeries(
                req.instrument() == null ? "BR" : req.instrument(),
                req.timeframe() == null ? "M5" : req.timeframe(),
                bars
        );
        TrendAccountContext account = new TrendAccountContext(
                req.equityRub() > 0 ? req.equityRub() : 100_000,
                req.goLongRub() > 0 ? req.goLongRub() : 15_000,
                req.goShortRub() > 0 ? req.goShortRub() : 16_000,
                req.maxRiskPct() > 0 ? req.maxRiskPct() : 1.0
        );
        TrendRegimeContext regime = new TrendRegimeContext(
                req.regime() == null ? "TREND" : req.regime(),
                req.adx(),
                true
        );
        Optional<TrendRobotPlan> plan = engine.evaluate(series, account);
        if (plan.isEmpty()) {
            plan = researchService.evaluate(regime, series, account);
        }
        if (plan.isEmpty()) {
            return ResponseEntity.ok(Map.of("state", "NO_TRADE", "rationale", "no plan",
                    "signal", TrendSignal.from(null)));
        }
        TrendRobotPlan p = plan.get();
        if (!bridge.autoExecution() && p.actionable() && tradeToasts != null) {
            tradeToasts.recordTrendSignal(p);
        }
        boolean includeFull = full || bridge.autoExecution();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("signal", TrendSignal.from(p));
        body.put("delivery", bridge.liveExecution() ? "LIVE_GATED"
                : (bridge.autoExecution() ? "SANDBOX_FAIR" : "SIGNAL_ONLY"));
        if (includeFull) {
            body.putAll(summarize(p, true));
        } else {
            // signal-only: ticker + side (+ light state), no grid/qty
            body.put("playbookId", p.playbookId());
            body.put("ticker", p.instrument());
            body.put("side", TrendSignal.from(p).side());
            body.put("mode", p.mode() == null ? null : p.mode().name());
            body.put("state", p.state() == null ? null : p.state().name());
            body.put("actionable", p.actionable());
            body.put("summary", TrendSignal.from(p).summary());
        }
        return ResponseEntity.ok(body);
    }

    @PostMapping("/submit")
    public ResponseEntity<?> submit(@RequestBody(required = false) SubmitRequest req) {
        Optional<TrendRobotPlan> plan = engine.lastPlan();
        if (plan.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "no engine plan — POST /api/trend/evaluate first"));
        }
        TrendExecutionBridge.BridgeResult result = bridge.submit(plan.get());
        return ResponseEntity.ok(Map.of(
                "accepted", result.accepted(),
                "channel", result.channel(),
                "messages", result.messages(),
                "signal", TrendSignal.from(plan.get()),
                "plan", result.plan() == null ? Map.of() : summarize(result.plan(), true)
        ));
    }

    @GetMapping("/journal")
    public TrendExecutionBridge.JournalFile journal() {
        return bridge.journal();
    }

    /** Phase C′: статус sandbox-стопа (dry-run / песочница). */
    @GetMapping("/sandbox-stop")
    public Map<String, Object> sandboxStopStatus() {
        if (sandboxStop == null) {
            return Map.of("enabled", false, "error", "TrendSandboxStopService missing");
        }
        return sandboxStop.status();
    }

    /**
     * Phase C′ probe: записать DRY_RUN или отправить PostStop в sandbox.
     * Не трогает pad/knife. Боевой счёт не используется.
     */
    @PostMapping("/sandbox-stop/probe")
    public ResponseEntity<?> sandboxStopProbe(@RequestBody(required = false) SandboxStopProbeBody body) {
        if (sandboxStop == null) {
            return ResponseEntity.badRequest().body(Map.of("error", "sandbox stop service missing"));
        }
        String ticker = body != null && body.ticker() != null ? body.ticker() : "BRU6";
        boolean buy = body == null || body.buy() == null || body.buy();
        double stop = body != null && body.stopLossPrice() != null ? body.stopLossPrice() : 88.0;
        TrendSandboxStopService.Result r = sandboxStop.probe(ticker, buy, stop);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", r.ok());
        out.put("dryRun", r.dryRun());
        out.put("skipped", r.skipped());
        out.put("message", r.message());
        out.put("stopOrderId", r.stopOrderId());
        out.put("figi", r.figi());
        out.put("intent", r.intent() == null ? null : r.intent().toMap());
        out.put("notes", r.notes());
        out.put("status", sandboxStop.status());
        return r.ok() ? ResponseEntity.ok(out) : ResponseEntity.badRequest().body(out);
    }

    @PostMapping("/sandbox-stop/cancel")
    public ResponseEntity<?> sandboxStopCancel() {
        if (sandboxStop == null) {
            return ResponseEntity.badRequest().body(Map.of("error", "sandbox stop service missing"));
        }
        TrendSandboxStopService.Result r = sandboxStop.cancelLast();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", r.ok());
        out.put("message", r.message());
        out.put("stopOrderId", r.stopOrderId());
        out.put("notes", r.notes());
        out.put("status", sandboxStop.status());
        return r.ok() ? ResponseEntity.ok(out) : ResponseEntity.badRequest().body(out);
    }

    public record SandboxStopProbeBody(String ticker, Boolean buy, Double stopLossPrice) {
    }

    /**
     * DF-3: Decision Frame journal — filter by day / instrument / playbook / kind (wait|enter|skip).
     */
    @GetMapping("/decision-frames")
    public Map<String, Object> decisionFrames(
            @RequestParam(required = false) String day,
            @RequestParam(required = false) String instrument,
            @RequestParam(required = false) String playbook,
            @RequestParam(required = false) String kind,
            @RequestParam(required = false, defaultValue = "40") int limit
    ) {
        return decisionFrameJournal.query(day, instrument, playbook, kind, limit);
    }

    /** DF-3: JSON export of filtered frames (track-record / sharing). */
    @GetMapping("/decision-frames/export")
    public ResponseEntity<String> decisionFramesExport(
            @RequestParam(required = false) String day,
            @RequestParam(required = false) String instrument,
            @RequestParam(required = false) String playbook,
            @RequestParam(required = false) String kind
    ) {
        try {
            String json = decisionFrameJournal.exportJson(day, instrument, playbook, kind);
            String dayPart = day == null || day.isBlank() ? "today" : day.trim();
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION,
                            "attachment; filename=\"decision-frames-" + dayPart + ".json\"")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(json);
        } catch (Exception ex) {
            return ResponseEntity.internalServerError()
                    .body("{\"error\":\"export_failed\",\"message\":\"" + ex.getMessage() + "\"}");
        }
    }

    /** Closed paper trades + statement (research PnL track-record). */
    @GetMapping("/paper")
    public Map<String, Object> paper() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("statement", paperJournal.statement());
        m.put("trades", paperJournal.journal().trades());
        return m;
    }

    @PostMapping("/paper/reload")
    public Map<String, Object> paperReload() {
        paperJournal.reload();
        return paper();
    }

    @PostMapping("/paper/trade")
    public ResponseEntity<?> recordPaperTrade(@RequestBody TrendPaperJournalService.Trade trade) {
        if (trade == null || trade.id() == null || trade.id().isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", "id required"));
        }
        return ResponseEntity.ok(Map.of(
                "trade", paperJournal.record(trade),
                "statement", paperJournal.statement()
        ));
    }

    private static Map<String, Object> summarize(TrendRobotPlan p, boolean full) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("playbookId", p.playbookId());
        m.put("instrument", p.instrument());
        m.put("ticker", p.instrument());
        m.put("timeframe", p.timeframe());
        m.put("state", p.state() == null ? null : p.state().name());
        m.put("mode", p.mode() == null ? null : p.mode().name());
        m.put("side", p.actionable() ? (p.buy() ? "BUY" : "SELL") : "NONE");
        m.put("buy", p.buy());
        m.put("rationale", p.rationale());
        m.put("actionable", p.actionable());
        m.put("signal", TrendSignal.from(p));
        if (!full) {
            return m;
        }
        m.put("stopLoss", p.stopLossPrice());
        m.put("tp1", p.tp1Price());
        m.put("tp2", p.tp2Price());
        m.put("tp1Fraction", p.tp1Fraction());
        MergedVolumeRange r = p.range();
        if (r != null) {
            m.put("range", Map.of(
                    "low", r.low(),
                    "high", r.high(),
                    "valid", r.validForEntry(),
                    "reason", r.invalidReason() == null ? "" : r.invalidReason()
            ));
        }
        LimitGridPlan g = p.grid();
        if (g != null) {
            Map<String, Object> grid = new LinkedHashMap<>();
            grid.put("style", g.style().name());
            grid.put("near", Map.of("price", g.nearPrice(), "qty", g.nearQty()));
            grid.put("mid", Map.of("price", g.midPrice(), "qty", g.midQty()));
            grid.put("far", Map.of("price", g.farPrice(), "qty", g.farQty()));
            if (g.hasDeep()) {
                grid.put("deep", Map.of("price", g.deepPrice(), "qty", g.deepQty()));
            }
            grid.put("totalQty", g.totalQty());
            grid.put("avg", g.averagePrice());
            m.put("grid", grid);
        }
        m.put("notes", p.notes());
        return m;
    }

    public record BarDto(LocalDateTime time, double open, double high, double low, double close, double volume) {
    }

    public record EvaluateRequest(
            String instrument,
            String timeframe,
            String regime,
            double adx,
            double equityRub,
            double goLongRub,
            double goShortRub,
            double maxRiskPct,
            List<BarDto> bars
    ) {
    }

    public record SubmitRequest(boolean confirm) {
    }

    public record ToggleBody(Boolean enabled) {
    }

    /** DF-6 user sleeve weights (shares 0..1, normalized server-side). */
    public record CapitalWeightsBody(
            Double pairs,
            Double trendM5,
            Double positional,
            Double arb,
            Boolean liveRebalance
    ) {
    }
}
