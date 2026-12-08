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

**To run both on your laptop, follow [HOW-TO-RUN.md](HOW-TO-RUN.md).** In short, double-click
these in order:

1. `backend\dev\start.bat`
2. `backend\dev\create-user.bat` (once for an ADMIN, once for an AGENT)
3. `frontend\build-web.bat` (Chrome), or `frontend\run-windows-fast.bat` (Windows app)
