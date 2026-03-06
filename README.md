# VBK Backup Monitor

A Docker-based HTTPS web dashboard for monitoring Veeam `.vbk` backup files
across Windows shared folders (SMB/CIFS). Shares are added and managed
entirely from the browser — no config files to edit after initial setup.

```
Browser (HTTPS :443)
    ↓
nginx (frontend container)
  ├── React dashboard (static)
  └── /api/* ──proxy──▶ Flask backend :5000
                              ↓
                    mounts CIFS shares dynamically
                    credentials stored encrypted on disk
                              ↓
                    \\SERVER1\Backups   \\SERVER2\Backups ...
```

---

## Features

- **Browser-managed shares** — add, edit, remove Windows shared folders from the ⚙ Shares tab
- **Per-share credentials** — different username/password/domain per share
- **Encrypted credential storage** — credentials are Fernet-encrypted at rest in a Docker volume
- **Auto-remount on restart** — shares reconnect automatically when the container starts
- **HTTPS only** — HTTP redirects to HTTPS; your own CA certificate

---

## What the dashboard shows

| Tab | Content |
|-----|---------|
| **Dashboard** | KPI tiles, job health chart, storage pie, per-share summary |
| **Backup Jobs** | Every job: latest file, days since backup, staleness, size trend, retention |
| **Storage** | Latest vs retention stacked chart, reclaimable space, % retention per job |
| **True Duplicates** | Physically identical files (same name + size + date) across shares |
| **⚙ Shares** | Add / edit / remove / remount Windows shared folders |

---

## Prerequisites

- Docker + Docker Compose v2 on a Linux server
- Your SSL certificate files (`.crt` / `.key`) from your CA
- Network access from the Docker host to your Windows file servers

---

## Setup (5 minutes)

### Step 1 — Place your certificate files

```
backup-monitor/
└── certs/
    ├── server.crt    ← your certificate (include full chain)
    └── server.key    ← your private key
```

> ⚠ Never commit certificate files to version control.

### Step 2 — Build and start

```bash
cd backup-monitor
docker compose up -d --build
```

### Step 3 — Open the dashboard

```
https://your-domain.com
```

### Step 4 — Add your Windows shares

1. Click the **⚙ Shares** tab
2. Click **Add Share**
3. Fill in:
   - **Label** — friendly name (e.g. "Production Backups")
   - **UNC Path** — e.g. `\\SRV-BACKUP01\Veeam`
   - **Username / Password** — Windows credentials
   - **Domain** — optional (e.g. `CORP`)
   - **SMB Version** — try `3.0` first; use `2.1` or `2.0` for older servers
4. Click **Add & Mount** — the share mounts immediately and the scan runs

Repeat for each share. That's it.

---

## How credentials are stored

- A Fernet encryption key is generated on first start and stored at `/data/.keyfile` (inside the `backup-data` Docker volume, mode 600)
- All share credentials are encrypted with that key and stored at `/data/shares.enc`
- The key and encrypted store never leave the volume
- If you delete the volume, all stored shares and credentials are gone — you'll need to re-add them

---

## Renewing your certificate

```bash
cp /path/to/new.crt ./certs/server.crt
cp /path/to/new.key ./certs/server.key
docker compose exec frontend nginx -s reload
```

---

## Useful commands

```bash
# View logs
docker compose logs -f

# Restart everything
docker compose restart

# Force rebuild after code changes
docker compose up -d --build

# Stop (shares remain stored in the volume)
docker compose down

# Stop AND delete stored shares/credentials
docker compose down -v

# Test API directly
curl -k https://localhost/api/health
curl -k https://localhost/api/shares
curl -k https://localhost/api/scan | python3 -m json.tool
```

---

## Adjusting staleness thresholds

Edit `docker-compose.yml` under the `backend` environment:

```yaml
environment:
  STALE_WARNING_DAYS:  "7"    # amber after X days with no backup
  STALE_CRITICAL_DAYS: "14"   # red after X days with no backup
```

Then: `docker compose up -d` (no rebuild needed).

---

## Project structure

```
backup-monitor/
├── docker-compose.yml       ← only file you need to edit
├── README.md
├── certs/
│   ├── server.crt           ← add your cert here
│   ├── server.key           ← add your key here
│   └── README.txt
├── backend/
│   ├── app.py               ← Flask API + CIFS mounting + encrypted store
│   ├── requirements.txt
│   └── Dockerfile
└── frontend/
    ├── src/
    │   ├── App.jsx          ← React dashboard + Shares management UI
    │   └── main.jsx
    ├── index.html
    ├── package.json
    ├── vite.config.js
    ├── nginx.conf           ← HTTPS + HTTP redirect + /api/ proxy
    └── Dockerfile
```
