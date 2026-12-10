---
title: "Compare neoj, oj, and cpg"
description: "Compare neoj, oj, and cpg by their documented competitive-programming workflows."
---

This page compares features described in the tools' official documentation. It is a feature inventory, not a ranking or a claim that one tool is better for every workflow. The information below was checked on **December 9, 2026**; platform support and commands can change.

## Scope of this comparison

The comparison covers `neoj`, [online-judge-tools/oj](https://github.com/online-judge-tools/oj), and [cpg](https://sevenc7c.com/competitive-programming-cli/). It focuses on where work is stored, problem and contest handling, building and testing, extra test cases, and login and submission. `oj-prepare` is a separate companion project and is not treated as one of the three tools here.

| Area                         | neoj                                                                                                                                                     | oj                                                                                                                                       | cpg                                                                                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work location                | A project directory identified by `neoj.toml`; source, tests, templates, and current-problem metadata have configurable or defined locations.            | Commands operate on downloaded test files; `oj download` and `oj test` can be used in the working directory.                             | A configurable workspace root can organize problem and contest directories. A direct `cpg download` can also save samples to `./test` without creating workspace metadata. |
| Problem and contest workflow | Downloads problem samples and can list problems in supported contests with `neoj contest`.                                                               | Downloads samples with `oj download`; contest preparation can be handled separately with `oj-prepare`.                                   | Downloads problem samples and has `cpg prepare` for a problem or contest workspace.                                                                                        |
| Platform coverage            | Includes AOJ, AtCoder, Codeforces, ShareOJ, and yukicoder for problem downloads; contest and submission operations vary by platform.                     | Describes support for many online judges through its API client, including AtCoder and Codeforces.                                       | Lists AtCoder, AtCoder Problems virtual contests, yukicoder, Codeforces, and ShareOJ for downloads; experimental support is available through an `oj` backend.             |
| Build and test               | Uses project language settings to build and run tests; supports standard output comparison, interactive problems, and checkers.                          | `oj test` runs a command supplied with `-c` against downloaded cases; the docs also describe system-test downloads and reactive testing. | Can compile and test a source file with configured language commands and profiles, or run a command passed after `--`; supports interactive judging.                       |
| Extra cases                  | `neoj handmade` creates cases; `neoj generate` pairs a generator with a reference solution and can keep cases that differ from a stress solution.        | Provides `oj generate-input` and `oj generate-output` for generator and reference-solution workflows.                                    | Provides `cpg generate` for random inputs and `cpg generate --answer` for expected outputs.                                                                                |
| Login and submission         | Login and automated submission depend on the platform. For example, Codeforces submission remains in the browser; see [platform support](../platforms/). | Provides login and submission commands; the supported operations depend on the judge.                                                    | Imports browser cookies for login, provides `cpg submit`, and can monitor submissions with `cpg results`; support depends on the judge.                                    |

## How each tool organizes work

A neoj project is rooted at the nearest `neoj.toml`. Its project configuration can set the source, test-case, and template directories. After each successful download, neoj applies the configured template to the source directory when templates are enabled. Downloaded problem information is kept under `.neoj/`, and optional stashes keep files per problem.

`oj` centers on commands that fetch and test case files. Its getting-started guide shows downloading samples with `oj d URL` and testing them with `oj t`; the `-c` option supplies the command to run. The official documentation describes `oj-prepare` separately for preparing a problem or contest.

cpg documents two related workflows. `cpg download` can put a problem's samples in `./test` without a workspace root or metadata. Its workspace workflow instead uses a configured root, problem and contest directories, `.cpg.toml` metadata, and workspace templates. The cpg documentation says it copies template files as they are rather than processing them through a template system.

## Building, testing, and adding cases

neoj reads build and run commands from the project configuration and uses them for `neoj test`. Its test command also supports interactive problems and checker-based judging. Handmade cases and generated cases go into the configured test-case directory.

The `oj` getting-started guide shows running a command with the downloaded cases, including `oj t -c "python3 main.py"`. The README and command documentation also list system-test downloads, reactive testing, and separate input/output generation commands.

cpg's test command can use configured compile and run commands, language profiles, or a command passed directly after `--`. Its documentation describes interactive testing. The generation guide covers random cases and producing expected answers with a separate solution.

## Login and submission

The three tools expose different submission workflows. neoj automates submissions on some platforms and directs users to a browser on others. `oj` provides `login` and `submit` commands for supported judges. cpg imports saved browser cookies, submits a source file with `cpg submit`, and offers `cpg results` to review or monitor submissions. Each tool's platform documentation is the source of truth for which operations work on a particular judge.

## Which workflow fits your needs?

- A project-local configuration, paths rooted at that project, and per-problem stashes are part of neoj's documented workflow.
- `oj` provides separate commands for downloading, testing, logging in, submitting, and generating test input or output.
- cpg documents a configurable root for organizing problems and contests, workspace templates, compile profiles, and a submission-results view.

These are differences in workflow and documented features, not recommendations. Check the current feature references before choosing a tool for a specific judge or command.

## Sources

### neoj

- [Platforms and integrations](../platforms/)
- [Download a problem](../workflow/download-a-problem/)
- [Build and run the sample tests](../workflow/build-and-run-tests/)
- [Generate random test cases](../workflow/random-test-cases/)
- [Submit a solution](../workflow/submit-a-solution/)

### oj

- [Official README](https://github.com/online-judge-tools/oj/blob/master/README.md)
- [Getting started](https://github.com/online-judge-tools/oj/blob/master/docs/getting-started.md)

### cpg

- [Workspaces](https://sevenc7c.com/competitive-programming-cli/workspaces/index.html)
- [Testing solutions](https://sevenc7c.com/competitive-programming-cli/testing/index.html)
- [Generating test cases](https://sevenc7c.com/competitive-programming-cli/generating/index.html)
- [Submissions and results](https://sevenc7c.com/competitive-programming-cli/submissions/index.html)
- [Configuration and login](https://sevenc7c.com/competitive-programming-cli/configuration/index.html)
- [Command reference](https://sevenc7c.com/competitive-programming-cli/command-reference/index.html)
- [cpg vs oj + oj-prepare](https://sevenc7c.com/competitive-programming-cli/cpg-vs-oj/index.html)
