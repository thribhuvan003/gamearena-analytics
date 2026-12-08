"""Read the device, operating system and browser from a user agent.

Browsers now always send the same value for some parts. Those parts are
"Not reported", never a guess:
  Windows 10 and 11 both send "Windows NT 10.0"      -> version "10 or 11"
  every Mac browser sends "Mac OS X 10_15_7"         -> version "Not reported"
  Chrome on Android sends "Android 10; K"            -> version "Not reported"
  ChromeOS and Linux send no real version            -> version "Not reported"
  Brave sends exactly what Chrome sends              -> counted as Chrome
  an iPad that asks for the desktop site sends a Mac -> counted as a Mac
Anything else that is not recognised is "Unknown".
"""

import re

# The columns of client_outcomes that parse() fills.
FIELDS = (
    "device_type",
    "os_name",
    "os_version",
    "browser_name",
    "browser_version",
    "browser_engine",
)
UNKNOWN = "Unknown"
NOT_REPORTED = "Not reported"

WINDOWS_VERSIONS = {
    "10.0": "10 or 11",
    "6.3": "8.1",
    "6.2": "8",
    "6.1": "7",
    "6.0": "Vista",
    "5.1": "XP",
}

# A TV platform or brand, or an Android model (the text before " Build/") with "TV"
# in its name, like MiTV-AXSO0.
TV = re.compile(
    r"SmartTV|NetCast|Web0S|webOS|Tizen|BRAVIA|AFT\w|CrKey|HbbTV"
    r"|;[^;)]*TV[^;)]* Build/",
    re.IGNORECASE,
)

# (name, pattern that finds the major version, engine). The first match wins, so the
# order matters: Edge, Opera, Samsung and Yandex also say "Chrome/", and Chrome also
# says "Safari/".
BROWSERS = (
    ("Edge", r"Edg(?:e|A)?/(\d+)", "Chromium"),
    ("Opera", r"OPR/(\d+)", "Chromium"),
    ("Samsung Internet", r"SamsungBrowser/(\d+)", "Chromium"),
    ("Yandex", r"YaBrowser/(\d+)", "Chromium"),
    ("Firefox", r"Firefox/(\d+)", "Gecko"),
    # A web page inside an Android app.
    ("Android WebView", r"; wv\).*Chrome/(\d+)", "Chromium"),
    ("Chrome", r"Chrome/(\d+)", "Chromium"),
    ("Safari", r"Version/(\d+).*Safari/", "WebKit"),
)

# On iOS these names are used, and the engine is WebKit.
IOS_BROWSERS = (
    ("Chrome", r"CriOS/(\d+)", "WebKit"),
    ("Firefox", r"FxiOS/(\d+)", "WebKit"),
    ("Edge", r"EdgiOS/(\d+)", "WebKit"),
    ("Opera", r"(?:OPiOS|OPT)/(\d+)", "WebKit"),
    ("Google app", r"GSA/(\d+)", "WebKit"),
    ("Instagram (in-app)", r"Instagram (\d+)", "WebKit"),
    ("Facebook (in-app)", r"FBAV/(\d+)", "WebKit"),
    ("Safari", r"Version/(\d+).*Safari/", "WebKit"),
)


def parse(user_agent):
    """Return {field: value} for every one of FIELDS."""
    user_agent = (user_agent or "").strip()
    if not user_agent:
        return dict.fromkeys(FIELDS, UNKNOWN)

    device_type, os_name, os_version = find_device_and_os(user_agent)
    browser_name, browser_version, browser_engine = find_browser(
        user_agent, device_type, os_name
    )
    return {
        "device_type": device_type,
        "os_name": os_name,
        "os_version": os_version,
        "browser_name": browser_name,
        "browser_version": browser_version,
        "browser_engine": browser_engine,
    }


def find_device_and_os(user_agent):
    """Return the device type, operating system and its reported version."""
    if TV.search(user_agent):
        if re.search(r"NetCast|Web0S|webOS", user_agent, re.IGNORECASE):
            return "Smart TV", "webOS", NOT_REPORTED
        if "Tizen" in user_agent:
            return "Smart TV", "Tizen", NOT_REPORTED
        if "Android" in user_agent:
            return "Smart TV", "Android TV", NOT_REPORTED
        return "Smart TV", "Other", NOT_REPORTED

    ios = re.search(r"(iPhone|iPad|iPod)[^)]*? OS (\d+)_(\d+)", user_agent)
    if ios:
        device, major, minor = ios.groups()
        device_type = "Tablet" if device == "iPad" else "Mobile"
        return device_type, "iOS", f"{major}.{minor}"

    if "Android" in user_agent:
        # Phones say Mobile, tablets do not.
        device_type = "Mobile" if "Mobile" in user_agent else "Tablet"
        version = first_match(r"Android (\d+(?:\.\d+)?)", user_agent)
        # Chrome always sends version 10 and model K, whatever the phone is.
        if version is None or "Android 10; K)" in user_agent:
            version = NOT_REPORTED
        return device_type, "Android", version

    if "Windows NT" in user_agent:
        version = first_match(r"Windows NT (\d+\.\d+)", user_agent)
        return "Desktop", "Windows", WINDOWS_VERSIONS.get(version, UNKNOWN)

    if "Macintosh" in user_agent:
        version = first_match(r"Mac OS X (\d+[_.]\d+)", user_agent)
        if version is None or version in ("10_15", "10.15"):
            return "Desktop", "macOS", NOT_REPORTED
        return "Desktop", "macOS", version.replace("_", ".")

    if "CrOS" in user_agent:
        return "Desktop", "ChromeOS", NOT_REPORTED
    if "Linux" in user_agent or "X11" in user_agent:
        return "Desktop", "Linux", NOT_REPORTED
    return UNKNOWN, UNKNOWN, UNKNOWN


def find_browser(user_agent, device_type, os_name):
    """Return the browser name, its major version and its engine."""
    if device_type == "Smart TV":
        version = first_match(r"Chrome/(\d+)", user_agent)
        if version:
            return "TV browser", version, "Chromium"
        return "TV browser", UNKNOWN, UNKNOWN

    known_browsers = IOS_BROWSERS if os_name == "iOS" else BROWSERS
    for name, pattern, engine in known_browsers:
        version = first_match(pattern, user_agent)
        if version:
            return name, version, engine

    if os_name == "iOS":
        return "In-app browser", UNKNOWN, "WebKit"
    return UNKNOWN, UNKNOWN, UNKNOWN


def first_match(pattern, text):
    """Return what the pattern's first group found, or None."""
    match = re.search(pattern, text)
    return match.group(1) if match else None
