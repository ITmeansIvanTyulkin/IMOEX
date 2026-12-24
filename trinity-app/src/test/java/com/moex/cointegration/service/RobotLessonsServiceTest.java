package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Base64;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RobotLessonsServiceTest {

    @TempDir
    Path data;

    @Test
    void operatorDeskDoesNotOfferTheFirstLaunchChoice() {
        RobotLessonsService service = service(false, "");
        Map<String, Object> status = service.status();
        assertEquals(false, status.get("offer"));
        assertEquals(false, status.get("desktop"));
    }

    @Test
    void freshHistoryLeavesLessonBooksAbsent() throws Exception {
        RobotLessonsService service = service(true, "");
        assertEquals(true, service.status().get("offer"));
        Map<String, Object> result = service.startFresh();
        assertEquals(true, result.get("ok"));
        assertEquals(false, service.status().get("offer"));
        assertEquals("fresh", service.status().get("choice"));
        for (String name : RobotLessonsService.BOOKS) {
            assertFalse(Files.exists(data.resolve(name)));
        }
    }

    @Test
    void downloadInstallsSignedLessonBooksAndKeepsJournalsOut() throws Exception {
        KeyPair keys = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        Path zip = data.resolve("robot-lessons.zip");
        writeZip(zip);
        String sha = sha256(zip);
        String pkgSig = sign(keys, Files.readAllBytes(zip));
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        String manifest = "{\"url\":\"http://127.0.0.1:" + server.getAddress().getPort()
                + "/robot-lessons.zip\",\"sha256\":\"" + sha + "\",\"signature\":\"" + pkgSig + "\"}";
        String manifestSig = sign(keys, manifest.getBytes(StandardCharsets.UTF_8));
        server.createContext("/lessons.json", exchange -> send(exchange, manifest.getBytes(StandardCharsets.UTF_8)));
        server.createContext("/lessons.json.sig", exchange -> send(exchange, manifestSig.getBytes(StandardCharsets.UTF_8)));
        server.createContext("/robot-lessons.zip", exchange -> send(exchange, Files.readAllBytes(zip)));
        server.start();
        try {
            String url = "http://127.0.0.1:" + server.getAddress().getPort() + "/lessons.json";
            RobotLessonsService service = new RobotLessonsService(
                    new ObjectMapper(), true, data.toString(), url, "", publicKey(keys));
            Map<String, Object> result = service.download();
            assertEquals(true, result.get("ok"));
            assertEquals("downloaded", service.status().get("choice"));
            assertTrue(Files.readString(data.resolve("trend-paper-voided-archive.json")).contains("\"trades\""));
            assertTrue(Files.readString(data.resolve("positional-h1-lessons.json")).contains("\"trades\""));
            assertTrue(Files.readString(data.resolve("investments-lessons.json")).contains("\"trades\""));
            assertFalse(Files.exists(data.resolve("trend-paper-journal.json")));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void lessonsUrlFollowsTheUpdateFolder() {
        assertEquals(
                "https://example.com/trinity/updates/lessons.json",
                RobotLessonsService.resolveLessonsUrl("", "https://example.com/trinity/updates/manifest.json"));
    }

    private RobotLessonsService service(boolean desktop, String lessonsUrl) {
        return new RobotLessonsService(new ObjectMapper(), desktop, data.toString(), lessonsUrl, "", "unused");
    }

    private static void writeZip(Path zip) throws Exception {
        try (ZipOutputStream out = new ZipOutputStream(Files.newOutputStream(zip))) {
            for (String name : RobotLessonsService.BOOKS) {
                out.putNextEntry(new ZipEntry(name));
                out.write("{\"trades\":[]}".getBytes(StandardCharsets.UTF_8));
                out.closeEntry();
            }
            out.putNextEntry(new ZipEntry("trend-paper-journal.json"));
            out.write("{\"trades\":[{\"id\":\"operator\"}]}".getBytes(StandardCharsets.UTF_8));
            out.closeEntry();
        }
    }

    private static String publicKey(KeyPair keys) {
        return Base64.getEncoder().encodeToString(keys.getPublic().getEncoded());
    }

    private static String sign(KeyPair keys, byte[] content) throws Exception {
        Signature signature = Signature.getInstance("Ed25519");
        signature.initSign(keys.getPrivate());
        signature.update(content);
        return Base64.getEncoder().encodeToString(signature.sign());
    }

    private static String sha256(Path file) throws Exception {
        return java.util.HexFormat.of().formatHex(
                java.security.MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(file)));
    }

    private static void send(com.sun.net.httpserver.HttpExchange exchange, byte[] body) throws java.io.IOException {
        exchange.sendResponseHeaders(200, body.length);
        exchange.getResponseBody().write(body);
        exchange.close();
    }
}
