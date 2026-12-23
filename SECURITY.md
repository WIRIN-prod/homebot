# Security policy

Please report vulnerabilities privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for security problems.

Homebot gives a signed-in user a shell on the host. Run it only on networks you trust, behind its HTTPS proxy, with long random values for every secret in `.env` (see `.env.example`).

OpenCode has no sandbox and no safety check. In **Auto** mode, in chats and in Board steps, it runs every command with the full rights of the user Homebot runs as, without asking. To stop a command, add a deny rule under **Customize** → **OpenCode** → **Permissions** → **Add rule** (action `shell`, such as `git push *`, effect **Deny**). A rule matches the text of a command, so it guards against accidents and is not a wall. Provider keys are readable by that user, and so by any command an agent runs.

## Apps

Each app runs in a container of its own: a read-only file system except its own data folder, no Linux capabilities, `no-new-privileges`, limits on memory, processes and CPU, a network of its own, its own secrets, and a key that only sends that app's notifications, records its runs and, if you allow it, asks Claude. A firewall inside the container, which the app cannot change, lets it reach the internet but not Homebot's services, other apps or your home network, apart from the devices you list. Apps never see Homebot's cookie and cannot act on Homebot from their pages.

This is strong separation for apps you asked for, **not a safe place to run hostile software**:

- **One kernel.** All containers share the server's. A kernel or Docker flaw gets an app out.
- **The `docker` group.** The agent service's user needs Docker, which amounts to root on the server. The agents run as that user.
- **The internet is open.** An app can send anything it holds, its data and secrets included, anywhere. Read what an agent built before you give it a secret that matters.
- **Anyone on my network** (off unless you turn it on for an app) removes the sign-in for that app, for everyone who can reach the address, Tailscale included.
- **No disk quota.** Saved data is checked once a minute and an app over 1 GB is stopped; an app can fill the disk faster than that.
- **Old apps not moved yet** share one worker and one Prefect: each can read the others' files and secrets. Move or delete them, then remove their secrets from that Prefect.

## Webhooks

An app's webhook is the one address that works without signing in. It is off until you turn it on, and its long random token can only start that app. Treat it like a password.

Pipeline commands (build, test and deploy) run on the host with the full rights of the user Homebot runs as, without a sandbox: anyone who can sign in can write them, and the checks run the code of merged `main`. Only the deploy waits for your OK. Homebot's own keys (`AGENTS_*`, `ASK_*`, `DATABASE_URL`) are not passed to them.

Their logs are cleaned before they are written. Hidden are: the values, of 8 characters or more, in the project's `.env` files (up to three folders deep) and of Homebot's own keys; private keys; and AWS, GitHub, Anthropic, OpenAI, Slack, Google and Stripe keys in their known formats. A line over 100,000 characters is left out. **Not** caught: any other secret a command prints, a shorter one, or one that was encoded, split or changed on the way (such as base64 or a password inside an address built from parts). Do not print secrets in a command.
