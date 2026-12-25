package com.moex.cointegration.controller;

import com.moex.cointegration.service.MoexMaterialNoticeService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Launch notices from MOEX news and trading. The desk closes them only after «Ознакомлен». */
@RestController
@RequestMapping("/api/market/notices")
public class MoexMaterialNoticeController {

    private final MoexMaterialNoticeService notices;

    public MoexMaterialNoticeController(MoexMaterialNoticeService notices) {
        this.notices = notices;
    }

    @GetMapping
    public Map<String, Object> status() {
        return notices.status();
    }

    @PostMapping("/ack")
    public Map<String, Object> acknowledge(@RequestBody(required = false) Map<String, Object> body) {
        List<String> ids = new ArrayList<>();
        Object raw = body == null ? null : body.get("ids");
        if (raw instanceof List<?> list) {
            for (Object item : list) {
                if (item != null) {
                    ids.add(String.valueOf(item));
                }
            }
        }
        return notices.acknowledge(ids);
    }
}
