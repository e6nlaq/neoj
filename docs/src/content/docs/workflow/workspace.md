---
title: "Workspaces"
description: "Understand neoj project roots, workspace files, configuration, and blank workspaces."
---

In this documentation, a **project** is the directory that contains `neoj.toml` and holds the files neoj works with. The word **workspace** refers to that project directory.

## A project starts with `neoj.toml`

Run `neoj init` in a directory to copy the starter files there. The bundled project includes configuration, a source file, a solution template, and example judge tools:

```text
my-problem/
├── neoj.toml
├── .gitignore
├── src/
│   └── main.cpp
├── template/
│   └── main.cpp
└── judge/
    ├── checker.cpp
    ├── gen.py
    ├── interactor.cpp
    └── naive.cpp
```

`neoj init` does not create `test/` or `.neoj/`. Downloading a problem creates test files and records problem metadata:

```text
my-problem/
├── test/
│   ├── sample-1.in
│   └── sample-1.out
└── .neoj/
    └── problem.json
```

The bundled configuration enables build caching, so `neoj test` can also create `.neoj/build/`. Stashes, when used, live under `.neoj/stash/`.

## How neoj finds a project

neoj starts in the current directory and searches upward for the nearest `neoj.toml`. It checks the repository root itself, then stops there; it does not inherit a project configuration from a directory outside that Git repository. This lets you run neoj from a subdirectory while keeping paths rooted at the project directory.

A global configuration file at `~/.neoj.toml` can provide shared settings, but it does not replace the project file required by project commands. See [Configure a project](./configure-a-project/) for how the two configuration files combine.

## Files and directories in a project

| Path                 | Role                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `neoj.toml`          | Project settings, including source, test-case, language, and template settings.                 |
| `src/`               | Solution source files. The starter configuration sets `source.folder = "src"`.                  |
| `template/`          | Files copied into `source.folder` after each successful download when templates are enabled.    |
| `judge/`             | Example generator, naive solution, interactor, and checker files.                               |
| `test/`              | Downloaded samples and handmade or generated cases. A download replaces this directory.         |
| `.neoj/problem.json` | Metadata for the last successful download, including the current problem URL when there is one. |
| `.neoj/build/`       | Compiled programs when build caching is enabled.                                                |
| `.neoj/stash/`       | Per-problem snapshots when you use stashes.                                                     |

The bundled `.gitignore` excludes `test/` and `.neoj/`. Paths such as `source.folder`, `template.folder`, and `testcase.folder` are configurable; read [Configure a project](./configure-a-project/) before moving them. These directories must not overlap.

## Problems and blank workspaces

A project can start without a downloaded problem. `neoj d blank` creates an empty test-case directory, applies the template when templates are enabled, and records the workspace as `blank/default`. That default blank workspace cannot own a stash. Use `neoj d blank/<id>` when you want a blank workspace with its own stash.

For downloaded problems, neoj stores the current problem metadata in `.neoj/problem.json`. You can use [stash and restore](./stash-and-restore/) to keep per-problem files when switching. See [Download a problem](./download-a-problem/) for the precise behavior of downloads, templates, and blank workspaces.

## Project and global configuration

neoj reads `~/.neoj.toml` and the nearest project `neoj.toml`; project values override global values. The `source` and `template` sections are project-only. Relative directory settings are resolved from the project root, not from the shell's current directory.

The bundled configuration sets `source.folder = "src"`, `source.default = "src/main.cpp"`, and `testcase.folder = "test"`. It also enables the template and test build cache. Change these values in `neoj.toml` to match your layout. The [configuration reference](../reference/configuration/) lists every setting.

## Related

- [Your first problem](../start/first-problem/)
- [Download a problem](./download-a-problem/)
- [Configure a project](./configure-a-project/)
- [Stash and restore work](./stash-and-restore/)
