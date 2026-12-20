# Stream Aggregator (FastAPI + yt-dlp + Node.js Gateway + Redis + SSE)

Сервис быстрого парсинга и агрегации видеопотоков с нескольких источников/зеркал:
- **Гонка источников (`Promise.any`)**: клиент сразу получает первый рабочий URL, остальные зеркала дожидаются в фоне и сохраняются в кэш.
- **Потоковая лента `/feed-stream` (SSE)**: карточки приходят по мере готовности — от самого быстрого источника к самому долгому.
- **Рейтинг скорости `EWMA` + Circuit Breaker**: медленные/падающие зеркала временно понижаются или исключаются на `CB_OPEN_MS`.
- **Прямой CDN по умолчанию**: видео не проксируется через сервер (опциональный `/proxy` включается только флагом `ALLOW_OPTIONAL_PROXY=1`).

## Структура
- `python-worker/main.py` — FastAPI + `yt-dlp` в работающем процессе (`skip_download=True`, `noplaylist=True`, предпочтение HLS `.m3u8`), `ThreadPoolExecutor` + `asyncio.Semaphore`, точка расширения под Playwright (`js_fallback_extract`).
- `node-gateway/cache.js` — Redis кэш (`video:{id}`, TTL с учётом срока подписи `exp`/`expires`), `EWMA` времени ответа и circuit breaker (с автоматическим in-memory fallback без Redis).
- `node-gateway/server.js` — Express API-шлюз (`/video/:id`, `POST /video`, `/feed-stream` SSE, `/sources/stats`, опциональный `/proxy`).
- `frontend-example/demo.html` — пример на `EventSource` + `hls.js` с авто-фолбэком на следующее зеркало при ошибке или буферизации > 4 сек.

## Быстрый запуск через Docker Compose
```bash
cd stream-aggregator
docker compose up --build
```

## Локальный запуск без Docker
```bash
# 1. Python worker
cd stream-aggregator/python-worker
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8010

# 2. Node.js gateway (Redis опционален — без REDIS_URL работает in-memory)
cd stream-aggregator/node-gateway
npm install
node server.js
```

## Примеры запросов
```bash
# Гонка зеркал для одного видео
curl -X POST http://127.0.0.1:4000/video \
  -H "Content-Type: application/json" \
  -d '{
    "id": "video-1",
    "title": "Big Buck Bunny",
    "sources": [
      { "source": "a", "directUrl": "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", "type": "hls" },
      { "source": "b", "directUrl": "https://archive.org/download/BigBuckBunny_328/BigBuckBunny_512kb.mp4", "type": "mp4" }
    ]
  }'

# Потоковая лента SSE (от самого быстрого к самому долгому)
curl -N http://127.0.0.1:4000/feed-stream

# Рейтинг источников (EWMA + circuit breaker)
curl http://127.0.0.1:4000/sources/stats
```
