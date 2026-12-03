# Commands

Five slash commands are host surfaces, not contract methods. They print a report into the session and never drive the
browser.

| Command | Does |
|---|---|
| `/browse-status` | Shows the mode, binary, relay, extension, tools and the next step. |
| `/browse-doctor` | Reads the binary, relay, extension and managed browser, and prints the one next step. |
| `/browse-install` | Downloads and verifies the pinned browse binary (about 5 to 7 MB), then asks for a restart. |
| `/browse-install-browser` | Downloads and verifies Chrome for Testing for managed mode (about 195 to 210 MB), then starts it. |
| `/browse-stop-relay` | Stops the relay this plugin's binary started, if it is running. |

`/browse-install-browser` needs `"browser": "managed"` in the options. Without it the command says that managed mode is
off.

The status dialog shows the same report as `/browse-status`. The contract's short answer is the `status` tool; `report`
adds the diagnostic detail.
