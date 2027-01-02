---
title: "Configuration reference"
description: "The configuration keys, their defaults, and how neoj validates neoj.toml."
---

`neoj` reads `~/.neoj.toml` and the nearest project `neoj.toml`, merges them, and
validates the result against a strict schema. Unknown keys are errors. The merge
is table by table: a key set in the project file replaces the same key from the
global file, and every other key is kept.

Each key may only be set in the scope listed below. Setting `[source]` or any
`[template]` key in the global file is an error.

Editors can complete these keys when the file points at the published schema;
see [Set up editor completions](../../shell-and-editor/editor-completions/).

## Keys

### `source.folder`

| Type        | Default | Scope   |
| ----------- | ------- | ------- |
| string path | none    | project |

Directory that holds the solution source files, resolved from the project root.
It is required when `template.enable = true`, must stay inside the project, must
not pass through a symbolic link, must not target `.git` or `.neoj`, and must
not overlap `template.folder` or `testcase.folder`.

### `source.default`

| Type        | Default | Scope   |
| ----------- | ------- | ------- |
| string path | none    | project |

Source file that `neoj test`, `neoj run`, `neoj submit`, and
`neoj generate --stress` use when no source is passed on the command line. It is
resolved from the project root, must be a plain path that exists, and must be
strictly inside `source.folder`. A `--stress` value overrides it, and the default
is a literal path, so it is never matched against `[alias]`. Pass a source path
on the command line to override it for one run. The file is not derived from
`source.folder`, so commands still fail with a hint when it is unset.

### `alias.<name>`

| Type        | Default | Scope             |
| ----------- | ------- | ----------------- |
| string path | none    | global or project |

An extra name that `neoj test` accepts instead of a source path:

```toml title="neoj.toml"
[alias]
main = "src/main.cpp"
old = "archive/2019/a.cpp"
```

`neoj test main` then builds `src/main.cpp`. Each alias is one name mapped to one
path:

- The target is always resolved from the project root, so an alias works from
  any subdirectory.
- The target must exist, be a regular file, and stay inside the project. An
  alias cannot point at another alias.
- An alias wins when the same name is also a file; use `./main` to test that
  file.
- Only the positional argument of `neoj test` is matched against aliases.
  `source.default` is always a literal path.
- Names must be non-empty and must not be `.`, `..`, or contain `/` or `\`.
- Matching is exact and case-sensitive. Identical names in the global and
  project files resolve to the project value.

### `login.open_browser`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Open the browser automatically during the yukicoder CLI-token device flow. The
command always prints the verification URL and code, so login still works when
this is `false` or when the browser cannot be opened (for example over SSH).

### `login.auto_login`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Start the platform login flow automatically when `neoj submit` finds no valid
session. Cancelling the flow exits with `0`. With `false`, the command fails
instead and tells you to run `neoj login <platform>`.

### `testcase.folder`

| Type        | Default | Scope             |
| ----------- | ------- | ----------------- |
| string path | `test`  | global or project |

Directory that receives downloaded samples and handmade test cases. The path is
resolved from the project root (the directory containing the nearest
`neoj.toml`). It must stay inside the project, must not pass through a symbolic
link, and must not target `.git` or `.neoj`. It must also not overlap
`source.folder`: neither directory may contain the other.

Each download replaces the whole directory, so files placed there by hand are
removed.

### `testcase.filename`

| Type   | Default     | Scope             |
| ------ | ----------- | ----------------- |
| string | `sample-{}` | global or project |

Base name for each sample file. It must contain exactly one `{}`, which is
replaced by the 1-based sample number, and must be a valid file name: no
`<>:"/\|?*` characters and no control characters.

Sample `n` is written as `<name>.in` and `<name>.out`, so the default produces
`sample-1.in`, `sample-1.out`, and so on.

### `handmade.filename`

| Type   | Default       | Scope             |
| ------ | ------------- | ----------------- |
| string | `handmade-{}` | global or project |

Base name for test cases created by `neoj handmade`. It follows the same rules as
`testcase.filename`: exactly one `{}` replaced by the 1-based case number, and a
valid file name. Case `n` is written as `<name>.in` and `<name>.out` in
`testcase.folder`.

The number is the smallest one whose `.in` and `.out` files do not exist yet, so
a new case never replaces an existing one. Handmade cases live in the same
directory as downloaded samples and are removed when `neoj download` replaces
that directory.

### `generate.gen`

| Type   | Default | Scope             |
| ------ | ------- | ----------------- |
| string | —       | global or project |

Source file of the generator used by `neoj generate`, relative to the project
root. The generator is built and detected like a solution, and runs with the
case number as its first argument; its standard output becomes the new case's
`.in` file.

### `generate.naive`

| Type   | Default | Scope             |
| ------ | ------- | ----------------- |
| string | —       | global or project |

Source file of the naive solution used by `neoj generate` and
`neoj handmade --naive`, relative to the project root. It receives an input on
standard input, and its standard output becomes the case's `.out` file. Required
for `neoj generate` unless `--input` only creates inputs, and for
`neoj handmade --naive`.

### `generate.filename`

| Type   | Default     | Scope             |
| ------ | ----------- | ----------------- |
| string | `random-{}` | global or project |

Base name for test cases created by `neoj generate`. It follows the same rules
as `testcase.filename`: exactly one `{}` replaced by the 1-based case number,
and a valid file name. The number is the smallest one whose `.in` and `.out`
files do not exist yet, so a generated case never replaces an existing one,
including an input-only case.

### `generate.count`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| integer | `1`     | global or project |

Number of test cases `neoj generate` creates per run. `--count` overrides it.

### `generate.timeout`

| Type   | Default | Scope             |
| ------ | ------- | ----------------- |
| number | `10`    | global or project |

Time limit in seconds for each run of the generator and of the naive solution,
including `neoj handmade --naive`. A tool that exceeds it stops the run. In a
`neoj generate --stress` run, a stress solution timeout keeps the case as
differing and a naive solution timeout discards only the candidate.

### `generate.stress_timeout`

| Type   | Default | Scope             |
| ------ | ------- | ----------------- |
| number | `10`    | global or project |

Seconds allowed to pass after the last saved case while `neoj generate --stress`
searches for a differing case. When no new differing case appears in time, the
run stops with a warning and keeps the cases saved so far. Raise it to search
longer.

### `generate.output_limit`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (integer) | `64`    | global or project |

Cap in MiB for the generator's and the naive solution's standard output and
standard error, including `neoj handmade --naive`. A case that exceeds it stops
the run and the error names the tool that flooded its output.

### `generate.parallel`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Generate test cases in parallel. `--no-parallel` runs one case at a time.

### `download.show_sample`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Print every downloaded sample's input and output after the files have been
written successfully. When it is `false`, `download` only reports the number of
samples and the destination directory.

### `test.interactor.source`

| Type        | Default | Scope             |
| ----------- | ------- | ----------------- |
| string path | none    | global or project |

Interactor file used by `neoj test --interactive`. It is resolved from the
project root and must be a plain path that exists. The section is only read when
`--interactive` is passed, so a project without an interactor keeps working.

```toml title="neoj.toml"
[test.interactor]
source = "src/interactor.cpp"
run = ["{outfile}", "{infile}"]
```

### `test.interactor.compile`

| Type            | Default                            | Scope             |
| --------------- | ---------------------------------- | ----------------- |
| array of string | matching `languages.<key>.compile` | global or project |

Command and arguments that build the interactor. When it is omitted, `neoj`
picks the `[languages.<key>]` whose `source` glob matches the interactor file
and reuses its `compile`. If several languages match, set `compile` and `run`
here to choose one. The command must reference `{outfile}` or `{outdir}`, as
with a language `compile`.

### `test.interactor.run`

| Type            | Default                        | Scope             |
| --------------- | ------------------------------ | ----------------- |
| array of string | matching `languages.<key>.run` | global or project |

Command and arguments that run the interactor. In addition to the placeholders
listed in [Build and run the sample tests](../../workflow/build-and-run-tests/#placeholders),
`{infile}` expands to the test case's `.in` path. `{infile}` is not available in
`compile`, because the path changes per case.

### `test.interactor.timeout`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (seconds) | `15`    | global or project |

Wall-clock limit for one interactive session. When it expires, both the
solution and the interactor are stopped and the case is reported as `TLE`. The
solution's own `test.timeout` still applies and can stop it earlier.

### `test.judge.source`

| Type        | Default | Scope             |
| ----------- | ------- | ----------------- |
| string path | none    | global or project |

Checker file used by `neoj test --judge`. It is resolved from the project root
and must be a plain path that exists. The section is only read when `--judge` is
passed, so a project without a checker keeps working.

```toml title="neoj.toml"
[test.judge]
source = "src/checker.cpp"
run = ["{outfile}", "{infile}"]
```

### `test.judge.compile`

| Type            | Default                            | Scope             |
| --------------- | ---------------------------------- | ----------------- |
| array of string | matching `languages.<key>.compile` | global or project |

Command and arguments that build the checker. When it is omitted, `neoj` picks
the `[languages.<key>]` whose `source` glob matches the checker file and reuses
its `compile`. If several languages match, set `compile` and `run` here to
choose one. The command must reference `{outfile}` or `{outdir}`, as with a
language `compile`.

### `test.judge.run`

| Type            | Default                        | Scope             |
| --------------- | ------------------------------ | ----------------- |
| array of string | matching `languages.<key>.run` | global or project |

Command and arguments that run the checker. The solution's standard output is
written to the checker's standard input. In addition to the placeholders listed
in [Build and run the sample tests](../../workflow/build-and-run-tests/#placeholders),
`{infile}` expands to the test case's `.in` path when the checker needs the
input. `{infile}` is optional, and it is not available in `compile` because the
path changes per case.

### `test.judge.timeout`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (seconds) | `10`    | global or project |

Wall-clock limit for one checker run. When it expires, the checker is stopped
and the case is reported as `TLE`. The solution's own `test.timeout` applies
separately and can stop it before the checker starts. The checker has no memory
limit.

### `test.timeout`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (seconds) | `0`     | global or project |

Wall-clock limit for each test case, measured from process start to exit. `0`
uses the time limit recorded for the problem by `neoj download`, falling back to
10 seconds when the problem has none. A non-zero value may be fractional and
must be at least `0.001`. `languages.<key>.timeout` overrides it per language,
and `--timeout` overrides both.

### `test.memory`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (integer) | `0`     | global or project |

Memory limit in MiB. `0` uses the memory limit recorded for the problem by
`neoj download`, falling back to 1024 MiB when the problem has none. A non-zero
value must be a positive integer. `languages.<key>.memory` overrides it per
language, and `--memory` overrides both. The limit is checked after the program
exits, using the peak resident set size of the direct child process, so a
program is not stopped while it runs. Grandchildren, such as the interpreter
started by a script, are not counted.

### `test.output_limit`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (integer) | `64`    | global or project |

Cap in MiB for each test case's standard output and standard error: the
solution's and, in interactive or judge mode, the interactor's or checker's.
Output beyond the cap stops that program, and the solution is reported as
`OLE` while an interactor or checker is reported as `IE`. When a case's `.out`
file is larger than the cap, that case's cap is raised to fit the expected
output, so a downloaded case never fails a correct solution.

### `test.parallel`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Run test cases in parallel. The default number of jobs is the smaller of the
logical CPU count and the number of cases; `--jobs` and `--no-parallel` override
it. The final report always lists cases in name order.

### `test.cache`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Keep the compiled program under `.neoj/build/<hash>/` and skip compiling when the
same source, commands, and extra inputs are unchanged. With `false`, the build
directory for the run is deleted afterwards. `--cache` and `--no-cache` override
it for one run.

### `test.error`

| Type   | Default | Scope             |
| ------ | ------- | ----------------- |
| number | `6`     | global or project |

Floating-point tolerance used by `neoj test --error`. Write it as the exponent
(`9` means `10^-9`) or as the tolerance itself (`1e-9` or `0.000000001`); both
forms are accepted here and on `-e`. `-e` turns the tolerance on, and this
value is the default when the option has no argument. `-e 9` overrides it for
one run. The comparison accepts a token when
`|actual - expected| <= 10^-error * max(1, |expected|)`.

### `test.ignore_trailing_space`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Ignore whitespace at the end of each output line when comparing. Whitespace
inside a line is still significant. `-S` enables it for one run.

### `test.ignore_trailing_newline`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Ignore missing or extra newlines at the end of the output when comparing. `-N`
enables it for one run.

### `test.show_stderr`

| Type   | Default    | Scope             |
| ------ | ---------- | ----------------- |
| string | `"always"` | global or project |

Print the program's standard error in the report after the run. The value is one
of:

- `"always"` — print standard error for every case, including passing ones.
- `"failure"` — print it only for cases that did not pass (`WA`, `TLE`, `MLE`,
  `OLE`, `IE`, `RE`, or `UNJUDGED`).
- `"never"` — never print it.

Lines are printed as captured, without color and without a line limit, under a
`stderr:` label. `--show-stderr <mode>` overrides the setting for one run.

### `test.display_lines`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| integer | `30`    | global or project |

Lines shown per block in the report before the rest is summarised as
`… N more line(s)`. It applies to the input and to the program's output; a `WA`
comparison always lists every line so the difference stays visible. Must be at
least `1`.

### `test.show_line_numbers`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Prefix each row of the report's input and output tables with its line number. The
comparison adds the number once per row, next to `Expected` and `Output`.
`--no-show-line-numbers` turns it off for one run.

### `test.diff_background`

| Type   | Default  | Scope             |
| ------ | -------- | ----------------- |
| string | `"none"` | global or project |

Tint the comparison rows that differ. Set it to match the terminal's own
background so the highlight stays readable:

- `"dark"` — dark, muted backgrounds for a dark terminal.
- `"light"` — pale backgrounds for a light terminal.
- `"none"` — no background; differing parts keep their bold green or red text.

The tint covers the whole differing row, including the parts that match, and the
foreground color follows the same palette. Colors are still omitted when the
output is not a terminal or `NO_COLOR` is set.

### `run.silent`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Hide `neoj run`'s informational logs, such as `Compiled src/main.cpp (languages.cpp) in 41 ms.`
and the cache-reuse line. Compiler diagnostics and every error message are still
printed to standard error. `--silent` turns it on for one run; options must come
before the source file, so `neoj run src/main.cpp --silent` forwards `--silent`
to the program instead.

The same logs are hidden automatically when standard error is not a terminal, so
`neoj run > out.txt 2>&1` and scripts that capture the output stay quiet.

### `submit.confirm`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Ask for confirmation before submitting. The prompt defaults to **No**.
`--yes` skips the prompt for one run but keeps the wait.

### `submit.wait`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (seconds) | `3`     | global or project |

Time to wait before contacting the platform, so a last check is still possible.
A direct submission waits after the confirmation; a browser-userscript
submission waits before it opens the form. On a terminal the command draws a
countdown bar on standard error; otherwise it prints one line. `--wait
<seconds>` and `--no-wait` override it for one run, and `--yes` does not skip the
wait.

### `submit.watch`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Wait until the submission verdict settles after `neoj submit` or
`neoj test --submit`, printing the result like `neoj result --watch`.
`--watch` and `--no-watch` on `neoj submit` override it for one run, and
`--timeout <seconds>` can be used whenever watching is enabled by this setting
or by `--watch`. With `neoj test --hot --submit`, an Accepted verdict ends the
watcher with exit code `0`; a non-Accepted verdict or a submission error keeps
the watcher running for the next file change.

### `submit.open`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Open the submission page in the browser after a successful submission.
`--open` and `--no-open` override it for one run. A browser that cannot be
started only produces a warning, and the command still succeeds.

### `submit.fallback`

| Type              | Default  | Scope             |
| ----------------- | -------- | ----------------- |
| string or boolean | `"clip"` | global or project |

How `neoj submit` handles platforms that block automated submission: AtCoder
applies Turnstile outside a contest window, and Codeforces redirects every
automated POST. MOFE, yukicoder, and ShareOJ submit normally and never use this
setting.

On AtCoder the check is decided offline from the problem URL and the contest
window recorded by `neoj download`, and it applies when the window has ended, has
not started yet, is permanent (its end year is 3000), or the contest is an AtCoder
Daily Training contest (`adt_...`).

- `"clip"` (default) still runs the presubmit command and prints the preview,
  then skips the confirmation prompt, the wait, and the login, and exits with `1`
  after copying the text for a browser submission.
- `"userscript"` hands the source to the neoj userscript in your browser instead
  of copying it. It honors `submit.wait` with the same countdown bar as a direct
  submission, then waits for the Turnstile challenge you complete before posting
  the form once. Install it with `neoj userscript install`; see
  [Browser userscript](../../workflow/userscript/).
- `"userscript-clip"` tries the userscript first and copies the text when the
  exchange fails.
- `false` attempts the submission anyway on AtCoder. Codeforces always rejects
  the POST, so `false` only prints the submission page and exits with `1`.

### `submit.browser_timeout`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (integer) | `120`   | global or project |

Seconds the userscript bridge waits for the browser to fetch the job, complete
Turnstile, and post the form. The command warns after 10 seconds when the
userscript has not connected. On timeout it copies the text when
`submit.fallback = "userscript-clip"` and exits with `1`. `neoj submit --browser`
forces the userscript for one run, and `--no-browser` copies the source instead.

### `submit.preview_lines`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| integer | `5`     | global or project |

Number of lines shown at the start and at the end of the submission preview, with
the real line numbers and `...` between the two blocks. A file with at most
`2 * preview_lines` lines is shown in full.

### `submit.presubmit_timeout`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (seconds) | `30`    | global or project |

Wall-clock limit for `languages.<key>.presubmit`. When it expires, neoj stops the
command and reports that the presubmit timed out.

### `submit.presubmit_output_limit`

| Type             | Default | Scope             |
| ---------------- | ------- | ----------------- |
| number (integer) | `8`     | global or project |

Cap in MiB for `languages.<key>.presubmit`'s standard output and standard error.
A command that exceeds it is stopped and reported as producing too much output.

### `submit.check_limit`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Refuse to submit a source that exceeds the platform's documented size limit:
512 KiB for AtCoder, 256 KiB for Codeforces and MOFE, and 128 KiB for yukicoder
and ShareOJ. The size is the UTF-8 size of the text that would be sent, after
`presubmit`. Set it to `false` to keep working when a platform changes its limit
before `neoj` does; `neoj submit --ignore-limit` does the same for one run.

### `languages.<key>.source`

| Type                  | Default  | Scope             |
| --------------------- | -------- | ----------------- |
| string or string list | required | global or project |

Glob or globs, relative to the project root, that identify files written in this
language. `neoj test` matches the resolved source file against these globs to pick
the language; exactly one language must match unless `--language` is given.
Absolute patterns and `..` segments are rejected.

### `languages.<key>.compile`

| Type            | Default | Scope             |
| --------------- | ------- | ----------------- |
| list of strings | none    | global or project |

Command and arguments that build the source. It must reference `{outfile}` or
`{outdir}`. Omit it for interpreted languages.

### `languages.<key>.run`

| Type            | Default  | Scope             |
| --------------- | -------- | ----------------- |
| list of strings | required | global or project |

Command and arguments that run the built program. It receives the test input on
standard input.

### `languages.<key>.timeout`

| Type             | Default        | Scope             |
| ---------------- | -------------- | ----------------- |
| number (seconds) | `test.timeout` | global or project |

Time limit for this language. When unset, `test.timeout` applies; if
`test.timeout` is `0`, the limit recorded for the downloaded problem is used.

### `languages.<key>.memory`

| Type             | Default       | Scope             |
| ---------------- | ------------- | ----------------- |
| number (integer) | `test.memory` | global or project |

Memory limit for this language, in MiB. When unset, `test.memory` applies; if
`test.memory` is `0`, the limit recorded for the downloaded problem is used.

### `languages.<key>.cache_files`

| Type                  | Default | Scope             |
| --------------------- | ------- | ----------------- |
| string or string list | none    | global or project |

Extra files, such as shared headers, whose contents belong in the compile cache
key. They are not passed to the compiler; they only invalidate the cache when
they change.

### `languages.<key>.presubmit`

| Type            | Default | Scope             |
| --------------- | ------- | ----------------- |
| list of strings | none    | global or project |

Command and arguments that turn the source into the text `neoj submit` sends. It
runs in the project root with the same environment plus `NEOJ_PLATFORM`,
`NEOJ_PROBLEM_URL`, and `NEOJ_LANGUAGE`. The original file is never modified.

| Placeholder | Value                                                         |
| ----------- | ------------------------------------------------------------- |
| `{source}`  | Absolute path of the original source file.                    |
| `{outfile}` | Temporary output path that keeps the source file's extension. |
| `{outdir}`  | Directory holding `{outfile}` and other temporary output.     |
| `{dir}`     | Project root.                                                 |

Write the submission text to `{outfile}`. When the command does not reference
`{outfile}`, its standard output is submitted instead; either way, an empty
result is an error. `--no-presubmit` skips the command for one run.

```toml title="neoj.toml"
[languages.cpp]
source = "src/**/*.cpp"
compile = ["g++", "-std=c++23", "-O2", "-o", "{outfile}", "{source}"]
run = ["{outfile}"]
presubmit = ["python", "tools/expand.py", "{source}", "{outfile}"]
submit = { atcoder = "5001", yukicoder = "5001" }
```

### `languages.<key>.submit`

| Type                   | Default | Scope             |
| ---------------------- | ------- | ----------------- |
| table of string values | none    | global or project |

Platform language IDs for this language, keyed by platform name. The key must be
one of `atcoder`, `codeforces`, `mofe`, `shareoj`, or `yukicoder`; an unknown
platform fails config validation. `neoj submit` uses `submit.atcoder` for
AtCoder, `submit.mofe` for MOFE (a language key from `neoj languages mofe`),
`submit.shareoj` for ShareOJ (a runtime ID from `neoj languages shareoj`), and
`submit.yukicoder` for yukicoder. `submit.codeforces` is kept for
`neoj languages codeforces`, which marks the configured ID, but `neoj submit`
does not post to Codeforces. `--platform-language <id>` overrides the value for
one run. When the key is missing, the command lists the platform's available IDs
and exits with `1` instead of prompting.

### Placeholders in `compile` and `run`

| Placeholder | Value                                                     |
| ----------- | --------------------------------------------------------- |
| `{source}`  | Absolute path of the source file.                         |
| `{outfile}` | Absolute path of the built program, without an extension. |
| `{outdir}`  | Directory holding `{outfile}` and other build output.     |
| `{dir}`     | Project root.                                             |
| `{testdir}` | Absolute path of the test-case directory.                 |

Placeholders are replaced inside each argument. Unknown placeholders are a
configuration error. On Windows, a `{outfile}` that does not exist is replaced by
`{outfile}.exe` when that file exists, because some compilers add the extension
themselves.

### `stash.auto_stash`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Save the working files of the current problem as its `default` stash before
`download` replaces the test-case directory. `neoj` only writes the stash when
the downloaded problem differs from the URL in `.neoj/problem.json`, replaces
an existing `default` stash, and leaves named stashes alone. The stash saves
exactly the files `stash.include` matches; `source.folder`, `testcase.folder`,
and `template.folder` are not saved implicitly.

### `stash.include`

| Type           | Default                                   | Scope             |
| -------------- | ----------------------------------------- | ----------------- |
| array of globs | `["src/**/*", "judge/**/*", "test/**/*"]` | global or project |

The files a stash saves, as glob patterns relative to the project root. This
setting is the only definition of a stash's contents: a file outside every
pattern is never saved, and a stash for a project without `src/`, `judge/`, or
`test/` simply contains fewer files. Only regular files are saved; a matched
symbolic link is an error. Patterns must stay inside the project and may not
target `.git` or `.neoj`. `neoj stash save` fails with an empty-stash error when
no file matches.

`neoj stash apply` mirrors the stash inside the same scope: it writes the saved
files and deletes local files that `stash.include` matches but the stash does
not contain. Files outside the current patterns are left alone. When the
patterns changed since the stash was saved, the restore writes the saved files
and warns that the two settings differ.

### `stash.auto_apply`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `false` | global or project |

Restore the downloaded problem's `default` stash after `download` switches
problems. Named stashes are never restored automatically.

### `stash.force`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Allow `neoj stash save` to replace an existing stash with the same problem and
name. When it is `false`, `save` fails until you pass `--force`. `stash.auto_stash`
always refreshes the `default` stash, and `neoj stash clear` always asks for a
Y/N confirmation instead of using this setting.

### `stash.expire_days`

| Type           | Default | Scope             |
| -------------- | ------- | ----------------- |
| integer (>= 0) | `0`     | global or project |

Treat each stash saved more than this many days ago as expired. A `0` disables
expiration. Expiration is evaluated per stash; removing one expired stash leaves
the problem's other stashes intact. An expired stash is not restored: `stash
list` removes expired stashes and reports how many were removed, `stash apply`
and `stash pop` remove the targeted expired stash and report an error instead of
restoring it, and `neoj download` with `stash.auto_apply` removes the expired
`default` stash and skips the restore. Because `neoj stash save` treats an
expired stash as if it did not exist, saving over one does not require `--force`
even when `stash.force` is `false`. Expiration is always evaluated against the
current setting, not the value stored at save time.

### `template.enable`

| Type    | Default | Scope   |
| ------- | ------- | ------- |
| boolean | `false` | project |

Apply the template to `source.folder` after every successful download, including
a re-download of the same problem. Enabling it requires both `source.folder` and
`template.folder`. Reapplying the template overwrites working files according to
`template.mode`, and `neoj download` warns when it does so for an unchanged
problem.

### `template.folder`

| Type        | Default | Scope   |
| ----------- | ------- | ------- |
| string path | none    | project |

Directory holding the template files, resolved from the project root. It must
exist when `template.enable = true`; an empty directory is allowed. The path
must stay inside the project, must not target `.git` or `.neoj`, must not
overlap `source.folder`, and the tree must not contain symbolic links. Hidden
files are copied like any other file.

### `template.exclude`

| Type          | Default | Scope   |
| ------------- | ------- | ------- |
| array of glob | `[]`    | project |

Globs for files in `template.folder` that must not be copied into
`source.folder`. A pattern is matched against the path relative to
`template.folder` and against the entry name, so `*.md` also excludes Markdown
files inside subdirectories. A matching directory is skipped with its contents.
Use `**/` explicitly when a pattern should only match a nested path.

### `template.mode`

| Type                   | Default   | Scope   |
| ---------------------- | --------- | ------- |
| `overlay` or `replace` | `overlay` | project |

How the template is applied to `source.folder`:

- `overlay` copies the template over `source.folder`, replacing files that exist
  in both places and keeping everything else.
- `replace` removes the contents of `source.folder` before copying the template.

### `update.enabled`

| Type    | Default | Scope             |
| ------- | ------- | ----------------- |
| boolean | `true`  | global or project |

Show an update notification at the end of each command when a newer version is
available. The notification prints one line on standard error, so piping a
command's output is unaffected:

```text
ℹ  Update available: 0.0.8 → 0.0.9. Run: npm install -g @neoj/cli@latest
```

The check is skipped entirely for `neoj completions` and `neoj --version`. When
the registry cannot be reached, `neoj` stays silent and never reports the check
as an error.

### `update.interval`

| Type   | Default  | Scope             |
| ------ | -------- | ----------------- |
| number | `259200` | global or project |

Minimum seconds between update checks against the npm registry; the default is
3 days. The last successful check is cached in neoj's data directory and reused
between checks, so most commands run without any network access. Within the
interval, the cached version still drives the notification, so an available
update is announced on every command until neoj is updated. `0` checks on every
command.

### `progress.osc`

| Type              | Default  | Scope             |
| ----------------- | -------- | ----------------- |
| string or boolean | `"auto"` | global or project |

Whether neoj reports progress to the terminal with the OSC 9;4 sequence on
standard error. This applies to `test` (including each `test --hot` run),
`generate`, the `submit` wait countdown, `submit --watch`, and `result
--watch`. Commands such as `download` and `run` do not emit it.

- `"auto"` (default) emits the sequence only when standard error is a terminal
  and its environment identifies a terminal known to support OSC 9;4, such as
  Windows Terminal, WezTerm, Ghostty, iTerm2, Konsole, or the VS Code
  integrated terminal. Other terminals can opt in with `true`.
- `true` emits the sequence on any terminal.
- `false` disables OSC reports while keeping the on-screen progress bar and
  status lines.

OSC reports are never written when standard error is not a terminal. The
indicator shows determinate progress when known and an indeterminate state while
compiling, preparing, or waiting for a verdict, and is always cleared when the
command finishes, fails, or is interrupted. `test --hot` clears it while waiting
for the next file change, and `result --watch` clears it on exit. Passing
`--no-progress` disables both the on-screen progress output and OSC reports for
that run. There is no separate `--osc` option. Example:

```toml title="neoj.toml"
[progress]
osc = "auto"
```

## Example

```toml title="neoj.toml"
[source]
folder = "src"
default = "src/main.cpp"

[alias]
main = "src/main.cpp"
old = "archive/2019/a.cpp"

[login]
open_browser = true
auto_login = true

[testcase]
folder = "test"
filename = "sample-{}"

[handmade]
filename = "handmade-{}"

[generate]
gen = "judge/gen.cpp"
naive = "judge/naive.cpp"
filename = "random-{}"
count = 1
timeout = 10
output_limit = 64
parallel = true

[test]
timeout = 0
memory = 0
output_limit = 64
parallel = true
cache = false
ignore_trailing_space = false
ignore_trailing_newline = false
show_stderr = "always"

[run]
silent = false

[submit]
confirm = true
wait = 3
open = true
watch = false
fallback = "clip"
preview_lines = 5
presubmit_timeout = 30
presubmit_output_limit = 8
check_limit = true
browser_timeout = 120

[progress]
osc = "auto"

[languages.cpp]
source = "src/**/*.cpp"
compile = ["g++", "-std=c++23", "-O2", "-o", "{outfile}", "{source}"]
run = ["{outfile}"]
timeout = 10
memory = 1024
cache_files = ["src/**/*.hpp"]
presubmit = ["python", "tools/expand.py", "{source}", "{outfile}"]
submit = { atcoder = "5001", yukicoder = "5001" }

[download]
show_sample = false

[stash]
auto_stash = false
auto_apply = false
force = true
expire_days = 0
include = ["src/**/*", "judge/**/*", "test/**/*"]

[template]
enable = false
folder = "template"
exclude = ["*.md", "generated/**"]
mode = "overlay"
```

## Validation errors

When the merged configuration fails validation, `neoj` reports the paths of the
files it read, then each invalid key with the reason and the received value's
type. Values themselves are not printed.
