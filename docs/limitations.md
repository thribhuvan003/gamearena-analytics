# Limitations

## What the telemetry cannot show

- Only the first video is logged. When video stops or comes back is unknown.
- `client_reconnected` means the WebSocket came back, not the video.
- A possible rejoin (`possible_rejoin_of`) is a guess from timing: a connection that started within 10 seconds after another one in the session ended. It can also be another player.
- A connection without recorded errors may still have failed: the client may not have logged it.
- `disconnected_at` is empty when the client connected again after its last disconnect, because the real end was not logged.

## Not noticed automatically

A session is processed again only when its event count, newest event or `RULES_VERSION` changes. These are missed; `just rebuild` fixes them:

- an edit of a raw event that keeps the session's event count and newest time
- a session deleted from the raw telemetry
- a user agent that arrives after its session was processed

## Devices

Device, operating system and browser come from the user agent. Versions are saved but not shown, because browsers no longer report most of them correctly (for example, Windows 10 and 11 send the same value). Brave reports itself as Chrome.

## Classification choices

- The error type is a reporting priority, not a proven cause.
- Error messages are grouped with IP addresses, IDs and long numbers masked. App reports are grouped by their code only; the full message is in the connection's raw timeline.
- `400 Session has ended` is activity, not an error, because so far it was only logged after the session had ended. `just check` counts any that come earlier.
- An event that no rule knows is still an error if its state is `failed`, its level is `error`, or its name ends in `.failure`, `.error`, `.exhausted` or `.failed`.
