---
title: "Browser userscript"
description: "Submit source code through a userscript when the CLI cannot use the browser form."
---

The browser userscript connects your browser to the neoj CLI. It hands the
prepared submission to the browser form, waits for the browser to finish sign-in
or verification, and then submits the form. The script communicates with neoj
only through the loopback server.

AtCoder keeps its submission form behind Cloudflare Turnstile outside a contest
window, and Codeforces redirects every automated POST to `/`. With the
userscript, you complete the Turnstile challenge once in your browser, and the
script submits the normal form once. neoj never solves, reuses, or bypasses
Turnstile.

One script serves both AtCoder and Codeforces. It selects its endpoints and the
form fields from the page's host.

## Install the userscript

```sh
neoj userscript install
```

The command starts a loopback-only HTTP server, opens the served `.user.js` URL,
and keeps the server alive for a moment after the download so the userscript
manager can finish reading it. Approve the install in Tampermonkey or another
userscript manager. When the download is seen, the command prints the settings
to enable the bridge:

```toml
[submit]
fallback = "userscript-clip"
```

`neoj userscript install` never edits `neoj.toml`; add the snippet yourself.
Pass `--no-open` to print the URL instead of opening a browser. If the download
is not seen within 60 seconds, the command warns and exits with `1`.

The CLI and the script are released together and carry the same version. After
upgrading neoj, run `neoj userscript install` again. If you forget, the older
script is rejected when the next submission starts: it opens the same install
page in the browser, and the command stops.

## Enable the bridge

Set the fallback in the global or project `neoj.toml`:

```toml
[submit]
fallback = "userscript-clip"
browser_timeout = 120
```

Use `"userscript"` to fail without copying the source, and `"userscript-clip"`
to copy it when the browser cannot submit. For one run, `neoj submit --browser`
forces the userscript and `--no-browser` copies the source instead.
`browser_timeout` is the number of seconds the command waits for the browser
(default 120).

On AtCoder the bridge replaces the default `"clip"` fallback, which would skip:
the recorded contest window has ended or has not started, the contest is
permanent, or the contest ID starts with `adt_`. When AtCoder rejects a normal
attempt with a Turnstile challenge, `neoj submit` also switches to the bridge
automatically, and the failed POST does not create a submission. Codeforces
always uses the fallback, because the CLI never posts to it.

## How a submission runs

1. `neoj submit` prints the preview as usual and starts a short-lived server on
   `127.0.0.1`. It first honors `submit.wait` with the same countdown bar as a
   direct submission.
2. It opens the submission form with a one-time token in the URL fragment.
3. The script reads the token from the fragment, removes it from the address
   bar, and asks the loopback server for the job.
4. The script selects the language and writes the source into the form. On
   Codeforces it also selects the problem index and sends the source in the
   `source` field instead of an uploaded file.
5. Complete the Turnstile challenge in the browser. The script waits until the
   widget has produced its token before it posts the normal form once, then
   follows the redirect to the submission list.
6. The script reports the result to the loopback server, and the command prints
   the submission URL. On Codeforces the URL comes from the new row in the
   submission list. On AtCoder, when the CLI session is available, the command
   also reads the task's submission list to print the new submission ID (a
   best-effort check that takes up to 30 seconds).

The browser must be logged in to the target platform. This browser login is a
separate session from the login saved by `neoj login`. Even if the CLI is logged
in, the browser must also have an active login session to submit.

## When something goes wrong

- **The script did not connect.** If the command warns after 10 seconds, the
  script is probably not installed or is disabled for the target platform. Run
  `neoj userscript install` again.
- **The userscript is out of date.** The server rejects a script from another
  neoj release. The script opens its install page in the browser and the command
  stops. Approve the update, then run `neoj submit` again. You can also run
  `neoj userscript install` yourself.
- **AtCoder rejects the submission.** AtCoder shows the submission form again
  with the reason, for example when submissions follow each other too closely.
  The script prints that reason in the panel and in the command's error. Wait a
  moment and run `neoj submit` again. A bare "an error occurred" means the
  Turnstile token was missing or no longer valid, which usually clears on the
  next run.
- **Turnstile was not completed.** The exchange ends after `browser_timeout`
  seconds. Complete the challenge in the browser and run `neoj submit` again, or
  submit from the page by hand.
- **The language ID is missing.** The script lists the IDs the form offers. Set
  `languages.<key>.submit.atcoder` or `languages.<key>.submit.codeforces` to one
  of them, or pass `--platform-language <id>`.
- **The problem index is missing.** Codeforces lists the indexes the form
  offers. Check that the problem URL points at the contest you opened.
- **The submission failed.** With `fallback = "userscript-clip"`, the command
  copies the source and exits with `1`. With `"userscript"` it exits with `1`
  without copying.

## Print or host the script yourself

`neoj userscript print` writes the script to standard output:

```sh
neoj userscript print > neoj.user.js
```

You can keep that file, commit it to a dotfiles repository, or serve it from
your own host and install it from there. The script still talks only to the
loopback server the CLI starts for each submission.
