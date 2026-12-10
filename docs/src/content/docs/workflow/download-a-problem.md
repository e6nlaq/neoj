---
title: "Download a problem"
description: "Download the samples and statement for a problem URL, or start an empty workspace with blank."
---

```bash
neoj download <url>
neoj d <url>          # alias
```

The command accepts an Aizu Online Judge, AtCoder, Codeforces, ShareOJ, or
yukicoder problem URL and replaces the configured test-case directory with the
problem's samples. It also accepts `blank` and `blank/<id>`, which start an
empty workspace without contacting a platform.

```bash
neoj d https://atcoder.jp/contests/abc300/tasks/abc300_a
neoj d https://yukicoder.me/problems/no/480
neoj d https://onlinejudge.u-aizu.ac.jp/courses/lesson/1/ALDS1/1/ALDS1_1_A
neoj d https://codeforces.com/contest/1900/problem/B
neoj d https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z
neoj d https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A
```

For yukicoder, `neoj` accepts both `/problems/no/<number>` and
`/problems/<problem-id>` URLs. These are different identifiers: the same
numeric value can refer to different problems in each form. Only public problems
can be downloaded: the yukicoder CLI token and API key cannot authenticate the
HTML problem page, so private problems are not supported yet.

For AOJ, `neoj` accepts the v1 URL
(`https://judge.u-aizu.ac.jp/onlinejudge/description.jsp?id=<id>`), the v2
`/problems/<id>` URL, and the v2 course URL
(`https://onlinejudge.u-aizu.ac.jp/courses/lesson/<...>/<id>`). All three forms
identify the problem by its ID, so re-downloading through another form keeps
your stash and working files. Samples are always read from the v1 page, because
v2 pages render the statement client-side. A `lang=ja` parameter on the v1 URL
is honored and changes the recorded title's language; otherwise the English
page is used.

For Codeforces, `neoj` accepts `/contest/<contest-id>/problem/<index>` and
`/problemset/problem/<contest-id>/<index>` URLs; both identify the same problem
and share one stash key. Problem statements are public, so downloading needs no
session. Gym, group, and acmsguru URLs are rejected because `neoj` only handles
regular contests.

For ShareOJ, `neoj` accepts the `https://www.share-oj.net/problems/<id>` URL,
where `<id>` is the 22-character ID shown in the address bar, and the contest
problem URL `https://www.share-oj.net/contests/<contest-id>/<label>` (for
example `.../6hxOlRWKFEHO8PdlMXxVPN/A`), where `<label>` names the problem in
contest order (`A`, `B`, ..., `Z`, `AA`, ...). Both forms share one stash key
because they resolve to the same problem. No login is needed.

Published problems are read from the official public API. Large samples that are
published as files instead of inline text are downloaded and verified against
their SHA-256 hash. While a contest is running, its problems are not published,
so the public sample endpoint returns 404; `neoj` then reads the samples from
the contest statement instead. This means the test folder contains the samples
that the statement actually shows. A problem whose samples appear only in the
sample-check feature, not in the statement, is downloaded without sample files.
A contest problem cannot be resolved before the contest starts, because the API
hides its ID from anonymous viewers.

## Choose a problem from a contest

```bash
neoj contest https://atcoder.jp/contests/abc300
neoj c https://codeforces.com/contest/1900
neoj c https://yukicoder.me/contests/500
neoj c https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN
neoj c https://kenkoooo.com/atcoder/#/contest/show/d3b87410-248e-417a-83f8-788a45609b6e
neoj c <problem-url>       # list that problem's contest
neoj c --problem B         # skip the prompt and choose B
```

`neoj contest` (`neoj c`) fetches the contest's problem list and shows it in
an interactive selector. Each choice is `<label> - <title>`, such as
`A - N-choice question`; the current problem is marked `(current)` and starts
selected when it belongs to the contest. Choosing a problem downloads it with
the same steps as `neoj download`, including replacing the test-case folder and
reapplying the template.

Supported contests are AtCoder, AtCoder Problems virtual contests, Codeforces
(regular contests only), ShareOJ, and yukicoder. A contest URL or a problem URL
may be passed; a problem URL also selects that problem first. When the URL is
omitted, `neoj` uses the contest recorded by the previous `neoj contest`, then
derives the contest from the recorded problem URL. Pass `--problem <label>`
(case-insensitive, for example `b`) to download without the prompt; it is
required when standard input is not a terminal. Pressing Ctrl-C or Esc cancels
without downloading.

AtCoder Problems virtual contests are listed by the page URL shown in the
address bar (`#/contest/show/<id>`). The site numbers the selected problems
`1` through `N`, so `neoj` uses those numbers as labels and keeps the original
label in the title, for example `1 - A. N-choice question`. Only public virtual
contests can be listed. A contest that has not started reports its start time
instead of a list. The shared problem catalog is downloaded once and cached
under the OS cache directory for 24 hours; if a refresh fails, the old copy is
used with a warning. The contest itself is still fetched every time.

A successful contest download records the contest URL in
`.neoj/problem.json`, so the next `neoj c` opens the same contest and
`neoj open --contest` opens that page. A direct `neoj download <problem-url>`
clears the recorded contest URL.

A contest that has not started, is not public, or exposes no problems reports
an error instead of a list. Codeforces gym and group contests, AOJ, and
ShareOJ standalone problems are not supported; download a standalone problem
directly with `neoj download <url>`.

## Start without a problem

```bash
neoj d blank
neoj d blank/scratch
```

`blank` skips the network request and recreates the test-case directory (`test/`
by default) as an empty directory. If `template.enable = true`, it applies the
template. It then records the workspace as
`{ "platform": "blank", "slug": "default" }`. The
key is always recorded, so a blank workspace is distinguishable from a project
that never ran `neoj download`: `neoj pwd` shows `Workspace: blank/default`,
`neoj open` reports that no problem URL is recorded, and `neoj reset --testcase`
clears the test cases instead of failing. `neoj submit` still works: it copies
the source to the clipboard for a manual submission. Use it to start from a
clean workspace before adding handmade tests, or when you do not have a problem
to download yet.

`blank/default` has no problem identity and cannot be stashed: `neoj stash`
(`save`, `apply`, `pop`, and `drop`) fails there, and `stash.auto_stash` and
`stash.auto_apply` skip the workspace, so switching away from it saves nothing
and `neoj d blank` never restores a stash. Run `neoj d blank/<id>` to work in a
workspace that owns a stash.

`blank/<id>` does the same but records the id you gave:
`{ "platform": "blank", "slug": "<id>" }`. The workspace then has a stash id, so
`neoj stash save` stores its files under `.neoj/stash/blank/<id>/`, and
`neoj stash list`, `apply`, `pop`, and `drop` work as usual. `<id>` must contain
only letters, digits, `.`, `_`, or `-`, and must start with a letter or digit.
The workspace still has no problem URL, so `neoj open` reports it and
`neoj reset --testcase` clears the test cases, while `neoj submit` copies the
source to the clipboard.

A project that never ran `neoj download` records no problem at all, so
`neoj open`, `neoj stash`, and `neoj reset --testcase` report that no problem is
recorded. Run `neoj d blank` to start a blank workspace there.

With `stash.auto_stash = true`, the previous problem's files matched by
`stash.include` are saved before the test-case directory is cleared.
`stash.auto_apply` restores that workspace's stash when the previous problem was
different, so `neoj d blank/scratch` brings the scratch work back. Only the
previous problem's stash is applied, so plain `blank` never restores one.

## Before you run it

The command needs a project with a `neoj.toml`. Run [`neoj init`](../../start/first-problem/)
in an empty directory if you have not created one yet. `neoj` searches the
current directory and its ancestors for the nearest `neoj.toml`, stopping at the
repository root, so you can run it from a subdirectory of the project.

## What the command does

1. Fetches the problem through the matching platform integration.
2. Saves the previous problem's working files when `stash.auto_stash = true` and
   the problem changed.
3. Replaces the test-case folder (`test/` by default) with `sample-*.in` and
   `sample-*.out` files, one pair per sample. Files you placed there, including
   handmade cases, are removed.
4. Applies the project template to `src/` when `template.enable = true`, even
   when the problem has not changed.
5. Restores the downloaded problem's stash when `stash.auto_apply = true`, the
   problem changed, and a stash exists.
6. Records the problem URL in `.neoj/problem.json`. For AtCoder, the contest
   window is recorded as well; yukicoder problems store only the URL. A download
   made with `neoj contest` also records the contest URL.

`neoj d blank` skips the fetch and the stash restore. If `template.enable = true`,
it applies the template; it then records the workspace as `blank/default` in
`.neoj/problem.json`.
`neoj d blank/<id>` records the given blank key instead, so the workspace can
own a stash.

Re-downloading the same problem refreshes the test-case folder and reapplies the
template, so files that exist in both `template.folder` and `source.folder` are
overwritten, and `template.mode = "replace"` removes the other contents of
`source.folder`. The command prints a warning when it reapplies the template to
an unchanged problem. The stash is not applied again.

The summary reports how many samples were written. Set
`download.show_sample = true` to print each sample's contents as well. The
heading shows the `.in` file that was written, and the `Input` and `Output`
blocks below it hold the sample text:

```text
Sample 1  test/sample-1.in
  Input
  │ 1 2
  Output
  │ 3
```

Long samples are printed in full rather than truncated.

## When something fails

- A failed fetch leaves the existing test cases untouched; the folder is only
  replaced after the problem has been retrieved.
- When an AtCoder problem returns 404 and you are not logged in, the error
  suggests running `neoj login atcoder`.
- A yukicoder URL that does not point to an existing problem is reported as a
  missing problem page, even though the site responds with HTTP 200.
- A problem without samples recreates the test-case folder as an empty directory.
- When `neoj d blank` fails while applying the template, the previous test cases
  and `.neoj/problem.json` are restored.
- AOJ URLs that do not follow one of the three supported forms are rejected with
  a message naming the expected forms.

## Related

- [Change the folder or file names](../configure-a-project/)
- [Build and run the sample tests](../build-and-run-tests/)
- [Apply a solution template](../configure-a-project/#apply-a-template)
- [Stash and restore work per problem](../stash-and-restore/)
- [CLI reference](../../reference/cli/)
