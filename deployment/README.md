# WCinema

## Локально

В корне проекта с Node.js 22 или 24 выполните npm ci и npm run dev. Откройте http://localhost:3000. Для проверки production выполните npm run build и npm start. Локальный плеер запускается отдельно на 127.0.0.1:8000.

Next.js обслуживает /api/catalog. Кеш в памяти процесса хранит до 300 ответов размером до 64 000 символов каждый. Карточки и фильмографии хранятся час, подборки 10 минут, поиск минуту. Заголовок X-Catalog-Cache показывает MISS или HIT. После перезапуска кеш пуст. Отдельная сборка node demo.mjs создаёт WCinema.html с прямыми запросами к Supabase без серверного кеша.

По умолчанию используется существующий проект Supabase. Для смены адреса функций задайте NEXT_PUBLIC_FUNCTIONS_URL без завершающего слеша в .env.local до сборки. Для demo.mjs задайте переменную в окружении процесса. Ключи в NEXT_PUBLIC_* не помещайте.

## VPS

1. Установите Node.js 22 или 24 и Caddy. Разместите исходники в /opt/wcinema/current под пользователем wcinema. Исключите локальные node_modules, .next, .env.local и виртуальное окружение Python.
2. От пользователя wcinema в каталоге проекта выполните npm ci и npm run build. В шаблоне Node установлен в /opt/wcinema/node. Проверьте путь через command -v node и при необходимости измените ExecStart в wcinema-web.service.
3. Если wcinema-player уже работает, оставьте его без изменений и установите только wcinema-web. Для новой установки подготовьте local-player/.venv с зависимостями плеера. Скопируйте оба файла .service из deployment в /etc/systemd/system/. Выполните sudo systemctl daemon-reload и sudo systemctl enable --now wcinema-web wcinema-player.
4. Направьте DNS домена на VPS. Подставьте домен в Caddyfile.example и добавьте блок в /etc/caddy/Caddyfile. Выполните sudo caddy validate --config /etc/caddy/Caddyfile и sudo systemctl reload caddy. Порты 3000 и 8000 остаются локальными.
5. Проверьте /player-api/health и дважды /api/catalog?id=m550&lang=ru через HTTPS. Повторный ответ должен содержать X-Catalog-Cache со значением HIT. После новой сборки выполните sudo systemctl restart wcinema-web.
