#!/usr/bin/env python3
"""
HomesteelKK Fingerprint Attendance Gateway (ZKTeco K50/ID -> Google Apps Script)
ดึงเวลาสแกนลายนิ้วมือจากเครื่อง ZKTeco ผ่านวง LAN (TCP/IP Port 4370)
แล้วส่งขึ้น Google Sheet อัตโนมัติ (ไม่ลบข้อมูลในเครื่องสแกน)

Usage:
  python zk_sync.py                  # ซิงค์รายการใหม่เข้า Google Sheet
  python zk_sync.py --test           # ทดสอบเชื่อมต่อเครื่องสแกน + Google Apps Script (ไม่ส่งข้อมูล)
  python zk_sync.py --since 2026-11-01  # ดึงย้อนหลังตั้งแต่วันที่กำหนด
  python zk_sync.py --dry-run        # ดึงและแสดงจำนวนรายการที่จะส่ง โดยไม่ส่งจริง
"""

import argparse
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
from zk import ZK

# ป้องกัน error ภาษาไทยบน Windows console (cp874)
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"
STATE_PATH = BASE_DIR / "state.json"
LOG_DIR = BASE_DIR / "logs"
MAX_SENT_KEYS = 8000


def setup_logger() -> logging.Logger:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("zk_sync")
    logger.setLevel(logging.INFO)
    if logger.handlers:
        return logger

    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", "%Y-%m-%d %H:%M:%S")
    fh = RotatingFileHandler(
        LOG_DIR / "zk_sync.log", maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8"
    )
    fh.setFormatter(fmt)
    logger.addHandler(fh)

    ch = logging.StreamHandler(sys.stdout)
    ch.setFormatter(fmt)
    logger.addHandler(ch)
    return logger


def load_config(path: Path) -> Dict[str, Any]:
    if not path.exists():
        raise FileNotFoundError(
            f"ไม่พบไฟล์ตั้งค่า {path.name}\n"
            f"กรุณาคัดลอก config.example.json เป็น config.json แล้วใส่ค่า api_secret และ comm_key ครับ"
        )
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def load_state(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {"last_synced_ts": None, "sent_keys": []}
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return {"last_synced_ts": None, "sent_keys": []}
            data.setdefault("last_synced_ts", None)
            data.setdefault("sent_keys", [])
            return data
    except Exception:
        return {"last_synced_ts": None, "sent_keys": []}


def save_state(path: Path, state: Dict[str, Any]) -> None:
    keys = state.get("sent_keys") or []
    if len(keys) > MAX_SENT_KEYS:
        state["sent_keys"] = keys[-MAX_SENT_KEYS:]
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def connect_zk(dev_cfg: Dict[str, Any], logger: logging.Logger):
    ip = str(dev_cfg.get("ip", "192.168.5.200")).strip()
    port = int(dev_cfg.get("port", 4370))
    password = int(dev_cfg.get("comm_key", 0))
    timeout = int(dev_cfg.get("timeout", 15))
    force_udp = bool(dev_cfg.get("force_udp", False))

    # ลองโหมดที่ตั้งไว้ก่อน ถ้าไม่ติดจะลองสลับ TCP/UDP ให้อัตโนมัติ
    attempts = [force_udp, not force_udp]
    last_err: Optional[Exception] = None
    for use_udp in attempts:
        mode = "UDP" if use_udp else "TCP"
        try:
            logger.info("กำลังเชื่อมต่อเครื่องสแกน %s:%s (%s)...", ip, port, mode)
            zk = ZK(ip, port=port, timeout=timeout, password=password, force_udp=use_udp, ommit_ping=False)
            conn = zk.connect()
            logger.info("เชื่อมต่อเครื่องสแกนสำเร็จ (%s)", mode)
            return conn
        except Exception as e:
            last_err = e
            logger.warning("เชื่อมต่อโหมด %s ไม่สำเร็จ: %s", mode, e)

    raise RuntimeError(
        f"ไม่สามารถเชื่อมต่อเครื่องสแกน {ip}:{port} ได้ (กรุณาเช็คว่าต่อวง LAN 192.168.5.x และรหัส comm_key ถูกต้อง): {last_err}"
    )


def build_tx_key(device_id: str, fp_id: str, ts_str: str) -> str:
    compact = ts_str.replace("-", "").replace(":", "").replace(" ", "")
    return f"{device_id}|{fp_id}|{compact}"


def test_connections(cfg: Dict[str, Any], logger: logging.Logger) -> int:
    ok = True
    # 1) ทดสอบ Google Apps Script Health
    gas_url = str(cfg.get("gas", {}).get("webapp_url", "")).strip()
    try:
        logger.info("กำลังทดสอบเชื่อมต่อ Google Apps Script...")
        r = requests.get(gas_url, params={"action": "health"}, timeout=20)
        r.raise_for_status()
        data = r.json()
        if data.get("status") == "ok":
            logger.info("Google Apps Script ปกติ! เวลาเซิร์ฟเวอร์: %s", data.get("time"))
        else:
            logger.error("Google Apps Script ตอบกลับผิดปกติ: %s", data)
            ok = False
    except Exception as e:
        logger.error("เชื่อมต่อ Google Apps Script ไม่สำเร็จ: %s", e)
        ok = False

    # 2) ทดสอบเชื่อมต่อเครื่องสแกน ZKTeco
    conn = None
    try:
        conn = connect_zk(cfg["device"], logger)
        fw = conn.get_firmware_version()
        sn = conn.get_serialnumber()
        users = conn.get_users()
        logs = conn.get_attendance()
        logger.info("รุ่น/เฟิร์มแวร์: %s | Serial: %s", fw, sn)
        logger.info("จำนวนผู้ใช้ในเครื่อง: %d คน | บันทึกเวลาทั้งหมด: %d รายการ", len(users), len(logs))
        if logs:
            max_valid_dt = datetime.now() + timedelta(days=1)
            valid_logs = [x for x in logs if 2020 <= x.timestamp.year and x.timestamp <= max_valid_dt]
            bad_cnt = len(logs) - len(valid_logs)
            if bad_cnt > 0:
                logger.warning("พบข้อมูลเวลาเพี้ยน/อนาคตในเครื่อง %d รายการ (ระบบจะข้ามให้อัตโนมัติ)", bad_cnt)
            latest = sorted(valid_logs, key=lambda x: x.timestamp)[-5:]
            logger.info("ตัวอย่าง 5 รายการสแกนล่าสุดในเครื่อง:")
            for item in latest:
                logger.info("  - รหัสเครื่อง=%s | เวลา=%s", item.user_id, item.timestamp.strftime("%Y-%m-%d %H:%M:%S"))
    except Exception as e:
        logger.error("ทดสอบเครื่องสแกนไม่สำเร็จ: %s", e)
        ok = False
    finally:
        if conn:
            try:
                conn.disconnect()
            except Exception:
                pass

    if ok:
        logger.info("=== ทดสอบผ่านครบทุกจุด พร้อมใช้งานอัตโนมัติครับ! ===")
        return 0
    logger.error("=== พบปัญหาในการเชื่อมต่อ กรุณาตรวจสอบข้อความด้านบน ===")
    return 1


def push_batch(
    gas_cfg: Dict[str, Any], rows: List[Dict[str, Any]], logger: logging.Logger
) -> Tuple[int, int]:
    url = str(gas_cfg.get("webapp_url", "")).strip()
    api_secret = str(gas_cfg.get("api_secret", "")).strip()
    internal_secret = str(gas_cfg.get("internal_secret", "")).strip()

    if not url or not api_secret or api_secret == "PUT_YOUR_API_SECRET_HERE":
        raise ValueError("กรุณาใส่ค่า gas.api_secret ในไฟล์ config.json ก่อนใช้งานครับ")

    payload: Dict[str, Any] = {
        "action": "gateway_push",
        "api_secret": api_secret,
        "rows": rows,
    }
    if internal_secret:
        payload["internal_secret"] = internal_secret

    resp = requests.post(
        url,
        json=payload,
        headers={"Content-Type": "application/json"},
        timeout=90,
        allow_redirects=True,
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("status") != "ok":
        raise RuntimeError(f"Google Apps Script ปฏิเสธข้อมูล: {data.get('message') or data}")

    result = data.get("data") or {}
    inserted = int(result.get("inserted", 0))
    skipped = int(result.get("skipped", 0))
    unknown = result.get("unknownIds") or []
    if unknown:
        logger.warning("พบรหัสเครื่องที่ยังไม่ได้ผูกใน Employees: %s", ", ".join(map(str, unknown)))
    return inserted, skipped


def run_sync(cfg: Dict[str, Any], since_str: Optional[str], dry_run: bool, logger: logging.Logger) -> int:
    state = load_state(STATE_PATH)
    sent_keys_list: List[str] = list(state.get("sent_keys") or [])
    sent_keys_set = set(sent_keys_list)

    sync_cfg = cfg.get("sync") or {}
    initial_days = int(sync_cfg.get("initial_lookback_days", 30))
    overlap_days = int(sync_cfg.get("overlap_days", 2))
    batch_size = max(10, int(sync_cfg.get("batch_size", 300)))
    device_id = str(cfg.get("device", {}).get("device_id", "HSKK_K50")).strip() or "HSKK_K50"

    now = datetime.now()
    max_valid_dt = now + timedelta(days=1)
    if since_str:
        cutoff = datetime.strptime(since_str, "%Y-%m-%d")
        ignore_local_cache = True
    elif state.get("last_synced_ts"):
        last_dt = datetime.strptime(state["last_synced_ts"], "%Y-%m-%d %H:%M:%S")
        if last_dt > max_valid_dt:
            cutoff = now - timedelta(days=initial_days)
        else:
            cutoff = last_dt - timedelta(days=overlap_days)
        ignore_local_cache = False
    else:
        cutoff = now - timedelta(days=initial_days)
        ignore_local_cache = False

    logger.info("เริ่มซิงค์ข้อมูลสแกนนิ้ว (ตั้งแต่ %s เป็นต้นไป)", cutoff.strftime("%Y-%m-%d %H:%M:%S"))

    conn = None
    try:
        conn = connect_zk(cfg["device"], logger)
        logs = conn.get_attendance()
    finally:
        if conn:
            try:
                conn.disconnect()
            except Exception:
                pass

    logger.info("อ่านข้อมูลจากเครื่องสแกนได้ทั้งหมด %d รายการ", len(logs))

    pending: List[Dict[str, Any]] = []
    max_ts_dt: Optional[datetime] = None
    bad_ts_count = 0

    for item in sorted(logs, key=lambda x: x.timestamp):
        dt = item.timestamp
        if dt.year < 2020 or dt > max_valid_dt:
            bad_ts_count += 1
            continue
        if dt < cutoff:
            continue
        ts_str = dt.strftime("%Y-%m-%d %H:%M:%S")
        fp_id = str(item.user_id).strip()
        if not fp_id:
            continue
        tx_key = build_tx_key(device_id, fp_id, ts_str)
        if (not ignore_local_cache) and (tx_key in sent_keys_set):
            continue

        pending.append({
            "id": fp_id,
            "timestamp": ts_str,
            "device_id": device_id,
            "transaction_key": tx_key,
        })
        if max_ts_dt is None or dt > max_ts_dt:
            max_ts_dt = dt

    if not pending:
        logger.info("ไม่มีรายการสแกนนิ้วใหม่ที่ต้องส่ง (อัปเดตล่าสุดแล้ว)")
        return 0

    logger.info("พบรายการสแกนนิ้วใหม่ %d รายการ", len(pending))
    if dry_run:
        for row in pending[:10]:
            logger.info("  [DRY-RUN] รหัส=%s | เวลา=%s", row["id"], row["timestamp"])
        if len(pending) > 10:
            logger.info("  ... และอีก %d รายการ", len(pending) - 10)
        return 0

    total_inserted = 0
    total_skipped = 0
    for i in range(0, len(pending), batch_size):
        chunk = pending[i : i + batch_size]
        logger.info("กำลังส่งชุดที่ %d (%d รายการ) ขึ้น Google Sheet...", (i // batch_size) + 1, len(chunk))
        ins, skp = push_batch(cfg["gas"], chunk, logger)
        total_inserted += ins
        total_skipped += skp

        for row in chunk:
            k = row["transaction_key"]
            if k not in sent_keys_set:
                sent_keys_set.add(k)
                sent_keys_list.append(k)

        chunk_max = max(row["timestamp"] for row in chunk)
        if not state.get("last_synced_ts") or chunk_max > state["last_synced_ts"]:
            state["last_synced_ts"] = chunk_max
        state["sent_keys"] = sent_keys_list
        save_state(STATE_PATH, state)

    logger.info(
        "ซิงค์เสร็จสมบูรณ์! เพิ่มใหม่ %d รายการ, ซ้ำ/ข้าม %d รายการ (ล่าสุดถึง %s)",
        total_inserted,
        total_skipped,
        state.get("last_synced_ts"),
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="HomesteelKK ZKTeco K50 -> Google Sheet Sync")
    parser.add_argument("--test", action="store_true", help="ทดสอบเชื่อมต่อเครื่องสแกนและ Google Apps Script")
    parser.add_argument("--since", type=str, default=None, help="ดึงย้อนหลังตั้งแต่วันที่ (YYYY-MM-DD)")
    parser.add_argument("--dry-run", action="store_true", help="แสดงรายการที่จะส่งโดยไม่ส่งจริง")
    args = parser.parse_args()

    logger = setup_logger()
    try:
        cfg = load_config(CONFIG_PATH)
        if args.test:
            return test_connections(cfg, logger)
        return run_sync(cfg, args.since, args.dry_run, logger)
    except Exception as e:
        logger.error("เกิดข้อผิดพลาด: %s", e)
        return 1


if __name__ == "__main__":
    sys.exit(main())
