import json
import sqlite3
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).parent
PUBLIC_DIR = ROOT / "public"
DB_PATH = ROOT / "data.db"


def ensure_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                license_plate TEXT NOT NULL,
                place_id TEXT,
                place_description TEXT,
                latitude REAL,
                longitude REAL,
                reported_at TEXT NOT NULL
            );
            """
        )
        conn.commit()


def parse_body_length(headers) -> int:
    try:
        return int(headers.get("Content-Length", 0))
    except (TypeError, ValueError):
        return 0


class ReportsHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:
        # Quieter logging; adjust as needed.
        return

    def do_OPTIONS(self) -> None:  # noqa: N802
        if self.path.startswith("/api/"):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            return
        return super().do_OPTIONS()

    def do_POST(self) -> None:  # noqa: N802
        if self.path == "/api/reports":
            self.handle_create_report()
        else:
            self.send_error(404, "Not Found")

    def do_GET(self) -> None:  # noqa: N802
        if self.path.startswith("/api/reports"):
            self.handle_list_reports()
        else:
            super().do_GET()

    def handle_create_report(self) -> None:
        length = parse_body_length(self.headers)
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self.send_error(400, "Invalid JSON payload")
            return

        license_plate = (payload.get("license_plate") or "").strip().upper()
        if not license_plate:
            self.send_error(400, "License plate is required")
            return

        reported_at = (payload.get("reported_at") or "").strip()
        if reported_at:
            try:
                # Validate timestamp format; stored as provided if parse succeeds.
                datetime.fromisoformat(reported_at)
            except ValueError:
                self.send_error(400, "reported_at must be ISO 8601 datetime")
                return
        else:
            reported_at = datetime.now(timezone.utc).isoformat()

        place_id = (payload.get("place_id") or "").strip() or None
        place_description = (payload.get("place_description") or "").strip() or None
        latitude = payload.get("latitude")
        longitude = payload.get("longitude")

        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                """
                INSERT INTO reports (
                    license_plate,
                    place_id,
                    place_description,
                    latitude,
                    longitude,
                    reported_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (license_plate, place_id, place_description, latitude, longitude, reported_at),
            )
            conn.commit()

        self._send_json({"status": "ok"})

    def handle_list_reports(self) -> None:
        # Return one row per license plate, ranked by report count.
        with sqlite3.connect(DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                """
                WITH latest AS (
                    SELECT
                        id,
                        license_plate,
                        place_description,
                        latitude,
                        longitude,
                        reported_at,
                        ROW_NUMBER() OVER (
                            PARTITION BY license_plate
                            ORDER BY datetime(reported_at) DESC, id DESC
                        ) AS rn
                    FROM reports
                ),
                counts AS (
                    SELECT license_plate, COUNT(*) AS cnt
                    FROM reports
                    GROUP BY license_plate
                )
                SELECT
                    l.license_plate,
                    c.cnt AS report_count,
                    l.place_description AS last_place_description,
                    l.latitude AS last_latitude,
                    l.longitude AS last_longitude,
                    l.reported_at AS last_reported_at
                FROM latest l
                JOIN counts c ON c.license_plate = l.license_plate
                WHERE l.rn = 1
                ORDER BY c.cnt DESC, datetime(l.reported_at) DESC
                """
            ).fetchall()

        payload: List[Dict[str, Any]] = []
        for row in rows:
            payload.append(
                {
                    "license_plate": row["license_plate"],
                    "report_count": row["report_count"],
                    "last_place_description": row["last_place_description"],
                    "last_latitude": row["last_latitude"],
                    "last_longitude": row["last_longitude"],
                    "last_reported_at": row["last_reported_at"],
                }
            )

        self._send_json(payload)

    def _send_json(self, body: Any, status: int = 200) -> None:
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(encoded)


def run_server(host: str = "127.0.0.1", port: int = 8000) -> None:
    ensure_db()
    server = ThreadingHTTPServer((host, port), ReportsHandler)
    print(f"Serving on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()
