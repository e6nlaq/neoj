<div align="center">

<p align="center">
    <img src="https://raw.githubusercontent.com/e6nlaq/neoj/main/docs/assets/banner.png" alt="neoj" width="1080">
</p>

<p align="center"><sub>Built with Bun and TypeScript · Open Source</sub></p>

<p align="center">
  <a href="https://npmx.dev/package/@neoj/cli"><img src="https://img.shields.io/npm/v/@neoj/cli?style=flat-square&amp;label=npm&amp;labelColor=24292f&amp;color=24292f" alt="npm version"></a>
  <a href="https://github.com/e6nlaq/neoj/blob/main/docs/how-to/install.md"><img src="https://img.shields.io/badge/platforms-linux%20%7C%20macOS%20%7C%20Windows-24292f?style=flat-square" alt="Supported platforms"></a>
  <a href="https://github.com/e6nlaq/neoj/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-24292f?style=flat-square&amp;labelColor=24292f" alt="MIT license"></a>
</p>

<p align="center"><sub><strong>Beta release</strong> — commands, configuration, and output formats may change between releases.</sub></p>

</div>

---

`neoj` is a command-line tool for competitive programming workflows, written in
TypeScript with [Bun](https://bun.com). The npm package starts a prebuilt binary
for Linux, macOS, and Windows, so you do not need Bun to use it. It aims to be a
modern alternative to `oj`: a clear CLI, a reliable problem workflow, and a
consistent interface across contest platforms.

## Install

```bash
npm install -g @neoj/cli
```

See [Install neoj](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/install.md)
for standalone-binary instructions that skip the Node.js launcher.

## Supported services

| Service                 | Sample download (`download`) | Contest problems (`contest`) | Submit (`submit`) | Login / sessions (`login`, `status`) |
| ----------------------- | ---------------------------- | ---------------------------- | ----------------- | ------------------------------------ |
| Aizu Online Judge (AOJ) | ✅                           | —                            | —                 | —                                    |
| AtCoder                 | ✅                           | ✅                           | ✅                | ✅                                   |
| AtCoder Problems        | —                            | ✅ (virtual contests)        | —                 | —                                    |
| Codeforces              | ✅                           | ✅ (regular contests)        | —                 | ✅                                   |
| ShareOJ                 | ✅                           | ✅                           | ✅                | ✅                                   |
| yukicoder               | ✅                           | ✅                           | ✅                | ✅                                   |

`neoj contest` (alias `neoj c`) lists a contest's problems and downloads the
chosen one; when no URL is given it reuses the contest recorded by the last
contest download. AtCoder Problems virtual contests are listed by their
`https://kenkoooo.com/atcoder/#/contest/show/<id>` URL and number their
problems `1` through `N` in the site's order. AOJ support is download-only
for now: samples can be fetched, but contest listings, submissions, and sessions
are not implemented yet. Codeforces accepts no automated submissions
(Cloudflare redirects every POST), so `neoj submit` points to the browser page
instead.

## API client

The platform integrations are also published as
[`@neoj/api`](https://www.npmjs.com/package/@neoj/api). It contains the HTTP
requests, URL validation, and parsing without the CLI:

```ts
import { YukicoderClient } from "@neoj/api/yukicoder";

const problem = await new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480");
```

See the [API reference](https://github.com/e6nlaq/neoj/blob/main/docs/reference/api.md)
for the full surface, and [`packages/api/README.md`](packages/api/README.md) for
the package overview. The package is unofficial and is not affiliated with the
platforms it talks to; use it at your own risk.

## Documentation

### Learn

- [Your first problem](https://github.com/e6nlaq/neoj/blob/main/docs/tutorial.md) —
  go from an empty directory to downloaded sample tests.

### Do

- [Install neoj](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/install.md)
- [Set up shell completions](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/setup-completions.md)
- [Set up editor completions](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/setup-editor-completions.md)
- [Log in, check status, and log out](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/manage-sessions.md)
- [Download sample tests](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/download-samples.md)
- [Create a test case by hand](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/create-handmade-tests.md)
- [Generate random test cases](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/generate-random-tests.md)
- [Build and run the sample tests](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/run-tests.md)
- [Run a solution without tests](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/run-a-solution.md)
- [Submit a solution](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/submit-solution.md)
- [Stash and restore work per problem](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/stash-work.md)
- [Configure a project](https://github.com/e6nlaq/neoj/blob/main/docs/how-to/configure-project.md)
- [Contribute (issues only)](https://github.com/e6nlaq/neoj/blob/main/CONTRIBUTING.md)

### Look up

- [CLI reference](https://github.com/e6nlaq/neoj/blob/main/docs/reference/cli.md)
- [API reference](https://github.com/e6nlaq/neoj/blob/main/docs/reference/api.md)
- [Configuration reference](https://github.com/e6nlaq/neoj/blob/main/docs/reference/configuration.md)
- [Credential storage](https://github.com/e6nlaq/neoj/blob/main/docs/reference/credentials.md)

### Understand

- [Platforms and integrations](https://github.com/e6nlaq/neoj/blob/main/docs/explanation/platforms.md)
- [Sessions and credential security](https://github.com/e6nlaq/neoj/blob/main/docs/explanation/sessions.md)

## Contributing

Contributions are accepted as **GitHub Issues only**. Pull requests are not
accepted and will be closed without review. Please use the issue templates for
bug reports and feature requests, or
[Discussions](https://github.com/e6nlaq/neoj/discussions) for questions.

See [CONTRIBUTING.md](https://github.com/e6nlaq/neoj/blob/main/CONTRIBUTING.md)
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
