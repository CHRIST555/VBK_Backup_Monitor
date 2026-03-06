"""
backup_monitor/backend/app.py
Flask API — dynamically mounts/unmounts CIFS shares, stores
per-share credentials encrypted on disk, scans for .vbk files,
and returns backup job statistics.
"""

import os
import re
import json
import subprocess
import uuid
from datetime import datetime
from pathlib import Path
from collections import defaultdict
from base64 import urlsafe_b64encode, urlsafe_b64decode

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

from flask import Flask, jsonify, request
from flask_cors import CORS

app = Flask(__name__)
CORS(app)

# ── Paths ────────────────────────────────────────────────────
DATA_DIR   = Path(os.getenv("DATA_DIR",   "/data"))
MOUNT_BASE = Path(os.getenv("MOUNT_BASE", "/mnt/shares"))
SHARES_DB  = DATA_DIR / "shares.enc"        # encrypted share store
KEY_FILE   = DATA_DIR / ".keyfile"          # Fernet key (600 perms)

DATA_DIR.mkdir(parents=True, exist_ok=True)
MOUNT_BASE.mkdir(parents=True, exist_ok=True)

# ── Thresholds ───────────────────────────────────────────────
STALE_WARNING_DAYS  = int(os.getenv("STALE_WARNING_DAYS",  "7"))
STALE_CRITICAL_DAYS = int(os.getenv("STALE_CRITICAL_DAYS", "14"))
TREND_THRESHOLD_PCT = float(os.getenv("TREND_THRESHOLD_PCT", "5"))


# ════════════════════════════════════════════════════════════
#  Encryption helpers
# ════════════════════════════════════════════════════════════

def _get_fernet() -> Fernet:
    """Load or generate the Fernet key used to encrypt credentials."""
    if KEY_FILE.exists():
        key = KEY_FILE.read_bytes()
    else:
        key = Fernet.generate_key()
        KEY_FILE.write_bytes(key)
        KEY_FILE.chmod(0o600)
    return Fernet(key)


def _encrypt(data: dict) -> bytes:
    return _get_fernet().encrypt(json.dumps(data).encode())


def _decrypt(data: bytes) -> dict:
    return json.loads(_get_fernet().decrypt(data))


# ════════════════════════════════════════════════════════════
#  Share store  (encrypted JSON on disk)
# ════════════════════════════════════════════════════════════
# Schema per share entry:
# {
#   "id":         str  (uuid4),
#   "label":      str  (friendly name),
#   "unc":        str  (//SERVER/Share),
#   "username":   str,
#   "password":   str,
#   "domain":     str  (optional),
#   "smb_vers":   str  (e.g. "3.0"),
#   "mount_point":str  (/mnt/shares/<id>),
#   "mounted":    bool,
#   "error":      str | None,
# }

def load_shares() -> list[dict]:
    if not SHARES_DB.exists():
        return []
    try:
        return _decrypt(SHARES_DB.read_bytes())
    except Exception:
        return []


def save_shares(shares: list[dict]):
    SHARES_DB.write_bytes(_encrypt(shares))
    SHARES_DB.chmod(0o600)


def find_share(share_id: str) -> tuple[int, dict | None]:
    shares = load_shares()
    for i, s in enumerate(shares):
        if s["id"] == share_id:
            return i, s
    return -1, None


# ════════════════════════════════════════════════════════════
#  CIFS mount / unmount
# ════════════════════════════════════════════════════════════

def _is_mounted(path: str) -> bool:
    result = subprocess.run(
        ["findmnt", "--noheadings", "--target", path],
        capture_output=True, text=True
    )
    return result.returncode == 0


def mount_share(share: dict) -> tuple[bool, str]:
    """Mount a CIFS share. Returns (success, error_message)."""
    mp = Path(share["mount_point"])
    mp.mkdir(parents=True, exist_ok=True)

    if _is_mounted(str(mp)):
        return True, ""

    unc = share["unc"].replace("\\", "/").lstrip("/")
    unc = f"//{unc}"

    opts = [
        f"username={share['username']}",
        f"password={share['password']}",
        f"vers={share.get('smb_vers', '3.0')}",
        "ro",
        "nobrl",
        "_netdev",
    ]
    if share.get("domain"):
        opts.insert(2, f"domain={share['domain']}")

    cmd = ["mount", "-t", "cifs", unc, str(mp), "-o", ",".join(opts)]

    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=30
        )
        if result.returncode == 0:
            return True, ""
        err = result.stderr.strip() or result.stdout.strip() or "Unknown mount error"
        return False, err
    except subprocess.TimeoutExpired:
        return False, "Mount timed out after 30 seconds"
    except Exception as e:
        return False, str(e)


def unmount_share(mount_point: str) -> tuple[bool, str]:
    """Unmount a CIFS share."""
    if not _is_mounted(mount_point):
        return True, ""
    try:
        result = subprocess.run(
            ["umount", mount_point],
            capture_output=True, text=True, timeout=15
        )
        if result.returncode == 0:
            return True, ""
        return False, result.stderr.strip()
    except subprocess.TimeoutExpired:
        return False, "Unmount timed out"
    except Exception as e:
        return False, str(e)


def remount_all():
    """Called at startup — re-mount all stored shares."""
    shares  = load_shares()
    changed = False
    for s in shares:
        ok, err = mount_share(s)
        s["mounted"] = ok
        s["error"]   = err if not ok else None
        changed = True
    if changed:
        save_shares(shares)


# ════════════════════════════════════════════════════════════
#  VBK scanning logic
# ════════════════════════════════════════════════════════════

def strip_date_suffix(name: str) -> str:
    s = re.sub(r'[_\-]?\d{8}$', '', name)
    s = re.sub(r'[_\-]?\d{6}$', '', s)
    s = re.sub(r'[_\-]\d+$',    '', s)
    return s.strip("-_") or name


def scan_vbk_files(root: str) -> list[dict] | dict:
    results = []
    try:
        for entry in Path(root).rglob("*.vbk"):
            try:
                stat = entry.stat()
                results.append({
                    "name":       entry.name,
                    "path":       str(entry),
                    "size_bytes": stat.st_size,
                    "size_mb":    round(stat.st_size / (1024 ** 2), 2),
                    "mtime":      stat.st_mtime,
                    "mtime_str":  datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                })
            except (PermissionError, OSError):
                pass
    except (PermissionError, OSError) as e:
        return {"error": str(e)}
    return results


def build_jobs(files: list[dict]) -> list[dict]:
    now    = datetime.now()
    groups = defaultdict(list)
    for f in files:
        key = strip_date_suffix(Path(f["name"]).stem)
        groups[key].append(f)

    jobs = []
    for key, group in groups.items():
        sorted_g = sorted(group, key=lambda x: x["mtime"], reverse=True)
        latest   = sorted_g[0]
        prev     = sorted_g[1:]

        days_since   = (now - datetime.fromtimestamp(latest["mtime"])).days
        stale_status = (
            "CRITICAL" if days_since >= STALE_CRITICAL_DAYS else
            "WARNING"  if days_since >= STALE_WARNING_DAYS  else
            "OK"
        )

        ret_mb = round(sum(f["size_bytes"] for f in prev) / (1024 ** 2), 2)

        trend = "N/A"
        if prev:
            oldest = sorted(prev, key=lambda x: x["mtime"])[0]
            if oldest["size_bytes"] > 0:
                pct = round(
                    (latest["size_bytes"] - oldest["size_bytes"])
                    / oldest["size_bytes"] * 100, 1
                )
                trend = (
                    f"Growing (+{pct}%)"  if pct >  TREND_THRESHOLD_PCT else
                    f"Shrinking ({pct}%)" if pct < -TREND_THRESHOLD_PCT else
                    f"Stable ({pct}%)"
                )

        oldest_date = None
        if prev:
            oldest_date = sorted(prev, key=lambda x: x["mtime"])[0]["mtime_str"]

        jobs.append({
            "job_name":             key,
            "latest_file":          latest["name"],
            "latest_path":          latest["path"],
            "latest_date":          latest["mtime_str"],
            "latest_size_mb":       latest["size_mb"],
            "days_since_backup":    days_since,
            "stale_status":         stale_status,
            "total_versions":       len(group),
            "prev_version_count":   len(prev),
            "retention_size_mb":    ret_mb,
            "size_trend":           trend,
            "oldest_retained_date": oldest_date,
        })

    return sorted(jobs, key=lambda x: x["days_since_backup"], reverse=True)


def find_true_duplicates(files: list[dict]) -> list[dict]:
    key_map = defaultdict(list)
    for f in files:
        key_map[f"{f['name']}|{f['size_bytes']}|{f['mtime']}"].append(f)
    return [
        {
            "file_name":    g[0]["name"],
            "size_mb":      g[0]["size_mb"],
            "file_date":    g[0]["mtime_str"],
            "total_copies": len(g),
            "wasted_mb":    round(g[0]["size_mb"] * (len(g) - 1), 2),
            "copies":       [f["path"] for f in g],
        }
        for g in key_map.values() if len(g) > 1
    ]


def scan_folder(share: dict) -> dict:
    path  = share["mount_point"]
    files = scan_vbk_files(path)
    if isinstance(files, dict) and "error" in files:
        return {
            "share_id": share["id"], "label": share["label"],
            "path": path, "unc": share["unc"],
            "status": "error", "error": files["error"],
            "total_files": 0, "total_size_mb": 0,
            "total_jobs": 0, "stale_warning": 0,
            "stale_critical": 0, "total_retention_mb": 0,
            "true_dupe_count": 0, "jobs": [], "true_dupes": [],
        }
    if not files:
        return {
            "share_id": share["id"], "label": share["label"],
            "path": path, "unc": share["unc"],
            "status": "no_files",
            "total_files": 0, "total_size_mb": 0,
            "total_jobs": 0, "stale_warning": 0,
            "stale_critical": 0, "total_retention_mb": 0,
            "true_dupe_count": 0, "jobs": [], "true_dupes": [],
        }

    jobs       = build_jobs(files)
    true_dupes = find_true_duplicates(files)
    return {
        "share_id":           share["id"],
        "label":              share["label"],
        "path":               path,
        "unc":                share["unc"],
        "status":             "ok",
        "total_files":        len(files),
        "total_size_mb":      round(sum(f["size_mb"] for f in files), 2),
        "total_jobs":         len(jobs),
        "stale_warning":      sum(1 for j in jobs if j["stale_status"] == "WARNING"),
        "stale_critical":     sum(1 for j in jobs if j["stale_status"] == "CRITICAL"),
        "total_retention_mb": round(sum(j["retention_size_mb"] for j in jobs), 2),
        "true_dupe_count":    len(true_dupes),
        "jobs":               jobs,
        "true_dupes":         true_dupes,
    }


# ════════════════════════════════════════════════════════════
#  API Routes
# ════════════════════════════════════════════════════════════

@app.route("/api/health")
def health():
    return jsonify({"status": "ok", "timestamp": datetime.now().isoformat()})


@app.route("/api/config")
def config():
    return jsonify({
        "stale_warning_days":  STALE_WARNING_DAYS,
        "stale_critical_days": STALE_CRITICAL_DAYS,
        "trend_threshold_pct": TREND_THRESHOLD_PCT,
    })


# ── Share management ─────────────────────────────────────────

@app.route("/api/shares", methods=["GET"])
def list_shares():
    """Return all shares (credentials redacted)."""
    shares = load_shares()
    safe   = []
    for s in shares:
        safe.append({
            "id":          s["id"],
            "label":       s["label"],
            "unc":         s["unc"],
            "username":    s["username"],
            "domain":      s.get("domain", ""),
            "smb_vers":    s.get("smb_vers", "3.0"),
            "mount_point": s["mount_point"],
            "mounted":     s.get("mounted", False),
            "error":       s.get("error"),
        })
    return jsonify(safe)


@app.route("/api/shares", methods=["POST"])
def add_share():
    """Add a new share, mount it immediately, and persist credentials."""
    body = request.get_json(force=True)

    required = ["label", "unc", "username", "password"]
    missing  = [f for f in required if not body.get(f)]
    if missing:
        return jsonify({"error": f"Missing fields: {', '.join(missing)}"}), 400

    # Normalise UNC — accept \\SERVER\Share or //SERVER/Share
    unc = body["unc"].replace("\\", "/").strip("/")
    if not re.match(r'^[^/]+/.+', unc):
        return jsonify({"error": "Invalid UNC path — expected \\\\SERVER\\Share"}), 400

    share_id = str(uuid.uuid4())
    mp       = str(MOUNT_BASE / share_id)

    share = {
        "id":          share_id,
        "label":       body["label"].strip(),
        "unc":         f"//{unc}",
        "username":    body["username"].strip(),
        "password":    body["password"],
        "domain":      body.get("domain", "").strip(),
        "smb_vers":    body.get("smb_vers", "3.0").strip() or "3.0",
        "mount_point": mp,
        "mounted":     False,
        "error":       None,
    }

    ok, err = mount_share(share)
    share["mounted"] = ok
    share["error"]   = err if not ok else None

    shares = load_shares()
    shares.append(share)
    save_shares(shares)

    return jsonify({
        "id":      share_id,
        "label":   share["label"],
        "unc":     share["unc"],
        "mounted": ok,
        "error":   err if not ok else None,
    }), 201


@app.route("/api/shares/<share_id>", methods=["PUT"])
def update_share(share_id):
    """Update credentials / label for an existing share and remount."""
    body   = request.get_json(force=True)
    idx, s = find_share(share_id)
    if s is None:
        return jsonify({"error": "Share not found"}), 404

    shares = load_shares()

    # Unmount first
    unmount_share(s["mount_point"])

    # Apply updates (password optional — keep existing if not provided)
    if body.get("label"):    shares[idx]["label"]    = body["label"].strip()
    if body.get("username"): shares[idx]["username"]  = body["username"].strip()
    if body.get("password"): shares[idx]["password"]  = body["password"]
    if body.get("domain") is not None:
                             shares[idx]["domain"]    = body["domain"].strip()
    if body.get("smb_vers"): shares[idx]["smb_vers"]  = body["smb_vers"].strip()

    ok, err = mount_share(shares[idx])
    shares[idx]["mounted"] = ok
    shares[idx]["error"]   = err if not ok else None
    save_shares(shares)

    return jsonify({
        "id": share_id, "mounted": ok,
        "error": err if not ok else None,
    })


@app.route("/api/shares/<share_id>", methods=["DELETE"])
def remove_share(share_id):
    """Unmount and remove a share."""
    idx, s = find_share(share_id)
    if s is None:
        return jsonify({"error": "Share not found"}), 404

    unmount_share(s["mount_point"])
    try:
        Path(s["mount_point"]).rmdir()
    except Exception:
        pass

    shares = load_shares()
    shares.pop(idx)
    save_shares(shares)
    return jsonify({"deleted": share_id})


@app.route("/api/shares/<share_id>/remount", methods=["POST"])
def remount_share(share_id):
    """Force-remount a share (useful after a network blip)."""
    idx, s = find_share(share_id)
    if s is None:
        return jsonify({"error": "Share not found"}), 404

    unmount_share(s["mount_point"])
    ok, err = mount_share(s)

    shares = load_shares()
    shares[idx]["mounted"] = ok
    shares[idx]["error"]   = err if not ok else None
    save_shares(shares)

    return jsonify({"mounted": ok, "error": err if not ok else None})


# ── Scan ─────────────────────────────────────────────────────

@app.route("/api/scan")
def scan():
    """Scan all mounted shares and return the full report."""
    shares  = load_shares()
    results = []
    all_files = []

    for s in shares:
        if not s.get("mounted"):
            results.append({
                "share_id": s["id"], "label": s["label"],
                "unc": s["unc"], "path": s["mount_point"],
                "status": "not_mounted",
                "error": s.get("error", "Share is not mounted"),
                "total_files": 0, "total_size_mb": 0,
                "total_jobs": 0, "stale_warning": 0,
                "stale_critical": 0, "total_retention_mb": 0,
                "true_dupe_count": 0, "jobs": [], "true_dupes": [],
            })
            continue

        r = scan_folder(s)
        results.append(r)
        if r["status"] == "ok":
            all_files.extend(
                scan_vbk_files(s["mount_point"])
            )

    # Cross-folder true duplicates
    cross_dupes = []
    if len(shares) > 1 and all_files:
        all_true = find_true_duplicates(all_files)
        mps      = [s["mount_point"] for s in shares]
        for d in all_true:
            roots = set()
            for cp in d["copies"]:
                for mp in mps:
                    if cp.startswith(mp):
                        roots.add(mp); break
            if len(roots) > 1:
                d["scope"] = "cross_folder"
                cross_dupes.append(d)

    totals = {
        "shares_configured": len(shares),
        "shares_mounted":    sum(1 for s in shares if s.get("mounted")),
        "total_files":       sum(r["total_files"]    for r in results),
        "total_size_gb":     round(sum(r["total_size_mb"] for r in results) / 1024, 2),
        "total_jobs":        sum(r["total_jobs"]     for r in results),
        "stale_warning":     sum(r["stale_warning"]  for r in results),
        "stale_critical":    sum(r["stale_critical"] for r in results),
        "total_retention_gb":round(sum(r["total_retention_mb"] for r in results) / 1024, 2),
        "true_dupes":        sum(r["true_dupe_count"] for r in results) + len(cross_dupes),
    }

    return jsonify({
        "generated":   datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "totals":      totals,
        "folders":     results,
        "cross_dupes": cross_dupes,
        "config": {
            "stale_warning_days":  STALE_WARNING_DAYS,
            "stale_critical_days": STALE_CRITICAL_DAYS,
        },
    })


# ── Startup ──────────────────────────────────────────────────
with app.app_context():
    remount_all()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
