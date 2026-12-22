package com.moex.cointegration.controller;

import com.moex.cointegration.service.DesktopUpdateService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/** Update status of the installed desktop application. Installation starts only from the update button. */
@RestController
@RequestMapping("/api/desktop/update")
public class DesktopUpdateController {

    private final DesktopUpdateService updates;

    public DesktopUpdateController(DesktopUpdateService updates) {
        this.updates = updates;
    }

    @GetMapping
    public Map<String, Object> status() {
        return updates.status();
    }

    @PostMapping("/install")
    public Map<String, Object> install() {
        return updates.install();
    }
}
