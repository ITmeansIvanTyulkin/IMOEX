package com.moex.trinity.marketdata;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BookSessionTrailTest {

    @Test
    void wallHeldPulledAndRefilled() {
        Instant t0 = Instant.parse("2026-12-19T08:00:00Z");
        Instant t1 = Instant.parse("2026-12-19T08:01:00Z");
        Instant t2 = Instant.parse("2026-12-19T08:02:00Z");
        Instant t3 = Instant.parse("2026-12-19T08:03:00Z");
        List<BookSessionTrail.Wall> walls = BookSessionTrail.fromBooks(List.of(
                book(t0, 120, 90),
                book(t1, 40, 90),
                book(t2, 110, 90),
                book(t3, 110, 0)
        ));
        BookSessionTrail.Wall bid = walls.stream()
                .filter(w -> "BID".equals(w.side()) && Math.abs(w.price() - 90.48) < 1e-6)
                .findFirst()
                .orElseThrow();
        assertEquals(BookSessionTrail.REFILL, bid.status());
        assertTrue(bid.refills() >= 1);
        assertEquals(110, bid.lastLots());
        BookSessionTrail.Wall ask = walls.stream()
                .filter(w -> "ASK".equals(w.side()) && Math.abs(w.price() - 90.49) < 1e-6)
                .findFirst()
                .orElseThrow();
        assertEquals(BookSessionTrail.PULLED, ask.status());
        assertEquals(0, ask.lastLots());
        assertEquals("L2", BookSessionTrail.toDto("BRF7", List.of(book(t0, 120, 90))).get("kind"));
    }

    private static DomBook book(Instant at, long bid, long ask) {
        List<DomBook.DomLevel> bids = bid > 0
                ? List.of(new DomBook.DomLevel(90.48, bid))
                : List.of();
        List<DomBook.DomLevel> asks = ask > 0
                ? List.of(new DomBook.DomLevel(90.49, ask))
                : List.of();
        return new DomBook("BRF7", 10, bids, asks, at, true);
    }
}
