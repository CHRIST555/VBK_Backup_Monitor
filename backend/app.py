"""
backup_monitor/backend/app.py
Flask API — dynamically mounts/unmounts CIFS shares, stores
per-share credentials encrypted on disk, scans for .vbk files,
and returns backup job statistics.
"""

import os
import re
import json
import logging
import subprocess
import uuid
from datetime import datetime
from pathlib import Path
from collections import defaultdict

from cryptography.fernet import Fernet
from flask import Flask, jsonify, request
from flask_cors import CORS

app = Flask(__name__)
CORS(app)

# ── Logging ───────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
log = logging.getLogger(__name__)

# ── Paths ────────────────────────────────────────────────────
DATA_DIR   = Path(os.getenv("DATA_DIR",   "/data"))
MOUNT_BASE = Path(os.getenv("MOUNT_BASE", "/mnt/shares"))
SHARES_DB  = DATA_DIR / "shares.enc"
KEY_FILE   = DATA_DIR / ".keyfile"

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
    if KEY_FILE.exists():
        key = KEY_FILE.read_bytes()
    else:
        key = Fernet.generate_key()
        KEY_FILE.write_bytes(key)
        KEY_FILE.chmod(0o600)
    return Fernet(key)

def _encrypt(data) -> bytes:
    return _get_fernet().encrypt(json.dumps(data).encode())

def _decrypt(data: bytes):
    return json.loads(_get_fernet().decrypt(data))


# ════════════════════════════════════════════════════════════
#  Share store  (encrypted JSON on disk)
# ════════════════════════════════════════════════════════════

def load_shares() -> list:
    if not SHARES_DB.exists():
        return []
    try:
        return _decrypt(SHARES_DB.read_bytes())
    except Exception as e:
        log.error("Failed to load shares: %s", e)
        return []

def save_shares(shares: list):
    SHARES_DB.write_bytes(_encrypt(shares))
    SHARES_DB.chmod(0o600)

def find_share(share_id: str):
    shares = load_shares()
    for i, s in enumerate(shares):
        if s["id"] == share_id:
            return i, s
    return -1, None

def normalise_unc(raw: str) -> str:
    """
    Accept any of:
      \\SERVER\Share  \\\\SERVER\\Share  //SERVER/Share  SERVER/Share
    Returns //SERVER/Share or raises ValueError.
    """
    unc = raw.strip().replace("\\", "/")
    unc = unc.strip("/")
    if not re.match(r'^[^/\s]+/[^\s]+', unc):
        raise ValueError(
            f"Invalid UNC path '{raw}' — expected \\\\SERVER\\ShareName or //SERVER/ShareName"
        )
    return f"//{unc}"


# ════════════════════════════════════════════════════════════
#  CIFS mount / unmount
# ════════════════════════════════════════════════════════════

def _is_mounted(path: str) -> bool:
    result = subprocess.run(
        ["findmnt", "--noheadings", "--target", path],
        capture_output=True, text=True
    )
    return result.returncode == 0

def mount_share(share: dict):
    mp = Path(share["mount_point"])
    mp.mkdir(parents=True, exist_ok=True)

    if _is_mounted(str(mp)):
        log.info("Share '%s' already mounted at %s", share["label"], mp)
        return True, ""

    try:
        unc = normalise_unc(share["unc"])
    except ValueError as e:
        log.error("Bad UNC for share '%s': %s", share["label"], e)
        return False, str(e)

    log.info("Mounting %s → %s", unc, mp)

    base_opts = [
        f"username={share['username']}",
        f"password={share['password']}",
        "ro",
        "nobrl",
        "_netdev",
        "soft",
        "uid=0",
        "gid=0",
    ]
    if share.get("domain"):
        base_opts.insert(2, f"domain={share['domain']}")

    # Try configured SMB version first, then fall back
    requested = share.get("smb_vers", "3.0")
    versions  = [requested] + [v for v in ["3.0", "2.1", "2.0"] if v != requested]

    last_err = "Unknown mount error"
    for vers in versions:
        opts = base_opts + [f"vers={vers}"]
        cmd  = ["mount", "-t", "cifs", unc, str(mp), "-o", ",".join(opts)]
        log.info("Trying SMB %s for %s", vers, unc)
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
            if result.returncode == 0:
                log.info("Mounted %s OK (SMB %s)", unc, vers)
                return True, ""
            last_err = result.stderr.strip() or result.stdout.strip() or "Unknown mount error"
            log.warning("SMB %s failed for %s: %s", vers, unc, last_err)
        except subprocess.TimeoutExpired:
            last_err = f"Mount timed out after 30s (SMB {vers})"
            log.warning(last_err)
        except Exception as e:
            last_err = str(e)
            log.error("Mount exception: %s", e)

    log.error("All SMB versions failed for %s: %s", unc, last_err)
    return False, last_err

def unmount_share(mount_point: str):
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
    shares = load_shares()
    if not shares:
        log.info("No shares configured yet.")
        return
    log.info("Remounting %d share(s) on startup…", len(shares))
    changed = False
    for s in shares:
        ok, err = mount_share(s)
        s["mounted"] = ok
        s["error"]   = err if not ok else None
        changed = True
        log.info("Share '%s': %s", s["label"], "OK" if ok else f"FAILED — {err}")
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

def scan_vbk_files(root: str):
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

def build_jobs(files: list) -> list:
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

def find_true_duplicates(files: list) -> list:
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

@app.route("/api/shares", methods=["GET"])
def list_shares():
    shares = load_shares()
    return jsonify([
        {
            "id":          s["id"],
            "label":       s["label"],
            "unc":         s["unc"],
            "username":    s["username"],
            "domain":      s.get("domain", ""),
            "smb_vers":    s.get("smb_vers", "3.0"),
            "mount_point": s["mount_point"],
            "mounted":     s.get("mounted", False),
            "error":       s.get("error"),
        }
        for s in shares
    ])

@app.route("/api/shares", methods=["POST"])
def add_share():
    body = request.get_json(force=True)

    required = ["label", "unc", "username", "password"]
    missing  = [f for f in required if not body.get(f)]
    if missing:
        return jsonify({"error": f"Missing fields: {', '.join(missing)}"}), 400

    try:
        unc = normalise_unc(body["unc"])
    except ValueError as e:
        return jsonify({"error": str(e)}), 400

    log.info("Adding share: label=%s unc=%s", body["label"], unc)

    share_id = str(uuid.uuid4())
    share = {
        "id":          share_id,
        "label":       body["label"].strip(),
        "unc":         unc,
        "username":    body["username"].strip(),
        "password":    body["password"],
        "domain":      body.get("domain", "").strip(),
        "smb_vers":    body.get("smb_vers", "3.0").strip() or "3.0",
        "mount_point": str(MOUNT_BASE / share_id),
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
        "id": share_id, "label": share["label"],
        "unc": share["unc"], "mounted": ok,
        "error": err if not ok else None,
    }), 201

@app.route("/api/shares/<share_id>", methods=["PUT"])
def update_share(share_id):
    body   = request.get_json(force=True)
    idx, s = find_share(share_id)
    if s is None:
        return jsonify({"error": "Share not found"}), 404

    shares = load_shares()
    unmount_share(s["mount_point"])

    if body.get("label"):    shares[idx]["label"]    = body["label"].strip()
    if body.get("username"): shares[idx]["username"]  = body["username"].strip()
    if body.get("password"): shares[idx]["password"]  = body["password"]
    if body.get("domain") is not None:
                             shares[idx]["domain"]    = body["domain"].strip()
    if body.get("smb_vers"): shares[idx]["smb_vers"]  = body["smb_vers"].strip()
    if body.get("unc"):
        try:
            shares[idx]["unc"] = normalise_unc(body["unc"])
        except ValueError as e:
            return jsonify({"error": str(e)}), 400

    ok, err = mount_share(shares[idx])
    shares[idx]["mounted"] = ok
    shares[idx]["error"]   = err if not ok else None
    save_shares(shares)

    return jsonify({"id": share_id, "mounted": ok, "error": err if not ok else None})

@app.route("/api/shares/<share_id>", methods=["DELETE"])
def remove_share(share_id):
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

@app.route("/api/scan")
def scan():
    shares    = load_shares()
    results   = []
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
            all_files.extend(scan_vbk_files(s["mount_point"]))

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
