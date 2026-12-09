"""Checks pipeline/useragent.py with real user agents from session_client_connections. Run with just test."""

import unittest
from datetime import datetime, timezone

from pipeline import classify, useragent

FIELDS = (
    "device_type",
    "os_name",
    "os_version",
    "browser_name",
    "browser_version",
    "browser_engine",
)
CASES = [
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
        ("Desktop", "Windows", "10 or 11", "Chrome", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0",
        ("Desktop", "Windows", "10 or 11", "Edge", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36",
        ("Mobile", "Android", "Not reported", "Chrome", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
        ("Tablet", "Android", "Not reported", "Chrome", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Safari/605.1.15",
        ("Desktop", "macOS", "Not reported", "Safari", "26", "WebKit"),
    ),
    (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
        ("Desktop", "macOS", "Not reported", "Chrome", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1",
        ("Mobile", "iOS", "18.7", "Safari", "26", "WebKit"),
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/149.0.7827.137 Mobile/15E148 Safari/604.1",
        ("Mobile", "iOS", "26.5", "Chrome", "149", "WebKit"),
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        ("Mobile", "iOS", "18.7", "In-app browser", "Unknown", "WebKit"),
    ),
    (
        "Mozilla/5.0 (iPad; CPU OS 27_0_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/441.5.989047059 Mobile/15E148 Safari/604.1",
        ("Tablet", "iOS", "27.0", "Google app", "441", "WebKit"),
    ),
    (
        "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36",
        ("Desktop", "ChromeOS", "Not reported", "Chrome", "154", "Chromium"),
    ),
    (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
        ("Desktop", "Linux", "Not reported", "Chrome", "149", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; NetCast; U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 SmartTV/10.0 Colt/2.0",
        ("Smart TV", "webOS", "Not reported", "TV browser", "120", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 9; AFTSS) AppleWebKit/537.36 (KHTML, like Gecko) Silk/138.18.2 like Chrome/138.0.7204.244 Safari/537.36",
        ("Smart TV", "Android TV", "Not reported", "TV browser", "138", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 9; MiTV-AXSO0 Build/PI; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.179 Mobile Safari/537.36",
        ("Smart TV", "Android TV", "Not reported", "TV browser", "138", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 12; Smart TV Build/STT2.230203.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/154.0.8037.107 Mobile Safari/537.36",
        ("Smart TV", "Android TV", "Not reported", "TV browser", "154", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Linux; Android 14; XstreamIPTV1-VT Build/UKG3.241009.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/154.0.8037.106 Mobile Safari/537.36",
        ("Smart TV", "Android TV", "Not reported", "TV browser", "154", "Chromium"),
    ),
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0",
        ("Desktop", "Windows", "10 or 11", "Firefox", "135", "Gecko"),
    ),
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 OPR/133.0.0.0",
        ("Desktop", "Windows", "10 or 11", "Opera", "133", "Chromium"),
    ),
]


class UserAgents(unittest.TestCase):
    def test_real_user_agents(self):
        for user_agent, expected in CASES:
            with self.subTest(user_agent=user_agent):
                parsed = useragent.parse(user_agent)
                self.assertEqual(tuple(parsed[field] for field in FIELDS), expected)

    def test_missing_or_unreadable_is_unknown(self):
        """Shown separately on the dashboard, never guessed."""
        for user_agent in (None, "", "curl/8.4.0"):
            with self.subTest(user_agent=user_agent):
                self.assertEqual(set(useragent.parse(user_agent).values()), {"Unknown"})

    def test_outcome_rows_carry_the_parsed_fields(self):
        events = [
            {
                "id": "e1",
                "session_id": "s1",
                "connection_id": "c1",
                "role": "client",
                "source": "system",
                "level": "info",
                "event": "client_connected",
                "state": None,
                "stage": None,
                "code": None,
                "message": None,
                "recorded_at": datetime(2026, 10, 1, tzinfo=timezone.utc),
            }
        ]
        _, outcomes = classify.classify_session(events, {"c1": CASES[0][0]})
        self.assertEqual(
            (
                outcomes[0]["user_agent"],
                outcomes[0]["browser_name"],
                outcomes[0]["os_version"],
            ),
            (CASES[0][0], "Chrome", "10 or 11"),
        )


if __name__ == "__main__":
    unittest.main()
