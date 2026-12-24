#!/usr/bin/env python3
"""Pack the robot lesson books and sign the download manifest.

The books include the operator lessons and only those user lessons that were approved in review.
Pending inbox rows are not packed.

The private key stays outside the repository, by default in
~/.trinity-release/update-signing-key.pem. The application checks the same public key
as for application updates.

Example:
  python3 scripts/desktop/publish-lessons.py \
    --base-url https://example.com/trinity/updates \
    --out dist/desktop/updates
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import subprocess
import zipfile
from pathlib import Path

BOOKS = (
    "trend-paper-voided-archive.json",
    "positional-h1-lessons.json",
    "investments-lessons.json",
)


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
    parser.add_argument("--base-url", required=True, help="HTTPS folder where the lesson package will be published")
    parser.add_argument("--out", required=True)
    parser.add_argument("--data", default="")
    parser.add_argument("--key", default=str(Path.home() / ".trinity-release" / "update-signing-key.pem"))
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[2]
    data = Path(args.data) if args.data else root / "data"
    key = Path(args.key).expanduser()
    if not key.is_file():
        raise SystemExit(f"Нет ключа подписи: {key}")
    missing = [name for name in BOOKS if not (data / name).is_file()]
    if missing:
        raise SystemExit("Нет книг уроков: " + ", ".join(missing))

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    package = out / "robot-lessons.zip"
    with zipfile.ZipFile(package, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for name in BOOKS:
            zipped.write(data / name, name)
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    sig_file = out / "robot-lessons.zip.sig"
    sign(key, package, sig_file)

    manifest = out / "lessons.json"
    manifest.write_text(json.dumps({
        "url": args.base_url.rstrip("/") + "/robot-lessons.zip",
        "sha256": digest,
        "signature": sig_file.read_text().strip(),
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sign(key, manifest, out / "lessons.json.sig")
    print(f"Пакет:    {package}")
    print(f"Манифест: {manifest}")


if __name__ == "__main__":
    main()
