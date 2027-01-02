---
title: "CLI reference"
description: "Every command, alias, option, and argument in the neoj CLI."
---

## Commands

| Command                                                    | Description                                                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `neoj init [--force]`                                      | Copy the bundled templates into the current project.                                                                                            |
| `neoj download <url\|blank[/id]>` (alias: `neoj d`)        | Download a problem's sample tests, or create an empty workspace with `blank` or `blank/<id>`.                                                   |
| `neoj contest [url]` (alias: `neoj c`)                     | Choose a problem from a contest's problem list and download it.                                                                                 |
| `neoj next [count]` (alias: `neoj n`)                      | Download the next problem in the current contest.                                                                                               |
| `neoj prev [count]` (alias: `neoj p`)                      | Download the previous problem in the current contest.                                                                                           |
| `neoj open [options]` (alias: `neoj o`)                    | Open the current problem in the browser.                                                                                                        |
| `neoj pwd [--offline]`                                     | Print the current problem and its contest with their URLs.                                                                                      |
| `neoj handmade` (alias: `neoj h`)                          | Create a handmade test case from interactive input.                                                                                             |
| `neoj generate` (alias: `neoj g`)                          | Create random test cases with a generator and a naive solution.                                                                                 |
| `neoj login <platform>`                                    | Log in to a platform and print the account name when it can be read. The names are `atcoder`, `codeforces`, `mofe`, `shareoj`, and `yukicoder`. |
| `neoj logout [--service <name...>]`                        | Log out of the given platforms, or of every platform when no name is given.                                                                     |
| `neoj status [--offline]`                                  | Show the login status of every supported platform.                                                                                              |
| `neoj stash [save\|list\|apply\|pop\|drop\|clear]`         | Save and restore the working files of the current problem.                                                                                      |
| `neoj reset [-a\|-t]`                                      | Restore `source.folder` from the template, and optionally re-download the test cases.                                                           |
| `neoj test [source]` (alias: `neoj t`)                     | Build the solution and run it against the sample tests.                                                                                         |
| `neoj run [source] [args...]` (alias: `neoj r`)            | Build the solution and run it without tests, forwarding `args`.                                                                                 |
| `neoj submit [source]` (aliases: `neoj s`, `neoj submits`) | Submit the solution, or copy it to the clipboard in a blank workspace.                                                                          |
| `neoj result [id\|url]` (alias: `neoj res`)                | Show your latest submissions or track one submission's judge result.                                                                            |
| `neoj languages [platform]` (alias: `neoj langs`)          | List the language IDs a platform accepts.                                                                                                       |
| `neoj userscript [install\|print]`                         | Install the browser userscript that submits and downloads through neoj, or print it.                                                            |
| `neoj serve`                                               | Serve browser problem downloads from the installed userscript into the current project.                                                         |
| `neoj prune [--dry-run]`                                   | Remove every cached build under `.neoj/build/`.                                                                                                 |
| `neoj completions <shell>` (alias: `neoj completion`)      | Print a completion script for bash, zsh, fish, or PowerShell.                                                                                   |

### `init`

| Option          | Description               |
| --------------- | ------------------------- |
| `-f`, `--force` | Overwrite existing files. |

Writes to the directory containing the nearest `neoj.toml`, or to the current
directory when none is found. The search stops at the repository root.

### `download`

| Argument            | Description                                                                                                                                                                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<url\|blank[/id]>` | An Aizu Online Judge, AtCoder, Codeforces, MOFE, ShareOJ, or yukicoder problem URL (ShareOJ also accepts its contest problem URLs), or `blank` for an empty workspace. `blank` records `blank/default`; `blank/<id>` records the id you give and owns a stash, while plain `blank` cannot be stashed. |

Requires an initialized project. A blank workspace is recorded in
`.neoj/problem.json`, so `neoj pwd`, `neoj open`, and `neoj reset --testcase`
tell it apart from a project that never ran `neoj download`. See
[Download sample tests](../../workflow/download-a-problem/).

### `contest`

| Argument | Description                                                                                                                                                                                                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[url]`  | A contest URL or a problem URL from AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, or yukicoder. When omitted, the recorded contest URL is used, or the contest is derived from the recorded problem URL. |

| Option                    | Description                                                      |
| ------------------------- | ---------------------------------------------------------------- |
| `-p`, `--problem <label>` | Download this problem label without showing the prompt.          |
| `--refresh`               | Fetch the contest problem list again and update the cached copy. |

Requires an initialized project. The command fetches the contest's problem list
and shows it in a selector. Each choice is `<label> - <title>`; the current
problem is marked `(current)` and starts selected when it belongs to the
contest. Use `--problem` with a label such as `A`, `b`, or `3` to skip the
prompt; it is required when standard input is not a terminal.

The contest problem list is cached for 24 hours, so repeated selections reuse it
without a request. `--refresh` fetches the list again and updates the cache. A
failed refresh falls back to the cached list with a warning, and an empty list is
never cached, so a contest that has just started or had a task added is
visible on the next run. Problem statements and samples are always fetched.

The selected problem is downloaded exactly like `neoj download`, including
reapplying the template. Downloading the current problem again overwrites the
working files and warns about it. The contest URL is recorded so the next
`neoj contest` can reuse it; a later direct `neoj download <problem URL>`
clears it. See [Download sample tests](../../workflow/download-a-problem/#choose-a-problem-from-a-contest).

AtCoder Problems virtual contests use the page URL
`https://kenkoooo.com/atcoder/#/contest/show/<id>`. Their labels are the site's
problem numbers (`1`, `2`, ...), and the original label stays in the title.
Only public virtual contests can be listed; a contest that has not started
reports its start time instead.

Contests that are unavailable, have not started, or expose no problems report
an actionable error instead of an empty list. Codeforces gym and group
contests are not supported.

### `next` / `prev`

| Argument  | Description                                                                                |
| --------- | ------------------------------------------------------------------------------------------ |
| `[count]` | How many problems to move in the contest order (default: `1`). Must be a positive integer. |

| Option      | Description                                                      |
| ----------- | ---------------------------------------------------------------- |
| `--refresh` | Fetch the contest problem list again and update the cached copy. |

`neoj next` (alias `neoj n`) downloads the problem after the current one in the
same contest, and `neoj prev` (alias `neoj p`) downloads the problem before it,
following the contest's problem order. The contest is resolved like
`neoj contest`: the recorded contest URL is used, or the contest is derived
from the current problem URL. The current problem must appear in the contest's
problem list; blank workspaces and problems without a contest report an error.

Pass `count` to move several problems at once (for example `neoj next 2`).
Moving before the first problem or past the last problem reports an error
without downloading anything. The contest problem list is cached the same way
as `neoj contest`; pass `--refresh` to fetch the latest list. The target
problem is downloaded exactly like `neoj contest`, including automatic stashing
and template handling, and the contest URL and name stay recorded.

### `open`

Opens the page for the problem recorded by the last successful download, so run
`neoj download <url>` first.

| Option                | Description                                                       |
| --------------------- | ----------------------------------------------------------------- |
| `-c`, `--contest`     | Open the recorded contest page, or the current problem's contest. |
| `-s`, `--submissions` | Open your own submissions for the current problem.                |
| `--clip`              | Copy the URL to the clipboard instead of opening it.              |
| `--url`               | Print the URL instead of opening it.                              |

`--contest` and `--submissions` cannot be combined, and neither can `--clip` and
`--url`.

| Target          | AtCoder                                                                  | MOFE                                                          | yukicoder                                                                                                                        | ShareOJ                                                                                                                     |
| --------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| (default)       | The problem page.                                                        | The problem page.                                             | The problem page.                                                                                                                | The problem page.                                                                                                           |
| `--contest`     | `https://atcoder.jp/contests/<contestId>`                                | `https://mofecoder.com/contests/<contestSlug>`                | The contest that published the problem, resolved through the public API.                                                         | The recorded contest, or the contest of a contest problem URL; a standalone problem without one reports that it is unknown. |
| `--submissions` | `https://atcoder.jp/contests/<contestId>/submissions/me?f.Task=<taskId>` | `https://mofecoder.com/contests/<contestSlug>/submissions/me` | The problem's own submissions page (`/problems/no/<n>/submissions` or `/problems/<id>/submissions`) with `my_submission=enabled` | The problem's own submissions view (`?view=my-submissions`), narrowed to the label in a contest                             |

When the problem was downloaded with `neoj contest`, `--contest` opens the
recorded contest page, including an AtCoder Problems virtual contest page.
Otherwise it is derived from the problem URL. AtCoder and Codeforces contests
are derived offline. yukicoder does not record the contest
in the problem URL, so `--contest` asks the public API; it needs network access,
and a problem that belongs to no contest cannot be opened this way. When a
problem appears in several contests, the API reports only one of them.

AOJ problems support only the default target: `--contest` and `--submissions`
report that they are not supported for AOJ yet. Codeforces supports `--contest`
but not `--submissions`. MOFE derives both the contest and the user's
submissions URL in the contest from the problem URL. ShareOJ uses the recorded
contest URL for `--contest` when there is one, and otherwise needs a contest
problem URL; its `--submissions` view requires a browser login.

If the browser cannot be started, the URL is printed so it can be opened by
hand and the command exits with `1`.

`--url` prints only the URL to standard output, so it can be used in scripts.
`--clip` copies the URL and prints the result; when the clipboard is unavailable
the command reports the URL on standard error and exits with `1`.

### `pwd`

Prints the problem recorded by the last successful download and the contest
it belongs to:

```text
Problem: A - N-choice question
URL: https://atcoder.jp/contests/abc300/tasks/abc300_a
Contest: AtCoder Beginner Contest 300
Contest URL: https://atcoder.jp/contests/abc300
```

`neoj pwd` reads `.neoj/problem.json` and makes no request when the title and
contest are recorded. A problem downloaded directly, without `neoj contest`,
has no contest recorded: the command resolves the contest URL from the problem
URL (only yukicoder needs a request) and fetches the contest name once, then
records both. Downloads made before titles were recorded get their title
fetched the same way. `--offline` makes no requests: it still derives a
contest URL offline when it can, and prints `(unknown)` for a missing title.

A problem without a contest (AOJ, a standalone ShareOJ problem, or a yukicoder
problem outside a contest) prints only `Problem` and `URL`. A lookup that
fails also omits the contest lines and prints a warning on standard error, but
the command still exits with `0`.

A blank workspace prints `Workspace: blank/<id>` and `Problem: (none)`. An
initialized project without a problem prints `Problem: (none)`, and a directory
outside a project prints `Project: <path>` with a note to run `neoj init`.

### `handmade`

Reads one test case from the terminal and writes it into the test-case directory:

```console
$ neoj handmade
Input (handmade-1.in)
  1 │ 1 2
  2 │ 3 4
  3 │

Output (handmade-1.out)
  1 │ 3
  2 │
✔ Created test/handmade-1.in and test/handmade-1.out.
```

Each block starts with a bold header naming the file, and every line is prompted
with its line number like the `neoj test` report. Enter the input line by line
and finish the block with a blank line, then do the same for the expected output;
a blank line separates the two blocks. Both files are written only after the
output block has been closed, so an interrupted session leaves no files behind.
Ctrl-C, or Ctrl-D (Ctrl-Z on Windows), cancels the command without writing.

| Option                  | Description                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `-i`, `--input`         | Read only the input block and write just the `.in` file; never ask for the expected output.                         |
| `-n`, `--naive`         | Read only the input block and compute the expected output with `generate.naive`. Cannot be combined with `--input`. |
| `-c`, `--count <count>` | Number of cases to create in one session (default: `1`).                                                            |

With `--naive`, the entered input is piped to `generate.naive` and its raw
standard output is saved as the `.out` file and shown with the numbered output
block. The naive solution is built once before the first prompt using the
language from `[languages.<key>]` and the `generate.timeout` and
`generate.output_limit` limits. A build or run failure stops the command without
writing that case.

With `--count`, the command keeps reading cases until it has created the
requested number, saving each one as soon as its blocks are complete and
printing a summary like `neoj generate` at the end. Cancelling partway keeps the
cases already finished. `--count` can be combined with `--input` and `--naive`.

The command takes the next free case number, so existing cases are never
replaced. The directory comes from `testcase.folder` and the file names from
`handmade.filename` (default `handmade-{}`). It needs an interactive terminal and
an initialized project. See
[Create a test case by hand](../../workflow/handmade-test-cases/).

`neoj download` replaces the whole test-case directory, so handmade files placed
there are removed by the next download. The directory must not be `source.folder`
or `.neoj`, and it must not contain or live inside `source.folder`.

### `generate`

Creates random test cases by pairing two programs: the generator in
`generate.gen` prints a test case's input, and the naive solution in
`generate.naive` turns that input into the expected output. Both are built like
a solution, with the language detected from `[languages.<key>]`.

```console
$ neoj generate
✔ Compiled judge/gen.ts (generate.gen) in 0.12 s.
✔ Compiled judge/naive.ts (generate.naive) in 0.10 s.
✔ Created 2 test case(s): random-1, random-2.
```

The generator runs with the case number as its first argument, so a failing case
is reproducible: `random-7` came out of `judge/gen.cpp 7`. The generator's
standard input is closed immediately; its standard output becomes the `.in`
file, which is piped to the naive solution's standard input, whose standard
output becomes the `.out` file. Empty inputs and outputs are written as they
are, and neither program's output is otherwise reformatted.

Cases are written into the test-case directory with the next free case numbers,
so existing cases are never replaced. Files are only written after both parts of
a case are complete, and Ctrl-C kills the running programs and removes the
partially written cases. A tool that exits with a non-zero status, times out
after `generate.timeout` seconds, or writes more than `generate.output_limit`
stops the whole run;
the cases completed before the failure stay on disk.

`--stress` adds a **stress solution** that receives every generated input as
well. Its output is compared with the naive solution's output exactly (the
`test.ignore_trailing_space` and `test.ignore_trailing_newline` settings still
apply, but `test.error` is ignored), and only the cases whose outputs differ are
written. The run keeps trying candidate after candidate until it saves
`generate.count` cases or `generate.stress_timeout` seconds pass after the last
saved case; a discarded candidate is not written but the next candidate still
takes a new case number, so the saved case numbers can have gaps. In parallel
runs, candidates still in flight are stopped as soon as the requested count is
saved and are not counted as tried. A stress
solution that times out, exceeds `generate.output_limit`, or exits with a
non-zero status counts as differing: the case is kept with the naive output and
the summary names the failure (`TLE`, `OLE`, or `RE`). A candidate whose naive
solution fails is discarded without being written; a generator failure still
stops the run.

`--stress` without a value uses `source.default`, the same default that
`neoj test`, `neoj run`, and `neoj submit` use. With a value it accepts a path
relative to the project root or an alias from `[alias]`; `source.default` itself
is always a literal path, so a bare `--stress` never matches an alias by that
name.

| Option                         | Description                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `-i`, `--input`                | Only create `.in` files; `generate.naive` is not needed.                                                                       |
| `-c`, `--count <count>`        | Number of cases to create (default: `generate.count`).                                                                         |
| `-s`, `--stress [source]`      | Keep only cases whose output differs from this stress solution (default: `source.default`). Cannot be combined with `--input`. |
| `-J`, `--jobs <count>`         | Number of cases to generate at once.                                                                                           |
| `--no-parallel`                | Generate one case at a time.                                                                                                   |
| `--cache` / `--no-cache`       | Keep or delete the compiled programs under `.neoj/build/`.                                                                     |
| `--progress` / `--no-progress` | Draw or hide the progress bar, compile spinner, and OSC 9;4 progress reports.                                                  |

See [Generate random test cases](../../workflow/random-test-cases/).

### `login`

| Argument     | Description                                                                |
| ------------ | -------------------------------------------------------------------------- |
| `<platform>` | Platform name: `atcoder`, `codeforces`, `mofe`, `shareoj`, or `yukicoder`. |

MOFE signs in with your account username and password and saves the returned
session tokens; the password is never saved. For yukicoder, `--method` selects
the credential type:

| Option              | Description                                                        |
| ------------------- | ------------------------------------------------------------------ |
| `--method <method>` | `token` (default, browser device flow) or `api-key` (profile key). |

See [Log in, check status, and log out](../../accounts/log-in-and-out/).

### `logout`

| Option                | Description                                         |
| --------------------- | --------------------------------------------------- |
| `--service <name...>` | Platforms to log out of. Omit it to log out of all. |

### `status`

| Option      | Description                                             |
| ----------- | ------------------------------------------------------- |
| `--offline` | Use saved credentials without contacting the platforms. |

### `stash`

| Subcommand              | Description                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `save [name]` (default) | Save the current problem's working files under the given name (defaults to `default`).            |
| `list`                  | List saved stashes; the current problem is marked with `*`.                                       |
| `apply [name]`          | Restore the named stash of the current problem (defaults to `default`).                           |
| `pop [name]`            | Restore the named stash of the current problem and remove it (defaults to `default`).             |
| `drop [id]`             | Remove the current problem's `default` stash, or `drop <id>` removes the stash with the given id. |
| `clear`                 | Remove every stash after a Y/N confirmation.                                                      |

`neoj stash` without a subcommand is the same as `neoj stash save`. `clear`
warns in bold red and asks for a Y/N confirmation (default No) in an interactive
terminal; it cannot be skipped with a flag. One problem can hold multiple named
stashes. Names may contain only letters, digits, `.`, `_`, or `-`, and must start
with a letter or digit.

| Option          | Command | Description                                 |
| --------------- | ------- | ------------------------------------------- |
| `-f`, `--force` | `save`  | Replace an existing stash of the same name. |

Every subcommand except `list` and `clear` works on the problem recorded in
`.neoj/problem.json`, so run `neoj download <url>` first. A stash saves the
files matched by `stash.include` (`src/**/*`, `judge/**/*`, and `test/**/*` by
default). `apply` writes the saved files and removes other files that the
current `stash.include` matches, so the stash's scope matches exactly; files
outside the patterns are left alone. `list` shows `platform/slug` for the
`default` stash and `platform/slug/<name>` for named stashes. `drop <id>` (for
example `neoj stash drop atcoder/abc300_a` or
`neoj stash drop atcoder/abc300_a/dp`) removes a stash without a recorded
problem. With `stash.expire_days`, expiration is checked per stash, expired
stashes are removed instead of restored, and `list` reports the removals. A plain
`neoj d blank` workspace records `blank/default`, which has no problem identity
and cannot own a stash: `save`, `apply`, `pop`, and `drop` fail there, and
`stash.auto_stash` / `stash.auto_apply` skip it. See
[Stash and restore work per problem](../../workflow/stash-and-restore/).

### `reset`

Restores the workspace to its initial state. Without flags, `source.folder` is
restored from `template.folder` using the configured `template.mode`. When the
template is disabled (`template.enable = false`), the command fails when
`source.folder` is the only target and skips it with a warning otherwise.

| Option             | Description                                             |
| ------------------ | ------------------------------------------------------- |
| `-a`, `--all`      | Restore `source.folder` and re-download the test cases. |
| `-t`, `--testcase` | Re-download the test cases only.                        |
| `--yes`            | Skip the confirmation prompt.                           |

With `--testcase` or `--all`, the test-case directory is replaced with the
samples of the problem recorded in `.neoj/problem.json`, so run
`neoj download <url>` first. Handmade test cases in the same directory are
deleted, and the confirmation prompt names them when they exist. A failure
after the first write restores the previous files.

In a blank workspace (`neoj download blank` or `neoj download blank/<id>`) there
is no problem URL and therefore no samples to download, so `--testcase` and
`--all` delete every file in the test-case directory instead of failing. This
path never uses the network and always runs. A project that never ran
`neoj download` records no problem, so it still reports that no problem is
recorded; run `neoj d blank` first.

### `test`

| Argument   | Description                                                                       |
| ---------- | --------------------------------------------------------------------------------- |
| `[source]` | Source file to test. An `[alias]` name is accepted. Defaults to `source.default`. |

Runs every `*.in` file in the test-case directory against the built program. With
`--interactive`, the interactor named by `[test.interactor]` judges each case
instead of comparing the output with `*.out`. With `--judge`, the checker named
by `[test.judge]` receives the solution's output and decides the verdict.

With `-s`/`--submit`, a run in which every executed case passed continues into
`neoj submit` with the same source and language. The submission follows the
normal `neoj submit` behavior: the preview, the confirmation prompt, the
presubmit command, and the `submit.*` settings all apply unchanged. In
particular, `submit.watch` controls whether the command waits for the verdict.
When any case fails, nothing is submitted and `neoj test` still exits with the
usual status. A failed submission is reported as an error, so the exit status
is `1`.

| Option                                           | Description                                                                   |
| ------------------------------------------------ | ----------------------------------------------------------------------------- |
| `-l`, `--language <key>`                         | Use this `[languages.<key>]` entry instead of detecting one.                  |
| `-J`, `--jobs <count>`                           | Number of test cases to run at once.                                          |
| `--no-parallel`                                  | Run one test case at a time.                                                  |
| `-t`, `--timeout <seconds>`                      | Time limit per test case.                                                     |
| `-m`, `--memory <MiB>`                           | Memory limit per test case.                                                   |
| `-F`, `--filter <name...>`                       | Run only the matching cases (`sample-1` for `sample-1.in`).                   |
| `-f`, `--only-fail`                              | Show only the cases that did not pass.                                        |
| `-i`, `--interactive`                            | Judge with the interactor in `[test.interactor]`.                             |
| `-j`, `--judge`                                  | Judge with the checker in `[test.judge]`.                                     |
| `-e`, `--error [value]`                          | Accept errors up to `10^-exponent`; `9` and `1e-9` are equal.                 |
| `--cache` / `--no-cache`                         | Keep or delete the compiled program under `.neoj/build/`.                     |
| `-S`, `--ignore-trailing-space`                  | Ignore trailing whitespace on each line.                                      |
| `-N`, `--ignore-trailing-newline`                | Ignore newlines at the end of the output.                                     |
| `--show-stderr <mode>`                           | Print the program's stderr: `always`, `failure`, or `never`.                  |
| `--progress` / `--no-progress`                   | Draw or hide the progress bar, compile spinner, and OSC 9;4 progress reports. |
| `--show-line-numbers` / `--no-show-line-numbers` | Number the rows of the input and output tables.                               |
| `-v`, `--verbose`                                | Print input and output for passing cases too.                                 |
| `-s`, `--submit`                                 | Submit the solution when every test case passes.                              |
| `--hot`                                          | Re-run tests when watched files change.                                       |
| `--no-clear`                                     | Do not clear the screen between `--hot` runs.                                 |

With `--hot`, the command runs the tests once immediately and reruns them
after a short debounce (about 200 ms) whenever a watched file changes. It
watches `source.folder`, the test-case directory, the nearest project
`neoj.toml`, and `~/.neoj.toml`; when `-i` or `-j` is passed, the interactor or
checker source is watched as well. `.neoj/` is never watched. A failing run
keeps the watcher active. On a terminal the screen is cleared before each run
without removing the scrollback; `--no-clear` appends instead. `--hot` can be
combined with `--submit`. When submission watching is enabled through
`submit.watch` and the verdict is Accepted, the watcher stops and exits with
`0`; a non-Accepted verdict or a submission error keeps it running for the next
file change. Each run reports progress as usual and clears the progress
indicator while waiting for the next change.

See [Build and run the sample tests](../../workflow/build-and-run-tests/).

### `run`

| Argument    | Description                                                                      |
| ----------- | -------------------------------------------------------------------------------- |
| `[source]`  | Source file to run. An `[alias]` name is accepted. Defaults to `source.default`. |
| `[args...]` | Arguments passed to the program verbatim.                                        |

Builds the source and runs it with the terminal attached: standard input,
output, and error belong to the program, and no time limit, memory limit, or
output cap is applied, and compiler diagnostics are still capped at 32 MiB. The
test-case directory is not read, so `neoj run` works
without `test/`.

| Option                   | Description                                                  |
| ------------------------ | ------------------------------------------------------------ |
| `-l`, `--language <key>` | Use this `[languages.<key>]` entry instead of detecting one. |
| `--cache` / `--no-cache` | Keep or delete the compiled program under `.neoj/build/`.    |
| `--silent`               | Hide informational logs such as `Compiled ... in N ms.`.     |

Everything after the source goes to the program, so `neoj` options must come
first. `--` before the source keeps `source.default` and forwards everything after
it:

```console
neoj run src/main.cpp -x 1       # -x 1 goes to the program
neoj run -l cpp -- -x 1          # source.default + -x 1
neoj run --silent src/main.cpp   # neoj parses --silent
neoj run src/main.cpp --silent   # --silent goes to the program
```

`--silent` only hides informational logs. The compiler's own diagnostics and
every error message are still printed to standard error. Informational logs are
also hidden automatically when standard error is not a terminal, so piped or
redirected output stays clean. See
[Run a solution without tests](../../workflow/run-a-program/).

### `submit`

| Argument   | Description                                                                         |
| ---------- | ----------------------------------------------------------------------------------- |
| `[source]` | Source file to submit. An `[alias]` name is accepted. Defaults to `source.default`. |

Submits the solution to the problem recorded in `.neoj/problem.json`, so run
`neoj download <url>` first. The source is resolved like `neoj test`: an `[alias]`
name, a path, or `source.default`; `-l`, `--language <key>` chooses among several
matching `[languages.<key>]` entries. The file is not compiled before submission.

AtCoder, MOFE, ShareOJ, and yukicoder accept automated submissions. Codeforces
answers every automated POST with a redirect, so the command never posts to it:
it follows `submit.fallback` instead (`--dry-run` still shows the preview).

A workspace created by `neoj d blank` or `neoj d blank/<id>` has no problem URL.
There, `neoj submit` runs the presubmit command, prints the preview, and copies
the text to the clipboard instead of submitting. `submit.fallback` does not
apply, a failed copy exits with `1`, and `--platform-language` is rejected.
`--wait`, `--no-wait`, `--open`, `--no-open`, and `--yes` are ignored.

| Option                           | Description                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------- |
| `-l`, `--language <key>`         | Use this `[languages.<key>]` entry instead of detecting one.                 |
| `-p`, `--platform-language <id>` | Submit as this platform language ID.                                         |
| `--yes`                          | Skip the confirmation prompt. The wait still runs.                           |
| `--wait <seconds>`               | Override `submit.wait` for one run.                                          |
| `--no-wait`                      | Submit immediately, as if `--wait 0` were given.                             |
| `--no-presubmit`                 | Submit the source file without running `presubmit`.                          |
| `--dry-run`                      | Show the preview without contacting the platform.                            |
| `--ignore-limit`                 | Send the source even if it exceeds the platform's limit.                     |
| `--open` / `--no-open`           | Open or do not open the submission page afterwards.                          |
| `--browser` / `--no-browser`     | Force the userscript or copy the source instead.                             |
| `--watch` / `--no-watch`         | Wait or do not wait for the verdict; overrides `submit.watch`.               |
| `--timeout <seconds>`            | Seconds to wait while watching; requires `--watch` or `submit.watch = true`. |
| `--progress` / `--no-progress`   | Draw or hide progress and OSC 9;4 progress reports.                          |

The command runs these steps in order: the language's `presubmit` command, the
size check, a preview, the confirmation prompt (default **No**), the wait, and
the submission.

The size check compares the UTF-8 size of the text that would be sent with the
platform's documented limit: 512 KiB for AtCoder, 256 KiB for Codeforces and
MOFE, and 128 KiB for yukicoder and ShareOJ. An oversized source stops the
command before it contacts the platform,
and `--dry-run` reports it too. `--ignore-limit`, or `submit.check_limit = false`
in `neoj.toml`, sends it anyway for when a platform changes its limit.

The preview shows the first and last `submit.preview_lines` lines with their real
line numbers and `...` between them; a file with at most `2 * preview_lines`
lines is shown in full. The line numbers are dimmed when standard output is a
terminal and `NO_COLOR` is unset, like `neoj test`; `FORCE_COLOR` overrides the
terminal check. The preview and the size are
printed for `--yes` and `--dry-run` too, so a script can still inspect what
would be sent.

Before submitting, `neoj` runs `languages.<key>.presubmit` in the project root
when it is configured. `{source}` is the absolute path of the original file and
`{outfile}` is a temporary file that keeps the source extension; write the text
to submit there, or print it to standard output when the command does not use
`{outfile}`. The original file is never modified, and the temporary directory is
removed afterwards. A failing command reports its standard error and exits with
`1`, and so does an empty result or more than 8 MiB of output
(`submit.presubmit_output_limit`). The default time limit is
`submit.presubmit_timeout` (30 seconds).

When no platform session is valid, `neoj submit` starts the login flow if
`login.auto_login` is `true` (the default). Cancelling the login exits with `0`;
a failed login exits with `1`. The platform language ID comes from
`--platform-language`, then `languages.<key>.submit.<platform>`. When neither is
set, the command lists the available language IDs and exits with `1` instead of
prompting.

After a successful submission, the command prints the submission ID and URL and
opens the submission page in the browser unless `--no-open` or
`submit.open = false` is set. A browser that cannot be started only produces a
warning, and the command still exits with `0`. In a blank workspace the copy is
the whole operation, so it always happens.

An automated submission with a submission ID is recorded in
`.neoj/submissions.json` (platform, ID, URL, problem URL, contest URL, time,
and language), so `neoj result` can list it and `neoj result <id>` can resolve
a bare ID. A failed record write only prints a warning. Submissions without an
ID—such as clipboard or browser fallback submissions and blank workspaces—cannot
be recorded or tracked.

Submission watching waits after submitting until the judge verdict settles and
prints the result like `neoj result --watch`. While the verdict is pending, a
spinner on a terminal shows `Waiting for submission <id>... (<verdict>)`; when
output is not a terminal, the same message is printed as status lines. After the
verdict settles, the result table is printed after a blank line. It is enabled
by `submit.watch = true` in `neoj.toml` (default `false`) or by `--watch`, and
`--no-watch` overrides the setting for one run. Pending checks poll every 2
seconds with backoff up to 10 seconds, indefinitely unless `--timeout <seconds>`
is given; `--timeout` can be used whenever watching is enabled. The exit status is `0` for `AC`, `2` for any
other settled verdict, `1` for a timeout or fetch error, and `130` on Ctrl-C.
Watching fails when the submission cannot be tracked: an unsupported platform
such as Codeforces, a blank workspace, or a submission with no ID (for example
`submit.fallback = "clip"`). Submit in the browser and run
`neoj result <submission URL> --watch` for those cases. `neoj test --submit`
also honors `submit.watch`; with `--hot`, an Accepted verdict ends the watcher
with exit code `0`.

`--dry-run` performs no network request, login, language-ID lookup, or clipboard
copy; it runs the presubmit command and prints the preview and size. It cannot be
combined with `--platform-language`, and it ignores `--wait`, `--no-wait`,
`--open`, `--no-open`, and `--yes`. In a blank workspace it prints the `Copying`
preview and leaves the clipboard unchanged.

Submission automation depends on the platform. AtCoder keeps the submit form
behind Cloudflare outside contest windows: by default (`submit.fallback = "clip"`)
the command skips the submission — after the presubmit command and the preview,
but before the confirmation prompt and the wait — and exits with `1` after copying
the text when the recorded contest window has ended or has not started yet, the
contest is permanent (ends in 3000), or the contest is a Daily Training contest
(`adt_...`). Otherwise AtCoder shows warnings outside the contest window recorded
by `neoj download` and when the submit page contains a Turnstile challenge.
yukicoder and MOFE submit directly and never use the fallback. MOFE validates
the saved session before posting and honours `login.auto_login`; a rejected or
missing session does not fall back to anonymous submission. Registration is
never automatic: if registration or profile setup is required, the command lists
what to check on the website, and when rate-limited it reports how long to wait.
Codeforces does not accept automated CLI submissions, so the command always
follows `submit.fallback` there. See [Submit a solution](../../workflow/submit-a-solution/).

Set `submit.fallback = "userscript"` or `"userscript-clip"` to submit those
problems through the neoj userscript instead of copying the source.
`neoj userscript install` opens the local install page. After installing it in
Tampermonkey or another userscript manager, `neoj submit` opens the submission
page in your browser. The userscript fills the language and source, waits for
the Turnstile challenge that you complete in the browser, and posts the form
once. `neoj` never solves or bypasses Turnstile. `--browser` forces this path
for one run, and `--no-browser` copies the source instead. `submit.browser_timeout`
(default 120 seconds) bounds the exchange; the command warns after 10 seconds
when the userscript has not connected, and on timeout it copies the text when
the fallback is `"userscript-clip"` and exits with `1`. The browser must be
logged in to the target platform. This login is separate from the login session
saved by `neoj login`; even if the CLI is logged in, the browser must also have
an active login session. See [Browser userscript](../../workflow/userscript/).

### `result`

| Argument    | Description                                                         |
| ----------- | ------------------------------------------------------------------- |
| `[id\|url]` | Submission ID or URL. Omit it to list your latest five submissions. |

Shows a submission's judge result on AtCoder, MOFE, ShareOJ, or yukicoder.
Codeforces and Aizu Online Judge are not supported. Requires an initialized
project.

#### List mode (no argument)

Lists your latest five submissions (newest first) in a table separated by `│`,
with `-` for missing values.

- **Columns**: Contest-scoped lists show `PROBLEM`, `VERDICT`, `LANGUAGE`, `SUBMITTED`, and `URL`. Problem-scoped lists (with `--problem`, or yukicoder without a recorded contest) show `ID` instead of `PROBLEM`.
- **Names**: Problem names use `A - Sample Problem` when known and fall back to URL identifiers (`abc490_a`, `task_a`, `No. 480`, etc.). Language names match `neoj languages` (`name (detail)`) when known and fall back to raw values. Names are cached across projects; lookup or cache failures fall back cleanly without failing the command.
- **Header and timestamps**: The header shows the platform, scope (contest or current problem), and name (falling back to ID or slug). Human-readable timestamps use local time (`YYYY-MM-DD HH:mm:ss`); `--json` keeps ISO 8601.
- **Scope**: On AtCoder, MOFE, and ShareOJ, the list covers the whole contest even after a direct problem download (pass `--problem` to narrow to the current problem). On yukicoder, it covers the contest only when one is recorded.
- **yukicoder**: Reads up to five submissions recorded in `.neoj/submissions.json`. With an API key, verdicts, problem names, and language names are fetched from the official API; without one, verdicts are `-`.
- **Color and JSON**: Terminals color verdicts (green for accepted, yellow while pending, red otherwise) and URLs; pipes and `NO_COLOR` disable colors. `--json` prints a JSON array without headers or cached display names.

#### Single lookup (`id` or `url`)

With a URL, the platform comes from the URL. With a bare ID, `neoj` checks
matching saved records in `.neoj/submissions.json`, then the latest record or
current problem; if those disagree or there is no context, pass the full URL.
AtCoder and MOFE also need a contest to build the submission URL.

A single lookup prints `Platform`, `ID`, `URL`, `Verdict`, `Language`,
`Submitted`, `Time`, `Memory`, `Problem`, `Problem URL`, and `Contest` as a
`Label │ Value` list (`-` for missing values). `--json` prints one object:

```json
{
    "platform": "atcoder",
    "problemUrl": "https://atcoder.jp/contests/abc300/tasks/abc300_a",
    "contestUrl": "https://atcoder.jp/contests/abc300",
    "submission": {
        "id": "12345678",
        "url": "https://atcoder.jp/contests/abc300/submissions/12345678",
        "verdict": "AC",
        "language": "C++ (GCC 12.2.0)",
        "submittedAt": "2026-04-01T12:00:00Z",
        "timeMs": 3,
        "memoryKb": 3584
    }
}
```

Unavailable fields are `null` in JSON. A single lookup exits with `0` when the
result was fetched, even if the verdict is still pending.

| Option                         | Description                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------- |
| `--watch`                      | Wait until the submission verdict settles. Requires `id\|url`.               |
| `--timeout <seconds>`          | Give up after this many seconds with `--watch`; requires `--watch`.          |
| `--json`                       | Print machine-readable JSON.                                                 |
| `--problem`                    | List only the current problem's submissions instead of the contest.          |
| `--progress` / `--no-progress` | Show or hide progress status and OSC 9;4 progress reports on standard error. |

With `--watch`, the command polls every 2 seconds and backs off to 10 seconds
until the verdict settles, then prints the result once; `--watch --json` prints
one object at that point. While waiting, a spinner shows the submission status
on a terminal, or plain status lines when output is not a terminal;
`--no-progress` hides it. It exits with `0` for `AC`, `2` for any other settled
verdict, `1` for a fetch error or timeout, and `130` on Ctrl-C.

AtCoder, MOFE, and ShareOJ use the saved account session. yukicoder uses its supporter-only official API and requires an account API key
saved with `neoj login yukicoder --method api-key` (the default device token
cannot call it). If a request is rejected, `neoj` prints the submission URL and
exits with `1` without falling back to the public page. See
[Submit a solution](../../workflow/submit-a-solution/#check-the-judge-result).

### `languages`

| Argument     | Description                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `[platform]` | Platform name: `atcoder`, `codeforces`, `mofe`, `shareoj`, or `yukicoder`. Defaults to the current problem. |

Prints the language IDs that `--platform-language` and
`languages.<key>.submit.<platform>` accept. The header names the platform's
source size limit (512 KiB for AtCoder, 256 KiB for Codeforces and MOFE, and
128 KiB for yukicoder and ShareOJ), the table lists each ID with the language
name, and a `*` marks every ID already configured for that platform.
The closing line names the `neoj.toml` keys that set those IDs, or explains how
to configure one when none is set. For Codeforces the table describes the web
form, because `neoj submit` does not post there. For MOFE, entries with
`legacy: true` are marked `(legacy)` and inactive languages are omitted.
Every fetched language is also saved to the global name cache so `neoj result`
can display the same language labels.

| Option            | Description                                                                      |
| ----------------- | -------------------------------------------------------------------------------- |
| `--filter <text>` | Show only languages whose ID, name, or runtime matches this text, ignoring case. |

When `[platform]` is omitted, the platform recorded in `.neoj/problem.json` is
used; without a recorded problem the command asks for a platform instead.
`mofe`, `shareoj`, and `yukicoder` need no login for the language list. `atcoder`
and `codeforces` require a session and follow `login.auto_login`: cancelling the
login exits with `0`, and a failed login exits with `1`. Without a recorded
problem, AtCoder queries contest `abc100` and Codeforces queries contest `1`;
both label the contest as a fallback in the header, because the language list is
the same across contests.

See [Submit a solution](../../workflow/submit-a-solution/) for how the IDs are used.

### `userscript`

| Subcommand | Description                                                          |
| ---------- | -------------------------------------------------------------------- |
| `install`  | Serve the script, open its URL, and print the configuration snippet. |
| `print`    | Write the script to standard output.                                 |

`neoj userscript install` starts a local server, opens the script's install
page in your browser, and prints the `[submit]` snippet that enables the bridge
without editing `neoj.toml`; `--no-open` prints the URL instead.
`neoj userscript print` writes the script to standard output. Both embed your
local authentication token, so reinstall or print again after rotating it. See
[Browser userscript](../../workflow/userscript/) for installation, versioning,
and troubleshooting.

### `serve`

Starts a local-only server bound to the nearest initialized project and keeps
running until Ctrl-C. When you click **Download with neoj** on a supported
problem page, the installed userscript sends the open problem page to `neoj serve`,
which runs the same download workflow as `neoj download`.

Only one `neoj serve` instance can run at a time. Starting another instance
while one is running fails with a message naming the active project. See
[Download from the browser](../../workflow/download-a-problem/#download-from-the-browser)
and [Browser userscript](../../workflow/userscript/#download-a-problem-from-the-browser).

### `prune`

Removes every cached build under `.neoj/build/`, so the next `neoj test` or
`neoj run` compiles from scratch. The nearest initialized project is used, and
`.neoj/problem.json`, saved stashes, and the test-case directory are left
untouched.

| Option      | Description                                     |
| ----------- | ----------------------------------------------- |
| `--dry-run` | Report the cached builds without deleting them. |

The command reports the number of cached builds and their total size. It runs
without confirmation because the cache can be rebuilt, and it succeeds with
`No cached builds.` when there is nothing to remove.

### `completions`

| Argument  | Description                                                                |
| --------- | -------------------------------------------------------------------------- |
| `<shell>` | Shell to generate completions for: `bash`, `zsh`, `fish`, or `powershell`. |

Writes the script to standard output. See
[Set up shell completions](../../shell-and-editor/shell-completions/) for installation
examples. PowerShell completion requires `pwsh` 7.2 or later.

## Global options

| Option            | Description       |
| ----------------- | ----------------- |
| `-h`, `--help`    | Show help.        |
| `-V`, `--version` | Show the version. |

## Files

| Path                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<testcase.folder>/`        | Sample and handmade inputs and outputs; `test/` by default.                                                                                                                                                                                                                                                                                                                                                                                         |
| `.neoj/build/`              | Compiled programs, one directory per cache key when `test.cache` is enabled; shared by `test` and `run`. Delete with `neoj prune`.                                                                                                                                                                                                                                                                                                                  |
| `.neoj/problem.json`        | URL and title of the last successful download, plus its time and memory limits when the platform reports them. AtCoder also stores its contest window; yukicoder stores no contest window. A download made with `neoj contest` records the contest URL and name, and `neoj pwd` fills in a missing title or contest name. `neoj d blank` records `blank/default` without a URL, while `neoj d blank/<id>` stores the given blank key without a URL. |
| `.neoj/submissions.json`    | Recent automated submissions recorded by `neoj submit`, up to five per platform, used by `neoj result` and shared with yukicoder result lookups. The file is written atomically.                                                                                                                                                                                                                                                                    |
| `.neoj/stash/`              | Per-problem snapshots of the files matched by `stash.include`.                                                                                                                                                                                                                                                                                                                                                                                      |
| `neoj.toml`                 | Project configuration.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `~/.neoj.toml`              | Global configuration.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| OS data dir (`serve-token`) | Shared bearer token for `neoj serve`, stored with owner-only permissions. Delete it to rotate the token, then run `neoj userscript install` again.                                                                                                                                                                                                                                                                                                  |

`neoj` does not download or update `neoj.toml`; it only reads it. See the
[configuration reference](../configuration/) for keys and defaults.

## Exit status

`neoj` exits with `0` after a successful command and `1` when a command reports
an error. `neoj pwd` exits with `0` even when the project has no problem or a
lookup fails. Partial failures, such as an unreadable template file, also set `1`.
Cancelling a `neoj handmade` case exits with `0` and leaves cases completed
earlier in the same `--count` session on disk; configuration, build, and tool
failures set `1`.

`neoj generate` sets `1` for configuration, compile, and tool failures, and
`130` when Ctrl-C interrupts it; the cases completed before the interruption
stay on disk. A `--stress` run that stops without finding `generate.count`
differing cases prints a warning and still exits with `0`, keeping the cases
saved so far.

`neoj test` uses three values: `0` when every case passed, `1` for a compile,
configuration, or environment error, and `2` when at least one case failed
(`WA`, `TLE`, `MLE`, `OLE`, `IE`, or `RE`). Cases without an expected output are
reported as `UNJUDGED` and do not change the exit status. With `--hot`, the
command keeps running after failures until Ctrl-C, which exits with `130`;
option and configuration errors still exit with `1`. With `--hot --submit`,
an Accepted verdict ends the watcher with `0` when submission watching is
enabled. A passing `--submit` run with `submit.watch = true` uses the
submission watch exit status.

`neoj run` exits with the program's own exit code. A configuration, compile, or
start error sets `1`, and a program killed by a signal also sets `1` after a
one-line notice (hidden by `--silent`).

`neoj submit` exits with `0` after a successful submission, after copying the
source in a blank workspace, and when the confirmation or the login is cancelled.
Configuration, presubmit, network, and
platform errors set `1`. When watching is enabled by `--watch` or
`submit.watch = true`, the settled verdict decides the status: `0` for `AC`,
`2` for any other settled verdict, `1` for a timeout or fetch error, and `130`
on Ctrl-C.

`neoj result` exits with `0` after printing a fetched result or the submission
list, even when the verdict is still pending. Fetch, configuration, missing
problem, blank workspace, and unsupported-platform errors set `1`. With
`--watch`, a settled `AC` exits with `0`, any other settled verdict with `2`, a
timeout or fetch error with `1`, and Ctrl-C with `130`.

`neoj languages` exits with `0` after printing the list and when the login is
cancelled. An unsupported platform, a missing problem when no platform is given,
and network or authentication errors set `1`.
