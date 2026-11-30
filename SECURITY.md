# Security

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository instead. Include steps to reproduce and the version or commit you tested.

## Running it safely

- **The API has no login of its own.** Anyone who can reach its port can queue documents that are reported to IRD
  under your PAN. Run it on a private network (or a Docker network) where only your own backend can reach it,
  and never expose it to the internet as-is.
- **The IRD login lives only in `.env`.** It is never accepted in a request, never returned by the API, and never
  written to the sync logs (they store the request body without username and password).
- Never commit `.env` or the `data/` folder (both are in `.gitignore`), and never paste a real IRD login into an
  issue, a pull request, logs or a Postman collection. Use a Postman environment with secret values.

`Test_CBMS` / `test@321` / PAN `999999999` is IRD's publicly documented test login for the CBMS test server. It
is not a secret.
