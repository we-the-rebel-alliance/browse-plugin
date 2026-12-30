# Quick start

1. Install the plugin and start OpenCode:

   ```sh
   opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.14
   opencode
   ```

2. Run `/browse-status`. It shows the binary, relay, extension and the one next step.

3. Pair the extension once: run `/browse-doctor` for the next step, run `browse pair` in a terminal, and enter the code
   on the extension's options page.

4. The plugin registers the browse server. Under the default `access: "all"`, every non-denied tool is allowed by
   default and follows your OpenCode permission rules; `ask-changes` asks before every mutating call and `read-only`
   denies them. A download that a page starts after a click follows your rules for clicking. Unclassified tools are
   refused with `DIRECT_ROUTE_REFUSED`.

5. Watch the browser, or take over for a login, 2FA or a payment. The agent hands those steps to the person, who
   finishes them and hands control back.

## What to read next

- [The person's browser](../guides/real-browser.md) for real mode and the hand-back.
- [Managed browser](../guides/managed-browser.md) for a separate Chromium with its own profile.
- [Access and tabs](../reference/access.md) to choose what a call may do, and to keep a tab on a few sites.
- [Troubleshooting](../guides/troubleshooting.md) when a step does not start.
