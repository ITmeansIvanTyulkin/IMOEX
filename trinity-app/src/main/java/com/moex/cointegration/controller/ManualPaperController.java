package com.moex.cointegration.controller;

import com.moex.cointegration.service.ManualPaperBookService;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * Manual paper remote for Exclusive BR / BRM. Never routes to the broker.
 */
@RestController
@RequestMapping("/api/trend/manual")
@ConditionalOnProperty(prefix = "imoex.strategies.trend", name = "enabled", havingValue = "true")
public class ManualPaperController {

    private final ManualPaperBookService book;

    public ManualPaperController(ManualPaperBookService book) {
        this.book = book;
    }

    @GetMapping
    public Map<String, Object> snapshot(@RequestParam String instrument) {
        return book.snapshot(instrument);
    }

    @PostMapping("/order")
    public ResponseEntity<?> order(@RequestBody ManualPaperBookService.OrderRequest req) {
        try {
            return ResponseEntity.ok(book.submit(req));
        } catch (IllegalArgumentException | IllegalStateException ex) {
            return ResponseEntity.badRequest().body(Map.of("error", "manual_order_rejected", "message", ex.getMessage()));
        }
    }

    @PostMapping("/cancel")
    public ResponseEntity<?> cancel(@RequestBody Map<String, String> body) {
        try {
            String instrument = body == null ? null : body.get("instrument");
            return ResponseEntity.ok(book.cancel(instrument));
        } catch (IllegalArgumentException | IllegalStateException ex) {
            return ResponseEntity.badRequest().body(Map.of("error", "manual_cancel_rejected", "message", ex.getMessage()));
        }
    }

    @PostMapping("/close")
    public ResponseEntity<?> close(@RequestBody Map<String, String> body) {
        try {
            String instrument = body == null ? null : body.get("instrument");
            return ResponseEntity.ok(book.close(instrument));
        } catch (IllegalArgumentException | IllegalStateException ex) {
            return ResponseEntity.badRequest().body(Map.of("error", "manual_close_rejected", "message", ex.getMessage()));
        }
    }
}
