# Security policy

Please report vulnerabilities privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for security problems.

Homebot gives a signed-in user a shell on the host. Run it only on networks you trust, behind its HTTPS proxy, with long random values for every secret in `.env` (see `.env.example`).

OpenCode has no sandbox and no safety check. In **Auto** mode, in chats and in Board steps, it runs every command with the full rights of the user Homebot runs as, without asking. To stop a command, add a deny rule under **Customize** → **OpenCode** → **Permissions** → **Add rule** (action `shell`, such as `git push *`, effect **Deny**). A rule matches the text of a command, so it guards against accidents and is not a wall. Provider keys are readable by that user, and so by any command an agent runs.

An app's webhook is the one address that works without signing in. It is off until you turn it on, and its long random token can only start that app. Treat it like a password.
