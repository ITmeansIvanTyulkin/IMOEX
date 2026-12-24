package com.moex.cointegration.controller;

import com.moex.cointegration.service.LessonInboxService;
import com.moex.cointegration.service.LessonShareService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/** Consent and transfer of closed robot lessons, plus operator review of incoming rows. */
@RestController
public class LessonShareController {

    private final LessonShareService share;
    private final LessonInboxService inbox;

    public LessonShareController(LessonShareService share, LessonInboxService inbox) {
        this.share = share;
        this.inbox = inbox;
    }

    @GetMapping("/api/desktop/lessons/share")
    public Map<String, Object> shareStatus() {
        return share.status();
    }

    @PostMapping("/api/desktop/lessons/share")
    public Map<String, Object> shareDecide(@RequestBody Map<String, Object> body) {
        boolean allow = body != null && Boolean.TRUE.equals(body.get("allowed"));
        return share.decide(allow);
    }

    @PostMapping("/api/lessons/inbox")
    public ResponseEntity<Map<String, Object>> receive(
            @RequestHeader(value = "X-Trinity-Lessons-Token", required = false) String token,
            @RequestBody Map<String, Object> body
    ) {
        if (!inbox.tokenMatches(token)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("ok", false));
        }
        return ResponseEntity.ok(inbox.receive(body));
    }

    @GetMapping("/api/lessons/review")
    public Map<String, Object> pending() {
        return inbox.pending();
    }

    @PostMapping("/api/lessons/review")
    public Map<String, Object> decide(@RequestBody Map<String, Object> body) {
        String book = body == null ? "" : String.valueOf(body.getOrDefault("book", ""));
        String fingerprint = body == null ? "" : String.valueOf(body.getOrDefault("fingerprint", ""));
        boolean approve = body != null && Boolean.TRUE.equals(body.get("approve"));
        return inbox.decide(book, fingerprint, approve);
    }
}
