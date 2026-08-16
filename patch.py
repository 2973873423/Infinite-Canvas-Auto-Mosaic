#!/usr/bin/env python3
"""Install, verify, or remove the Infinite Canvas face effects patch."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import sys
import uuid
from pathlib import Path


VERSION = "0.2.0"
PROJECT_ROOT = Path(__file__).resolve().parent
PAYLOAD_DIR = PROJECT_ROOT / "dist" / "face-mosaic"
PAGE_NAMES = ("canvas.html", "smart-canvas.html")

CSS_START = "<!-- IC_FACE_MOSAIC_CSS_START -->"
CSS_END = "<!-- IC_FACE_MOSAIC_CSS_END -->"
SCRIPT_START = "<!-- IC_FACE_MOSAIC_SCRIPT_START -->"
SCRIPT_END = "<!-- IC_FACE_MOSAIC_SCRIPT_END -->"


class PatchError(RuntimeError):
    pass


def _canvas_root(value: os.PathLike[str] | str) -> Path:
    root = Path(value).expanduser().resolve()
    if not (root / "main.py").is_file() or not (root / "static" / "canvas.html").is_file():
        raise PatchError(f"不是有效的 Infinite Canvas 目录：{root}")
    return root


def _page_paths(root: Path) -> list[Path]:
    return [root / "static" / name for name in PAGE_NAMES if (root / "static" / name).is_file()]


def _read_page(path: Path) -> tuple[str, str, bool]:
    raw = path.read_bytes()
    has_bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    newline = "\r\n" if b"\r\n" in raw else "\n"
    return text, newline, has_bom


def _write_page(path: Path, text: str, has_bom: bool) -> None:
    data = text.encode("utf-8")
    if has_bom:
        data = b"\xef\xbb\xbf" + data
    temp = path.with_name(f".{path.name}.face-mosaic-{uuid.uuid4().hex}.tmp")
    try:
        temp.write_bytes(data)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _remove_block(text: str, start: str, end: str) -> str:
    pattern = re.compile(
        rf"(?:\r?\n)?[ \t]*{re.escape(start)}\r?\n.*?\r?\n[ \t]*{re.escape(end)}(?:\r?\n)?",
        re.DOTALL,
    )
    return pattern.sub("", text)


def _inject_before(text: str, closing_tag: str, block: str) -> str:
    match = re.search(rf"</{closing_tag}\s*>", text, re.IGNORECASE)
    if not match:
        raise PatchError(f"页面缺少 </{closing_tag}>，无法安全注入补丁")
    return text[: match.start()] + block + text[match.start() :]


def _patched_page(text: str, newline: str) -> str:
    text = _remove_block(text, CSS_START, CSS_END)
    text = _remove_block(text, SCRIPT_START, SCRIPT_END)
    css = newline.join(
        (
            "",
            CSS_START,
            f'<link rel="stylesheet" href="/static/face-mosaic/face-mosaic.css?v={VERSION}">',
            CSS_END,
            "",
        )
    )
    script = newline.join(
        (
            "",
            SCRIPT_START,
            f'<script type="module" src="/static/face-mosaic/face-mosaic.js?v={VERSION}"></script>',
            SCRIPT_END,
            "",
        )
    )
    return _inject_before(_inject_before(text, "head", css), "body", script)


def _unpatched_page(text: str) -> str:
    return _remove_block(_remove_block(text, CSS_START, CSS_END), SCRIPT_START, SCRIPT_END)


def _replace_payload(destination: Path) -> None:
    if not (PAYLOAD_DIR / "face-mosaic.js").is_file():
        raise PatchError(f"补丁资源不完整：{PAYLOAD_DIR}")
    temp = destination.with_name(f".{destination.name}.new-{uuid.uuid4().hex}")
    old = destination.with_name(f".{destination.name}.old-{uuid.uuid4().hex}")
    shutil.copytree(PAYLOAD_DIR, temp)
    try:
        if destination.exists():
            destination.rename(old)
        temp.rename(destination)
    except Exception:
        if not destination.exists() and old.exists():
            old.rename(destination)
        raise
    finally:
        if temp.exists():
            shutil.rmtree(temp)
        if old.exists():
            shutil.rmtree(old)


def install(canvas_root: os.PathLike[str] | str) -> dict[str, object]:
    root = _canvas_root(canvas_root)
    pages = _page_paths(root)
    prepared_pages = []
    for page in pages:
        text, newline, has_bom = _read_page(page)
        prepared_pages.append((page, _patched_page(text, newline), has_bom))
    _replace_payload(root / "static" / "face-mosaic")
    for page, text, has_bom in prepared_pages:
        _write_page(page, text, has_bom)
    result = verify(root)
    if not result["ok"]:
        raise PatchError("安装后的完整性检查失败")
    return {"root": str(root), "pages": len(pages), "version": VERSION}


def uninstall(canvas_root: os.PathLike[str] | str) -> dict[str, object]:
    root = _canvas_root(canvas_root)
    pages = _page_paths(root)
    for page in pages:
        text, _newline, has_bom = _read_page(page)
        _write_page(page, _unpatched_page(text), has_bom)
    payload = root / "static" / "face-mosaic"
    if payload.exists():
        shutil.rmtree(payload)
    return {"root": str(root), "pages": len(pages), "version": VERSION}


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify(canvas_root: os.PathLike[str] | str) -> dict[str, object]:
    root = _canvas_root(canvas_root)
    pages = _page_paths(root)
    page_ok = True
    for page in pages:
        text, _newline, _has_bom = _read_page(page)
        page_ok = page_ok and all(
            (
                text.count(CSS_START) == 1,
                text.count(CSS_END) == 1,
                text.count(SCRIPT_START) == 1,
                text.count(SCRIPT_END) == 1,
                f'/static/face-mosaic/face-mosaic.css?v={VERSION}' in text,
                f'/static/face-mosaic/face-mosaic.js?v={VERSION}' in text,
            )
        )
    destination = root / "static" / "face-mosaic"
    source_files = [path for path in PAYLOAD_DIR.rglob("*") if path.is_file()]
    payload_ok = bool(source_files)
    for source in source_files:
        target = destination / source.relative_to(PAYLOAD_DIR)
        if not target.is_file() or source.stat().st_size != target.stat().st_size or _sha256(source) != _sha256(target):
            payload_ok = False
            break
    return {
        "ok": bool(pages and page_ok and payload_ok),
        "root": str(root),
        "pages": len(pages),
        "page_ok": page_ok,
        "payload_ok": payload_ok,
        "version": VERSION,
    }


def _default_root() -> Path | None:
    candidates = []
    configured = os.getenv("INFINITE_CANVAS_HOME", "").strip()
    if configured:
        candidates.append(Path(configured))
    candidates.extend(
        (
            Path.cwd(),
            Path.cwd() / "Infinite-Canvas",
            PROJECT_ROOT.parent / "Infinite-Canvas",
            PROJECT_ROOT.parent / "大熊画布",
        )
    )
    for candidate in candidates:
        try:
            return _canvas_root(candidate)
        except PatchError:
            continue
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Infinite Canvas 自动人脸特效补丁管理器")
    parser.add_argument("command", choices=("install", "verify", "uninstall"))
    parser.add_argument("canvas_root", nargs="?", help="Infinite Canvas 根目录")
    args = parser.parse_args(argv)
    try:
        root = _canvas_root(args.canvas_root) if args.canvas_root else _default_root()
        if root is None:
            raise PatchError("没有找到 Infinite Canvas，请把根目录作为第二个参数传入")
        action = {"install": install, "verify": verify, "uninstall": uninstall}[args.command]
        result = action(root)
        if args.command == "verify":
            print("补丁完整" if result["ok"] else "补丁不完整")
            return 0 if result["ok"] else 1
        print(f"{('安装' if args.command == 'install' else '卸载')}完成：{root}")
        return 0
    except (OSError, PatchError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
