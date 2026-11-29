# Stash and restore work per problem

`neoj download` replaces the test-case directory and applies the template, so
hand-edited tests and code are lost when you move to another problem. `neoj
stash` keeps a snapshot of the working files for each problem, so you can switch
back and forth without losing work.

A stash belongs to one problem and is stored under `.neoj/stash/`, next to
`.neoj/problem.json`. Downloading other problems does not remove it. Stashes are
unrelated to Git: the bundled `.gitignore` already ignores `.neoj/`, so they are
not committed by default.

## Commands

```bash
neoj stash            # same as: neoj stash save
neoj stash save
neoj stash list
neoj stash apply
neoj stash pop
neoj stash drop
neoj stash drop atcoder/abc300_a
neoj stash clear --force
```

| Command | Description                                                                             |
| ------- | --------------------------------------------------------------------------------------- |
| `save`  | Save the current problem's working files.                                               |
| `list`  | Show every stash; the current problem is marked with `*`.                               |
| `apply` | Restore the current problem's stash.                                                    |
| `pop`   | Restore the current problem's stash, then remove it.                                    |
| `drop`  | Remove the current problem's stash, or `drop <id>` removes the stash with the given id. |
| `clear` | Remove every stash. `--force` is required.                                              |

Every command except `list` and `clear` works on the problem recorded in
`.neoj/problem.json`, so run `neoj download <url>` first. `neoj stash` reports
an error when no problem is recorded or when the current problem has no stash.

## Blank workspaces

`neoj d blank/<id>` creates an empty workspace with the stash id `blank/<id>`, so
you can keep scratch work that does not belong to a downloaded problem:

```bash
neoj d blank/scratch
# edit source.folder and add handmade tests
neoj stash save                 # saved as "blank/scratch"
neoj d blank/other
neoj d blank/scratch            # restores the stash when stash.auto_apply = true
```

Plain `neoj d blank` removes `.neoj/problem.json`, so it cannot be stashed. The
id must contain only letters, digits, `.`, `_`, or `-`, and must start with a
letter or digit.

`save` replaces an existing stash of the same problem. That is allowed by default
and can be disabled with `stash.force = false`, which makes `save` fail until you
pass `--force`.

## Expiration

Set `stash.expire_days` to remove old stashes automatically:

```toml
[stash]
expire_days = 14
```

A stash saved more than 14 days ago is then expired. Expired stashes are deleted
whenever they are found: `stash list` removes them all and reports the count,
`stash apply` and `stash pop` remove the current problem's one and report an
error instead of restoring, and `neoj download` with `stash.auto_apply` removes
it and skips the restore. This keeps `auto_apply` from restoring work you no
longer want when you re-solve an old problem. Saving over an expired stash never
requires `--force`, because the stash no longer counts as existing. Expiration
uses the current setting and each stash's save time, so lowering
`stash.expire_days` immediately expires older stashes.

## What is saved

A snapshot contains:

- `source.folder` when it is configured, with every file and subdirectory.
- The `testcase.folder` directory.

Symbolic links and other special files are rejected with an error. Two logical
directories are stored with fixed names inside the stash:

```
.neoj/stash/atcoder/abc300_a/
├── meta.json
├── source/
│   └── main.cpp
└── testcase/
    ├── sample-1.in
    └── sample-1.out
```

`meta.json` records the problem URL (omitted for blank workspaces), the platform
and slug, the save time, and the configured folder names at save time. The slug comes from the problem URL
(`abc300_a` for AtCoder, `no480` for yukicoder's `/problems/no/480` and
`id1480` for `/problems/1480`), so the directory is readable.

## Restoring

`apply` restores into the directories from your current configuration, not the
paths recorded at save time. Renaming `testcase.folder` between `save` and
`apply` therefore still works, and `neoj` warns when the name changed. When
`source.folder` is no longer configured but the stash contains it, that part is
skipped with a warning.

Restoring is exact: files in the stash are written, and files that exist locally
but not in the stash are removed. The command reports how many files were written
and removed. The stash itself is kept until you run `pop`, `drop`, or `clear`.

## Automate it

```toml
[stash]
auto_stash = true
auto_apply = true
force = true
expire_days = 14
```

With both options enabled, `neoj download` behaves like this:

1. Fetch the problem.
2. When the problem differs from the one in `.neoj/problem.json`, save that
   previous problem's working files.
3. Replace the test-case directory and, when the problem changed, apply the
   template.
4. Restore the new problem's stash if it has one; with `stash.expire_days`, an
   expired stash is removed instead and the restore is skipped.

Both options only run when the problem changes, so re-downloading the same
problem never replaces fresh samples with an old snapshot. A failed fetch leaves
both the working files and the stashes untouched.

## Related

- [Download sample tests](download-samples.md)
- [Configure a project](configure-project.md)
- [CLI reference](../reference/cli.md)
