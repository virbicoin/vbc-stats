# Security Policy

VBC Stats runs the public statistics page of the VirBiCoin network,
[stats.virbicoin.com](https://stats.virbicoin.com). Node reporters log in to its `/api`
endpoint with a shared secret, and the page shows what they report.

## Supported Versions

Only the latest commit of `main` is supported: the production server runs it.

## Reporting a Vulnerability

**Do not open a public issue, pull request or discussion for a security problem.**

Report it privately through either channel:

1. **GitHub Security Advisories (preferred).** Open the repository's
   [**Security** tab → **Report a vulnerability**](https://github.com/virbicoin/vbc-stats/security/advisories/new).
   Only you and the maintainers see the advisory.
2. **Email.** Write to [security@virbicoin.com](mailto:security@virbicoin.com). The project
   does not publish a PGP key, so email is not end-to-end encrypted: for details that must stay
   confidential, use the GitHub channel or ask in your first message for another way to send
   them.

Please include the affected part (the dashboard, the reporter endpoint `/api`, the dashboard
feed `/primus`, `/geoip`), the impact, and steps or a script that reproduce it. We aim to
acknowledge a report within a few business days. There is no paid bug bounty.

## Scope

In scope, for example: a way to read a reporter's secret or a node's address from the public
feed, to log in as a reporter without the secret, to change or remove other nodes' data on
the page, or to crash or exhaust the server.

Known and accepted: the figures on the page are what the reporters send, so a reporter that
holds a valid secret can report wrong values for its own node. The server drops a block height
far ahead of every other node.
