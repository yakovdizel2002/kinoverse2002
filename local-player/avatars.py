"""Bounded avatar uploads, re-encoded to remove metadata and active content."""
import asyncio
import io
import os
import secrets
import warnings
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError

from moderation import FUNCTIONS_URL, bearer, identity, store

router = APIRouter()
MAX_BYTES = 2 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000


def avatar_dir():
    return Path(os.getenv("WC_AVATAR_DIR") or Path(store.path).parent / "avatars")


def encode_avatar(raw):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as source:
                if source.format not in ("JPEG", "PNG", "WEBP") or getattr(source, "is_animated", False):
                    raise HTTPException(415, "Поддерживаются обычные JPEG, PNG и WebP")
                if max(source.size) > 4096 or source.width * source.height > 16_000_000:
                    raise HTTPException(413, "Максимальный размер изображения — 4096×4096 и 16 мегапикселей")
                source.load()
                image = ImageOps.fit(ImageOps.exif_transpose(source).convert("RGB"), (512, 512))
                output = io.BytesIO()
                image.save(output, "WEBP", quality=82, exif=b"", icc_profile=None)
                return output.getvalue()
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise HTTPException(415, "Файл не является допустимым изображением") from exc


@router.post("/avatar")
async def upload_avatar(request: Request):
    token = bearer(request)
    user = await identity(token)
    if not user:
        raise HTTPException(401, "Войди в аккаунт")
    try:
        if int(request.headers.get("content-length", "0")) > MAX_BYTES:
            raise HTTPException(413, "Фото должно быть не больше 2 МБ")
    except ValueError as exc:
        raise HTTPException(400, "Некорректный размер файла") from exc
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Фото должно быть не больше 2 МБ")
        raw.extend(chunk)
    # Apply the budget before expensive image decoding, including invalid uploads.
    await asyncio.to_thread(store.avatar_limit, user["id"])
    encoded = await asyncio.to_thread(encode_avatar, bytes(raw))
    if len(encoded) > 256 * 1024:
        raise HTTPException(413, "Выбери менее детализированное изображение")
    directory = avatar_dir()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # One current image per user; replacement is atomic on the same filesystem.
    version = secrets.token_hex(8)
    filename = str(user["id"]) + ".webp"
    temporary = directory / (filename + "." + version + ".tmp")
    try:
        temporary.write_bytes(encoded)
        os.chmod(temporary, 0o600)
        temporary.replace(directory / filename)
        photo = "/player-api/api/party/avatar/" + filename + "?v=" + version
        async with httpx.AsyncClient(timeout=10, trust_env=True) as client:
            response = await client.post(FUNCTIONS_URL + "/wc-community", headers={"Authorization": "Bearer " + token},
                                         json={"action": "set_avatar", "photo": photo})
        if response.status_code in (401, 403):
            raise HTTPException(response.status_code, "Сессия недействительна")
        if not response.is_success:
            raise HTTPException(503, "Не удалось сохранить аватар в профиле")
        return response.json()
    finally:
        temporary.unlink(missing_ok=True)


@router.get("/avatar/{user_id}.webp")
async def get_avatar(user_id: int):
    filename = avatar_dir() / (str(user_id) + ".webp")
    if not filename.is_file():
        raise HTTPException(404, "Аватар не найден")
    return FileResponse(filename, media_type="image/webp", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=60"})
