#!/usr/bin/env python3
"""Mini Discord — servidor privado para Termux (Python 3, somente biblioteca padrão)."""
from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import threading
import time
import unicodedata
import urllib.parse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = Path(os.environ.get("MINIDISCORD_DATA", str(ROOT / "data"))).expanduser()
DB_PATH = DATA_DIR / "mini-discord.sqlite3"
PHOTO_DIR = DATA_DIR / "photos"
AUDIO_DIR = DATA_DIR / "audio"
PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("BIND_HOST", "127.0.0.1")
MAX_PEOPLE = 5
MAX_PHOTO_BYTES = 3 * 1024 * 1024
MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_JSON_BYTES = 8 * 1024 * 1024
PRESENCE_TTL = 45
MESSAGE_TTL = 7 * 24 * 60 * 60
CLEANUP_INTERVAL = 5
_cleanup_lock = threading.Lock()
_last_cleanup = 0.0
_shutdown_event = threading.Event()
LOGIN_FAILURES: dict[str, tuple[int, float, float]] = {}
LOGIN_FAILURES_LOCK = threading.Lock()
RECORDING_UNTIL: dict[str, float] = {}
PASSWORD_ITERATIONS = 310_000

for folder in (DATA_DIR, PHOTO_DIR, AUDIO_DIR):
    folder.mkdir(parents=True, exist_ok=True)

ICE_SERVERS = [{"urls": "stun:stun.l.google.com:19302"}]
TURN_URLS = [u.strip() for u in os.environ.get("TURN_URLS", "").split(",") if u.strip()]
if TURN_URLS and os.environ.get("TURN_USERNAME") and os.environ.get("TURN_CREDENTIAL"):
    ICE_SERVERS.append({"urls": TURN_URLS, "username": os.environ["TURN_USERNAME"],
                        "credential": os.environ["TURN_CREDENTIAL"]})


def db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=15000")
    return conn


@contextmanager
def database():
    conn = db_connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with database() as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript("""
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL COLLATE BINARY UNIQUE,
            password_salt TEXT,
            password_hash TEXT,
            password_iterations INTEGER,
            is_owner INTEGER NOT NULL DEFAULT 0,
            photo_path TEXT,
            photo_mime TEXT,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at REAL NOT NULL,
            last_seen REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS live_presence (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            last_seen REAL NOT NULL,
            mic_muted INTEGER NOT NULL DEFAULT 0,
            sharing INTEGER NOT NULL DEFAULT 0,
            conn TEXT NOT NULL DEFAULT '',
            typing_until REAL NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS signals (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_user TEXT NOT NULL,
            to_user TEXT NOT NULL,
            payload TEXT NOT NULL,
            created_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_signals_target ON signals(to_user, id);
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL,
            created_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
        CREATE TABLE IF NOT EXISTS messages (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE,
            sender_id TEXT NOT NULL REFERENCES users(id),
            sender_name TEXT NOT NULL,
            kind TEXT NOT NULL,
            content TEXT,
            audio_path TEXT,
            audio_mime TEXT,
            duration REAL,
            reply_snapshot TEXT,
            created_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS message_access (
            message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(message_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS bans (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            block_new INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS muted (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS user_origin (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            PRIMARY KEY(user_id, kind, value)
        );
        CREATE INDEX IF NOT EXISTS idx_message_access_user ON message_access(user_id, message_id);
        """)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def normalize_password(value: object) -> str:
    if not isinstance(value, str) or len(value) < 8 or len(value) > 128:
        raise ValueError("A senha deve ter entre 8 e 128 caracteres.")
    if not value.strip():
        raise ValueError("Digite uma senha válida.")
    return value


def password_record(password: str) -> tuple[str, str, int]:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt,
                                 PASSWORD_ITERATIONS, dklen=32)
    return salt.hex(), digest.hex(), PASSWORD_ITERATIONS


def verify_password(password: str, user: sqlite3.Row) -> bool:
    if not user["password_salt"] or not user["password_hash"] or not user["password_iterations"]:
        return False
    try:
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                     bytes.fromhex(user["password_salt"]),
                                     int(user["password_iterations"]), dklen=32).hex()
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest, user["password_hash"])


def issue_session(con: sqlite3.Connection, user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    con.execute("INSERT INTO sessions(token_hash,user_id,created_at,last_seen) VALUES(?,?,?,?)",
                (token_digest(token), user_id, now, now))
    return token


def login_rate_key(handler: "App", name: str) -> str:
    address = handler.headers.get("CF-Connecting-IP", "")[:64]
    if not address:
        address = handler.client_address[0]
    return f"{address}:{name.casefold()}"


def login_blocked(key: str) -> bool:
    now = time.time()
    with LOGIN_FAILURES_LOCK:
        attempts, window_start, blocked_until = LOGIN_FAILURES.get(key, (0, now, 0.0))
        if blocked_until > now:
            return True
        if blocked_until and now >= blocked_until:
            LOGIN_FAILURES.pop(key, None)
    return False


def record_login_failure(key: str) -> None:
    now = time.time()
    with LOGIN_FAILURES_LOCK:
        attempts, window_start, blocked_until = LOGIN_FAILURES.get(key, (0, now, 0.0))
        if now - window_start >= 900:
            attempts, window_start = 0, now
        attempts += 1
        LOGIN_FAILURES[key] = (attempts, window_start, now + 900 if attempts >= 5 else 0.0)
        if len(LOGIN_FAILURES) > 5000:
            expired = [item for item, value in LOGIN_FAILURES.items()
                       if now - value[1] >= 900]
            for item in expired:
                LOGIN_FAILURES.pop(item, None)


def clear_login_failures(key: str) -> None:
    with LOGIN_FAILURES_LOCK:
        LOGIN_FAILURES.pop(key, None)


KICKED: set[str] = set()
WATCHING: dict[str, str] = {}
LOCKED_MESSAGE = "A sala foi trancada por um administrador."
BANNED_MESSAGE = "Sua conta foi banida pelo dono da sala."

def origins(handler: "App") -> list[tuple[str, str]]:
    found = []
    device = handler.headers.get("X-Device", "")[:64]
    if re.fullmatch(r"[A-Za-z0-9-]{16,64}", device):
        found.append(("device", device))
    address = handler.headers.get("CF-Connecting-IP", "")[:64] or handler.client_address[0]
    if address not in ("127.0.0.1", "::1"):
        found.append(("ip", address))
    return found

def remember_origin(con: sqlite3.Connection, handler: "App", user_id: str) -> None:
    con.executemany("INSERT OR IGNORE INTO user_origin(user_id,kind,value) VALUES(?,?,?)",
                    [(user_id, kind, value) for kind, value in origins(handler)])

def is_banned(con: sqlite3.Connection, user_id: str) -> bool:
    return con.execute("SELECT 1 FROM bans WHERE user_id=?", (user_id,)).fetchone() is not None

def force_muted(con: sqlite3.Connection, user_id: str) -> bool:
    return con.execute("SELECT 1 FROM muted WHERE user_id=?", (user_id,)).fetchone() is not None

def setting_on(con: sqlite3.Connection, key: str, default: bool = False) -> bool:
    row = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] == "1" if row else default

def normalize_name(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("Digite um nome válido.")
    if not value or value.startswith(" ") or value.endswith(" "):
        raise ValueError("O nome não pode começar nem terminar com espaço.")
    name = unicodedata.normalize("NFC", re.sub(r" {2,}", " ", value))
    if not name or len(name) > 15:
        raise ValueError("O nome deve ter no máximo 15 caracteres.")
    if not any(ch.isalpha() or ch.isdigit() for ch in name):
        raise ValueError("O nome precisa conter pelo menos uma letra ou número.")
    for ch in name:
        if ch in " _-." or ch.isalpha() or ch.isdigit():
            continue
        raise ValueError("Use apenas letras, números, espaços, _, - e ponto.")
    return name


def add_event(con: sqlite3.Connection, kind: str, payload: dict) -> None:
    con.execute("INSERT INTO events(kind,payload,created_at) VALUES(?,?,?)",
                (kind, json.dumps(payload, ensure_ascii=False), time.time()))


def ensure_owner_setup() -> str | None:
    with database() as con:
        existing = con.execute("SELECT id FROM users WHERE is_owner=1 LIMIT 1").fetchone()
    code_file = DATA_DIR / "owner_setup_code.txt"
    if existing:
        if code_file.exists():
            try:
                code_file.unlink()
            except OSError:
                pass
        return None
    if code_file.exists():
        code = code_file.read_text(encoding="utf-8").strip()
    else:
        code = secrets.token_urlsafe(9)
        code_file.write_text(code, encoding="utf-8")
        try:
            code_file.chmod(0o600)
        except OSError:
            pass
    print("\n[Mini Discord] PRIMEIRA CONFIGURAÇÃO", flush=True)
    print(f"[Mini Discord] Código do proprietário: {code}", flush=True)
    print("[Mini Discord] Digite esse código apenas no primeiro acesso do proprietário.\n", flush=True)
    return code


def start_android_keepalive() -> None:
    wake = shutil.which("termux-wake-lock")
    if wake:
        try:
            subprocess.run([wake], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=4, check=False)
        except (OSError, subprocess.TimeoutExpired):
            pass


def stop_android_keepalive() -> None:
    unlock = shutil.which("termux-wake-unlock")
    if unlock:
        try:
            subprocess.run([unlock], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=4, check=False)
        except (OSError, subprocess.TimeoutExpired):
            pass


def cleanup_if_due() -> None:
    global _last_cleanup
    now = time.time()
    if now - _last_cleanup < CLEANUP_INTERVAL:
        return
    with _cleanup_lock:
        if now - _last_cleanup < CLEANUP_INTERVAL:
            return
        expired_audio: list[str] = []
        referenced_photos: set[str] = set()
        referenced_audio: set[str] = set()
        with database() as con:
            stale = con.execute("""
                SELECT p.user_id,u.name FROM live_presence p JOIN users u ON u.id=p.user_id
                WHERE p.last_seen < ?
            """, (now - PRESENCE_TTL,)).fetchall()
            for row in stale:
                con.execute("DELETE FROM live_presence WHERE user_id=?", (row["user_id"],))
                add_event(con, "member_leave", {"user_id": row["user_id"], "name": row["name"], "disconnected": True})
            old_msgs = con.execute("SELECT id,audio_path FROM messages WHERE created_at < ?", (now - MESSAGE_TTL,)).fetchall()
            for row in old_msgs:
                if row["audio_path"]:
                    expired_audio.append(row["audio_path"])
                con.execute("DELETE FROM messages WHERE id=?", (row["id"],))
            con.execute("DELETE FROM events WHERE created_at < ?", (now - MESSAGE_TTL,))
            con.execute("DELETE FROM signals WHERE created_at < ?", (now - 300,))
            referenced_photos = {row["photo_path"] for row in con.execute(
                "SELECT photo_path FROM users WHERE photo_path IS NOT NULL").fetchall()}
            referenced_audio = {row["audio_path"] for row in con.execute(
                "SELECT audio_path FROM messages WHERE audio_path IS NOT NULL").fetchall()}
        for rel in expired_audio:
            try:
                (DATA_DIR / rel).unlink(missing_ok=True)
            except OSError:
                pass
        cutoff = now - 60 * 60
        for folder, referenced in ((PHOTO_DIR, referenced_photos), (AUDIO_DIR, referenced_audio)):
            try:
                for media_file in folder.iterdir():
                    rel = f"{folder.name}/{media_file.name}"
                    try:
                        if media_file.is_file() and rel not in referenced and media_file.stat().st_mtime < cutoff:
                            media_file.unlink(missing_ok=True)
                    except OSError:
                        pass
            except OSError:
                pass
        _last_cleanup = now


def maintenance_loop() -> None:
    while not _shutdown_event.wait(CLEANUP_INTERVAL):
        try:
            cleanup_if_due()
        except Exception as exc:
            print(f"[Mini Discord] Manutenção: {type(exc).__name__}", flush=True)


def user_from_token(handler: "App") -> sqlite3.Row | None:
    header = handler.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    token = header[7:].strip()
    if len(token) < 20 or len(token) > 200:
        return None
    with database() as con:
        row = con.execute("SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id "
                          "WHERE s.token_hash=?", (token_digest(token),)).fetchone()
        if row:
            con.execute("UPDATE sessions SET last_seen=? WHERE token_hash=?",
                        (time.time(), token_digest(token)))
        return row


def active_count(con: sqlite3.Connection, now: float | None = None) -> int:
    t = now if now is not None else time.time()
    return int(con.execute("SELECT COUNT(*) FROM live_presence WHERE last_seen>=?", (t - PRESENCE_TTL,)).fetchone()[0])


class App(BaseHTTPRequestHandler):
    server_version = "MiniDiscord/1.0"

    def log_message(self, fmt: str, *args) -> None:
        return

    def _headers(self, content_type: str, length: int, status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "microphone=(self), display-capture=(self)")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()

    def send_bytes(self, body: bytes, content_type: str = "application/octet-stream", status: int = 200) -> None:
        self._headers(content_type, len(body), status)
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_json(self, obj: object, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_bytes(body, "application/json; charset=utf-8", status)

    def read_body(self, limit: int = MAX_JSON_BYTES) -> bytes | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json({"error": "Tamanho inválido."}, 400)
            return None
        if length < 0 or length > limit:
            self.send_json({"error": "O arquivo ou pedido é maior que o permitido."}, 413)
            return None
        body = self.rfile.read(length)
        if len(body) != length:
            self.send_json({"error": "Envio incompleto."}, 400)
            return None
        return body

    def read_json(self, limit: int = MAX_JSON_BYTES) -> dict | None:
        body = self.read_body(limit)
        if body is None:
            return None
        try:
            value = json.loads(body.decode("utf-8"))
            if not isinstance(value, dict):
                raise ValueError
            return value
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self.send_json({"error": "Pedido inválido."}, 400)
            return None

    def require_user(self) -> sqlite3.Row | None:
        user = user_from_token(self)
        if not user:
            self.send_json({"error": "Sessão não reconhecida. Entre novamente."}, 401)
            return None
        with database() as con:
            banned = is_banned(con, user["id"])
            locked = not user["is_owner"] and setting_on(con, "locked")
        if banned:
            self.send_json({"error": BANNED_MESSAGE}, 403)
            return None
        if locked:
            self.send_json({"error": LOCKED_MESSAGE}, 423)
            return None
        return user

    def do_GET(self) -> None:
        cleanup_if_due()
        path = urllib.parse.urlsplit(self.path).path
        if path == "/":
            return self.serve_file(WEB_DIR / "index.html")
        if path in ("/styles.css", "/app.js"):
            return self.serve_file(WEB_DIR / path.lstrip("/"))
        if path in ("/rnnoise/index.js", "/rnnoise/rnnoise-worklet.js", "/rnnoise/gate-worklet.js",
                    "/rnnoise/rnnoise.wasm", "/rnnoise/rnnoise_simd.wasm"):
            return self.serve_file(WEB_DIR / path.lstrip("/"))
        if path == "/api/status":
            with database() as con:
                owner = con.execute("SELECT id FROM users WHERE is_owner=1 LIMIT 1").fetchone()
                count = active_count(con)
                locked = setting_on(con, "locked")
            return self.send_json({"owner_setup_needed": owner is None, "count": count,
                                   "max_people": MAX_PEOPLE, "locked": locked})
        if path == "/api/config":
            user = self.require_user()
            if not user:
                return
            return self.send_json({"ice_servers": ICE_SERVERS, "max_people": MAX_PEOPLE})
        if path == "/api/admin/panel":
            user = self.require_user()
            if not user:
                return
            if not user["is_owner"]:
                return self.send_json({"error": "Apenas o dono pode fazer isso."}, 403)
            with database() as con:
                rows = con.execute("SELECT u.id,u.name,u.photo_path,u.created_at,b.created_at AS banned_at,b.block_new "
                                   "FROM users u LEFT JOIN bans b ON b.user_id=u.id WHERE u.is_owner=0 "
                                   "ORDER BY u.created_at DESC").fetchall()
                locked = setting_on(con, "locked")
                entry_effect = setting_on(con, "entry_effect", True)
            return self.send_json({"locked": locked, "entry_effect": entry_effect, "accounts": [
                {"id": r["id"], "name": r["name"], "has_photo": bool(r["photo_path"]), "created_at": r["created_at"],
                 "banned_at": r["banned_at"], "block_new": bool(r["block_new"])} for r in rows]})
        if path == "/api/me":
            user = self.require_user()
            if not user:
                return
            return self.send_json(self.public_user(user))
        if path == "/api/sync":
            user = self.require_user()
            if not user:
                return
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            try:
                event_after = max(0, int(query.get("events", ["0"])[0]))
                signal_after = max(0, int(query.get("signals", ["0"])[0]))
            except ValueError:
                return self.send_json({"error": "Cursor inválido."}, 400)
            now = time.time()
            with database() as con:
                present = con.execute("SELECT user_id FROM live_presence WHERE user_id=?", (user["id"],)).fetchone()
                if not present:
                    if user["id"] in KICKED:
                        return self.send_json({"error": "Você foi removido da chamada pelo dono."}, 423)
                    return self.send_json({"error": "Você saiu da sala."}, 410)
                con.execute("UPDATE live_presence SET last_seen=? WHERE user_id=?", (now, user["id"]))
                people = con.execute("""
                    SELECT u.id,u.name,u.is_owner,u.photo_path,p.mic_muted,p.sharing,p.conn,p.typing_until
                    FROM live_presence p JOIN users u ON u.id=p.user_id
                    WHERE p.last_seen>=? ORDER BY u.created_at
                """, (now - PRESENCE_TTL,)).fetchall()
                events = con.execute("SELECT id,kind,payload,created_at FROM events WHERE id>? ORDER BY id LIMIT 150",
                                      (event_after,)).fetchall()
                signals = con.execute("SELECT id,from_user,payload FROM signals WHERE to_user=? AND id>? ORDER BY id LIMIT 100",
                                      (user["id"], signal_after)).fetchall()
                muted_me = force_muted(con, user["id"])
                muted_ids = {r["user_id"] for r in con.execute("SELECT user_id FROM muted")}
                entry_effect = setting_on(con, "entry_effect", True)
                if signals:
                    con.executemany("DELETE FROM signals WHERE id=?", [(s["id"],) for s in signals])
            return self.send_json({
                "people": [{"id": p["id"], "name": p["name"], "owner": bool(p["is_owner"]), "force_muted": p["id"] in muted_ids,
                            "has_photo": bool(p["photo_path"]), "mic_muted": bool(p["mic_muted"]),
                            "sharing": bool(p["sharing"]), "watching": WATCHING.get(p["id"], ""), "conn": p["conn"], "typing": p["typing_until"] > now,
                            "recording": RECORDING_UNTIL.get(p["id"], 0) > now} for p in people],
                "events": [{"id": e["id"], "kind": e["kind"], "payload": json.loads(e["payload"]),
                            "created_at": e["created_at"]} for e in events],
                "signals": [{"id": s["id"], "from": s["from_user"], "payload": json.loads(s["payload"])} for s in signals],
                "event_cursor": events[-1]["id"] if events else event_after,
                "signal_cursor": signals[-1]["id"] if signals else signal_after,
                "count": len(people), "max_people": MAX_PEOPLE, "force_mute": muted_me, "entry_effect": entry_effect
            })
        if path == "/api/messages":
            user = self.require_user()
            if not user:
                return
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            try:
                after = max(0, int(query.get("after", ["0"])[0]))
                before = max(0, int(query.get("before", ["0"])[0]))
            except ValueError:
                return self.send_json({"error": "Cursor inválido."}, 400)
            with database() as con:
                if before:
                    rows = con.execute("""
                        SELECT m.*,u.photo_path AS sender_photo FROM messages m
                        JOIN message_access a ON a.message_id=m.id
                        JOIN users u ON u.id=m.sender_id
                        WHERE a.user_id=? AND m.seq<? ORDER BY m.seq DESC LIMIT 100
                    """, (user["id"], before)).fetchall()
                    rows = list(reversed(rows))
                elif after:
                    rows = con.execute("""
                        SELECT m.*,u.photo_path AS sender_photo FROM messages m
                        JOIN message_access a ON a.message_id=m.id
                        JOIN users u ON u.id=m.sender_id
                        WHERE a.user_id=? AND m.seq>? ORDER BY m.seq ASC LIMIT 100
                    """, (user["id"], after)).fetchall()
                else:
                    rows = con.execute("""
                        SELECT m.*,u.photo_path AS sender_photo FROM messages m
                        JOIN message_access a ON a.message_id=m.id
                        JOIN users u ON u.id=m.sender_id
                        WHERE a.user_id=? ORDER BY m.seq DESC LIMIT 100
                    """, (user["id"],)).fetchall()
                    rows = list(reversed(rows))
            return self.send_json({"messages": [self.public_message(r) for r in rows],
                                   "cursor": rows[-1]["seq"] if rows else after})
        if path.startswith("/api/photo/"):
            user = self.require_user()
            if not user:
                return
            target = path.rsplit("/", 1)[-1]
            with database() as con:
                row = con.execute("SELECT photo_path,photo_mime FROM users WHERE id=?", (target,)).fetchone()
            if not row or not row["photo_path"]:
                return self.send_bytes(b"", "application/octet-stream", 404)
            try:
                body = (DATA_DIR / row["photo_path"]).read_bytes()
            except OSError:
                return self.send_bytes(b"", "application/octet-stream", 404)
            return self.send_bytes(body, row["photo_mime"] or "image/webp")
        if path.startswith("/api/audio/"):
            user = self.require_user()
            if not user:
                return
            message_id = path.rsplit("/", 1)[-1]
            with database() as con:
                row = con.execute("""
                    SELECT m.audio_path,m.audio_mime FROM messages m
                    JOIN message_access a ON a.message_id=m.id
                    WHERE m.id=? AND a.user_id=? AND m.kind='audio'
                """, (message_id, user["id"])).fetchone()
            if not row or not row["audio_path"]:
                return self.send_bytes(b"", "application/octet-stream", 404)
            try:
                body = (DATA_DIR / row["audio_path"]).read_bytes()
            except OSError:
                return self.send_bytes(b"", "application/octet-stream", 404)
            return self.send_bytes(body, row["audio_mime"] or "audio/webm")
        return self.send_json({"error": "Não encontrado."}, 404)

    def serve_file(self, path: Path) -> None:
        try:
            resolved = path.resolve()
            if WEB_DIR.resolve() not in resolved.parents and resolved != (WEB_DIR / "index.html").resolve():
                return self.send_json({"error": "Não encontrado."}, 404)
            body = resolved.read_bytes()
        except OSError:
            return self.send_json({"error": "Arquivo não encontrado."}, 404)
        mime = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript"}.get(
            path.suffix) or mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if mime in ("text/css", "application/javascript"):
            mime += "; charset=utf-8"
        self.send_bytes(body, mime)

    @staticmethod
    def public_user(user: sqlite3.Row) -> dict:
        return {"id": user["id"], "name": user["name"], "owner": bool(user["is_owner"]),
                "has_photo": bool(user["photo_path"]),
                "needs_password": not bool(user["password_hash"])}

    @staticmethod
    def public_message(row: sqlite3.Row) -> dict:
        reply = None
        try:
            reply = json.loads(row["reply_snapshot"]) if row["reply_snapshot"] else None
        except json.JSONDecodeError:
            pass
        return {"seq": row["seq"], "id": row["id"], "sender_id": row["sender_id"],
                "sender_name": row["sender_name"], "kind": row["kind"], "content": row["content"],
                "duration": row["duration"], "reply": reply, "created_at": row["created_at"],
                "sender_has_photo": bool(row["sender_photo"])}

    def do_POST(self) -> None:
        cleanup_if_due()
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/bootstrap":
            data = self.read_json(16_384)
            if data is None:
                return
            try:
                name = normalize_name(data.get("name"))
                password = normalize_password(data.get("password"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            code_file = DATA_DIR / "owner_setup_code.txt"
            if not code_file.exists():
                return self.send_json({"error": "A configuração inicial já foi concluída."}, 409)
            saved_code = code_file.read_text(encoding="utf-8").strip()
            supplied = str(data.get("code", ""))
            if not hmac.compare_digest(saved_code.encode(), supplied.encode()):
                return self.send_json({"error": "Código do proprietário incorreto."}, 403)
            user_id = secrets.token_hex(16)
            salt, digest, iterations = password_record(password)
            try:
                with database() as con:
                    if con.execute("SELECT 1 FROM users WHERE is_owner=1 LIMIT 1").fetchone():
                        return self.send_json({"error": "O proprietário já foi configurado."}, 409)
                    con.execute("INSERT INTO users(id,token_hash,name,password_salt,password_hash,password_iterations,is_owner,created_at,updated_at) "
                                "VALUES(?,?,?,?,?,?,?,?,?)",
                                (user_id, secrets.token_hex(32), name, salt, digest, iterations, 1, time.time(), time.time()))
                    token = issue_session(con, user_id)
            except sqlite3.IntegrityError:
                return self.send_json({"error": "Esse nome já está registrado."}, 409)
            try:
                code_file.unlink()
            except OSError:
                pass
            return self.send_json({"token": token})

        if path == "/api/register":
            data = self.read_json(16_384)
            if data is None:
                return
            try:
                name = normalize_name(data.get("name"))
                password = normalize_password(data.get("password"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            salt, digest, iterations = password_record(password)
            user_id = secrets.token_hex(16)
            now = time.time()
            try:
                with database() as con:
                    if not con.execute("SELECT 1 FROM users WHERE is_owner=1 LIMIT 1").fetchone():
                        return self.send_json({"error": "O proprietário ainda precisa configurar a sala."}, 409)
                    if setting_on(con, "locked"):
                        return self.send_json({"error": LOCKED_MESSAGE}, 423)
                    for kind, value in origins(self):
                        if con.execute("SELECT 1 FROM bans b JOIN user_origin o ON o.user_id=b.user_id "
                                       "WHERE b.block_new=1 AND o.kind=? AND o.value=?", (kind, value)).fetchone():
                            return self.send_json({"error": "A criação de contas está bloqueada neste aparelho ou rede."}, 403)
                    con.execute("INSERT INTO users(id,token_hash,name,password_salt,password_hash,password_iterations,is_owner,created_at,updated_at) "
                                "VALUES(?,?,?,?,?,?,?,?,?)",
                                (user_id, secrets.token_hex(32), name, salt, digest, iterations, 0, now, now))
                    token = issue_session(con, user_id)
                    remember_origin(con, self, user_id)
            except sqlite3.IntegrityError:
                return self.send_json({"error": "Esse nome de usuário já está em uso."}, 409)
            return self.send_json({"token": token})

        if path == "/api/login":
            data = self.read_json(16_384)
            if data is None:
                return
            try:
                name = normalize_name(data.get("name"))
                password = normalize_password(data.get("password"))
            except ValueError:
                return self.send_json({"error": "Nome de usuário ou senha incorretos."}, 401)
            key = login_rate_key(self, name)
            if login_blocked(key):
                return self.send_json({"error": "Muitas tentativas. Aguarde 15 minutos para tentar novamente."}, 429)
            with database() as con:
                user = con.execute("SELECT * FROM users WHERE name=? COLLATE BINARY", (name,)).fetchone()
                if not user or not verify_password(password, user):
                    record_login_failure(key)
                    return self.send_json({"error": "Nome de usuário ou senha incorretos."}, 401)
                if is_banned(con, user["id"]):
                    return self.send_json({"error": BANNED_MESSAGE}, 403)
                token = issue_session(con, user["id"])
                remember_origin(con, self, user["id"])
            clear_login_failures(key)
            return self.send_json({"token": token})

        if path == "/api/account/password":
            user = self.require_user()
            if not user:
                return
            data = self.read_json(16_384)
            if data is None:
                return
            try:
                password = normalize_password(data.get("password"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            salt, digest, iterations = password_record(password)
            with database() as con:
                current = con.execute("SELECT password_hash FROM users WHERE id=?", (user["id"],)).fetchone()
                if current["password_hash"]:
                    return self.send_json({"error": "Esta conta já possui uma senha."}, 409)
                con.execute("UPDATE users SET password_salt=?,password_hash=?,password_iterations=?,updated_at=? WHERE id=?",
                            (salt, digest, iterations, time.time(), user["id"]))
            return self.send_json({"ok": True})

        if path == "/api/logout":
            user = self.require_user()
            if not user:
                return
            token = self.headers.get("Authorization", "")[7:].strip()
            with database() as con:
                con.execute("DELETE FROM sessions WHERE token_hash=?", (token_digest(token),))
                con.execute("DELETE FROM live_presence WHERE user_id=?", (user["id"],))
            return self.send_json({"ok": True})

        user = self.require_user()
        if not user:
            return

        if path.startswith("/api/admin/"):
            if not user["is_owner"]:
                return self.send_json({"error": "Apenas o dono pode fazer isso."}, 403)
            data = self.read_json(16_384)
            if data is None:
                return
            action = path.rsplit("/", 1)[-1]
            files = []
            with database() as con:
                if action in ("lock", "effect"):
                    key = "locked" if action == "lock" else "entry_effect"
                    con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                                (key, "1" if data.get("on") is True else "0"))
                    if action == "lock" and data.get("on") is True:
                        con.execute("DELETE FROM live_presence WHERE user_id<>?", (user["id"],))
                        con.execute("DELETE FROM signals")
                    return self.send_json({"ok": True})
                target = con.execute("SELECT id,name,is_owner,photo_path FROM users WHERE id=?",
                                     (str(data.get("user_id", "")),)).fetchone()
                if not target or target["is_owner"] or action not in ("kick", "ban", "unban", "mute", "delete"):
                    return self.send_json({"error": "Ação inválida."}, 400)
                if action == "unban":
                    con.execute("DELETE FROM bans WHERE user_id=?", (target["id"],))
                    return self.send_json({"ok": True})
                if action == "mute":
                    if data.get("on") is True:
                        con.execute("INSERT OR IGNORE INTO muted(user_id) VALUES(?)", (target["id"],))
                        con.execute("UPDATE live_presence SET mic_muted=1 WHERE user_id=?", (target["id"],))
                    else:
                        con.execute("DELETE FROM muted WHERE user_id=?", (target["id"],))
                    return self.send_json({"ok": True})
                if action == "ban":
                    con.execute("INSERT OR REPLACE INTO bans(user_id,block_new,created_at) VALUES(?,?,?)",
                                (target["id"], int(data.get("block_new") is True), time.time()))
                elif action == "kick":
                    KICKED.add(target["id"])
                con.execute("DELETE FROM live_presence WHERE user_id=?", (target["id"],))
                con.execute("DELETE FROM signals WHERE to_user=? OR from_user=?", (target["id"], target["id"]))
                add_event(con, "member_leave", {"user_id": target["id"], "name": target["name"], "disconnected": False})
                if action == "delete":
                    for row in con.execute("SELECT id,audio_path FROM messages WHERE sender_id=?", (target["id"],)).fetchall():
                        files.append(row["audio_path"])
                        add_event(con, "message_deleted", {"message_id": row["id"]})
                    files.append(target["photo_path"])
                    con.execute("DELETE FROM messages WHERE sender_id=?", (target["id"],))
                    con.execute("DELETE FROM users WHERE id=?", (target["id"],))
            for relative in filter(None, files):
                try:
                    (DATA_DIR / relative).unlink(missing_ok=True)
                except OSError:
                    pass
            return self.send_json({"ok": True})

        if path == "/api/enter":
            KICKED.discard(user["id"])
            now = time.time()
            with database() as con:
                con.execute("BEGIN IMMEDIATE")
                existing = con.execute("SELECT last_seen FROM live_presence WHERE user_id=?", (user["id"],)).fetchone()
                already_active = bool(existing and existing["last_seen"] >= now - PRESENCE_TTL)
                if not already_active and active_count(con, now) >= MAX_PEOPLE:
                    return self.send_json({"error": "A sala já está cheia (5/5)."}, 409)
                con.execute("DELETE FROM signals WHERE to_user=? OR from_user=?", (user["id"], user["id"]))
                previous_event = con.execute("SELECT COALESCE(MAX(id),0) FROM events").fetchone()[0]
                was_present = con.execute("SELECT 1 FROM live_presence WHERE user_id=?", (user["id"],)).fetchone()
                WATCHING.pop(user["id"], None)
                con.execute("INSERT INTO live_presence(user_id,last_seen,mic_muted,sharing,conn) VALUES(?,?,0,0,?) "
                            "ON CONFLICT(user_id) DO UPDATE SET last_seen=excluded.last_seen,mic_muted=0,sharing=0,conn=excluded.conn",
                            (user["id"], now, secrets.token_hex(8)))
                remember_origin(con, self, user["id"])
                kind = "owner_join" if user["is_owner"] else "member_join"
                if not was_present:
                    add_event(con, kind, {"user_id": user["id"], "name": user["name"]})
            return self.send_json({"ok": True, "profile": self.public_user(user), "event_cursor": previous_event})

        if path == "/api/leave":
            with database() as con:
                con.execute("DELETE FROM live_presence WHERE user_id=?", (user["id"],))
                add_event(con, "member_leave", {"user_id": user["id"], "name": user["name"], "disconnected": False})
            return self.send_json({"ok": True})

        if path == "/api/profile/name":
            data = self.read_json(16_384)
            if data is None:
                return
            try:
                name = normalize_name(data.get("name"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            try:
                with database() as con:
                    con.execute("UPDATE users SET name=?,updated_at=? WHERE id=?", (name, time.time(), user["id"]))
                    con.execute("UPDATE messages SET sender_name=? WHERE sender_id=?", (name, user["id"]))
                    reply_rows = con.execute("SELECT id,reply_snapshot FROM messages WHERE reply_snapshot IS NOT NULL").fetchall()
                    for reply_row in reply_rows:
                        try:
                            snapshot = json.loads(reply_row["reply_snapshot"])
                        except json.JSONDecodeError:
                            continue
                        if snapshot.get("author_id") == user["id"]:
                            snapshot["author"] = name
                            con.execute("UPDATE messages SET reply_snapshot=? WHERE id=?",
                                        (json.dumps(snapshot, ensure_ascii=False), reply_row["id"]))
                    add_event(con, "profile_changed", {"user_id": user["id"], "name": name})
            except sqlite3.IntegrityError:
                return self.send_json({"error": "Esse nome já está registrado por outra pessoa."}, 409)
            return self.send_json({"ok": True, "name": name})

        if path == "/api/profile/photo":
            body = self.read_body(MAX_PHOTO_BYTES)
            if body is None:
                return
            mime = self.headers.get("Content-Type", "").split(";", 1)[0].lower()
            signatures = {"image/webp": body.startswith(b"RIFF") and body[8:12] == b"WEBP",
                          "image/jpeg": body.startswith(b"\xff\xd8\xff"),
                          "image/png": body.startswith(b"\x89PNG\r\n\x1a\n")}
            if not signatures.get(mime, False):
                return self.send_json({"error": "Envie uma foto JPG, PNG ou WebP válida."}, 415)
            rel = f"photos/{user['id']}.{ 'webp' if mime == 'image/webp' else 'jpg' if mime == 'image/jpeg' else 'png'}"
            try:
                (DATA_DIR / rel).write_bytes(body)
            except OSError:
                return self.send_json({"error": "Não foi possível salvar a foto."}, 500)
            with database() as con:
                old = con.execute("SELECT photo_path FROM users WHERE id=?", (user["id"],)).fetchone()
                con.execute("UPDATE users SET photo_path=?,photo_mime=?,updated_at=? WHERE id=?",
                            (rel, mime, time.time(), user["id"]))
                add_event(con, "profile_photo", {"user_id": user["id"], "has_photo": True})
            if old and old["photo_path"] and old["photo_path"] != rel:
                try:
                    (DATA_DIR / old["photo_path"]).unlink(missing_ok=True)
                except OSError:
                    pass
            return self.send_json({"ok": True, "has_photo": True})

        if path == "/api/profile/photo/delete":
            with database() as con:
                old = con.execute("SELECT photo_path FROM users WHERE id=?", (user["id"],)).fetchone()
                con.execute("UPDATE users SET photo_path=NULL,photo_mime=NULL,updated_at=? WHERE id=?",
                            (time.time(), user["id"]))
                add_event(con, "profile_photo", {"user_id": user["id"], "has_photo": False})
            if old and old["photo_path"]:
                try:
                    (DATA_DIR / old["photo_path"]).unlink(missing_ok=True)
                except OSError:
                    pass
            return self.send_json({"ok": True, "has_photo": False})

        if path == "/api/messages":
            data = self.read_json()
            if data is None:
                return
            content = data.get("content")
            if not isinstance(content, str) or content == "":
                return self.send_json({"error": "Digite uma mensagem."}, 400)
            try:
                reply_snapshot = self.get_reply_snapshot(user["id"], data.get("reply_to"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            return self.create_message(user, "text", content, None, None, reply_snapshot)

        if path.startswith("/api/messages/") and path.endswith("/delete"):
            message_id = path.split("/")[-2]
            audio_path = None
            with database() as con:
                row = con.execute("SELECT sender_id,audio_path FROM messages WHERE id=?", (message_id,)).fetchone()
                if not row:
                    return self.send_json({"error": "Mensagem não encontrada."}, 404)
                if row["sender_id"] != user["id"]:
                    return self.send_json({"error": "Você só pode apagar suas mensagens."}, 403)
                audio_path = row["audio_path"]
                con.execute("DELETE FROM messages WHERE id=?", (message_id,))
                add_event(con, "message_deleted", {"message_id": message_id})
            if audio_path:
                try:
                    (DATA_DIR / audio_path).unlink(missing_ok=True)
                except OSError:
                    pass
            return self.send_json({"ok": True})

        if path == "/api/audio":
            body = self.read_body(MAX_AUDIO_BYTES)
            if body is None:
                return
            mime = self.headers.get("Content-Type", "audio/webm").split(";", 1)[0].lower()
            ext_map = {"audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a"}
            if mime not in ext_map or not body:
                return self.send_json({"error": "Formato de áudio não suportado."}, 415)
            try:
                duration = float(self.headers.get("X-Audio-Duration", "0"))
            except ValueError:
                duration = 0
            if duration <= 0 or duration > 60.5:
                return self.send_json({"error": "O áudio deve ter no máximo 1 minuto."}, 400)
            try:
                reply_snapshot = self.get_reply_snapshot(user["id"], self.headers.get("X-Reply-To"))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            message_id = secrets.token_hex(16)
            rel = f"audio/{message_id}.{ext_map[mime]}"
            try:
                (DATA_DIR / rel).write_bytes(body)
            except OSError:
                return self.send_json({"error": "Não foi possível salvar o áudio."}, 500)
            return self.create_message(user, "audio", None, rel, mime, reply_snapshot,
                                       duration=duration, message_id=message_id)

        if path == "/api/signal":
            data = self.read_json(256_000)
            if data is None:
                return
            to_user = str(data.get("to", ""))
            payload = data.get("payload")
            if not re.fullmatch(r"[a-f0-9]{32}", to_user) or not isinstance(payload, dict):
                return self.send_json({"error": "Sinalização inválida."}, 400)
            with database() as con:
                target = con.execute("SELECT user_id FROM live_presence WHERE user_id=? AND last_seen>=?",
                                     (to_user, time.time() - PRESENCE_TTL)).fetchone()
                if not target:
                    return self.send_json({"error": "Participante desconectado."}, 410)
                con.execute("INSERT INTO signals(from_user,to_user,payload,created_at) VALUES(?,?,?,?)",
                            (user["id"], to_user, json.dumps(payload, separators=(",", ":")), time.time()))
            return self.send_json({"ok": True})

        if path == "/api/watch":
            data = self.read_json(1_024)
            if data is None:
                return
            WATCHING[user["id"]] = str(data.get("user_id", ""))[:64]
            return self.send_json({"ok": True})

        if path == "/api/presence":
            data = self.read_json(16_384)
            if data is None:
                return
            mic_muted = bool(data.get("mic_muted", False))
            sharing = bool(data.get("sharing", False))
            with database() as con:
                if force_muted(con, user["id"]):
                    mic_muted = True
                con.execute("UPDATE live_presence SET last_seen=?,mic_muted=?,sharing=? WHERE user_id=?",
                            (time.time(), int(mic_muted), int(sharing), user["id"]))
            return self.send_json({"ok": True})

        if path == "/api/typing":
            data = self.read_json(16_384)
            if data is None:
                return
            until = time.time() + 3 if data.get("typing") else 0
            if "recording" in data:
                RECORDING_UNTIL[user["id"]] = time.time() + 3 if data.get("recording") else 0
            with database() as con:
                con.execute("UPDATE live_presence SET typing_until=? WHERE user_id=?", (until, user["id"]))
            return self.send_json({"ok": True})

        if path == "/api/event":
            data = self.read_json(16_384)
            if data is None:
                return
            allowed = {"mic_muted", "audio_muted", "share_started", "share_stopped"}
            kind = data.get("kind")
            if kind not in allowed:
                return self.send_json({"error": "Evento inválido."}, 400)
            with database() as con:
                add_event(con, kind, {"user_id": user["id"], "muted": bool(data.get("muted", False))})
            return self.send_json({"ok": True})

        if path == "/api/share-quality":
            data = self.read_json(16_384)
            if data is None:
                return
            target = str(data.get("to", ""))
            quality = data.get("quality")
            if quality not in ("low", "balanced", "high") or not re.fullmatch(r"[a-f0-9]{32}", target):
                return self.send_json({"error": "Qualidade inválida."}, 400)
            with database() as con:
                con.execute("INSERT INTO signals(from_user,to_user,payload,created_at) VALUES(?,?,?,?)",
                            (user["id"], target, json.dumps({"type": "shareQuality", "quality": quality}), time.time()))
            return self.send_json({"ok": True})

        return self.send_json({"error": "Não encontrado."}, 404)

    def get_reply_snapshot(self, user_id: str, reply_to: object) -> str | None:
        if not reply_to:
            return None
        if not isinstance(reply_to, str) or len(reply_to) > 64:
            raise ValueError("Resposta inválida.")
        with database() as con:
            row = con.execute("""
                SELECT m.id,m.sender_id,m.sender_name,m.kind,m.content,m.duration FROM messages m
                JOIN message_access a ON a.message_id=m.id
                WHERE m.id=? AND a.user_id=?
            """, (reply_to, user_id)).fetchone()
        if not row:
            raise ValueError("A mensagem original não está disponível.")
        preview = row["content"] if row["kind"] == "text" else "Áudio gravado"
        preview = (preview or "")[:180]
        return json.dumps({"id": row["id"], "author_id": row["sender_id"],
                           "author": row["sender_name"], "preview": preview}, ensure_ascii=False)

    def create_message(self, user: sqlite3.Row, kind: str, content: str | None, audio_path: str | None,
                       audio_mime: str | None, reply_snapshot: str | None, duration: float | None = None,
                       message_id: str | None = None):
        message_id = message_id or secrets.token_hex(16)
        now = time.time()
        with database() as con:
            active = con.execute("SELECT user_id FROM live_presence WHERE last_seen>=?", (now - PRESENCE_TTL,)).fetchall()
            active_ids = [r["user_id"] for r in active]
            if user["id"] not in active_ids:
                if audio_path:
                    try:
                        (DATA_DIR / audio_path).unlink(missing_ok=True)
                    except OSError:
                        pass
                return self.send_json({"error": "Entre novamente na sala para enviar mensagens."}, 409)
            cur = con.execute("""INSERT INTO messages(id,sender_id,sender_name,kind,content,audio_path,audio_mime,duration,reply_snapshot,created_at)
                                 VALUES(?,?,?,?,?,?,?,?,?,?)""",
                              (message_id, user["id"], user["name"], kind, content, audio_path, audio_mime,
                               duration, reply_snapshot, now))
            con.executemany("INSERT INTO message_access(message_id,user_id) VALUES(?,?)",
                            [(message_id, uid) for uid in active_ids])
            seq = cur.lastrowid
            con.execute("UPDATE live_presence SET typing_until=0 WHERE user_id=?", (user["id"],))
            add_event(con, "message_new", {"message_id": message_id, "seq": seq})
        return self.send_json({"ok": True, "id": message_id, "seq": seq})


def main() -> None:
    init_db()
    ensure_owner_setup()
    server = ThreadingHTTPServer((HOST, PORT), App)
    server.daemon_threads = True
    start_android_keepalive()
    maintenance = threading.Thread(target=maintenance_loop, name="MiniDiscord-Maintenance", daemon=True)
    maintenance.start()
    print("[Mini Discord] Servidor iniciado.", flush=True)
    print(f"[Mini Discord] Endereço local: http://127.0.0.1:{PORT}", flush=True)
    print("[Mini Discord] Use o Cloudflare Tunnel já configurado para acesso externo.", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("\n[Mini Discord] Encerrando servidor...", flush=True)
    finally:
        _shutdown_event.set()
        server.server_close()
        stop_android_keepalive()


if __name__ == "__main__":
    main()
