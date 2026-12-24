#!/usr/bin/env python3
"""Put public desktop settings into the application jar before packaging.

Included:
  desktop/cabinet-login.properties — Supabase project URL and public anon key for cabinet login.
  desktop/update-url.txt — address of the signed update manifest, from TRINITY_DESKTOP_UPDATE_URL.
  desktop/lessons-url.txt — address of the signed robot-lesson manifest, from TRINITY_DESKTOP_LESSONS_URL.
  desktop/lessons/*.json — current robot lesson books, installed only if the user asks to download them.

The JWT secret, unlock value and operator password are never copied.
"""
from __future__ import annotations

import os
import sys
import zipfile
from pathlib import Path


def read_public_cabinet(local: Path) -> tuple[str, str]:
    url = os.environ.get("SUPABASE_URL", "").strip()
    anon = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    if not local.is_file():
        return url, anon
    in_supabase = False
    supabase_indent = -1
    for line in local.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip())
        if stripped == "supabase:":
            in_supabase = True
            supabase_indent = indent
            continue
        if in_supabase and indent <= supabase_indent:
            in_supabase = False
        if not in_supabase:
            continue
        key, _, value = stripped.partition(":")
        value = value.strip().strip('"').strip("'")
        if key == "url" and not url:
            url = value
        elif key == "anon-key" and not anon:
            anon = value
    return url, anon


def replace_entries(jar: Path, entries: dict[str, str]) -> None:
    tmp = jar.with_suffix(".jar.tmp")
    names = {"BOOT-INF/classes/" + name for name in entries}
    with zipfile.ZipFile(jar, "r") as src, zipfile.ZipFile(tmp, "w") as dst:
        for info in src.infolist():
            if info.filename in names:
                continue
            dst.writestr(info, src.read(info.filename))
        for name, text in entries.items():
            dst.writestr("BOOT-INF/classes/" + name, text)
    tmp.replace(jar)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: embed-desktop-config.py <trinity-app.jar>")
    jar = Path(sys.argv[1])
    root = Path(__file__).resolve().parents[2]
    url, anon = read_public_cabinet(root / "application-local.yml")
    entries = {}
    if url:
        entries["desktop/cabinet-login.properties"] = f"url={url}\nanon-key={anon}\n"
        print("Вход через кабинет: публичные настройки добавлены в приложение.")
    else:
        print("Вход через кабинет: адрес Supabase не найден, настройки входа не добавлены.")
    update_url = os.environ.get("TRINITY_DESKTOP_UPDATE_URL", "").strip()
    if update_url:
        entries["desktop/update-url.txt"] = update_url + "\n"
        print(f"Адрес обновлений: {update_url}")
    else:
        print("Адрес обновлений не задан: TRINITY_DESKTOP_UPDATE_URL пуст. Проверка обновлений в этой сборке выключена.")
    lessons_url = os.environ.get("TRINITY_DESKTOP_LESSONS_URL", "").strip()
    if lessons_url:
        entries["desktop/lessons-url.txt"] = lessons_url + "\n"
        print(f"Адрес уроков: {lessons_url}")
    upload_url = os.environ.get("TRINITY_DESKTOP_LESSONS_UPLOAD_URL", "").strip()
    upload_token = os.environ.get("TRINITY_DESKTOP_LESSONS_UPLOAD_TOKEN", "").strip()
    if upload_url and upload_token:
        entries["desktop/lessons-upload-url.txt"] = upload_url + "\n"
        entries["desktop/lessons-upload-token.txt"] = upload_token + "\n"
        print(f"Адрес передачи уроков: {upload_url}")
    else:
        print("Адрес передачи уроков не задан: закрытые уроки пользователей пока некуда отправлять.")
    lesson_dir = root / "data"
    lesson_names = (
        "trend-paper-voided-archive.json",
        "positional-h1-lessons.json",
        "investments-lessons.json",
    )
    missing = [name for name in lesson_names if not (lesson_dir / name).is_file()]
    if missing:
        print("Книги уроков не найдены: " + ", ".join(missing) + ". Кнопка скачивания возьмёт пакет по адресу уроков.")
    else:
        for name in lesson_names:
            entries["desktop/lessons/" + name] = (lesson_dir / name).read_text(encoding="utf-8")
        print("Книги уроков роботов добавлены в приложение.")
    if entries:
        replace_entries(jar, entries)


if __name__ == "__main__":
    main()
