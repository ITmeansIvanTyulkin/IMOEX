#!/bin/bash
# Build the macOS desktop application TRINITY.app and a disk image for download.
# Usage: scripts/desktop/build-macos.sh [version]
# Optional code signing: TRINITY_MAC_SIGN_IDENTITY="Developer ID Application: ..."
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${1:-1.0.0}"
OUT="$ROOT/dist/desktop/macos"
JAR="$ROOT/trinity-app/target/trinity-app-1.0.0-SNAPSHOT.jar"

cd "$ROOT"
mvn -q -o -DskipTests -pl trinity-app -am package

rm -rf "$OUT"
mkdir -p "$OUT/input"
cp "$JAR" "$OUT/input/trinity-app.jar"

# Public cabinet login settings and the update manifest address travel inside the application.
# The JWT secret, unlock and operator password stay out of the package.
python3 "$ROOT/scripts/desktop/embed-desktop-config.py" "$OUT/input/trinity-app.jar"

ARGS=(
  --type app-image
  --name TRINITY
  --app-version "$VERSION"
  --input "$OUT/input"
  --main-jar trinity-app.jar
  --runtime-image "${TRINITY_RUNTIME_IMAGE:-${JAVA_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")}}"
  --main-class org.springframework.boot.loader.launch.PropertiesLauncher
  --java-options "-Dloader.main=com.moex.trinity.desktop.TrinityDesktopLauncher"
  --java-options '-Dtrinity.desktop.jar=$APPDIR/trinity-app.jar'
  --java-options "-Dtrinity.version=$VERSION"
  --java-options "-Xms512m"
  --java-options "-Xmx3072m"
  --java-options "-XX:+UseG1GC"
  --dest "$OUT"
  --mac-package-identifier com.trinity.desktop
)
if [ -n "${TRINITY_MAC_SIGN_IDENTITY:-}" ]; then
  ARGS+=(--mac-sign --mac-signing-key-user-name "$TRINITY_MAC_SIGN_IDENTITY")
fi
jpackage "${ARGS[@]}"

APP="$OUT/TRINITY.app"
if [ -n "${TRINITY_MAC_SIGN_IDENTITY:-}" ]; then
  codesign --verify --deep --strict "$APP"
  echo "Подпись macOS проверена: $TRINITY_MAC_SIGN_IDENTITY"
else
  echo "Приложение собрано без подписи Apple: переменная TRINITY_MAC_SIGN_IDENTITY не задана."
fi

STAGE="$OUT/dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "TRINITY" -srcfolder "$STAGE" -ov -format UDZO "$OUT/TRINITY-$VERSION-macos.dmg" >/dev/null
rm -rf "$STAGE"

ARCH="$(uname -m)"
[ "$ARCH" = "arm64" ] && ARCH="aarch64"
ditto -c -k --keepParent "$APP" "$OUT/TRINITY-$VERSION-macos-$ARCH.zip"
echo "Готово: $OUT/TRINITY-$VERSION-macos.dmg"
echo "Пакет обновления: $OUT/TRINITY-$VERSION-macos-$ARCH.zip"
