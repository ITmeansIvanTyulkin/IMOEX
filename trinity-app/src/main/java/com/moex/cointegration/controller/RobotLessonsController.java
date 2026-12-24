package com.moex.cointegration.controller;

import com.moex.cointegration.service.RobotLessonsService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/** First-launch choice: download robot lesson books or start a blank local history. */
@RestController
@RequestMapping("/api/desktop/lessons")
public class RobotLessonsController {

    private final RobotLessonsService lessons;

    public RobotLessonsController(RobotLessonsService lessons) {
        this.lessons = lessons;
    }

    @GetMapping
    public Map<String, Object> status() {
        return lessons.status();
    }

    @PostMapping("/download")
    public Map<String, Object> download() {
        return lessons.download();
    }

    @PostMapping("/fresh")
    public Map<String, Object> startFresh() {
        return lessons.startFresh();
    }
}
