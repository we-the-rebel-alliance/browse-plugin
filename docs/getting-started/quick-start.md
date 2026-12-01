# Quick start

1. Install the plugin and start OpenCode:

   ```sh
   opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.2
   opencode
   ```

2. Run `/browse-status`. It shows the binary, relay, extension, scope and the one next step.

3. Run `/browse-doctor` and pair the extension with the command it prints. The extension needs the pairing once.

4. Ask the agent to open a page with the browse tools. The first browser call starts the relay.

5. Watch the browser, or take over for a login, 2FA or a payment. The agent hands those steps to the person.

## What to read next

- [The person's browser](../guides/real-browser.md) for real mode and the hand-back.
- [Managed browser](../guides/managed-browser.md) for a separate Chromium with its own profile.
- [Sessions and scope](../guides/sessions.md) to keep an agent inside one session.
- [Troubleshooting](../guides/troubleshooting.md) when a step does not start.
