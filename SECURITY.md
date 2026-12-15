# Security policy

Please report vulnerabilities privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for security problems.

Homebot gives a signed-in user a shell on the host. Run it only on networks you trust, behind its HTTPS proxy, with long random values for every secret in `.env` (see `.env.example`).
