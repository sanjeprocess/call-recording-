# Call Sync

One project folder with both parts:

| Folder | What it is | Start here |
|---|---|---|
| [`frontend/`](frontend/) | The **mobile app** (Flutter): dialer, live recording screen, encrypted cache, sync. It runs on Android, and on Windows in test mode. | [`frontend/README.md`](frontend/README.md), then double-click `frontend\run-windows.bat` |
| [`backend/`](backend/) | The **server**: API, worker, WorkHub24, viewer and admin, run with docker compose on one EC2 host. | [`backend/README.md`](backend/README.md) |

```
Phone app (frontend/)                                    Server (backend/)
Dialer -> Watcher -> Encrypt -> Local cache -> Sync  ==>  nginx -> API -> /data -> worker -> WorkHub24
```

Quick start on a laptop:

1. Start the backend from `backend/`:
   `docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> up -d --build --wait`
2. Start the app: double-click `frontend\run-windows.bat`.
3. Follow "Test on laptop" in [`frontend/README.md`](frontend/README.md).
