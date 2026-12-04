# useragent.py: one client connection's user agent (session_client_connections.user_agent) -> device type, OS, browser and engine.
# Parsed once by the pipeline and stored on client_outcomes, so the dashboard only counts columns. Pure function, no database.
#
# Only what the string really says. Browsers now freeze parts of it, so those parts are "Not reported", never a guess:
#   Windows 10 and 11 both send "Windows NT 10.0"       -> os_version "10 or 11"
#   every Mac browser sends "Mac OS X 10_15_7"          -> os_version "Not reported"
#   Chrome on Android sends "Android 10; K"             -> os_version "Not reported"
#   ChromeOS and Linux carry no real version            -> os_version "Not reported"
#   Brave sends exactly Chrome's string                 -> counted as Chrome
#   an iPad asking for the desktop site sends a Mac string -> counted as a Mac
# Anything not recognised is "Unknown", shown separately on the dashboard.
# After changing this file, bump RULES_VERSION in rules.py: saved connections are parsed again only when their session is reclassified.

import re

FIELDS = ("device_type", "os_name", "os_version", "browser_name", "browser_version", "browser_engine")   # the columns on client_outcomes
UNKNOWN = "Unknown"
NOT_REPORTED = "Not reported"

WINDOWS_VERSIONS = {"10.0": "10 or 11", "6.3": "8.1", "6.2": "8", "6.1": "7", "6.0": "Vista", "5.1": "XP"}

# A TV: a TV platform or brand token, or an Android device model (the text before " Build/") that contains "TV" (MiTV-AXSO0, SWTV-24AE-4K, Smart TV)
TV = re.compile(r"SmartTV|NetCast|Web0S|webOS|Tizen|BRAVIA|AFT\w|CrKey|HbbTV|;[^;)]*TV[^;)]* Build/", re.IGNORECASE)

# Browsers, first match wins: (name, pattern whose group is the major version, engine). A browser's own token comes before the ones it
# copies: Edge, Opera, Samsung and Yandex also say Chrome/, and Chrome also says Safari/.
IOS_BROWSERS = (                                       # on iOS every browser is WebKit; no match = an app's built-in web view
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
    ("Android WebView", r"; wv\).*Chrome/(\d+)", "Chromium"),   # an Android app's built-in web view
    ("Chrome", r"Chrome/(\d+)", "Chromium"),                     # Brave too: it sends Chrome's exact string
    ("Safari", r"Version/(\d+).*Safari/", "WebKit"),
)


def parse(user_agent):                                        # {field: value} for FIELDS. Called by classify.classify_session
    ua = (user_agent or "").strip()
    if not ua:
        return dict.fromkeys(FIELDS, UNKNOWN)
    device, os_name, os_version = device_and_os(ua)
    return dict(zip(FIELDS, (device, os_name, os_version, *browser(ua, device, os_name))))


def device_and_os(ua):                                        # (device_type, os_name, os_version). Called by parse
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
        device = "Mobile" if "Mobile" in ua else "Tablet"   # Android phones say Mobile; tablets do not
        version = first(r"Android (\d+(?:\.\d+)?)", ua)
        frozen = "Android 10; K)" in ua                      # Chrome's reduced string: always "10" and model "K"
        return device, "Android", NOT_REPORTED if frozen or version is None else version
    if "Windows NT" in ua:
        return "Desktop", "Windows", WINDOWS_VERSIONS.get(first(r"Windows NT (\d+\.\d+)", ua), UNKNOWN)
    if "Macintosh" in ua:
        version = first(r"Mac OS X (\d+[_.]\d+)", ua)
        frozen = version is None or version.replace(".", "_") == "10_15"
        return "Desktop", "macOS", NOT_REPORTED if frozen else version.replace("_", ".")
    if "CrOS" in ua:
        return "Desktop", "ChromeOS", NOT_REPORTED
    if "Linux" in ua or "X11" in ua:
        return "Desktop", "Linux", NOT_REPORTED
    return UNKNOWN, UNKNOWN, UNKNOWN


def browser(ua, device, os_name):                             # (browser_name, major version, engine). Called by parse
    if device == "Smart TV":
        version = first(r"Chrome/(\d+)", ua)
        return "TV browser", version or UNKNOWN, "Chromium" if version else UNKNOWN
    for name, pattern, engine in IOS_BROWSERS if os_name == "iOS" else BROWSERS:
        version = first(pattern, ua)
        if version:
            return name, version, engine
    return ("In-app browser", UNKNOWN, "WebKit") if os_name == "iOS" else (UNKNOWN, UNKNOWN, UNKNOWN)


def first(pattern, text):                                     # The first group of the first match, else None. Called by device_and_os and browser
    match = re.search(pattern, text)
    return match.group(1) if match else None
