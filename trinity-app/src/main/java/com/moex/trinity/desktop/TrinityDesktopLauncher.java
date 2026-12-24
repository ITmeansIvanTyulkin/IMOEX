package com.moex.trinity.desktop;

import java.awt.Desktop;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Entry point of the installed TRINITY application for macOS and Windows.
 * Starts the local application in the user's data folder, then opens it in an application window.
 * User data stays outside the installation folder, so an update does not replace journals.
 */
public final class TrinityDesktopLauncher {

    private TrinityDesktopLauncher() {
    }

    public static void main(String[] args) throws Exception {
        Path dataDir = dataDir();
        Files.createDirectories(dataDir);
        Path lockFile = dataDir.resolve("desktop.lock");
        FileChannel channel = FileChannel.open(lockFile, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
        FileLock lock = channel.tryLock();
        Path portFile = dataDir.resolve("desktop.port");
        if (lock == null) {
            if (Files.isRegularFile(portFile)) {
                openWindow(dataDir, "http://127.0.0.1:" + Files.readString(portFile).trim() + "/view");
            }
            return;
        }

        int port = previousPort(portFile);
        if (port == 0) {
            port = freePort();
        }
        Files.writeString(portFile, Integer.toString(port));
        Path jar = applicationJar();
        Path installRoot = installRoot(jar);

        List<String> cmd = new ArrayList<>();
        cmd.add(javaExecutable());
        cmd.add("-Xms512m");
        cmd.add("-Xmx3072m");
        cmd.add("-XX:+UseG1GC");
        cmd.add("-Dspring.profiles.active=dev");
        cmd.add("-Dtrinity.desktop.enabled=true");
        cmd.add("-Dtrinity.desktop.data-dir=" + dataDir);
        String version = System.getProperty("trinity.version", "");
        if (!version.isBlank()) {
            cmd.add("-Dtrinity.version=" + version);
        }
        if (installRoot != null) {
            cmd.add("-Dtrinity.desktop.install-root=" + installRoot);
        }
        String updateUrl = System.getenv("TRINITY_DESKTOP_UPDATE_URL");
        if (updateUrl == null || updateUrl.isBlank()) {
            updateUrl = System.getenv("TRINITY_UPDATE_URL");
        }
        if (updateUrl == null || updateUrl.isBlank()) {
            updateUrl = readJarText(jar, "desktop/update-url.txt");
        }
        if (updateUrl != null && !updateUrl.isBlank() && !updateUrl.startsWith("#")) {
            cmd.add("-Dtrinity.desktop.update-url=" + updateUrl.trim());
        }
        String lessonsUrl = System.getenv("TRINITY_DESKTOP_LESSONS_URL");
        if (lessonsUrl == null || lessonsUrl.isBlank()) {
            lessonsUrl = readJarText(jar, "desktop/lessons-url.txt");
        }
        if ((lessonsUrl == null || lessonsUrl.isBlank()) && updateUrl != null && !updateUrl.isBlank() && !updateUrl.startsWith("#")) {
            int slash = updateUrl.trim().lastIndexOf('/');
            if (slash >= 0) {
                lessonsUrl = updateUrl.trim().substring(0, slash + 1) + "lessons.json";
            }
        }
        if (lessonsUrl != null && !lessonsUrl.isBlank() && !lessonsUrl.startsWith("#")) {
            cmd.add("-Dtrinity.desktop.lessons-url=" + lessonsUrl.trim());
        }
        String uploadUrl = System.getenv("TRINITY_DESKTOP_LESSONS_UPLOAD_URL");
        if (uploadUrl == null || uploadUrl.isBlank()) {
            uploadUrl = readJarText(jar, "desktop/lessons-upload-url.txt");
        }
        if (uploadUrl != null && !uploadUrl.isBlank() && !uploadUrl.startsWith("#")) {
            cmd.add("-Dtrinity.desktop.lessons-upload-url=" + uploadUrl.trim());
        }
        String uploadToken = System.getenv("TRINITY_DESKTOP_LESSONS_UPLOAD_TOKEN");
        if (uploadToken == null || uploadToken.isBlank()) {
            uploadToken = readJarText(jar, "desktop/lessons-upload-token.txt");
        }
        if (uploadToken != null && !uploadToken.isBlank() && !uploadToken.startsWith("#")) {
            cmd.add("-Dtrinity.desktop.lessons-upload-token=" + uploadToken.trim());
        }
        addCabinetLogin(cmd, jar);
        cmd.add("-Dtrinity.desktop.parent-pid=" + ProcessHandle.current().pid());
        // During an update the previous process must release the installation promptly.
        cmd.add("-Dspring.lifecycle.timeout-per-shutdown-phase=5s");
        Path trustStore = combinedTrustStore(dataDir);
        if (trustStore != null) {
            cmd.add("-Djavax.net.ssl.trustStore=" + trustStore);
            cmd.add("-Djavax.net.ssl.trustStorePassword=changeit");
        }
        cmd.add("-jar");
        cmd.add(jar.toString());
        cmd.add("--server.port=" + port);
        cmd.add("--server.address=127.0.0.1");

        // Journals and settings are resolved relative to the working directory.
        // Keep them in the user data folder so replacing the application leaves them intact.
        Path logs = dataDir.resolve("logs");
        Files.createDirectories(logs);
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(dataDir.toFile());
        pb.redirectErrorStream(true);
        pb.redirectOutput(ProcessBuilder.Redirect.appendTo(logs.resolve("trinity.log").toFile()));
        // A random local password keeps HTTP Basic closed when the installed copy has no operator password.
        // Users enter through the cabinet login with their email and password.
        if (!hasOperatorPassword(dataDir)) {
            byte[] random = new byte[32];
            new java.security.SecureRandom().nextBytes(random);
            String generated = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(random);
            int jarIndex = cmd.indexOf("-jar");
            cmd.add(jarIndex, "-Dimoex.auth.password=" + generated);
        }
        Process app = pb.start();

        String base = "http://127.0.0.1:" + port;
        if (waitUntilReady(base, app)) {
            openWindow(dataDir, base + "/view");
        }
        int code = app.waitFor();
        lock.release();
        channel.close();
        System.exit(code);
    }

    private static boolean hasOperatorPassword(Path dataDir) {
        String env = System.getenv("IMOEX_AUTH_PASSWORD");
        if (env != null && !env.isBlank()) {
            return true;
        }
        Path local = dataDir.resolve("application-local.yml");
        if (!Files.isRegularFile(local)) {
            return false;
        }
        try {
            boolean inAuth = false;
            int authIndent = -1;
            for (String line : Files.readAllLines(local)) {
                String trimmed = line.trim();
                if (trimmed.isEmpty() || trimmed.startsWith("#")) {
                    continue;
                }
                int indent = line.length() - line.stripLeading().length();
                if (trimmed.equals("auth:")) {
                    inAuth = true;
                    authIndent = indent;
                    continue;
                }
                if (inAuth && indent <= authIndent) {
                    inAuth = false;
                }
                if (inAuth && indent == authIndent + 2 && trimmed.startsWith("password:")) {
                    String value = trimmed.substring("password:".length()).trim().replace("\"", "").replace("'", "");
                    return !value.isBlank();
                }
            }
        } catch (IOException ignored) {
            return false;
        }
        return false;
    }

    private static String readJarText(Path jar, String entry) {
        if (jar == null || !Files.isRegularFile(jar)) {
            return "";
        }
        try (java.util.jar.JarFile file = new java.util.jar.JarFile(jar.toFile())) {
            java.util.zip.ZipEntry found = file.getEntry("BOOT-INF/classes/" + entry);
            if (found == null) {
                found = file.getEntry(entry);
            }
            if (found == null) {
                return "";
            }
            try (java.io.InputStream in = file.getInputStream(found)) {
                return new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8).trim();
            }
        } catch (IOException ex) {
            return "";
        }
    }

    /** Public cabinet address and anonymous key, so the installed application accepts the cabinet login. */
    private static void addCabinetLogin(List<String> cmd, Path jar) {
        String text = readJarText(jar, "desktop/cabinet-login.properties");
        String url = "";
        String anon = "";
        for (String line : text.split("\\R")) {
            String value = line.trim();
            if (value.startsWith("url=")) {
                url = value.substring(4).trim();
            } else if (value.startsWith("anon-key=")) {
                anon = value.substring("anon-key=".length()).trim();
            }
        }
        String envUrl = System.getenv("SUPABASE_URL");
        String envAnon = System.getenv("SUPABASE_ANON_KEY");
        if (envUrl != null && !envUrl.isBlank()) {
            url = envUrl.trim();
        }
        if (envAnon != null && !envAnon.isBlank()) {
            anon = envAnon.trim();
        }
        if (!url.isBlank()) {
            cmd.add("-Dimoex.auth.supabase.enabled=true");
            cmd.add("-Dimoex.auth.supabase.url=" + url);
            if (!anon.isBlank()) {
                cmd.add("-Dimoex.auth.supabase.anon-key=" + anon);
            }
        }
    }

    /**
     * Java's own trusted roots plus the roots trusted by the operating system.
     * MOEX uses a certificate issued by the Russian Trusted Root CA, which the operating system trusts
     * and the Java certificate list does not contain. Cabinet login keeps using the Java roots.
     */
    private static Path combinedTrustStore(Path dataDir) {
        try {
            java.security.KeyStore store = java.security.KeyStore.getInstance(java.security.KeyStore.getDefaultType());
            Path cacerts = Path.of(System.getProperty("java.home"), "lib", "security", "cacerts");
            if (!Files.isRegularFile(cacerts)) {
                cacerts = Path.of(System.getProperty("java.home"), "Contents", "Home", "lib", "security", "cacerts");
            }
            if (Files.isRegularFile(cacerts)) {
                try (java.io.InputStream in = Files.newInputStream(cacerts)) {
                    store.load(in, "changeit".toCharArray());
                }
            } else {
                store.load(null, null);
            }
            java.security.cert.CertificateFactory factory = java.security.cert.CertificateFactory.getInstance("X.509");
            int added = 0;
            if (isWindows()) {
                java.security.KeyStore windows = java.security.KeyStore.getInstance("Windows-ROOT");
                windows.load(null, null);
                var aliases = windows.aliases();
                while (aliases.hasMoreElements()) {
                    java.security.cert.Certificate cert = windows.getCertificate(aliases.nextElement());
                    if (cert != null) {
                        store.setCertificateEntry("windows-root-" + added++, cert);
                    }
                }
            } else if (System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("mac")) {
                for (String keychain : List.of(
                        "/System/Library/Keychains/SystemRootCertificates.keychain",
                        "/Library/Keychains/System.keychain")) {
                    if (!Files.isRegularFile(Path.of(keychain))) {
                        continue;
                    }
                    Process p = new ProcessBuilder("/usr/bin/security", "find-certificate", "-a", "-p", keychain).start();
                    byte[] pem = p.getInputStream().readAllBytes();
                    p.waitFor();
                    for (java.security.cert.Certificate cert : factory.generateCertificates(new java.io.ByteArrayInputStream(pem))) {
                        store.setCertificateEntry("macos-root-" + added++, cert);
                    }
                }
            }
            if (added == 0) {
                return null;
            }
            Path target = dataDir.resolve("desktop-truststore.jks");
            try (java.io.OutputStream out = Files.newOutputStream(target)) {
                store.store(out, "changeit".toCharArray());
            }
            return target;
        } catch (Exception ex) {
            return null;
        }
    }

    private static String javaExecutable() {
        Path home = Path.of(System.getProperty("java.home"));
        for (Path candidate : List.of(
                home.resolve("bin").resolve(isWindows() ? "java.exe" : "java"),
                home.resolve("Contents").resolve("Home").resolve("bin").resolve("java"))) {
            if (Files.isRegularFile(candidate)) {
                return candidate.toString();
            }
        }
        return "java";
    }

    static Path dataDir() {
        String override = System.getProperty("trinity.desktop.data-dir", System.getenv().getOrDefault("TRINITY_DATA_DIR", ""));
        if (override != null && !override.isBlank()) {
            return Path.of(override).toAbsolutePath();
        }
        String home = System.getProperty("user.home");
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        if (os.contains("mac")) {
            return Path.of(home, "Library", "Application Support", "TRINITY");
        }
        if (os.contains("win")) {
            String appData = System.getenv("APPDATA");
            return Path.of(appData == null || appData.isBlank() ? home : appData, "TRINITY");
        }
        return Path.of(home, ".trinity");
    }

    private static Path applicationJar() {
        String explicit = System.getProperty("trinity.desktop.jar", "");
        if (!explicit.isBlank()) {
            return Path.of(explicit).toAbsolutePath();
        }
        String appPath = System.getProperty("jpackage.app-path", "");
        if (!appPath.isBlank()) {
            Path launcher = Path.of(appPath).toAbsolutePath();
            Path dir = launcher.getParent();
            if (dir != null) {
                Path macJar = dir.getParent() == null ? null : dir.getParent().resolve("app").resolve("trinity-app.jar");
                Path winJar = dir.resolve("app").resolve("trinity-app.jar");
                if (macJar != null && Files.isRegularFile(macJar)) {
                    return macJar;
                }
                if (Files.isRegularFile(winJar)) {
                    return winJar;
                }
            }
        }
        try {
            Path self = Path.of(TrinityDesktopLauncher.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            if (Files.isRegularFile(self) && self.toString().endsWith(".jar")) {
                return self;
            }
        } catch (Exception ignored) {
            // fall through
        }
        return Path.of("trinity-app.jar").toAbsolutePath();
    }

    /** macOS: TRINITY.app/Contents/app/x.jar. Windows: TRINITY/app/x.jar. */
    static Path installRoot(Path jar) {
        Path appDir = jar.getParent();
        if (appDir == null) {
            return null;
        }
        Path contents = appDir.getParent();
        if (contents != null && "Contents".equals(String.valueOf(contents.getFileName()))) {
            return contents.getParent();
        }
        if ("app".equals(String.valueOf(appDir.getFileName()))) {
            return contents;
        }
        return null;
    }

    private static boolean isWindows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
    }

    /** Keep the address of the open window after an update restart, when that port is free again. */
    private static int previousPort(Path portFile) {
        try {
            if (!Files.isRegularFile(portFile)) {
                return 0;
            }
            int port = Integer.parseInt(Files.readString(portFile).trim());
            if (port < 1024 || port > 65535) {
                return 0;
            }
            for (int attempt = 0; attempt < 30; attempt++) {
                try (ServerSocket socket = new ServerSocket()) {
                    socket.setReuseAddress(true);
                    socket.bind(new InetSocketAddress("127.0.0.1", port));
                    return port;
                } catch (IOException ignored) {
                    Thread.sleep(500);
                }
            }
        } catch (Exception ignored) {
            // choose another free port
        }
        return 0;
    }

    private static int freePort() throws IOException {
        for (int port = 18080; port < 18120; port++) {
            try (ServerSocket socket = new ServerSocket()) {
                socket.setReuseAddress(false);
                socket.bind(new InetSocketAddress("127.0.0.1", port));
                return port;
            } catch (IOException ignored) {
                // next port
            }
        }
        try (ServerSocket socket = new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
            return socket.getLocalPort();
        }
    }

    private static boolean waitUntilReady(String base, Process app) throws InterruptedException {
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
        HttpRequest req = HttpRequest.newBuilder(URI.create(base + "/actuator/health")).timeout(Duration.ofSeconds(3)).GET().build();
        long deadline = System.currentTimeMillis() + 180_000;
        while (System.currentTimeMillis() < deadline && app.isAlive()) {
            try {
                HttpResponse<Void> res = client.send(req, HttpResponse.BodyHandlers.discarding());
                if (res.statusCode() == 200) {
                    return true;
                }
            } catch (Exception ignored) {
                // still starting
            }
            Thread.sleep(700);
        }
        return false;
    }

    private static void openWindow(Path dataDir, String url) {
        Path profile = dataDir.resolve("window");
        List<Path> browsers = new ArrayList<>();
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        if (os.contains("mac")) {
            browsers.add(Path.of("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
            browsers.add(Path.of("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"));
        } else if (os.contains("win")) {
            for (String env : List.of("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")) {
                String base = System.getenv(env);
                if (base == null) continue;
                browsers.add(Path.of(base, "Google", "Chrome", "Application", "chrome.exe"));
                browsers.add(Path.of(base, "Microsoft", "Edge", "Application", "msedge.exe"));
            }
        }
        for (Path browser : browsers) {
            if (Files.isRegularFile(browser)) {
                try {
                    new ProcessBuilder(browser.toString(), "--app=" + url,
                            "--user-data-dir=" + profile, "--no-first-run", "--window-size=1600,1000")
                            .start();
                    return;
                } catch (IOException ignored) {
                    // try next
                }
            }
        }
        try {
            if (Desktop.isDesktopSupported()) {
                Desktop.getDesktop().browse(URI.create(url));
            }
        } catch (Exception ignored) {
            // The local application keeps running; the address is in the log.
        }
    }
}
