# Access

`access` is the ceiling for every browse tool: `all` (the default), `ask-changes` or `read-only`.

| Level | Reads | Everything else |
|---|---|---|
| `all` | runs | runs |
| `ask-changes` | runs | asks first |
| `read-only` | runs | off |

The plugin's own methods follow the same table. `status` and `report` are reads. The browse server's 18 tools are
classified in the manifest:

| Class | Tools |
|---|---|
| `read` | `status`, `session_list`, `secrets_list`, `secrets_status` |
| `write` | `session_new`, `session_use`, `session_adopt`, `settings` |
| `delete` | `tabs_cleanup`, `session_reset`, `session_delete` |
| `export` | `network`, `recording`, `flight_recorder` |
| `admin` | `execute`, `secrets_run`, `secrets_refresh` |
| `share` | `session_allowlist` |

So `ask-changes` asks before each non-read call, and `read-only` turns those calls off. An agent's own rules and the
person's rules still win. A tool the server adds later is not in this manifest until the plugin's next release; it
follows the agent's own rules.

The generated rules are inserted after each agent's base allow. An agent that lacks them is named in `status`; the
plugin never patches it behind the person's back.

## With a pinned session

When `scope` is set, `src/scope.ts` narrows the rules further: `session_new`, `session_use`, `session_adopt`,
`session_delete` and `session_allowlist` are denied, and `execute` asks unless the session is read-only. See
[sessions and scope](../guides/sessions.md).
