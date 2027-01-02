<div align="center">

<p align="center">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/e6nlaq/neoj/main/docs/assets/banner-dark.png">
        <img src="https://raw.githubusercontent.com/e6nlaq/neoj/main/docs/assets/banner.png" alt="neoj" width="1080">
    </picture>
</p>

<p align="center"><sub>Built with Bun and TypeScript · Open Source</sub></p>

<p align="center">
  <a href="https://npmx.dev/package/@neoj/cli"><img src="https://img.shields.io/npm/v/@neoj/cli?style=flat-square&amp;labelColor=000000&amp;color=ffffff" alt="npm version"></a>
  <a href="https://e6nlaq.github.io/neoj/start/install/"><img src="https://img.shields.io/badge/platforms-linux%20%7C%20macOS%20%7C%20Windows-ffffff?style=flat-square&amp;labelColor=000000" alt="Supported platforms"></a>
  <a href="https://github.com/e6nlaq/neoj/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-ffffff?style=flat-square&amp;labelColor=000000" alt="MIT license"></a>
</p>

</div>

---

`neoj` is a command-line tool for competitive programming workflows, written in
TypeScript with [Bun](https://bun.com). The npm package starts a prebuilt binary
for Linux, macOS, and Windows, so you do not need Bun to use it. It aims to be a
modern alternative to `oj`: a clear CLI, a reliable problem workflow, and a
consistent interface across contest platforms.

## Install

```console
npm install -g @neoj/cli
# or
yarn global add @neoj/cli
# or
pnpm add -g @neoj/cli
# or
bun add -g @neoj/cli
```

See [Install neoj](https://e6nlaq.github.io/neoj/start/install/) for
standalone-binary instructions that skip the Node.js launcher.

## Supported services

| Service                 | Sample download (`download`) | Contest problems (`contest`) | Submit (`submit`)    | Result (`result`) | Login / sessions (`login`, `status`) |
| ----------------------- | ---------------------------- | ---------------------------- | -------------------- | ----------------- | ------------------------------------ |
| Aizu Online Judge (AOJ) | ✅                           | —                            | —                    | —                 | —                                    |
| AtCoder                 | ✅                           | ✅                           | ✅                   | ✅                | ✅                                   |
| AtCoder Problems        | (✅)                         | ✅ (virtual contests)        | (✅)                 | (✅)              | —                                    |
| Codeforces              | ✅                           | ✅ (regular contests)        | ✅ (with userscript) | —                 | ✅                                   |
| MOFE                    | ✅                           | ✅                           | ✅                   | ✅                | ✅                                   |
| ShareOJ                 | ✅                           | ✅                           | ✅                   | ✅                | ✅                                   |
| yukicoder               | ✅                           | ✅                           | ✅                   | ✅ (with API key) | ✅                                   |

`neoj contest` (alias `neoj c`) lists a contest's problems and downloads the
chosen one; when no URL is given it reuses the contest recorded by the last
contest download. `neoj next` (alias `neoj n`) and `neoj prev` (alias `neoj p`)
download the next or previous problem in the same contest, optionally passing a
count such as `neoj next 2`, and reuse the cached contest problem list. AtCoder Problems virtual contests are listed by their
`https://kenkoooo.com/atcoder/#/contest/show/<id>` URL and number their
problems `1` through `N` in the site's order. AOJ support is download-only
for now: samples can be fetched, but contest listings, submissions, and sessions
are not implemented yet. Codeforces accepts no automated submissions
(Cloudflare redirects every POST), so `neoj submit` copies the source or uses the
browser userscript, following `submit.fallback`.

Submission automation can go through the bundled browser userscript instead of
the clipboard: run `neoj userscript install`, then set
`submit.fallback = "userscript-clip"`. The script fills the real submission form
on AtCoder and Codeforces and waits for the Turnstile challenge you complete in
the browser; neoj never solves or bypasses it.

`neoj submit` records each automated submission with an ID in
`.neoj/submissions.json`. `neoj result [id|url]` shows a judgment result or lists
your latest submissions, and `neoj submit --watch` / `neoj result --watch` poll
until the verdict settles (AtCoder, MOFE, ShareOJ, and yukicoder; yukicoder
result lookups require an account API key from `neoj login yukicoder --method
api-key`). Set `submit.watch = true` to watch after every `neoj submit` and
`neoj test --submit`; with `neoj test --hot --submit`, an Accepted verdict ends
the watcher. `neoj test --hot` reruns the sample tests when watched files
change. `neoj test`, `neoj generate`, and the submission result commands also
report progress with OSC 9;4 on supported terminals, controlled by
`[progress].osc` in `neoj.toml` (`"auto"`, `true`, or `false`).

The same userscript downloads the problem open in your browser. Run `neoj serve`
in a project, then click **Download with neoj** on a supported problem page. The
page HTML is sent to
the loopback server and processed like `neoj download`, including stashes and
templates. See [Browser userscript](https://e6nlaq.github.io/neoj/workflow/userscript/).

## API client

The platform integrations are also published as
[`@neoj/api`](https://www.npmjs.com/package/@neoj/api). It contains the HTTP
requests, URL validation, and parsing without the CLI:

```ts
import { YukicoderClient } from "@neoj/api/yukicoder";

const problem = await new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480");
```

See the [API client reference](https://e6nlaq.github.io/neoj/reference/api-client/)
for the full surface, and [`packages/api/README.md`](packages/api/README.md) for
the package overview. The package is unofficial and is not affiliated with the
platforms it talks to; use it at your own risk.

## Documentation

Read the documentation at **[e6nlaq.github.io/neoj](https://e6nlaq.github.io/neoj/)**.

- [Install neoj](https://e6nlaq.github.io/neoj/start/install/)
- [Your first problem](https://e6nlaq.github.io/neoj/start/first-problem/)
- [Download a problem](https://e6nlaq.github.io/neoj/workflow/download-a-problem/)
- [Build and run the sample tests](https://e6nlaq.github.io/neoj/workflow/build-and-run-tests/)
- [Submit a solution](https://e6nlaq.github.io/neoj/workflow/submit-a-solution/)
- [Platforms and integrations](https://e6nlaq.github.io/neoj/platforms/)
- [CLI reference](https://e6nlaq.github.io/neoj/reference/cli/)
- [Configuration reference](https://e6nlaq.github.io/neoj/reference/configuration/)
- [API client reference](https://e6nlaq.github.io/neoj/reference/api-client/)

The docs are also available in Japanese at
[e6nlaq.github.io/neoj/ja](https://e6nlaq.github.io/neoj/ja/) (ドキュメントの日本語版は
[こちら](https://e6nlaq.github.io/neoj/ja/)です).

[Contribute (issues only)](https://e6nlaq.github.io/neoj/contributing/)

## Contributing

Contributions are accepted as **GitHub Issues only**. Pull requests are not
accepted and will be closed without review. Please use the issue templates for
bug reports and feature requests, or
[Discussions](https://github.com/e6nlaq/neoj/discussions) for questions.

See the [contributing guide](https://e6nlaq.github.io/neoj/contributing/)
for details and local development instructions.

## Acknowledgements

`neoj` is inspired by, and learns from, these projects:

- [online-judge-tools/oj](https://github.com/online-judge-tools/oj) — the original `oj` CLI that `neoj` aims to modernize.

```
The MIT License (MIT)

Copyright (c) 2017-2020 Kimiyuki Onaka.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

- [sevenc-nanashi/competitive-programming-cli(cpg)](https://github.com/sevenc-nanashi/competitive-programming-cli) — a competitive-programming CLI with a similar focus. Inspired by several ideas.

```
MIT License

Copyright (c) 2026 Nanashi. <sevenc7c.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## License

[MIT](https://github.com/e6nlaq/neoj/blob/main/LICENSE)
