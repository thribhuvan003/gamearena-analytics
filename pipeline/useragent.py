"""Reads the device type, operating system and browser from a connection's user agent. A pure function, no database.

Browsers now always send the same value for some parts. Those parts are "Not reported", never a guess:
  Windows 10 and 11 both send "Windows NT 10.0"      -> version "10 or 11"
  every Mac browser sends "Mac OS X 10_15_7"         -> version "Not reported"
  Chrome on Android sends "Android 10; K"            -> version "Not reported"
  ChromeOS and Linux send no real version            -> version "Not reported"
  Brave sends exactly what Chrome sends              -> counted as Chrome
  an iPad that asks for the desktop site sends a Mac -> counted as a Mac
Anything else that is not recognised is "Unknown".
"""

import re

FIELDS = ("device_type", "os_name", "os_version", "browser_name", "browser_version", "browser_engine")   # columns of client_outcomes
UNKNOWN = "Unknown"
NOT_REPORTED = "Not reported"

WINDOWS_VERSIONS = {"10.0": "10 or 11", "6.3": "8.1", "6.2": "8", "6.1": "7", "6.0": "Vista", "5.1": "XP"}

# A TV platform or brand, or an Android model (the text before " Build/") with "TV" in its name, like MiTV-AXSO0.
TV = re.compile(r"SmartTV|NetCast|Web0S|webOS|Tizen|BRAVIA|AFT\w|CrKey|HbbTV|;[^;)]*TV[^;)]* Build/", re.IGNORECASE)

# (name, pattern that finds the major version, engine). The first match wins, so the order matters:
# Edge, Opera, Samsung and Yandex also say "Chrome/", and Chrome also says "Safari/".
IOS_BROWSERS = (   # every browser on iOS uses WebKit
    ("Chrome", r"CriOS/(\d+)", "WebKit"),
    ("Firefox", r"FxiOS/(\d+)", "WebKit"),
    ("Edge", r"EdgiOS/(\d+)", "WebKit"),
    ("Opera", r"(?:OPiOS|OPT)/(\d+)", "WebKit"),
    ("Google app", r"GSA/(\d+)", "WebKit"),
    ("Instagram (in-app)", r"Instagram (\d+)", "WebKit"),
    ("Facebook (in-app)", r"FBAV/(\d+)", "WebKit"),
    ("Safari", r"Version/(\d+).*Safari/", "WebKit"),
)
BROWSERS = (
    ("Edge", r"Edg(?:e|A)?/(\d+)", "Chromium"),
    ("Opera", r"OPR/(\d+)", "Chromium"),
    ("Samsung Internet", r"SamsungBrowser/(\d+)", "Chromium"),
    ("Yandex", r"YaBrowser/(\d+)", "Chromium"),
    ("Firefox", r"Firefox/(\d+)", "Gecko"),
    ("Android WebView", r"; wv\).*Chrome/(\d+)", "Chromium"),   # a web page inside an Android app
    ("Chrome", r"Chrome/(\d+)", "Chromium"),
    ("Safari", r"Version/(\d+).*Safari/", "WebKit"),
)


def parse(user_agent):
    """Return {field: value} for every one of FIELDS."""
    user_agent = (user_agent or "").strip()
    if not user_agent:
        return dict.fromkeys(FIELDS, UNKNOWN)
    device_type, os_name, os_version = find_device_and_os(user_agent)
    browser_name, browser_version, browser_engine = find_browser(user_agent, device_type, os_name)
    return dict(zip(FIELDS, (device_type, os_name, os_version, browser_name, browser_version, browser_engine)))


def find_device_and_os(ua):
    """Return (device_type, os_name, os_version)."""
    if TV.search(ua):
        if re.search(r"NetCast|Web0S|webOS", ua, re.IGNORECASE):
            return "Smart TV", "webOS", NOT_REPORTED
        if "Tizen" in ua:
            return "Smart TV", "Tizen", NOT_REPORTED
        return "Smart TV", "Android TV" if "Android" in ua else "Other", NOT_REPORTED
    ios = re.search(r"(iPhone|iPad|iPod)[^)]*? OS (\d+)_(\d+)", ua)
    if ios:
        return "Tablet" if ios.group(1) == "iPad" else "Mobile", "iOS", f"{ios.group(2)}.{ios.group(3)}"
    if "Android" in ua:
        device_type = "Mobile" if "Mobile" in ua else "Tablet"   # phones say Mobile, tablets do not
        version = first_match(r"Android (\d+(?:\.\d+)?)", ua)
        frozen = "Android 10; K)" in ua   # always version 10 and model K, whatever the phone is
        return device_type, "Android", NOT_REPORTED if frozen or version is None else version
    if "Windows NT" in ua:
        return "Desktop", "Windows", WINDOWS_VERSIONS.get(first_match(r"Windows NT (\d+\.\d+)", ua), UNKNOWN)
    if "Macintosh" in ua:
        version = first_match(r"Mac OS X (\d+[_.]\d+)", ua)
        frozen = version is None or version.replace(".", "_") == "10_15"
        return "Desktop", "macOS", NOT_REPORTED if frozen else version.replace("_", ".")
    if "CrOS" in ua:
        return "Desktop", "ChromeOS", NOT_REPORTED
    if "Linux" in ua or "X11" in ua:
        return "Desktop", "Linux", NOT_REPORTED
    return UNKNOWN, UNKNOWN, UNKNOWN


def find_browser(ua, device_type, os_name):
    """Return (browser_name, major version, engine)."""
    if device_type == "Smart TV":
        version = first_match(r"Chrome/(\d+)", ua)
        return "TV browser", version or UNKNOWN, "Chromium" if version else UNKNOWN
    known_browsers = IOS_BROWSERS if os_name == "iOS" else BROWSERS
    for name, pattern, engine in known_browsers:
        version = first_match(pattern, ua)
        if version:
            return name, version, engine
    if os_name == "iOS":
        return "In-app browser", UNKNOWN, "WebKit"
    return UNKNOWN, UNKNOWN, UNKNOWN


def first_match(pattern, text):
    """Return what the pattern's first group found, or None."""
    match = re.search(pattern, text)
    return match.group(1) if match else None
