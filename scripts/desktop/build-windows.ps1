# Build the Windows desktop application TRINITY and an installer for download.
# Run on Windows: powershell -ExecutionPolicy Bypass -File scripts\desktop\build-windows.ps1 -Version 1.0.0
# Installer type exe needs WiX Toolset. Without WiX the script builds an app image and a zip.
param(
  [string]$Version = "1.0.0"
)
$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$Out = Join-Path $Root "dist\desktop\windows"
$Jar = Join-Path $Root "trinity-app\target\trinity-app-1.0.0-SNAPSHOT.jar"

Set-Location $Root
& mvn -q -o -DskipTests -pl trinity-app -am package
if ($LASTEXITCODE -ne 0) { throw "Сборка приложения не удалась" }

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
$InputDir = Join-Path $Out "input"
New-Item -ItemType Directory -Force -Path $InputDir | Out-Null
Copy-Item $Jar (Join-Path $InputDir "trinity-app.jar")

# Public cabinet login settings and the update manifest address travel inside the application.
# The JWT secret, unlock and operator password stay out of the package.
python (Join-Path $Root "scripts\desktop\embed-desktop-config.py") (Join-Path $InputDir "trinity-app.jar")
if ($LASTEXITCODE -ne 0) { throw "Не удалось добавить настройки установленного приложения" }

$Common = @(
  "--name", "TRINITY",
  "--app-version", $Version,
  "--input", $InputDir,
  "--main-jar", "trinity-app.jar",
  "--runtime-image", $(if ($env:TRINITY_RUNTIME_IMAGE) { $env:TRINITY_RUNTIME_IMAGE } else { $env:JAVA_HOME }),
  "--main-class", "org.springframework.boot.loader.launch.PropertiesLauncher",
  "--java-options", "-Dloader.main=com.moex.trinity.desktop.TrinityDesktopLauncher",
  "--java-options", '-Dtrinity.desktop.jar=$APPDIR/trinity-app.jar',
  "--java-options", "-Dtrinity.version=$Version",
  "--java-options", "-Xms512m",
  "--java-options", "-Xmx3072m",
  "--java-options", "-XX:+UseG1GC",
  "--dest", $Out
)

& jpackage --type app-image @Common
if ($LASTEXITCODE -ne 0) { throw "jpackage app-image не удался" }

$AppDir = Join-Path $Out "TRINITY"
$Arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "aarch64" } else { "x86_64" }
$Zip = Join-Path $Out "TRINITY-$Version-windows-$Arch.zip"
Compress-Archive -Path $AppDir -DestinationPath $Zip -Force

if (Get-Command candle.exe -ErrorAction SilentlyContinue) {
  $InstallerArgs = @("--type", "exe", "--win-menu", "--win-shortcut", "--win-dir-chooser", "--win-per-user-install") + $Common
  & jpackage @InstallerArgs
  if ($LASTEXITCODE -ne 0) { throw "jpackage exe не удался" }
  if ($env:TRINITY_WIN_SIGN_CERT) {
    Get-ChildItem $Out -Filter *.exe | ForEach-Object {
      & signtool sign /f $env:TRINITY_WIN_SIGN_CERT /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $_.FullName
    }
    Write-Host "Установщик Windows подписан."
  } else {
    Write-Host "Установщик собран без подписи Windows: переменная TRINITY_WIN_SIGN_CERT не задана."
  }
} else {
  Write-Host "WiX не найден: собран образ приложения и zip. Для установщика exe установите WiX Toolset."
}

Write-Host "Пакет обновления: $Zip"
