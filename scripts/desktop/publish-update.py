#!/usr/bin/env python3
"""Create a signed update manifest for the desktop application.

The private key stays outside the repository, by default in
~/.trinity-release/update-signing-key.pem. The application contains only the public key
and rejects a manifest or package whose signature does not match.

Example:
  python3 scripts/desktop/publish-update.py --version 1.0.1 \
    --note "Добавлена память рынка на позиционном столе" \
    --base-url https://example.com/trinity/updates \
    --package macos-aarch64=dist/desktop/macos/TRINITY-1.0.1-macos-aarch64.zip \
    --package windows-x86_64=dist/desktop/windows/TRINITY-1.0.1-windows-x86_64.zip \
    --out dist/desktop/updates
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import shutil
import subprocess
from pathlib import Path


def sign(key: Path, source: Path, target: Path) -> None:
    raw = target.with_suffix(target.suffix + ".raw")
    subprocess.run(
        ["openssl", "pkeyutl", "-sign", "-inkey", str(key), "-rawin", "-in", str(source), "-out", str(raw)],
        check=True,
    )
    target.write_text(base64.b64encode(raw.read_bytes()).decode() + "\n")
    raw.unlink()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--note", action="append", default=[])
    parser.add_argument("--base-url", required=True, help="HTTPS folder where the packages will be published")
    parser.add_argument("--package", action="append", required=True, help="platform=path, e.g. macos-aarch64=file.zip")
    parser.add_argument("--out", required=True)
    parser.add_argument("--key", default=str(Path.home() / ".trinity-release" / "update-signing-key.pem"))
    args = parser.parse_args()

    key = Path(args.key).expanduser()
    if not key.is_file():
        raise SystemExit(f"Нет ключа подписи: {key}")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    platforms = {}
    for item in args.package:
        platform, _, path = item.partition("=")
        src = Path(path)
        if not src.is_file():
            raise SystemExit(f"Нет пакета: {src}")
        dst = out / src.name
        if src.resolve() != dst.resolve():
            shutil.copy2(src, dst)
        digest = hashlib.sha256(dst.read_bytes()).hexdigest()
        sig_file = out / (src.name + ".sig")
        sign(key, dst, sig_file)
        platforms[platform] = {
            "url": args.base_url.rstrip("/") + "/" + src.name,
            "sha256": digest,
            "signature": sig_file.read_text().strip(),
        }

    manifest = out / "manifest.json"
    manifest.write_text(json.dumps({
        "version": args.version,
        "notes": args.note,
        "platforms": platforms,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sign(key, manifest, out / "manifest.json.sig")
    print(f"Манифест: {manifest}")
    print(f"Подпись:  {out / 'manifest.json.sig'}")


if __name__ == "__main__":
    main()
