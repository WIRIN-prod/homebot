# Security policy

Please report vulnerabilities privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for security problems.

Homebot gives a signed-in user a shell on the host. Run it only on networks you trust, behind its HTTPS proxy, with long random values for every secret in `.env` (see `.env.example`).

An app's webhook is the one address that works without signing in. It is off until you turn it on, and its long random token can only start that app. Treat it like a password.
