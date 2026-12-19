package com.moex.trinity.marketdata;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * L2 book-change tape from aggregated snapshots (price + lots).
 * Not MBO: no order ids, no queue position.
 */
public final class BookChangeTape {

    public static final String KIND_APPEARED = "APPEARED";
    public static final String KIND_HELD = "HELD";
    public static final String KIND_PULLED = "PULLED";
    public static final String KIND_REFILL = "REFILL";

    private static final long HELD_MIN_LOTS = 20L;
    private static final int HELD_CAP = 4;
    private static final int EVENT_CAP = 48;

    private BookChangeTape() {
    }

    public record Change(
            Instant at,
            String side,
            double price,
            String kind,
            long qtyBefore,
            long qtyAfter
    ) {
        public String labelRu() {
            return switch (kind) {
                case KIND_APPEARED -> "появилось";
                case KIND_HELD -> "держится";
                case KIND_PULLED -> "сняли";
                case KIND_REFILL -> "пополнили";
                default -> kind;
            };
        }

        public Map<String, Object> toDto() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("at", at == null ? null : at.toString());
            m.put("side", side);
            m.put("price", price);
            m.put("kind", kind);
            m.put("qtyBefore", qtyBefore);
            m.put("qtyAfter", qtyAfter);
            m.put("labelRu", labelRu());
            return m;
        }
    }

    public static List<Change> fromRing(List<DomBook> ring) {
        if (ring == null || ring.size() < 2) {
            return List.of();
        }
        List<DomBook> books = new ArrayList<>();
        for (DomBook b : ring) {
            if (b != null && !b.emptyLevels()) {
                books.add(b);
            }
        }
        if (books.size() < 2) {
            return List.of();
        }
        List<Change> events = new ArrayList<>();
        Map<String, Long> prevBid = qtyMap(books.get(0).bids());
        Map<String, Long> prevAsk = qtyMap(books.get(0).asks());
        Map<String, Boolean> dropped = new LinkedHashMap<>();
        for (int i = 1; i < books.size(); i++) {
            DomBook now = books.get(i);
            Instant at = now.asOf() != null ? now.asOf() : Instant.EPOCH;
            Map<String, Long> bid = qtyMap(now.bids());
            Map<String, Long> ask = qtyMap(now.asks());
            diffSide(events, dropped, at, "BID", prevBid, bid);
            diffSide(events, dropped, at, "ASK", prevAsk, ask);
            prevBid = bid;
            prevAsk = ask;
        }
        events.addAll(heldWalls(books.get(0), books.get(books.size() - 1)));
        events.sort(Comparator.comparing((Change c) -> c.at() == null ? Instant.EPOCH : c.at()).reversed());
        if (events.size() > EVENT_CAP) {
            return List.copyOf(events.subList(0, EVENT_CAP));
        }
        return List.copyOf(events);
    }

    public static Map<String, Object> toDto(String instrumentId, List<DomBook> ring) {
        List<Change> changes = fromRing(ring);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("instrumentId", instrumentId == null ? "" : instrumentId);
        out.put("kind", "L2");
        out.put("note", "Агрегированный стакан T-Invest: цена и лоты. Это не MBO и не номер заявки.");
        int samples = ring == null ? 0 : ring.size();
        out.put("samples", samples);
        Instant asOf = null;
        if (ring != null) {
            for (int i = ring.size() - 1; i >= 0; i--) {
                DomBook b = ring.get(i);
                if (b != null && b.asOf() != null) {
                    asOf = b.asOf();
                    break;
                }
            }
        }
        out.put("asOf", asOf == null ? null : asOf.toString());
        out.put("changes", changes.stream().map(Change::toDto).toList());
        return out;
    }

    private static void diffSide(
            List<Change> events,
            Map<String, Boolean> dropped,
            Instant at,
            String side,
            Map<String, Long> prev,
            Map<String, Long> now
    ) {
        for (Map.Entry<String, Long> e : now.entrySet()) {
            long q1 = e.getValue() == null ? 0L : e.getValue();
            long q0 = prev.getOrDefault(e.getKey(), 0L);
            if (q0 <= 0 && q1 > 0) {
                events.add(new Change(at, side, parsePx(e.getKey()), KIND_APPEARED, 0L, q1));
            } else if (q1 > q0 && q0 > 0 && significant(q0, q1 - q0)) {
                events.add(new Change(at, side, parsePx(e.getKey()), KIND_REFILL, q0, q1));
                dropped.remove(side + "|" + e.getKey());
            } else if (q0 > q1 && q1 > 0 && significant(q0, q0 - q1)) {
                events.add(new Change(at, side, parsePx(e.getKey()), KIND_PULLED, q0, q1));
                dropped.put(side + "|" + e.getKey(), true);
            }
        }
        for (Map.Entry<String, Long> e : prev.entrySet()) {
            long q0 = e.getValue() == null ? 0L : e.getValue();
            long q1 = now.getOrDefault(e.getKey(), 0L);
            if (q0 > 0 && q1 <= 0) {
                events.add(new Change(at, side, parsePx(e.getKey()), KIND_PULLED, q0, 0L));
                dropped.put(side + "|" + e.getKey(), true);
            }
        }
    }

    private static List<Change> heldWalls(DomBook first, DomBook last) {
        List<Change> held = new ArrayList<>();
        held.addAll(heldSide(first, last, "BID", first.bids(), last.bids()));
        held.addAll(heldSide(first, last, "ASK", first.asks(), last.asks()));
        held.sort(Comparator.comparingLong(Change::qtyAfter).reversed());
        if (held.size() > HELD_CAP) {
            return held.subList(0, HELD_CAP);
        }
        return held;
    }

    private static List<Change> heldSide(
            DomBook first,
            DomBook last,
            String side,
            List<DomBook.DomLevel> thenLv,
            List<DomBook.DomLevel> nowLv
    ) {
        Map<String, Long> then = qtyMap(thenLv);
        Map<String, Long> now = qtyMap(nowLv);
        Instant at = last.asOf() != null ? last.asOf() : first.asOf();
        List<Change> out = new ArrayList<>();
        for (Map.Entry<String, Long> e : now.entrySet()) {
            long q1 = e.getValue() == null ? 0L : e.getValue();
            long q0 = then.getOrDefault(e.getKey(), 0L);
            if (q0 < HELD_MIN_LOTS || q1 < HELD_MIN_LOTS) {
                continue;
            }
            long base = Math.max(q0, 1L);
            if (Math.abs(q1 - q0) * 100.0 / base > 15.0) {
                continue;
            }
            out.add(new Change(at, side, parsePx(e.getKey()), KIND_HELD, q0, q1));
        }
        return out;
    }

    private static boolean significant(long prev, long delta) {
        long floor = Math.max(5L, Math.round(prev * 0.2));
        return delta >= floor;
    }

    private static Map<String, Long> qtyMap(List<DomBook.DomLevel> levels) {
        Map<String, Long> out = new LinkedHashMap<>();
        if (levels == null) {
            return out;
        }
        for (DomBook.DomLevel lv : levels) {
            if (lv == null || !(lv.price() > 0) || lv.quantityLots() <= 0) {
                continue;
            }
            String key = pxKey(lv.price());
            out.merge(key, lv.quantityLots(), Long::sum);
        }
        return out;
    }

    static String pxKey(double price) {
        return String.format(Locale.ROOT, "%.4f", price);
    }

    private static double parsePx(String key) {
        try {
            return Double.parseDouble(key);
        } catch (Exception ex) {
            return Double.NaN;
        }
    }
}
