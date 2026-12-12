---
title: "Browser userscript"
description: "Submit source code through a userscript when the CLI cannot use the browser form."
---

The browser userscript connects your browser to the neoj CLI. It hands the
prepared submission to the browser form, waits for the browser to finish sign-in
or verification, and then submits the form. The script communicates with neoj
only through the loopback server.

AtCoder keeps its submission form behind Cloudflare Turnstile outside a contest
window, so `neoj submit` cannot post to the form directly. With the userscript,
you complete the Turnstile challenge once in your browser, and the script submits
the normal form once. neoj never solves, reuses, or bypasses Turnstile.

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
atcoder_fallback = "userscript"
```

`neoj userscript install` never edits `neoj.toml`; add the snippet yourself.
Pass `--no-open` to print the URL instead of opening a browser. If the download
is not seen within 60 seconds, the command warns and exits with `1`.

The CLI and the script are released together and carry the same version. After
upgrading neoj, run `neoj userscript install` again; an older script is rejected
with a message asking you to reinstall it.

## Enable the bridge

Set the fallback in the global or project `neoj.toml`:

```toml
[submit]
atcoder_fallback = "userscript"
browser_timeout = 120
```

For one run, `neoj submit --browser` forces the bridge and `--no-browser` uses
the clipboard fallback instead. `browser_timeout` is the number of seconds the
command waits for the browser (default 120).

The bridge applies to problems that the default `"clip"` fallback would skip:
the recorded contest window has ended or has not started, the contest is
permanent, or the contest ID starts with `adt_`. When AtCoder rejects a normal
attempt with a Turnstile challenge, `neoj submit` also switches to the bridge
automatically, and the failed POST does not create a submission.

## How a submission runs

1. `neoj submit` prints the preview as usual and starts a short-lived server on
   `127.0.0.1`.
2. It opens the submission form with a one-time token in the URL fragment.
3. The script reads the token from the fragment, removes it from the address
   bar, and asks the loopback server for the job.
4. The script selects `data.LanguageId`, writes the source into the editor, and
   waits for the page's own Turnstile widget.
5. Complete the challenge in the browser. The script then posts the normal form
   once and follows the redirect to the submission list.
6. The script reports the result to the loopback server, and the command prints
   the submission URL. When the CLI session is available, it also reads the
   task's submission list to print the new submission ID (a best-effort check
   that takes up to 30 seconds).

The browser must be logged in to the target platform. This browser login is a
separate session from the login saved by `neoj login`. Even if the CLI is logged
in, the browser must also have an active login session to submit.

The CLI session is not used to post; it is used only to verify the submission
afterward.

## When something goes wrong

- **The script did not connect.** If the command warns after 10 seconds, the
  script is probably not installed or is disabled for the target platform. Run
  `neoj userscript install` again.
- **The userscript is out of date.** The server rejects a script from another
  neoj release. Reinstall it with `neoj userscript install`.
- **Turnstile was not completed.** The exchange ends after `browser_timeout`
  seconds. Complete the challenge in the browser and run `neoj submit` again, or
  submit from the page by hand.
- **The language ID is missing.** The script lists the IDs the form offers. Set
  `languages.<key>.submit.atcoder` to one of them, or pass
  `--platform-language <id>`.
- **The submission failed.** On timeout or a reported failure, the command
  copies the source according to `submit.clip` and exits with `1`.

## Print or host the script yourself

`neoj userscript print` writes the script to standard output:

```sh
neoj userscript print > neoj.user.js
```

You can keep that file, commit it to a dotfiles repository, or serve it from
your own host and install it from there. The script still talks only to the
loopback server the CLI starts for each submission.
