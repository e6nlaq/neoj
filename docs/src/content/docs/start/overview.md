---
title: "What is neoj?"
description: "An overview of neoj's competitive-programming workflow and features."
---

`neoj` is a command-line tool for managing the work around competitive-programming problems in a project directory: getting a problem's samples, testing a solution, and submitting it when the platform supports automated submission.

## The core workflow

Start with an empty directory and initialize a project. Download a problem's samples, edit the source file, then run the tests:

```bash
neoj init
neoj download https://atcoder.jp/contests/abc300/tasks/abc300_a
neoj test
```

`neoj` records the current problem in `.neoj/problem.json`. When you switch problems, you can optionally stash and restore files such as your source and handmade tests. See [Your first problem](./first-problem/) for a walkthrough and [Workspaces](../workflow/workspace/) for the project layout.

When you are ready to submit, run `neoj submit`. Submission support varies: some platforms accept an automated submission, Codeforces requires submitting in the browser, and AOJ submission is not yet supported. Check [platform support](../platforms/) for the details.

## More than sample tests

You can add a test case by hand with `neoj handmade`, or generate cases with a generator and a reference solution using `neoj generate`. For interactive and multiple-answer problems, `neoj test` can run an interactor or a checker. The [testing guide](../workflow/build-and-run-tests/) and [random test case guide](../workflow/random-test-cases/) describe these options.

## Platform support varies by service

`neoj` downloads problems from AOJ, AtCoder, Codeforces, ShareOJ, and yukicoder. It can also list virtual contests from AtCoder Problems. Login and submission support varies by platform; see [Platforms and integrations](../platforms/) for the details.

## Get started

- [Install neoj](./install/)
- [Solve your first problem](./first-problem/)
- [Understand a project's files and configuration](../workflow/workspace/)
- [Compare neoj with oj and cpg](./compare-tools/)
