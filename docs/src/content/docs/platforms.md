---
title: "Platforms and integrations"
description: "The platform model behind neoj, what each integration supports, and how commands stay uniform."
---

`neoj` treats every contest site as a **platform**: a named integration that knows
how to log in, check a session, and read a problem. Commands are written once and
work the same way for every platform.

## The command surface

Platforms are registered with a name, a display name, and three operations: log
in, check whether a saved session is still valid, and report whether credentials
exist at all. The CLI uses that registry directly:

- `neoj login <platform>` exposes one subcommand per registered platform.
- `neoj logout --service <name...>` validates names against the registry.
- `neoj status` walks every registered platform, so the output is stable
  regardless of which sessions you have saved.

This is why adding a platform does not change the shape of the CLI: the commands
stay the same and only the registry grows.

## Selecting a platform

`login` and `logout` take the platform name. `download` receives a URL instead, so
the URL parser decides which integration handles it. The parser rejects URLs that
do not belong to a supported platform rather than attempting a best-effort fetch.

The login registry contains AtCoder, Codeforces, ShareOJ, and yukicoder. They
authenticate differently:

- AtCoder reuses a browser session cookie (`REVEL_SESSION`).
- Codeforces reuses two browser cookies: `JSESSIONID` and `70a7c28f3de`.
- yukicoder uses either a submit-only CLI token obtained through the browser
  device flow, or an account API key stored as a `Bearer` credential.

Every credential is verified before `neoj` saves it.

Aizu Online Judge (AOJ) is a download-only problem source. `neoj download`
accepts its URLs, but it has no contest source and is not part of the login
registry above: there is no session to check, and submissions are not automated
yet.

AtCoder Problems is a contest-only source for its virtual contests. It has no
login or submission integration. The problems it lists are ordinary AtCoder
tasks, so downloading and submitting them uses the AtCoder integration.

ShareOJ is in the login registry: `neoj login shareoj` performs the same
headless email + password login as the platform's own CLI, including the MFA
and new-password challenges, and stores the access and refresh tokens it
issues. Submissions go through the official API, so no session cookies are
involved. Accounts that were created through Google must set a password on the
website before the CLI can log in.

Codeforces does not have a login API, so `neoj login codeforces` asks for the two
cookies the website sets after you sign in. Downloads, samples, `status`, and
`languages` reuse them. The site answers some automated requests with a
Cloudflare or RCPC browser check; `neoj` detects that response and stops with
instructions instead of retrying, and it never runs a headless browser.
Cloudflare also redirects every automated POST to `/`, so submissions stay in
the browser: `neoj submit` prints the submission page instead of posting.

## Listing contest problems

`neoj contest` needs a second, smaller registry: one contest source per
platform, each knowing how to turn a contest ID into an ordered problem list.
The source returns labels, titles, and problem URLs; the command handles the
selector and then delegates to the normal download path. The contest URL is
stored in `.neoj/problem.json` only after a successful download.

- AtCoder scrapes the contest's tasks page with the saved session when one
  exists, because some contests hide their tasks from signed-out visitors.
- Codeforces scrapes the regular contest page's problem table. Gym and group
  contests are rejected rather than guessed at.
- yukicoder scrapes the contest page's problem table; its public API does not
  expose a usable contest problem list.
- ShareOJ uses the official public API and maps the ordered problems to the
  contest problem labels (`A`, `B`, ..., `AA`, ...).
- AtCoder Problems reads a virtual contest from its internal API and maps the
  ordered tasks to AtCoder task URLs. The site numbers the problems `1` through
  `N`; the original label stays in the title. Only public virtual contests can
  be listed, and one that has not started reports its start time.

Contest lists are not cached: `neoj contest` asks again so that a contest that
has just started, or a task that was added, is visible immediately. A contest
that is unavailable or not public produces an actionable error instead of an
empty selector.

The shared AtCoder Problems problem catalog (`problems.json`) is the exception.
It is not a contest list: it maps task IDs to titles and owning contests.
Because it is large and changes about once a day, the CLI caches it in the OS
cache directory for 24 hours. A stale copy is used with a warning when the
refresh fails, so a network problem does not block a virtual contest that is
already known.

AOJ remains download-only and has no contest source.

## Terminology

This documentation says **platform**. The CLI mixes that word with **service** in
places: `logout` takes `--service`, and `status` describes itself in terms of
services. Both refer to the same registry entry.

## Boundaries

Platform code owns HTTP requests, HTML parsing, and URL validation. Commands own
argument handling and presentation. Keeping those apart is what lets a new
platform reuse the existing file, template, and credential logic without
touching it.

The platform code lives in [`packages/api`](https://github.com/e6nlaq/neoj/tree/main/packages/api)
and is published as `@neoj/api`, so other tools can use the same clients without
installing the CLI. The package never reads or writes credential files; the CLI
loads a saved session, passes it to a client, and decides what to store. See the
[API reference](../reference/api-client/) for every entry point and
[`packages/api/README.md`](https://github.com/e6nlaq/neoj/blob/main/packages/api/README.md)
for the package overview.

## Related

- [Log in, check status, and log out](../accounts/log-in-and-out/)
- [CLI reference](../reference/cli/)
- [Contribute to neoj](../contributing/)
