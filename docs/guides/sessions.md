# Sessions and scope

The browse server keeps named sessions. An agent can create one, use it, adopt an existing one, reset it or delete it.
The `session_*` tools do that work.

## Pin a session

Set `scope` to pin the server to one session:

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.6",
      "options": {
        "scope": {
          "session": "research",
          "allowedOrigins": ["github.com", "*.wikipedia.org"],
          "readOnly": true
        }
      }
    }
  ]
}
```

- `session` is the browse session the server is pinned to. The default is `opencode`.
- `allowedOrigins` limits the hosts or origins the session's tabs may load. An empty list means no allowlist.
- `readOnly` makes the session read-only, and the relay refuses its input.

With `scope` set, `session_new`, `session_use`, `session_adopt`, `session_delete` and `session_allowlist` are denied, so
the server cannot leave the pinned session. `execute` asks unless the session is read-only.

## Choose access

`access` is the ceiling for every browse tool:

| Level | Reads | Everything else |
|---|---|---|
| `all` | runs | runs |
| `ask-changes` | runs | asks first |
| `read-only` | runs | off |

The manifest classifies each server tool, so `ask-changes` asks before every write, delete, export, share and admin
call, and `read-only` turns them off. An agent's own rules and the person's rules still win.

## Repair a lost scope

If the pinned session is missing or no longer has the configured scope, the report says `SCOPE_LOST` or
`SCOPE_UNREACHABLE`. Pair the browser, then run `/browse-doctor` to create or repair the session.
