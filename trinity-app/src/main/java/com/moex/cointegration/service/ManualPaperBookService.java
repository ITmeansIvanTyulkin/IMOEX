package com.moex.cointegration.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.moex.cointegration.config.ImoexProperties;
import com.moex.trinity.marketdata.DomBook;
import com.moex.trinity.marketdata.MarketDataResearchService;
import com.moex.trinity.trend.TrendInstrumentCatalog;
import com.moex.trinity.trend.TrendInstrumentSpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Manual Exclusive remote. Orders stay in the paper book.
 * Broker routing is intentionally absent: live remains a separate flag.
 */
@Service
@ConditionalOnProperty(prefix = "imoex.strategies.trend", name = "enabled", havingValue = "true")
public class ManualPaperBookService {

    private static final Logger log = LoggerFactory.getLogger(ManualPaperBookService.class);
    private static final ZoneId MSK = ZoneId.of("Europe/Moscow");
    private static final int MAX_QTY = 50;

    public record Quote(double bid, double ask, double last) {
        boolean usable() {
            return bid > 0 || ask > 0 || last > 0;
        }
    }

    public record OrderRequest(
            String instrument,
            String side,
            String type,
            Double price,
            Integer qty,
            Boolean confirm
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record WorkingOrder(
            String id,
            String instrument,
            String playbook,
            String side,
            String type,
            int qty,
            double price,
            String createdAt
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record OpenPosition(
            String id,
            String instrument,
            String playbook,
            String side,
            int qty,
            double entryPrice,
            String openedAt
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record BookFile(
            String updatedAt,
            List<WorkingOrder> working,
            List<OpenPosition> open
    ) {
        static BookFile empty() {
            return new BookFile(null, List.of(), List.of());
        }
    }

    private final Path bookFile;
    private final ObjectMapper mapper;
    private final TrendSettingsService settings;
    private final TrendPaperJournalService journal;
    private final ObjectProvider<MarketDataResearchService> marketData;
    private final QuoteSource quotes;
    private BookFile data = BookFile.empty();

    @FunctionalInterface
    interface QuoteSource {
        Quote quote(String instrument);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ManualPaperBookService(
            ImoexProperties props,
            TrendSettingsService settings,
            TrendPaperJournalService journal,
            ObjectProvider<MarketDataResearchService> marketData
    ) {
        this(props, settings, journal, marketData, null);
    }

    ManualPaperBookService(
            ImoexProperties props,
            TrendSettingsService settings,
            TrendPaperJournalService journal,
            ObjectProvider<MarketDataResearchService> marketData,
            QuoteSource quotes
    ) {
        this.bookFile = Path.of(props.dataDir(), "trend-manual-paper.json");
        this.mapper = new ObjectMapper()
                .registerModule(new JavaTimeModule())
                .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        this.settings = settings;
        this.journal = journal;
        this.marketData = marketData;
        this.quotes = quotes;
        load();
    }

    public synchronized Map<String, Object> snapshot(String instrument) {
        tickLocked();
        return view(instrument);
    }

    public synchronized Map<String, Object> submit(OrderRequest req) {
        if (req == null || !Boolean.TRUE.equals(req.confirm())) {
            throw new IllegalArgumentException("Нужно подтверждение приказа");
        }
        String instrument = normalizeInstrument(req.instrument());
        String playbook = playbookFor(instrument);
        assertManualLane(instrument);
        String side = normalizeSide(req.side());
        String type = normalizeType(req.type());
        int qty = req.qty() == null ? 0 : req.qty();
        if (qty < 1 || qty > MAX_QTY) {
            throw new IllegalArgumentException("Лоты: от 1 до " + MAX_QTY);
        }
        Quote q = quote(instrument);
        if (q == null || !q.usable()) {
            throw new IllegalStateException("Нет цены стакана для " + instrument);
        }
        OpenPosition open = openOf(instrument);
        if (open != null) {
            if (sameSide(open.side(), side)) {
                throw new IllegalStateException("Позиция уже открыта. Сначала закройте её.");
            }
            return closeInternal(instrument, type, req.price(), qty, q);
        }
        if (workingOf(instrument) != null) {
            throw new IllegalStateException("Уже есть рабочая лимитная заявка. Снимите её или дождитесь исполнения.");
        }
        if ("MARKET".equals(type)) {
            double px = marketPrice(side, q);
            openPosition(instrument, playbook, side, qty, px);
            tickLocked();
            return view(instrument);
        }
        double limit = requirePrice(req.price());
        if (limitMarketable(side, limit, q)) {
            openPosition(instrument, playbook, side, qty, marketPrice(side, q));
            tickLocked();
            return view(instrument);
        }
        List<WorkingOrder> next = new ArrayList<>(data.working());
        next.add(new WorkingOrder(
                "manual-" + UUID.randomUUID(),
                instrument,
                playbook,
                side,
                "LIMIT",
                qty,
                roundPx(limit),
                now()
        ));
        data = new BookFile(now(), next, data.open());
        save();
        log.info("Manual paper LIMIT {} {} {} @ {}", side, qty, instrument, limit);
        return view(instrument);
    }

    public synchronized Map<String, Object> cancel(String instrument) {
        String id = normalizeInstrument(instrument);
        assertManualLane(id);
        List<WorkingOrder> next = new ArrayList<>();
        boolean removed = false;
        for (WorkingOrder w : data.working()) {
            if (id.equalsIgnoreCase(w.instrument())) {
                removed = true;
            } else {
                next.add(w);
            }
        }
        if (!removed) {
            throw new IllegalStateException("Рабочей заявки нет");
        }
        data = new BookFile(now(), next, data.open());
        save();
        return view(id);
    }

    public synchronized Map<String, Object> close(String instrument) {
        String id = normalizeInstrument(instrument);
        assertManualLane(id);
        Quote q = quote(id);
        if (q == null || !q.usable()) {
            throw new IllegalStateException("Нет цены стакана для " + id);
        }
        OpenPosition open = openOf(id);
        if (open == null) {
            throw new IllegalStateException("Открытой ручной позиции нет");
        }
        String closeSide = "BUY".equals(open.side()) ? "SELL" : "BUY";
        return closeInternal(id, "MARKET", null, open.qty(), q);
    }

    @Scheduled(fixedDelay = 2000L, initialDelay = 6000L)
    public void scheduledTick() {
        synchronized (this) {
            tickLocked();
        }
    }

    private Map<String, Object> closeInternal(String instrument, String type, Double price, int qty, Quote q) {
        OpenPosition open = openOf(instrument);
        if (open == null) {
            throw new IllegalStateException("Открытой ручной позиции нет");
        }
        if (qty != open.qty()) {
            throw new IllegalArgumentException("Закрытие только всем объёмом: " + open.qty());
        }
        String closeSide = "BUY".equals(open.side()) ? "SELL" : "BUY";
        double px;
        if ("LIMIT".equals(type)) {
            double limit = requirePrice(price);
            if (!limitMarketable(closeSide, limit, q)) {
                throw new IllegalStateException("Лимит закрытия ещё не исполним. Для выхода используйте рынок.");
            }
            px = marketPrice(closeSide, q);
        } else {
            px = marketPrice(closeSide, q);
        }
        recordClose(open, px, "MANUAL_CLOSE");
        List<OpenPosition> next = new ArrayList<>();
        for (OpenPosition p : data.open()) {
            if (!instrument.equalsIgnoreCase(p.instrument())) {
                next.add(p);
            }
        }
        data = new BookFile(now(), data.working(), next);
        save();
        return view(instrument);
    }

    private void tickLocked() {
        if (data.working().isEmpty()) {
            return;
        }
        List<WorkingOrder> still = new ArrayList<>();
        List<OpenPosition> open = new ArrayList<>(data.open());
        boolean changed = false;
        for (WorkingOrder w : data.working()) {
            if (autoOn(w.instrument())) {
                still.add(w);
                continue;
            }
            Quote q = quote(w.instrument());
            if (q == null || !limitMarketable(w.side(), w.price(), q)) {
                still.add(w);
                continue;
            }
            if (open.stream().anyMatch(p -> w.instrument().equalsIgnoreCase(p.instrument()))) {
                still.add(w);
                continue;
            }
            double px = marketPrice(w.side(), q);
            // Resting limit fills at its own price once the book trades through it.
            if (("BUY".equals(w.side()) && px > w.price()) || ("SELL".equals(w.side()) && px < w.price())) {
                px = w.price();
            }
            open.add(new OpenPosition(
                    w.id(),
                    w.instrument(),
                    w.playbook(),
                    w.side(),
                    w.qty(),
                    roundPx(w.price()),
                    now()
            ));
            changed = true;
            log.info("Manual paper fill {} {} {} @ {}", w.side(), w.qty(), w.instrument(), w.price());
        }
        if (changed) {
            data = new BookFile(now(), still, open);
            save();
        }
    }

    private void openPosition(String instrument, String playbook, String side, int qty, double px) {
        List<OpenPosition> next = new ArrayList<>(data.open());
        next.add(new OpenPosition(
                "manual-" + UUID.randomUUID(),
                instrument,
                playbook,
                side,
                qty,
                roundPx(px),
                now()
        ));
        data = new BookFile(now(), data.working(), next);
        save();
        log.info("Manual paper OPEN {} {} {} @ {}", side, qty, instrument, px);
    }

    private void recordClose(OpenPosition open, double exit, String reason) {
        TrendInstrumentSpec spec = TrendInstrumentCatalog.specFor(open.instrument());
        double point = spec.pointSize() > 0 ? spec.pointSize() : 0.01;
        double rub = spec.rubPerPoint();
        double pts = (exit - open.entryPrice()) / point;
        double signed = "BUY".equals(open.side()) ? pts : -pts;
        double pnl = signed * open.qty() * rub;
        String closed = now();
        journal.record(new TrendPaperJournalService.Trade(
                open.id(),
                open.instrument(),
                open.side(),
                "MANUAL",
                "SANDBOX_MANUAL",
                open.qty(),
                open.qty(),
                open.entryPrice(),
                roundPx(exit),
                null,
                null,
                null,
                open.openedAt(),
                closed,
                reason,
                Math.round(pnl * 100.0) / 100.0,
                "playbook=" + open.playbook() + " · ручной пульт · песочница"
        ));
    }

    private Map<String, Object> view(String instrument) {
        String id = instrument == null ? "" : instrument.trim().toUpperCase(Locale.ROOT);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("delivery", "SANDBOX_MANUAL");
        m.put("broker", false);
        m.put("instrument", id);
        m.put("manualAllowed", id.isBlank() || !autoOn(id));
        WorkingOrder w = id.isBlank() ? null : workingOf(id);
        OpenPosition p = id.isBlank() ? null : openOf(id);
        m.put("working", w);
        m.put("open", p);
        Quote q = id.isBlank() ? null : quote(id);
        if (q != null) {
            m.put("bid", q.bid() > 0 ? q.bid() : null);
            m.put("ask", q.ask() > 0 ? q.ask() : null);
            m.put("last", q.last() > 0 ? q.last() : null);
        }
        if (p != null && q != null) {
            double mark = q.last() > 0 ? q.last() : ("BUY".equals(p.side()) ? q.bid() : q.ask());
            if (mark > 0) {
                TrendInstrumentSpec spec = TrendInstrumentCatalog.specFor(p.instrument());
                double pts = (mark - p.entryPrice()) / spec.pointSize();
                double signed = "BUY".equals(p.side()) ? pts : -pts;
                m.put("unrealizedRub", Math.round(signed * p.qty() * spec.rubPerPoint() * 100.0) / 100.0);
            }
        }
        return m;
    }

    private void assertManualLane(String instrument) {
        if (autoOn(instrument)) {
            throw new IllegalStateException("Пульт доступен, когда тумблер стоит на Ручная");
        }
    }

    private boolean autoOn(String instrument) {
        if (instrument != null && com.moex.trinity.marketdata.MiniOilTicker.isMini(instrument)) {
            return settings.brmAutoExecution();
        }
        return settings.autoExecution();
    }

    private static String playbookFor(String instrument) {
        return com.moex.trinity.marketdata.MiniOilTicker.isMini(instrument) ? "retail-brm-m5" : "levels-profile-br-m5";
    }

    private static String normalizeInstrument(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new IllegalArgumentException("Нужен инструмент");
        }
        String id = raw.trim().toUpperCase(Locale.ROOT);
        if (com.moex.trinity.marketdata.MiniOilTicker.isMini(id)) {
            return com.moex.trinity.marketdata.MiniOilTicker.brokerTicker(id);
        }
        if (com.moex.trinity.marketdata.MiniOilTicker.isFamilyAlias(id) || !id.startsWith("BR")) {
            throw new IllegalArgumentException("Пульт только для BR и BRM");
        }
        return id;
    }

    private static String normalizeSide(String raw) {
        String s = raw == null ? "" : raw.trim().toUpperCase(Locale.ROOT);
        if ("BUY".equals(s) || "LONG".equals(s)) {
            return "BUY";
        }
        if ("SELL".equals(s) || "SHORT".equals(s)) {
            return "SELL";
        }
        throw new IllegalArgumentException("Сторона: покупка или продажа");
    }

    private static String normalizeType(String raw) {
        String s = raw == null ? "" : raw.trim().toUpperCase(Locale.ROOT);
        if ("MARKET".equals(s) || "LIMIT".equals(s)) {
            return s;
        }
        throw new IllegalArgumentException("Тип: лимит или рынок");
    }

    private static double requirePrice(Double price) {
        if (price == null || !Double.isFinite(price) || price <= 0) {
            throw new IllegalArgumentException("Нужна цена лимита");
        }
        return price;
    }

    static boolean limitMarketable(String side, double limit, Quote q) {
        if (q == null) {
            return false;
        }
        if ("BUY".equals(side)) {
            if (q.ask() > 0) {
                return q.ask() <= limit + 1e-9;
            }
            return q.last() > 0 && q.last() <= limit + 1e-9;
        }
        if (q.bid() > 0) {
            return q.bid() >= limit - 1e-9;
        }
        return q.last() > 0 && q.last() >= limit - 1e-9;
    }

    static double marketPrice(String side, Quote q) {
        if ("BUY".equals(side)) {
            if (q.ask() > 0) {
                return q.ask();
            }
            if (q.last() > 0) {
                return q.last();
            }
        } else {
            if (q.bid() > 0) {
                return q.bid();
            }
            if (q.last() > 0) {
                return q.last();
            }
        }
        throw new IllegalStateException("Нет цены исполнения");
    }

    private Quote quote(String instrument) {
        if (quotes != null) {
            return quotes.quote(instrument);
        }
        MarketDataResearchService md = marketData == null ? null : marketData.getIfAvailable();
        if (md == null) {
            return null;
        }
        Optional<DomBook> book = md.resolveBookLocal(instrument);
        if (book.isEmpty()) {
            return null;
        }
        DomBook b = book.get();
        double bid = b.bestBid();
        double ask = b.bestAsk();
        double last = 0;
        return new Quote(
                Double.isFinite(bid) ? bid : 0,
                Double.isFinite(ask) ? ask : 0,
                last
        );
    }

    private WorkingOrder workingOf(String instrument) {
        for (WorkingOrder w : data.working()) {
            if (instrument.equalsIgnoreCase(w.instrument())) {
                return w;
            }
        }
        return null;
    }

    private OpenPosition openOf(String instrument) {
        for (OpenPosition p : data.open()) {
            if (instrument.equalsIgnoreCase(p.instrument())) {
                return p;
            }
        }
        return null;
    }

    private static boolean sameSide(String a, String b) {
        return a != null && a.equalsIgnoreCase(b);
    }

    private static String now() {
        return LocalDateTime.now(MSK).withNano(0).toString();
    }

    private static double roundPx(double px) {
        return Math.round(px * 100.0) / 100.0;
    }

    private void load() {
        try {
            if (!Files.isRegularFile(bookFile)) {
                data = BookFile.empty();
                return;
            }
            BookFile loaded = mapper.readValue(bookFile.toFile(), BookFile.class);
            data = loaded == null ? BookFile.empty() : new BookFile(
                    loaded.updatedAt(),
                    loaded.working() == null ? List.of() : List.copyOf(loaded.working()),
                    loaded.open() == null ? List.of() : List.copyOf(loaded.open())
            );
        } catch (Exception ex) {
            log.warn("Manual paper book unreadable: {}", ex.toString());
            data = BookFile.empty();
        }
    }

    private void save() {
        try {
            Path parent = bookFile.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            mapper.writerWithDefaultPrettyPrinter().writeValue(bookFile.toFile(), data);
        } catch (Exception ex) {
            throw new IllegalStateException("Не удалось записать ручной paper-журнал", ex);
        }
    }
}
