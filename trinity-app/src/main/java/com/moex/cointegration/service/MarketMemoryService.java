package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.BufferedReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Trader-facing market memory from research-corpus.
 * Read-only. Does not arm the robot.
 */
@Service
public class MarketMemoryService {

    private static final Logger log = LoggerFactory.getLogger(MarketMemoryService.class);

    private final TrendDeskService deskService;
    private final ObjectMapper mapper;
    private final Path corpusDir;

    /** One parsed copy of each history lane: analog cases and previous-day readings from the same pass. */
    private record LaneData(String stamp, List<MarketMemoryIndex.Case> cases, List<MarketDayReview.Reading> readings) {
    }

    private final Map<String, LaneData> laneCache = new ConcurrentHashMap<>();
    private final Set<String> refreshing = ConcurrentHashMap.newKeySet();
    private final ExecutorService refreshPool = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "market-memory-refresh");
        t.setDaemon(true);
        return t;
    });

    @EventListener(ApplicationReadyEvent.class)
    public void warmMemory() {
        refreshPool.execute(() -> {
            laneData("exclusive-m5", false);
            laneData("retail-brm-m5", true);
            positionalCases();
        });
    }

    private LaneData laneData(String lane, boolean mini) {
        Path dir = corpusDir.resolve(lane);
        String current = stamp(dir);
        LaneData cached = laneCache.get(lane);
        if (cached != null) {
            if (!current.equals(cached.stamp()) && refreshing.add(lane)) {
                refreshPool.execute(() -> {
                    try {
                        laneCache.put(lane, readLaneData(dir, mini, current));
                    } finally {
                        refreshing.remove(lane);
                    }
                });
            }
            return cached;
        }
        synchronized (laneCache) {
            cached = laneCache.get(lane);
            if (cached != null) {
                return cached;
            }
            LaneData built = readLaneData(dir, mini, current);
            laneCache.put(lane, built);
            return built;
        }
    }

    private LaneData readLaneData(Path dir, boolean mini, String stamp) {
        Map<String, JsonNode> outcomes = new LinkedHashMap<>();
        Map<String, JsonNode> plans = new LinkedHashMap<>();
        if (Files.isDirectory(dir)) {
            try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir, "events-*.jsonl")) {
                for (Path file : stream) {
                    if (file.getFileName().toString().contains("(")) {
                        continue;
                    }
                    try (BufferedReader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            if (line.isBlank()) {
                                continue;
                            }
                            JsonNode n;
                            try {
                                n = mapper.readTree(line);
                            } catch (Exception ex) {
                                continue;
                            }
                            String kind = n.path("kind").asText("");
                            String id = idOf(n);
                            if ("OUTCOME".equals(kind)) {
                                outcomes.put(id, n.path("payload"));
                            } else if ("PLAN_REJECTED".equals(kind) || "PLAN_PROPOSED".equals(kind)) {
                                rememberPlan(plans, id, n);
                            }
                        }
                    } catch (Exception ex) {
                        log.warn("market memory read {}: {}", file, ex.toString());
                    }
                }
            } catch (Exception ex) {
                log.warn("market memory read {}: {}", dir, ex.toString());
            }
        }
        List<MarketMemoryIndex.Case> cases = new ArrayList<>();
        List<MarketDayReview.Reading> readings = new ArrayList<>();
        for (Map.Entry<String, JsonNode> e : plans.entrySet()) {
            JsonNode plan = e.getValue();
            JsonNode outcome = outcomes.get(e.getKey());
            MarketMemoryIndex.Case c = toCase(plan, outcome, mini);
            if (c != null) {
                cases.add(c);
            }
            MarketDayReview.Reading reading = toReading(plan, outcome, mini);
            if (reading != null) {
                readings.add(reading);
            }
        }
        return new LaneData(stamp, List.copyOf(cases), List.copyOf(readings));
    }

    private static MarketDayReview.Reading toReading(JsonNode plan, JsonNode outcome, boolean mini) {
        if (plan == null) {
            return null;
        }
        String inst = plan.path("instrument").asText("");
        if (!familyOk(inst, mini)) {
            return null;
        }
        JsonNode payload = plan.path("payload");
        double close = payload.path("bar").path("c").asDouble(Double.NaN);
        if (!Double.isFinite(close) || close <= 0) {
            return null;
        }
        JsonNode structure = payload.path("structure");
        JsonNode topNode = structure.path("zoneTop");
        JsonNode botNode = structure.path("zoneBottom");
        MarketMemoryIndex.Zone top = zoneNode(topNode);
        MarketMemoryIndex.Zone bot = zoneNode(botNode);
        JsonNode label = plan.path("label");
        String why = label.path("why").asText("");
        if (why.isBlank()) {
            why = payload.path("rationale").asText("");
        }
        Double after = null;
        boolean complete = false;
        if (outcome != null && outcome.path("complete").asBoolean(false)
                && outcome.path("barsUsed").asInt(0) >= MarketMemoryIndex.HORIZON_BARS) {
            double ret = outcome.path("fwdRet").path(String.valueOf(MarketMemoryIndex.HORIZON_BARS)).asDouble(Double.NaN);
            if (Double.isFinite(ret)) {
                after = close * (1.0 + ret);
                complete = true;
            }
        }
        return new MarketDayReview.Reading(
                plan.path("barTime").asText(""),
                inst,
                close,
                MarketMemoryIndex.shelfOf(close, top, bot),
                top,
                bot,
                topNode.has("valid") && !topNode.path("valid").asBoolean(true),
                botNode.has("valid") && !botNode.path("valid").asBoolean(true),
                label.path("decision").asText(""),
                label.path("side").asText(""),
                why,
                after,
                complete
        );
    }

    public MarketMemoryService(
            TrendDeskService deskService,
            ObjectMapper mapper,
            @Value("${imoex.research-corpus-dir:research-corpus}") String corpusDir
    ) {
        this.deskService = deskService;
        this.mapper = mapper;
        this.corpusDir = Path.of(corpusDir == null || corpusDir.isBlank() ? "research-corpus" : corpusDir);
    }

    public Map<String, Object> memory(String instrument, String playbook) {
        String pb = playbook == null ? "" : playbook.trim();
        Map<String, Object> desk = deskService.desk(instrument, pb.isBlank() ? null : pb, false, null);
        String scope = str(desk.get("deskScope"));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("deskScope", scope);
        if ("positional".equals(scope) || "positional-volume-h1".equals(pb)) {
            return positionalMemory(desk, out);
        }
        String lane = "brm".equals(scope) || "retail-brm-m5".equals(pb) ? "retail-brm-m5" : "exclusive-m5";
        boolean mini = "retail-brm-m5".equals(lane);
        LaneData laneData = laneData(lane, mini);
        List<MarketMemoryIndex.Case> cases = laneData.cases();

        Map<String, Object> structure = map(desk.get("structure"));
        Map<String, Object> situation = map(desk.get("situation"));
        double close = lastClose(desk);
        MarketMemoryIndex.Zone top = zone(structure.get("zoneTop"));
        MarketMemoryIndex.Zone bot = zone(structure.get("zoneBottom"));
        String htf = str(situation.get("htf"));
        if (htf.isBlank()) {
            htf = str(structure.get("htf"));
        }
        int dom = MarketMemoryIndex.domSign(num(situation.get("domBidLots5")), num(situation.get("domAskLots5")));
        String barTime = lastBarTime(desk);
        Map<String, Object> found = MarketMemoryIndex.search(
                new MarketMemoryIndex.Query(close, top, bot, htf, dom, str(desk.get("instrument")), barTime), cases);

        out.put("shown", true);
        out.put("instrument", str(desk.get("instrument")));
        out.put("playbookId", str(desk.get("playbookId")));
        out.put("lane", lane);
        out.put("close", close);
        out.put("casesInLane", cases.size());
        out.putAll(found);
        Map<String, Object> curtain = map(desk.get("curtain"));
        if (Boolean.TRUE.equals(curtain.get("icebergSuspect")) && curtain.get("wallPrice") != null) {
            out.put("contextRu", "Сейчас айсберг-прокси у " + priceText(curtain.get("wallPrice"))
                    + ". В поиск аналогов он не входит: в старой истории этой метки нет.");
        } else if (Boolean.TRUE.equals(curtain.get("absorption"))) {
            out.put("contextRu", "Сейчас на полке видно поглощение. В поиск аналогов оно не входит: в старой истории этой метки нет.");
        }
        out.put("dayReview", MarketDayReview.build(barTime, laneData.readings()));
        return out;
    }

    private final Map<String, List<PositionalMarketMemory.Case>> positionalCache = new ConcurrentHashMap<>();
    private volatile String positionalStamp = "";

    private List<PositionalMarketMemory.Case> positionalCases() {
        Path dir = corpusDir.resolve("positional-h1");
        String current = stamp(dir);
        List<PositionalMarketMemory.Case> cached = positionalCache.get("positional-h1");
        if (cached != null && current.equals(positionalStamp)) {
            return cached;
        }
        if (cached != null) {
            if (refreshing.add("positional-h1")) {
                refreshPool.execute(() -> {
                    try {
                        positionalCache.put("positional-h1", readPositional(dir));
                        positionalStamp = current;
                    } finally {
                        refreshing.remove("positional-h1");
                    }
                });
            }
            return cached;
        }
        synchronized (positionalCache) {
            cached = positionalCache.get("positional-h1");
            if (cached != null) {
                return cached;
            }
            List<PositionalMarketMemory.Case> built = readPositional(dir);
            positionalCache.put("positional-h1", built);
            positionalStamp = current;
            return built;
        }
    }

    private List<PositionalMarketMemory.Case> readPositional(Path dir) {
        Map<String, JsonNode> outcomes = new LinkedHashMap<>();
        Map<String, JsonNode> plans = new LinkedHashMap<>();
        if (Files.isDirectory(dir)) {
            try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir, "events-*.jsonl")) {
                for (Path file : stream) {
                    if (file.getFileName().toString().contains("(")) {
                        continue;
                    }
                    try (BufferedReader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            if (line.isBlank()) {
                                continue;
                            }
                            JsonNode n;
                            try {
                                n = mapper.readTree(line);
                            } catch (Exception ex) {
                                continue;
                            }
                            String kind = n.path("kind").asText("");
                            String id = idOf(n);
                            if ("OUTCOME".equals(kind)) {
                                outcomes.put(id, n.path("payload"));
                            } else if ("PLAN_REJECTED".equals(kind) || "PLAN_PROPOSED".equals(kind)) {
                                rememberPlan(plans, id, n);
                            }
                        }
                    } catch (Exception ex) {
                        log.warn("positional memory read {}: {}", file, ex.toString());
                    }
                }
            } catch (Exception ex) {
                log.warn("positional memory read {}: {}", dir, ex.toString());
            }
        }
        List<PositionalMarketMemory.Case> cases = new ArrayList<>();
        for (Map.Entry<String, JsonNode> e : plans.entrySet()) {
            PositionalMarketMemory.Case c = PositionalMarketMemory.toCase(e.getValue(), outcomes.get(e.getKey()));
            if (c != null) {
                cases.add(c);
            }
        }
        return List.copyOf(cases);
    }

    private Map<String, Object> positionalMemory(Map<String, Object> desk, Map<String, Object> out) {
        Map<String, Object> structure = map(desk.get("structure"));
        Map<String, Object> situation = map(desk.get("situation"));
        String htf = str(situation.get("htf"));
        if (htf.isBlank()) {
            htf = str(structure.get("htf"));
        }
        Double lo = null;
        Double hi = null;
        Object levels = structure.get("checklistLevels");
        if (levels instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> level && "ENTRY_ZONE".equals(str(level.get("role")))) {
                    lo = num(level.get("rangeLow"));
                    hi = num(level.get("rangeHigh"));
                    break;
                }
            }
        }
        if (lo == null) {
            Map<String, Object> zone = map(structure.get("zoneTop"));
            if (zone.isEmpty()) {
                zone = map(structure.get("zoneBottom"));
            }
            lo = num(zone.get("low"));
            hi = num(zone.get("high"));
        }
        if (lo != null && !Double.isFinite(lo)) lo = null;
        if (hi != null && !Double.isFinite(hi)) hi = null;

        double close = Double.NaN;
        String barTime = "";
        Object bars = desk.get("barsH1");
        if (!(bars instanceof List<?> list) || list.isEmpty()) {
            bars = desk.get("bars");
        }
        if (bars instanceof List<?> list && !list.isEmpty() && list.get(list.size() - 1) instanceof Map<?, ?> last) {
            Double c = num(last.get("close"));
            if (c != null) {
                close = c;
            }
            if (last.get("time") != null) {
                barTime = String.valueOf(last.get("time"));
            }
        }
        List<PositionalMarketMemory.Case> cases = positionalCases();
        Map<String, Object> found = PositionalMarketMemory.memory(
                str(desk.get("instrument")), close, htf, lo, hi, barTime, cases);
        out.put("instrument", str(desk.get("instrument")));
        out.put("playbookId", str(desk.get("playbookId")));
        out.put("lane", "positional-h1");
        out.put("close", close);
        out.put("casesInLane", cases.size());
        out.putAll(found);
        Map<String, Object> curtain = map(desk.get("curtain"));
        if (Boolean.TRUE.equals(curtain.get("icebergSuspect")) && curtain.get("wallPrice") != null) {
            out.put("contextRu", "Сейчас айсберг-прокси у " + priceText(curtain.get("wallPrice"))
                    + ". В поиск аналогов он не входит: в старой истории этой метки нет.");
        } else if (Boolean.TRUE.equals(curtain.get("absorption"))) {
            out.put("contextRu", "Сейчас видно поглощение. В поиск аналогов оно не входит: в старой истории этой метки нет.");
        }
        return out;
    }

    private static String lastBarTime(Map<String, Object> desk) {
        Object bars = desk.get("bars");
        if (bars instanceof List<?> list && !list.isEmpty()) {
            Object last = list.get(list.size() - 1);
            if (last instanceof Map<?, ?> m && m.get("time") != null) {
                return String.valueOf(m.get("time"));
            }
        }
        return "";
    }

    private static MarketMemoryIndex.Case toCase(JsonNode plan, JsonNode outcome, boolean mini) {
        if (plan == null || outcome == null || !outcome.path("complete").asBoolean(false)) {
            return null;
        }
        if (outcome.path("barsUsed").asInt(0) < MarketMemoryIndex.HORIZON_BARS) {
            return null;
        }
        String inst = plan.path("instrument").asText("");
        if (!familyOk(inst, mini)) {
            return null;
        }
        JsonNode payload = plan.path("payload");
        double close = payload.path("bar").path("c").asDouble(Double.NaN);
        if (!Double.isFinite(close) || close <= 0) {
            return null;
        }
        JsonNode structure = payload.path("structure");
        MarketMemoryIndex.Zone top = zoneNode(structure.path("zoneTop"));
        MarketMemoryIndex.Zone bot = zoneNode(structure.path("zoneBottom"));
        String shelf = MarketMemoryIndex.shelfOf(close, top, bot);
        JsonNode fwd = outcome.path("fwdRet");
        double ret = fwd.path(String.valueOf(MarketMemoryIndex.HORIZON_BARS)).asDouble(Double.NaN);
        if (!Double.isFinite(ret)) {
            return null;
        }
        double after = close * (1.0 + ret);
        JsonNode market = payload.path("market");
        int dom = MarketMemoryIndex.domSign(
                market.path("domBidLots5").isNumber() ? market.path("domBidLots5").asDouble() : null,
                market.path("domAskLots5").isNumber() ? market.path("domAskLots5").asDouble() : null);
        String barTime = plan.path("barTime").asText("");
        if (barTime.length() >= 16 && !barTime.contains("+") && !barTime.endsWith("Z")) {
            barTime = barTime.substring(0, 16) + ":00+03:00";
        }
        return new MarketMemoryIndex.Case(
                barTime,
                inst,
                close,
                shelf,
                structure.path("htf").asText(""),
                dom,
                top,
                bot,
                after,
                MarketMemoryIndex.movePts(close, after)
        );
    }

    private static boolean familyOk(String instrument, boolean mini) {
        if (instrument == null) {
            return false;
        }
        String u = instrument.trim().toUpperCase(Locale.ROOT);
        if (mini) {
            return com.moex.trinity.marketdata.MiniOilTicker.isMini(u);
        }
        return u.startsWith("BR") && !com.moex.trinity.marketdata.MiniOilTicker.isMini(u);
    }

    /** Prefer the closed-bar robot decision over the desk snapshot of the same bar. */
    private static void rememberPlan(Map<String, JsonNode> plans, String id, JsonNode n) {
        JsonNode prev = plans.get(id);
        if (prev == null || planRank(n) > planRank(prev)
                || (planRank(n) == planRank(prev) && "PLAN_PROPOSED".equals(n.path("kind").asText()))) {
            plans.put(id, n);
        }
    }

    private static int planRank(JsonNode n) {
        String source = n.path("source").asText("");
        if ("fair-paper".equals(source)) {
            return 3;
        }
        if ("corpus-shadow".equals(source)) {
            return 2;
        }
        return 1;
    }

    private static String idOf(JsonNode n) {
        return n.path("playbookId").asText("") + "|" + n.path("instrument").asText("") + "|" + n.path("barTime").asText("");
    }

    private static String stamp(Path dir) {
        if (!Files.isDirectory(dir)) {
            return "missing";
        }
        long stamp = 0;
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir, "events-*.jsonl")) {
            for (Path file : stream) {
                if (file.getFileName().toString().contains("(")) {
                    continue;
                }
                stamp += Files.getLastModifiedTime(file).toMillis();
                stamp += Files.size(file);
            }
        } catch (Exception ex) {
            return "err";
        }
        return Long.toString(stamp);
    }

    private static double lastClose(Map<String, Object> desk) {
        Object bars = desk.get("bars");
        if (bars instanceof List<?> list && !list.isEmpty()) {
            Object last = list.get(list.size() - 1);
            if (last instanceof Map<?, ?> m && m.get("close") instanceof Number n) {
                return n.doubleValue();
            }
        }
        return Double.NaN;
    }

    private static MarketMemoryIndex.Zone zone(Object raw) {
        if (!(raw instanceof Map<?, ?> m)) {
            return null;
        }
        Double lo = num(m.get("low"));
        Double hi = num(m.get("high"));
        if (lo == null || hi == null) {
            return null;
        }
        return new MarketMemoryIndex.Zone(lo, hi);
    }

    private static MarketMemoryIndex.Zone zoneNode(JsonNode n) {
        if (n == null || n.isMissingNode() || n.isNull()) {
            return null;
        }
        double lo = n.path("low").asDouble(Double.NaN);
        double hi = n.path("high").asDouble(Double.NaN);
        if (!Double.isFinite(lo) || !Double.isFinite(hi)) {
            return null;
        }
        return new MarketMemoryIndex.Zone(lo, hi);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object raw) {
        if (raw instanceof Map<?, ?> m) {
            return (Map<String, Object>) m;
        }
        return Map.of();
    }

    private static String str(Object raw) {
        return raw == null ? "" : String.valueOf(raw);
    }

    private static String priceText(Object raw) {
        Double value = num(raw);
        if (value == null) {
            try {
                value = Double.parseDouble(String.valueOf(raw));
            } catch (Exception ex) {
                return String.valueOf(raw);
            }
        }
        return String.format(Locale.US, "%.2f", value);
    }

    private static Double num(Object raw) {
        if (raw instanceof Number n) {
            return n.doubleValue();
        }
        return null;
    }
}
