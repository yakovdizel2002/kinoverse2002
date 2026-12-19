# WCinema Mini App on VPS

The published Mini App must serve the newly built `WCinema.html` over HTTPS. The Watch button is included in that file. Updating only Next.js source files does not update a static Caddy deployment.

Run `local-player/server.py` on the VPS at `127.0.0.1:8000`. Route `/player-api/*` from the same public HTTPS host to that service, removing the prefix, as shown in `Caddyfile.example`. The browser then requests `/player-api/api/title` and `/player-api/api/stream` only after Watch is clicked. No public port 8000 is needed.

After updating the Caddy configuration, test `https://YOUR_DOMAIN/player-api/health` (expect `{"ok":true}`) and open a title in the Telegram Mini App. Ensure BotFather's Main Mini App URL points to the HTTPS host containing the updated HTML.

These files are templates: adapt the Caddy root, domain and Linux service paths to the actual VPS before applying them.
