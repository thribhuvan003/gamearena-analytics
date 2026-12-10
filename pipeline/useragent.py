"""Read the device type, operating system and browser from a user agent.

Called by classify.classify_session for each connection. Brave sends exactly what
Chrome sends, so it is counted as Chrome; an iPad that asks for the desktop site is
counted as a Mac. Anything not recognised is "Unknown".
"""

import re

# The columns of client_outcomes that parse() fills.
FIELDS = ("device_type", "os_name", "browser_name", "browser_engine")
UNKNOWN = "Unknown"

# A TV platform or brand, or an Android model (the text before " Build/") with "TV"
# in its name, like MiTV-AXSO0.
TV = re.compile(
    r"SmartTV|NetCast|Web0S|webOS|Tizen|BRAVIA|AFT\w|CrKey|HbbTV"
    r"|;[^;)]*TV[^;)]* Build/",
    re.IGNORECASE,
)

# (name, pattern, engine). The first match wins, so the order matters: Edge, Opera,
# Samsung and Yandex also say "Chrome/", and Chrome also says "Safari/".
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

    device_type, os_name = find_device_and_os(user_agent)
    browser_name, browser_engine = find_browser(user_agent, device_type, os_name)
    return {
        "device_type": device_type,
        "os_name": os_name,
        "browser_name": browser_name,
        "browser_engine": browser_engine,
    }


def find_device_and_os(user_agent):
    """Return the device type and the operating system."""
    if TV.search(user_agent):
        if re.search(r"NetCast|Web0S|webOS", user_agent, re.IGNORECASE):
            return "Smart TV", "webOS"
        if "Tizen" in user_agent:
            return "Smart TV", "Tizen"
        if "Android" in user_agent:
            return "Smart TV", "Android TV"
        return "Smart TV", "Other"

    ios = re.search(r"(iPhone|iPad|iPod)[^)]*? OS \d+_\d+", user_agent)
    if ios:
        return ("Tablet" if ios.group(1) == "iPad" else "Mobile"), "iOS"

    if "Android" in user_agent:
        # Phones say Mobile, tablets do not.
        return ("Mobile" if "Mobile" in user_agent else "Tablet"), "Android"
    if "Windows NT" in user_agent:
        return "Desktop", "Windows"
    if "Macintosh" in user_agent:
        return "Desktop", "macOS"
    if "CrOS" in user_agent:
        return "Desktop", "ChromeOS"
    if "Linux" in user_agent or "X11" in user_agent:
        return "Desktop", "Linux"
    return UNKNOWN, UNKNOWN


def find_browser(user_agent, device_type, os_name):
    """Return the browser name and its engine."""
    if device_type == "Smart TV":
        if re.search(r"Chrome/\d+", user_agent):
            return "TV browser", "Chromium"
        return "TV browser", UNKNOWN

    known_browsers = IOS_BROWSERS if os_name == "iOS" else BROWSERS
    for name, pattern, engine in known_browsers:
        if re.search(pattern, user_agent):
            return name, engine

    if os_name == "iOS":
        return "In-app browser", "WebKit"
    return UNKNOWN, UNKNOWN
