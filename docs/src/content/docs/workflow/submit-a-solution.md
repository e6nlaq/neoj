---
title: "Submit a solution"
description: "Preview the source, confirm the destination, and submit with a saved platform session."
---

```bash
neoj submit
neoj submit src/main.cpp
neoj s                        # alias
neoj submits                  # alias
```

`neoj submit` sends the solution to the problem recorded by `.neoj/problem.json`,
so download the problem first. It works with AtCoder, ShareOJ, and yukicoder.
Codeforces submissions stay in the browser: see [When automatic submission is
blocked](#when-automatic-submission-is-blocked).

When the workspace has no recorded problem URL (`neoj d blank` or `neoj d
blank/<id>`), the command copies the source to the clipboard for a manual
submission instead. See [Blank workspaces](#blank-workspaces).

## Before you submit

You need an initialized project with `neoj.toml`, a downloaded problem, and the
same `[languages.<key>]` section that `neoj test` uses:

```toml
[source]
folder = "src"
default = "src/main.cpp"

[languages.cpp]
source = "src/**/*.cpp"
compile = ["g++", "-std=c++23", "-O2", "-o", "{outfile}", "{source}"]
run = ["{outfile}"]
submit = { atcoder = "<id>" }
```

`submit` maps each platform to the language ID used by its submission form. When
the key is missing, the command lists the available IDs and exits with `1`.
`neoj languages <platform>` prints the same list at any time, marks the IDs you
already configured with `*`, and accepts `--filter` to narrow the table; omit
the platform to use the current problem. Copy the right ID into `neoj.toml`, or
pass it for one run:

```bash
neoj languages atcoder --filter python
neoj submit --platform-language <id>
```

For Codeforces, use the ID in the browser form: the table is the same one the
page shows.

`neoj submit` does not compile the file. Run `neoj test` first when you want to
check the samples, or combine both steps with `neoj test --submit`:

```bash
neoj test --submit
neoj test -s
```

`neoj test -s` builds, runs the samples, and submits the same source and
language only when every executed case passed. The submission follows the
normal `neoj submit` behavior described below: the preview, the confirmation
prompt, the presubmit command, and the `[submit]` settings all still apply.
When any case fails, nothing is submitted and the message reports it.

## Review, wait, and submit

The command prints a preview of the submitted text, asks for confirmation
(default **No**), waits a few seconds, and then submits:

```text
Submitting src/main.cpp (languages.cpp, AtCoder)
12 line(s), 214 B

 1 | #include <bits/stdc++.h>
 2 | using namespace std;
...
11 |     return 0;
12 | }

Submit src/main.cpp to AtCoder? (y/N)
```

The preview shows the first and last `submit.preview_lines` lines (5 by default)
with their real line numbers, and prints the whole file when it is short enough.
Then a countdown runs so you can still press Ctrl-C; the default is 3 seconds.

| Option             | Effect                        |
| ------------------ | ----------------------------- |
| `--yes`            | Skip the confirmation prompt. |
| `--wait <seconds>` | Change the wait for one run.  |
| `--no-wait`        | Submit immediately.           |
| `--ignore-limit`   | Send an oversized source.     |

`--yes` skips only the prompt: the wait still runs. Cancelling the confirmation
or the wait exits with `0` without submitting.

## Source size limits

`neoj submit` compares the UTF-8 size of the text it would send (after
`presubmit`) with the platform's documented limit: 512 KiB for AtCoder, 256 KiB
for Codeforces, and 128 KiB for yukicoder and ShareOJ. An oversized source stops
the command before the preview and before any network request, and reports how
many bytes are over the limit:

```text
The source is 140.0 KiB (143,360 bytes), over the yukicoder limit of 128 KiB (131,072 bytes). Shorten it by at least 12.0 KiB, or pass --ignore-limit to submit anyway.
```

Limits belong to the platforms and can change. When one does before this table
is updated, pass `--ignore-limit` for one run, or set `check_limit = false` in
the `[submit]` table to stop checking. Each run that skips the check says so.
`neoj languages <platform>` prints the limit it uses in its header.

The confirmation prompt, the wait, and the browser behavior come from the
`[submit]` table:

```toml
[submit]
confirm = true
wait = 3
open = true
fallback = "clip"
preview_lines = 5
check_limit = true
```

After a successful submission, neoj prints the submission ID and URL and opens
the page in the browser. A browser that cannot be started only produces a
warning; pass `--no-open` (or set `submit.open = false`) to stay in the terminal.

## Log in once

When no valid session is saved, `neoj submit` starts the login flow
automatically. Cancelling the login exits with `0`; a failed login exits with
`1`. Set `login.auto_login = false` to make the command fail instead and run
`neoj login <platform>` yourself.

See [Log in, check status, and log out](../../accounts/log-in-and-out/).

## Prepare the submitted text

Some languages need a conversion step, such as expanding macros or stripping
comments. Configure `presubmit` on the language:

```toml
[languages.cpp]
source = "src/**/*.cpp"
run = ["{outfile}"]
presubmit = ["python", "tools/expand.py", "{source}", "{outfile}"]
```

The command runs in the project root. `{source}` is the absolute path of your
file and `{outfile}` is a temporary file that keeps the source extension. Write
the text to submit to `{outfile}`, or print it to standard output when the command
does not mention `{outfile}`. The original file is never changed, and the
temporary directory is removed afterwards.

The environment also receives `NEOJ_PLATFORM`, `NEOJ_PROBLEM_URL`, and
`NEOJ_LANGUAGE`. A command that fails, times out (30 seconds by default),
produces no output, or writes more than `submit.presubmit_output_limit` (8 MiB
by default) stops the submission with its standard error. Use
`--no-presubmit` to send the file unchanged for one run, or raise
`submit.presubmit_timeout`.

## Blank workspaces

```bash
neoj d blank
neoj d blank/scratch
neoj submit
```

A workspace created by `neoj d blank` or `neoj d blank/<id>` has no problem URL,
so there is nothing to submit to. Instead of failing, `neoj submit` runs the
language's `presubmit` command, prints the usual preview, and copies the text to
the clipboard:

```text
Copying src/main.cpp (languages.cpp, blank workspace)
12 line(s), 214 B

 1 | #include <bits/stdc++.h>
...
Copied the source to the clipboard for manual submission.
```

The fallback setting does not apply here: the copy always happens, and a
clipboard that is unavailable stops the command with exit status `1`. There is no
confirmation prompt, wait, login, language-ID lookup, or platform size check.
`--wait`, `--no-wait`, `--open`, `--no-open`, and `--yes` are ignored, and
`--platform-language` is rejected because a blank workspace has no platform.
`--language` and `--no-presubmit` still work. The presubmit environment receives
`NEOJ_PLATFORM=blank` and an empty `NEOJ_PROBLEM_URL`.

## Check without submitting

```bash
neoj submit --dry-run
```

`--dry-run` runs the presubmit command and prints the preview and size, but it
does not log in, contact the platform, resolve a language ID, or copy anything to
the clipboard. It ignores `--wait`, `--no-wait`, `--open`, `--no-open`, and
`--yes`, and cannot be combined with `--platform-language`. In a blank
workspace it prints the `Copying` preview and leaves the clipboard unchanged.

## When automatic submission is blocked

AtCoder applies Cloudflare/Turnstile to submissions outside a contest window, so
automation is only reliable inside one. Codeforces answers every automated POST
with a redirect to `/`, so `neoj submit` never posts to it directly.

`submit.fallback` decides what happens on those platforms. yukicoder and ShareOJ
accept submissions through their APIs, so the fallback never applies to them.

```toml
[submit]
fallback = "clip"  # default: copy the source for a manual browser submission
# fallback = "userscript"       # submit through the neoj userscript
# fallback = "userscript-clip"  # try the userscript, then copy when it cannot submit
# fallback = false              # attempt the normal submission anyway
```

`"clip"` and `"userscript-clip"` copy the source to the clipboard and exit with
`1`, so the text is ready to paste into the browser form. `"userscript"` opens
the submission page with a one-time token and lets the script post the form; it
never copies. `"userscript-clip"` copies the source only when the exchange fails,
so it is the safest default once the script is installed.

### AtCoder

With the default (`submit.fallback = "clip"`), `neoj submit` does not even try
when the problem is very likely blocked:

- the recorded contest window has ended,
- the contest has not started yet,
- the contest is permanent (its end year is 3000), or
- the contest ID starts with `adt_` (AtCoder Daily Training).

The command still runs the presubmit command and prints the preview, then it
copies the text to the clipboard and exits with `1`; open the problem's submit
page in your browser and paste it. Set `submit.fallback = false` to attempt the
submission inside a known window anyway.

When the fallback does not apply, `neoj submit` only warns before submitting:

- when the current time is outside the contest window stored by `neoj download`,
  and
- when the submission page contains a Turnstile challenge.

If AtCoder rejects the request, the error includes the submission page URL; open
it in your browser and submit from there, or use the userscript fallback.

### Codeforces

Codeforces rejects every automated POST, so `neoj submit` can never post to it
directly. With `submit.fallback = false` the command prints the submission page
and exits with `1`; otherwise it follows the fallback above and copies the source
or submits from your browser. `--dry-run` still shows the preview. Downloads,
samples, languages, and session checks work as usual. Gym and group problems are
not supported.

### Submit through the browser userscript

`submit.fallback = "userscript"` or `"userscript-clip"` (or `--browser` for one
run) submits these problems from your own browser instead of copying the source.
Install the script once with `neoj userscript install`, sign in to the target
platform in the browser, complete any Turnstile challenge, and let the script
post the form once. Browser sign-in is separate from the login session saved by
`neoj login`; even if the CLI is logged in, the browser must have its own active
login session. neoj never solves or bypasses Turnstile. See
[Browser userscript](../userscript/) for installation, the submission handshake,
`submit.browser_timeout`, and troubleshooting.

yukicoder accepts submissions through the same API as its web form, so no contest
window is recorded or required.

ShareOJ submissions use the official API with the login from
`neoj login shareoj`. A problem downloaded from a contest URL is submitted
into that contest. Join the contest on the website first; `neoj` stops with a
message when ShareOJ reports that participation is required. ShareOJ also
requires a profile: create one at <https://www.share-oj.net/my/settings> if the
command says it is missing. Submissions are limited to two per minute, so the
command reports how long to wait when ShareOJ rate-limits one. If ShareOJ is
still preparing the problem's tests, is in judge maintenance, or cannot judge
right now, the command asks you to try again later. The command returns as soon
as ShareOJ accepts the submission and prints the submission page URL; the URL
of a contest submission is contest-specific.

## Related

- [Build and run the sample tests](../build-and-run-tests/)
- [Log in, check status, and log out](../../accounts/log-in-and-out/)
- [Configuration reference](../../reference/configuration/)
- [CLI reference](../../reference/cli/)
