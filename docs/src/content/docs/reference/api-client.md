---
title: "API client"
description: "Use @neoj/api to call the same platform clients without the CLI."
---

`@neoj/api` is the platform client package behind [`neoj`](https://github.com/e6nlaq/neoj). It
contains the HTTP requests, URL validation, and HTML/JSON parsing of the CLI, so
other tools can use the same clients without installing the CLI. The package
never reads or writes credential files and has no CLI dependencies.

`@neoj/api` is an unofficial client. It is not affiliated with or endorsed by
Aizu Online Judge, AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, or
yukicoder. Use it at your own risk, and follow each platform's terms of service
and rate limits.

The package is ESM-only and requires Node.js 26 or newer. It uses the built-in
`Temporal` API, so TypeScript consumers need `ESNext.Temporal` in their `lib`
(TypeScript 6 or newer, or an equivalent `lib` entry). Bun consumers load the
TypeScript sources directly; Node.js consumers load the compiled ESM build.

## Install and entry points

```console
npm install @neoj/api
```

| Import                       | Contents                                                       |
| ---------------------------- | -------------------------------------------------------------- |
| `@neoj/api`                  | Re-exports every module below                                  |
| `@neoj/api/atcoder`          | AtCoder problem, language, and submission clients              |
| `@neoj/api/atcoder-problems` | AtCoder Problems virtual contest client                        |
| `@neoj/api/yukicoder`        | yukicoder problem, device-flow login, and submission clients   |
| `@neoj/api/mofe`             | MOFE problem, contest, login, language, and submission clients |
| `@neoj/api/shareoj`          | ShareOJ problem, login, runtime, and submission clients        |
| `@neoj/api/contest`          | Contest URLs, problem lists, and `ContestRoute`                |
| `@neoj/api/aoj`              | AOJ problem client                                             |
| `@neoj/api/codeforces`       | Codeforces problem and language clients                        |
| `@neoj/api/problem`          | `Problem`, `ProblemSample`, `ProblemKey`, `ProblemClient`      |
| `@neoj/api/problem-key`      | `deriveProblemKey`                                             |
| `@neoj/api/errors`           | `isTimeoutError`                                               |
| `@neoj/api/user-agent`       | The `User-Agent` string sent by the clients                    |

## Quick start

```ts
import { AtCoderClient } from "@neoj/api/atcoder";

const problem = await new AtCoderClient().getProblem(
    "https://atcoder.jp/contests/abc001/tasks/abc001_1",
);

console.log(problem.title);
for (const sample of problem.samples) {
    console.log(sample.input);
    console.log(sample.output);
}
```

## Shared types

```ts
interface ProblemKey {
    platform: string;
    slug: string;
}

interface ProblemSample {
    input: string;
    output: string;
}

interface Problem {
    url: string;
    title: string;
    samples: ProblemSample[];
    timeLimitSeconds?: number;
    memoryLimitMiB?: number;
    key?: ProblemKey;
    startTime?: Temporal.Instant;
    endTime?: Temporal.Instant;
}

interface ProblemClient {
    getProblem(url: string): Promise<Problem>;
}
```

`Problem` is the common result shape. Every client preserves the `url` it was
given, so a caller can record the exact URL the user downloaded.

- `samples` are in statement order. Line endings are normalized to `\n`, and a
  trailing newline is removed where the platform would add one.
- `timeLimitSeconds` and `memoryLimitMiB` are set when the platform reports the
  limits, in seconds and MiB respectively. AOJ and yukicoder fetch the limits
  separately from the samples; a failed or malformed limit request omits them
  instead of failing the download.
- `key` is set when the client knows the stable key, which includes every
  MOFE and ShareOJ problem. It is required when the URL cannot be mapped to a
  key synchronously; a ShareOJ contest problem URL resolves its problem ID
  through the API.
- `startTime` and `endTime` are recorded for AtCoder only. `AtCoderProblem`
  requires both.

## Contests

```ts
type ContestPlatform =
    | "atcoder"
    | "atcoder-problems"
    | "codeforces"
    | "mofe"
    | "yukicoder"
    | "shareoj";

interface ContestProblem {
    label: string;
    title: string;
    url: string;
}

interface ContestInfo {
    url: string;
    name?: string;
    problems: ContestProblem[];
}

interface ContestRoute {
    platform: ContestPlatform;
    id: string;
    url: string;
}
```

`parseContestUrl(value)` accepts the contest URL forms of AtCoder, AtCoder
Problems virtual contests, Codeforces, MOFE, ShareOJ, and yukicoder and returns
a canonical `ContestRoute`. Codeforces problem URLs are accepted too because
they name a regular contest; other problem URLs are resolved to their contest
page first. Gym and group contests, AOJ, and standalone ShareOJ problem URLs are
rejected.

Each client exposes `getContest(contestId)` and returns the ordered problem
list with the labels the platform displays. The client keeps the platform's
HTTP and parsing details, so callers only deal with `ContestInfo`. Contest
lists are not cached, and a contest that is unavailable or has no visible
problems throws an actionable error. AtCoder Problems virtual contests need a
second, large catalog for titles and owning contests; the package does not cache
it, so callers that list many virtual contests should reuse
`fetchAtCoderProblemsProblems()` or pass their own loader to
`AtCoderProblemsClient`.

## Requests and errors

Every client follows the same rules:

- Requests time out after 15 seconds and are not retried.
- Every request sends `USER_AGENT` (`neoj/<version> (+<repository>)`) so the
  platforms can identify the client.
- Transport failures and timeouts are wrapped in an `Error` whose message names
  the platform. The original error is kept in `cause`.
- URL parsers throw `TypeError` before any request is made when the input is not
  a supported URL.

A non-2xx problem response is reported with a status-carrying error class:

| Platform   | Error                           | Extra fields                                    |
| ---------- | ------------------------------- | ----------------------------------------------- |
| AtCoder    | `AtCoderProblemRequestError`    | `status`                                        |
| yukicoder  | `YukicoderProblemRequestError`  | `status`                                        |
| AOJ        | `AojProblemRequestError`        | `status`                                        |
| Codeforces | `CodeforcesProblemRequestError` | `status`                                        |
| MOFE       | `MofeApiError`                  | `status`, `code`, `detail`, `retryAfterSeconds` |
| ShareOJ    | `ShareOjApiError`               | `status`, `code`                                |

`isTimeoutError(error)` recognizes both `AbortSignal.timeout()`'s `TimeoutError`
and transports that report `ETIMEDOUT`.

```ts
import { isTimeoutError } from "@neoj/api/errors";

try {
    await client.getProblem(url);
} catch (error) {
    if (isTimeoutError(error)) {
        // The platform did not answer within 15 seconds.
    }
}
```

## AtCoder

`AtCoderClient` sends an optional `REVEL_SESSION` cookie. The constructor takes
no arguments.

| Member                                   | Returns                                         | Description                                                                                       |
| ---------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `login(revelSession)`                    | `Promise<boolean>`                              | Validates the cookie against `/settings` and keeps it for later requests. `false` means rejected. |
| `csrfToken`                              | `string \| undefined`                           | The CSRF token embedded in the session cookie, when present.                                      |
| `username`                               | `string \| undefined`                           | The account name read during the last successful `login()`.                                       |
| `getContest(contestId)`                  | `Promise<ContestInfo>`                          | Fetches the contest's task list, using the session when one is set.                               |
| `getProblem(url)`                        | `Promise<AtCoderProblem>`                       | Fetches the task page with its samples and contest window.                                        |
| `getSubmitPage(url)`                     | `Promise<AtCoderSubmitPage>`                    | Fetches and caches the submission form for the task.                                              |
| `getLanguages(url)`                      | `Promise<AtCoderLanguage[]>`                    | Languages accepted for the task.                                                                  |
| `getLanguagesForContest(contestId)`      | `Promise<AtCoderLanguage[]>`                    | Languages of a contest, without a downloaded task.                                                |
| `getLatestSubmission(url)`               | `Promise<AtCoderSubmissionResult \| undefined>` | The newest submission for the task, or `undefined` when the list cannot be read.                  |
| `getSubmission(url)`                     | `Promise<AtCoderSubmission>`                    | Fetches one submission page with its verdict, language, time, and memory.                         |
| `getMySubmissions(query, options?)`      | `Promise<AtCoderSubmission[]>`                  | Lists your submissions for a contest (and optional task), newest first.                           |
| `submit(url, languageId, source, page?)` | `Promise<AtCoderSubmissionResult>`              | Posts the source. Pass a cached page to skip the extra request.                                   |

```ts
import { AtCoderClient } from "@neoj/api/atcoder";

const client = new AtCoderClient();
if (!(await client.login(revelSession))) {
    throw new Error("The AtCoder session is not valid.");
}

const problem = await client.getProblem(url);
const result = await client.submit(url, "5001", source);
console.log(result.submissionUrl);
```

`submissionId` is optional. When AtCoder redirects without a submission ID and
the latest submission cannot be read, `submissionUrl` still points at the
submissions list so the caller can report it.

AtCoder shows a Turnstile widget outside contest windows, so automated
submission is only reliable during a contest. `AtCoderSubmitPage.hasTurnstile`
reports whether the form contains the widget. When a post is rejected by
Turnstile, `submit()` throws `AtCoderTurnstileError`, whose `submitUrl` names the
page where a browser can submit instead (no submission was created).
`getLatestSubmission(url)` reads the task's newest visible submission, which a
caller can poll to confirm a browser submission.

`getSubmission()` and `getMySubmissions()` read the logged-in account's pages
and require the session cookie. They use `redirect: "manual"`, so a redirect to
`/login` throws an error instead of returning the sign-in page. `getSubmission()`
takes a `/contests/<contestId>/submissions/<id>` URL, because AtCoder submission
IDs are only unique within a contest. `getMySubmissions()` takes an
`AtCoderMySubmissionsQuery` (`contestId` and an optional `taskId`) and an
optional `limit`; results are newest first. Each `AtCoderSubmission` carries
`id`, `contestId`, `url`, optional `problemUrl`, `language`, `submittedAt`,
`timeMs`, and `memoryKb`, plus `pending`.

### AtCoder helpers

| Function                                                                      | Description                                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `parseAtCoderContestUrl(value)`                                               | Validates `/contests/<id>` or `/contests/<id>/tasks`; returns `{ id, url }`.             |
| `parseAtCoderContestPage(html, contestId)`                                    | Parses a tasks page into `ContestInfo`.                                                  |
| `parseAtCoderProblemUrl(value)`                                               | Validates `/contests/<contestId>/tasks/<taskId>` and returns the URL.                    |
| `parseAtCoderProblem(html, url)`                                              | Parses a problem page into `AtCoderProblem` (title, samples, contest window).            |
| `parseAtCoderTask(value)`                                                     | Returns `{ contestId, taskId }` for a task URL.                                          |
| `normalizeRevelSession(value)`                                                | Removes an optional `REVEL_SESSION=` prefix and validates the value.                     |
| `parseAtCoderUsername(html)`                                                  | Reads the account name from a page; `undefined` when unreadable.                         |
| `parseAtCoderSubmissionUrl(value)`                                            | Validates `/contests/<id>/submissions/<id>`; returns `{ contestId, submissionId, url }`. |
| `buildAtCoderSubmissionUrl(contestId, submissionId)`                          | The canonical submission page URL.                                                       |
| `parseAtCoderSubmissionDetail(html, contestId, submissionId, submissionUrl?)` | Parses a submission page into `AtCoderSubmission`.                                       |
| `parseAtCoderSubmissionList(html, contestId, taskId?)`                        | Parses a submissions list page into `AtCoderSubmission[]`.                               |
| `isAtCoderPendingVerdict(verdict)`                                            | Whether the verdict is `WJ`, `WR`, `JUDGING`, or `WAITING`.                              |
| `buildAtCoderContestUrl(value)`                                               | The contest page of a task URL.                                                          |
| `buildAtCoderSubmissionsUrl(value)`                                           | Your submissions for the task.                                                           |
| `buildAtCoderSubmitUrl(value)`                                                | The submission form with `taskScreenName` preselected.                                   |
| `parseAtCoderSubmitPage(html, submitUrl, task)`                               | Parses a submission form into `AtCoderSubmitPage`.                                       |
| `parseAtCoderLatestSubmission(html, contestId)`                               | Reads the newest submission ID from a submissions page.                                  |

`login()` uses a redirect from `/settings` to `/login` as the signed-out signal.
A page that renders a sign-in form with HTTP 200 would not be detected; the
`username` property would then simply stay `undefined`.

## AtCoder Problems

`AtCoderProblemsClient` lists the problems of an AtCoder Problems virtual
contest. It reads the internal contest endpoint and the shared
`/atcoder/resources/problems.json` catalog. It does not log in and does not
submit; every listed problem is an ordinary AtCoder task.

| Member                  | Returns                | Description                                                         |
| ----------------------- | ---------------------- | ------------------------------------------------------------------- |
| `getContest(contestId)` | `Promise<ContestInfo>` | Fetches the virtual contest and maps its tasks in the site's order. |

The constructor accepts a `loadProblems` function to replace the catalog
request.

`getContest()` uses the site's numbering (`1` through `N`) as labels and keeps
the original label in the title, for example `1 - A. N-choice question`. It
refuses a contest that has not started and reports the start time. A public
contest answers with its tasks; a 404 is reported as not found or private. A
start timestamp stored in milliseconds is normalized to seconds.

The catalog maps task IDs to titles and owning contests. A task that is missing
from the catalog still appears, using its task ID as the title and a contest ID
derived from the task ID. Because the catalog is large and changes about once a
day, callers that list several virtual contests should cache it and pass a
loader:

```ts
import {
    AtCoderProblemsClient,
    type AtCoderProblemsProblemResource,
} from "@neoj/api/atcoder-problems";

const client = new AtCoderProblemsClient({
    loadProblems: async (): Promise<readonly AtCoderProblemsProblemResource[]> => {
        return readMyCachedCatalog();
    },
});
const contest = await client.getContest(contestId);
```

The package itself does not cache the catalog; the CLI stores it for 24 hours in
the OS cache directory.

### AtCoder Problems helpers

| Function                                    | Description                                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `parseAtCoderProblemsContestUrl(value)`     | Validates `https://kenkoooo.com/atcoder/#/contest/show/<uuid>`; returns `{ id, url }`. |
| `parseAtCoderProblemsContestId(value)`      | Trims and validates a virtual contest UUID.                                            |
| `buildAtCoderProblemsContestUrl(contestId)` | The canonical virtual contest page.                                                    |
| `parseAtCoderProblemsContestDetails(value)` | Validates a contest endpoint response.                                                 |
| `parseAtCoderProblemsProblems(value)`       | Validates the problem catalog.                                                         |
| `fetchAtCoderProblemsProblems()`            | Fetches and validates the problem catalog.                                             |

## yukicoder

`YukicoderClient` talks to the public yukicoder API and contest pages.

| Member                                               | Returns                                   | Description                                                           |
| ---------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------- |
| `getContest(contestId)`                              | `Promise<ContestInfo>`                    | Fetches a contest page's problem table.                               |
| `getProblem(url, credential?)`                       | `Promise<YukicoderProblem>`               | Fetches the title and samples from the public API.                    |
| `getProblemSummary(url, credential?)`                | `Promise<YukicoderProblemSummary>`        | Reads the problem number, title, and contest from the public API.     |
| `requestDeviceCode(clientName)`                      | `Promise<YukicoderDeviceCode>`            | Starts the device authorization flow.                                 |
| `pollDeviceToken(deviceCode, options?)`              | `Promise<YukicoderDeviceToken>`           | Polls until the user approves or the code expires.                    |
| `getLanguages()`                                     | `Promise<YukicoderLanguage[]>`            | The public language list used by the submission form.                 |
| `submit(problemUrl, credential, languageId, source)` | `Promise<YukicoderSubmissionResult>`      | Submits source and returns the new submission.                        |
| `getStatuses()`                                      | `Promise<YukicoderStatus[]>`              | Lists the judge status IDs and categories from `/v1/statuses`.        |
| `getSubmission(submissionId, credential)`            | `Promise<YukicoderSubmissionInfo>`        | Reads one submission through the official `/v1/submissions/{id}` API. |
| `getAuthUser(credential)`                            | `Promise<YukicoderAuthUser \| undefined>` | Reads the account; `undefined` means the credential was rejected.     |
| `checkCredential(credential)`                        | `Promise<boolean>`                        | Whether the API accepts the credential.                               |

```ts
import { YukicoderClient } from "@neoj/api/yukicoder";

const client = new YukicoderClient();
const code = await client.requestDeviceCode("neoj");
console.log(`Open ${code.verificationUriComplete}`);

const token = await client.pollDeviceToken(code);
const result = await client.submit(problemUrl, token.accessToken, "1", source);
```

`pollDeviceToken()` honours `authorization_pending` and `slow_down` (adding five
seconds to the interval), and reports `access_denied`, `expired_token`,
`invalid_grant`, and `unsupported_grant_type` with actionable messages. Pass
`options.sleep` and `options.now` in tests to avoid real waiting.

`getProblem()` accepts both `/problems/no/<number>` and `/problems/<id>`. It
reads the title from `/v1/problems/...` and the samples from
`/v1/problems/.../samples`, and returns the title prefixed with the problem
number (such as `No.480 合計`). The submission API needs the problem number, so
`submit()` resolves the ID form through `/v1/problems/<id>` first.
`getProblemSummary()` reads the same `/v1/problems/...` endpoint. For an
unpublished problem the API reports no problem number, so `getProblem()`
returns the title without a `No.<n>` prefix and `getProblemSummary()` omits
`number` and `contestId`.

`getProblem()`, `getProblemSummary()`, and `fetchYukicoderContestUrl()` accept
an optional account API key as their `credential` argument and send it as
`Authorization: Bearer <key>` to the problem API (`/v1/problems/...`), so
private problems can be read. Without a key they request the problem
anonymously; a 404 or 403 includes a hint to run
`neoj login yukicoder --method api-key`, and a rejected key (401 or 403) asks
you to log in again. `getContest()` reads HTML and does not send credentials.

The device-flow token is submit-only. An account API key has broader access and
should be treated like a password; the package accepts either as the
`credential` argument and never stores it.

`getSubmission()` reads `/v1/submissions/{id}` with a Bearer credential. The
endpoint is limited to yukicoder supporters and accepts an account API key, not
a device-flow token. The response is normalized into `YukicoderSubmissionInfo`
(`id`, optional `problemId`, `problemUrl`, `languageId`, `firstStatus`,
`timeMs`, `score`, `submittedAt`, and the current `verdict` from `status`). A
401 or 403 throws `YukicoderSubmissionRequestError` with its `status`; the
client never falls back to a public submission page. `getStatuses()` supplies
`YukicoderStatus` entries with `id`, `category`, and an optional `description`.

### yukicoder helpers

| Function                                       | Description                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `parseYukicoderContestUrl(value)`              | Validates `/contests/<numericId>`; returns `{ id, url }`.                                 |
| `parseYukicoderContestPage(html, id)`          | Parses a contest page into `ContestInfo`.                                                 |
| `parseYukicoderProblemUrl(value)`              | Validates a `/problems/no/<n>` or `/problems/<id>` URL.                                   |
| `parseYukicoderProblemRoute(value)`            | Returns `{ kind: "no" \| "id", number }`.                                                 |
| `normalizeYukicoderCredential(value)`          | Removes an optional `Bearer ` prefix and rejects header-unsafe values.                    |
| `isYukicoderJudgingStatus(statuses, status)`   | Whether the status ID belongs to the `judging` category; unknown statuses return `false`. |
| `buildYukicoderSubmissionsUrl(value)`          | Your submissions for the problem.                                                         |
| `fetchYukicoderContestUrl(value, credential?)` | Resolves the contest page through the public API; fails for standalone problems.          |
| `parseYukicoderAuthUser(value)`                | Reads `{ id, name }` from an `/v1/authUser` body, dropping malformed fields.              |

## MOFE

`MofeClient` uses the MOFE API at `https://api.mofecoder.com/api` for problems,
contests, authentication, languages, and submissions. Auth headers are passed to
each call as `MofeAuthHeaders` (`accessToken`, `client`, `uid`) and never stored.

| Member                                          | Returns                         | Description                                                                               |
| ----------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| `getProblem(url, auth?)`                        | `Promise<MofeProblem>`          | Fetches a task's samples and derives its `<contestSlug>_<taskSlug>` key.                  |
| `getContest(contestSlug, auth?)`                | `Promise<ContestInfo>`          | Fetches the contest's tasks with their displayed positions and titles.                    |
| `login(name, password)`                         | `Promise<MofeTokens>`           | Signs in through `/api/auth/sign_in` and returns the session headers, including `expiry`. |
| `validateToken(auth)`                           | `Promise<boolean>`              | Checks `/api/auth/validate_token`; `false` means HTTP 401.                                |
| `getLanguages()`                                | `Promise<MofeLanguage[]>`       | Lists every language from `/api/languages`, including inactive and legacy entries.        |
| `getSubmission(url, auth?)`                     | `Promise<MofeSubmissionInfo>`   | Fetches one submission and its judge status.                                              |
| `getMySubmissions(contestSlug, auth, options?)` | `Promise<MofeSubmissionInfo[]>` | Lists the signed-in account's submissions for a contest, newest first.                    |
| `submit(url, auth, languageKey, source)`        | `Promise<MofeSubmission>`       | Posts `source` as `text/plain` with `?lang=<key>` and returns the submission page URL.    |

```ts
import { MofeClient } from "@neoj/api/mofe";

const client = new MofeClient();
const tokens = await client.login(name, password);
const auth = {
    accessToken: tokens.accessToken,
    client: tokens.client,
    uid: tokens.uid,
};
if (!(await client.validateToken(auth))) {
    throw new Error("The MOFE session is not valid.");
}

const problem = await client.getProblem(problemUrl, auth);
const result = await client.submit(problem.url, auth, "cpp23", source);
console.log(result.submissionUrl);
```

`getProblem()` and `getContest()` attach the auth headers only when provided, so
callers can decide whether to send a saved session or continue anonymously.
`login()` reads `access-token`, `client`, `uid`, and `expiry` from the response
headers and throws when any is missing or malformed. `validateToken()` treats
only HTTP 401 as logged out; other non-2xx responses throw `MofeApiError`.

`submit()` returns `submissionId` only when the response body reports one. Without
an ID, `submissionUrl` points to `/contests/<contestSlug>/submissions/me`; with
one, it points to `/contests/<contestSlug>/submissions/<id>`. MOFE may answer a
successful submission with an empty body.

`getSubmission()` accepts a submission page URL and an optional auth header
table; the response is normalized into `MofeSubmissionInfo` (`id`, `contestSlug`,
`url`, optional `problemUrl`, `language`, `submittedAt`, `timeMs`, `memoryKb`,
and `judgeStatus`, plus `verdict` and `pending`). `getMySubmissions()` requires
auth and takes `{ taskSlug?, limit? }`; the task filter is applied on the client
after fetching the contest list.

`MofeApiError` carries `status`, the parsed `body` (or raw text), `code`,
`detail`, and `retryAfterSeconds` parsed from an integer `Retry-After` header.
Submission error statuses are interpreted by the CLI: 403 and 422 explain what to
check on the website, and 425 and 429 report the wait time.

### MOFE helpers

| Function                                       | Description                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseMofeProblemRoute(value)`                 | Validates `/contests/<contestSlug>/tasks/<taskSlug>`; returns both slugs.                                                                   |
| `parseMofeProblemUrl(value)`                   | Validates a problem URL and returns its canonical `URL`.                                                                                    |
| `buildMofeProblemUrl(contestSlug, taskSlug)`   | The canonical problem page URL.                                                                                                             |
| `parseMofeContestUrl(value)`                   | Validates `/contests/<contestSlug>` or `/tasks`; returns `{ id, url }`.                                                                     |
| `buildMofeContestUrl(contestSlug)`             | The contest page.                                                                                                                           |
| `parseMofeSubmissionUrl(value)`                | Validates `/contests/<contestSlug>/submissions/<id>`; returns `{ contestSlug, submissionId, url }`. The `/submissions/me` list is rejected. |
| `buildMofeSubmissionsUrl(contestSlug)`         | Your submissions for a contest.                                                                                                             |
| `buildMofeSubmissionUrl(contestSlug, id)`      | One submission of a contest.                                                                                                                |
| `isMofePendingStatus(status)`                  | Whether a status or judge status means the judge has not finished.                                                                          |
| `deriveMofeProblemSlug(contestSlug, taskSlug)` | The stable problem slug `<contestSlug>_<taskSlug>`.                                                                                         |
| `parseMofeRetryAfterSeconds(response)`         | Reads an integer `Retry-After` header in seconds, or `undefined`.                                                                           |

All URL parsers accept `https://mofecoder.com` and `https://www.mofecoder.com`
and canonicalize to the non-`www` origin. Slugs must match
`^[A-Za-z0-9][A-Za-z0-9._-]*$`. Standalone MOFE problem pages are rejected.

## ShareOJ

`ShareOjClient` uses the official ShareOJ API for problems, authentication,
runtimes, and submissions. Tokens are passed to each call and never stored.

| Member                                              | Returns                                        | Description                                                                                     |
| --------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `getContest(contestShortId)`                        | `Promise<ContestInfo>`                         | Fetches a contest's problem list through the public API.                                        |
| `getProblem(url)`                                   | `Promise<ShareOjProblem>`                      | Fetches a direct or contest problem with its samples and `key`.                                 |
| `login(username, password)`                         | `Promise<ShareOjTokens \| ShareOjChallenge>`   | Starts an email + password login.                                                               |
| `continueChallenge(username, challenge, responses)` | `Promise<ShareOjTokens \| ShareOjChallenge>`   | Answers an MFA or new-password challenge.                                                       |
| `refresh(refreshToken)`                             | `Promise<ShareOjTokens>`                       | Exchanges a refresh token for new tokens.                                                       |
| `getMe(token)`                                      | `Promise<string \| undefined>`                 | Checks an access token against `/auth/me` and returns the user ID.                              |
| `getMyProfile(token)`                               | `Promise<ShareOjProfile \| null \| undefined>` | Reads the public profile; `null` means no profile exists, `undefined` an unreadable response.   |
| `getRuntimeStatus()`                                | `Promise<ShareOjRuntimeStatus>`                | The runtimes, replacement/compatibility aliases, and whether the judge is in maintenance.       |
| `getRuntimes()`                                     | `Promise<ShareOjRuntime[]>`                    | The runtimes accepted for submissions.                                                          |
| `getMySubmissions(token, options?)`                 | `Promise<ShareOjSubmissionInfo[]>`             | Lists the signed-in user's submissions, newest first; the server returns at most the newest 50. |
| `getSubmission(token, submissionId)`                | `Promise<ShareOjSubmissionInfo>`               | Fetches one of the signed-in user's submissions and its judge status.                           |
| `submit(token, request)`                            | `Promise<ShareOjSubmission>`                   | Submits source; the server accepts it with HTTP 202.                                            |

```ts
import { decodeShareOjShortId, ShareOjClient } from "@neoj/api/shareoj";

const client = new ShareOjClient();
const auth = await client.login(email, password);
if ("name" in auth) {
    // Continue the challenge, then retry or finish the login.
} else {
    const problem = await client.getProblem(problemUrl);
    const runtimes = await client.getRuntimes();
    await client.submit(auth.accessToken, {
        // `key.slug` is the short ID; the API wants the UUID.
        problemId: decodeShareOjShortId(problem.key!.slug),
        runtime: runtimes[0]!.id,
        source,
    });
}
```

`getProblem()` accepts a problem page URL, a bare UUID, a bare 22-character
short ID, or a contest problem URL (`/contests/<id>/<label>`). A contest URL is
resolved through `/contests/<uuid>`, so the returned `key` carries the short ID
of the underlying problem; the contest URL itself cannot be mapped offline.

`getMySubmissions()` returns `ShareOjSubmissionInfo` records from
`/my/submissions` (at most the newest 50, without source code); it has no
contest or problem filter, so callers filter the records themselves.
`options.limit` slices the returned list. `getSubmission()` reads the full
record for one submission via `/my/submissions/{uuid}` and accepts either a UUID
or a 22-character short ID. Both require an access token; a 401 is reported as
`ShareOjApiError` with `status: 401` so callers can refresh and retry.

Samples are either inline text or file references. A file must use HTTPS on a
ShareOJ origin, and redirects are followed only when every hop stays on HTTPS
and a ShareOJ origin. The downloaded bytes are checked against the reported
`size` and `sha256` before they are decoded. Failures use `ShareOjSampleDownloadError`; API
responses use `ShareOjApiError`, which exposes the server's error code when the
body contains one and `retryAfterSeconds` when a rate limit sends
`Retry-After`. The public sample endpoint only serves published problems.
When a contest problem is still unpublished and the endpoint returns 404,
`getProblem()` reads the samples from the contest statement markdown instead.
A statement without sample headings yields an empty `samples` array.

### ShareOJ helpers

| Function                                                     | Description                                                                                                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseShareOjProblemUrl(value)`                              | Validates `https://www.share-oj.net/problems/<shortId>`.                                                                                              |
| `parseShareOjContestUrl(value)`                              | Validates `/contests/<shortId>`; returns `{ id, url }`.                                                                                               |
| `parseShareOjContestDetail(value, shortId)`                  | Maps an API contest body to `ContestInfo`.                                                                                                            |
| `parseShareOjContestProblemUrl(value)`                       | Returns `{ contestShortId, label }`.                                                                                                                  |
| `parseShareOjProblemId(value)`                               | Normalizes a problem URL, UUID, or short ID to the API UUID.                                                                                          |
| `parseShareOjUuid(value)`                                    | Trims, lowercases, and validates a UUID.                                                                                                              |
| `decodeShareOjShortId(shortId)`                              | Converts a 22-character short ID to a UUID.                                                                                                           |
| `encodeShareOjShortId(uuid)`                                 | Converts a UUID to a 22-character short ID.                                                                                                           |
| `parseShareOjProblemLabel(label)`                            | Converts `A`, `B`, ..., `AA` to a zero-based index.                                                                                                   |
| `encodeShareOjProblemLabel(index)`                           | Converts a zero-based index to a contest label.                                                                                                       |
| `parseShareOjMarkdownSamples(markdown)`                      | Reads statement samples from contest problem markdown.                                                                                                |
| `extractShareOjShortId(value)`                               | Returns the short ID of a validated problem URL.                                                                                                      |
| `parseShareOjSubmissionId(value)`                            | Normalizes a submission UUID or 22-character short ID to the API UUID.                                                                                |
| `parseShareOjSubmissionUrl(value)`                           | Validates `/my/submissions/<id>`, `/contests/<contest>/my-submissions/<id>`, or `/submissions/<id>`; returns `{ id, shortId, contestShortId?, url }`. |
| `parseShareOjSubmissionInfo(value)`                          | Parses one submission object from `/my/submissions` or `/my/submissions/{id}` into `ShareOjSubmissionInfo`.                                           |
| `buildShareOjContestUrl(contestShortId)`                     | The contest page.                                                                                                                                     |
| `buildShareOjProblemSubmissionsUrl(shortId)`                 | Your submissions for a problem.                                                                                                                       |
| `buildShareOjContestSubmissionsUrl(contestShortId, label)`   | Your submissions for one contest problem.                                                                                                             |
| `buildShareOjSubmissionUrl(submissionUuid, contestShortId?)` | The page shown after a successful submission.                                                                                                         |

## Aizu Online Judge

`AojClient` fetches problems from the v1 statement page, which serves the sample
HTML. The v2 site renders its problem pages client-side.

| Member            | Returns               | Description                                              |
| ----------------- | --------------------- | -------------------------------------------------------- |
| `getProblem(url)` | `Promise<AojProblem>` | Fetches a problem by ID through the v1 description page. |

Accepted URL forms:

- `https://judge.u-aizu.ac.jp/onlinejudge/description.jsp?id=<id>`
- `https://onlinejudge.u-aizu.ac.jp/problems/<id>`
- `https://onlinejudge.u-aizu.ac.jp/courses/lesson/<...>/<id>`

The v1 URL's `lang` parameter selects `ja` or `en`; anything else falls back to
`en`. Only the title changes, because sample headings are English on both
versions.

| Function                                  | Description                                                     |
| ----------------------------------------- | --------------------------------------------------------------- |
| `parseAojProblemId(value)`                | Trims and validates a problem ID such as `ALDS1_1_A` or `0001`. |
| `parseAojProblemUrl(value)`               | Validates any accepted URL form.                                |
| `extractAojProblemId(value)`              | Returns the problem ID of a validated URL.                      |
| `resolveAojPageLanguage(url)`             | Returns `ja` or `en` for a v1 URL.                              |
| `buildAojDescriptionUrl(problemId, lang)` | The v1 statement URL used for the request.                      |
| `parseAojProblem(html, url)`              | Parses a v1 description page into `AojProblem`.                 |

## Codeforces

`CodeforcesClient` reuses the two cookies a signed-in browser holds. The
constructor takes no arguments.

| Member                              | Returns                          | Description                                                                                                             |
| ----------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `login(session)`                    | `Promise<boolean>`               | Validates `{ jsessionId, ftaa }` against `/settings/general` and keeps it for later requests. `false` means signed out. |
| `session`                           | `CodeforcesSession \| undefined` | The cookies after the latest response, including any rotation.                                                          |
| `username`                          | `string \| undefined`            | The account name read during the last successful `login()`.                                                             |
| `getContest(contestId)`             | `Promise<ContestInfo>`           | Fetches a regular contest's problem table.                                                                              |
| `getProblem(url)`                   | `Promise<CodeforcesProblem>`     | Fetches a problem page and parses its samples.                                                                          |
| `getLanguagesForContest(contestId)` | `Promise<CodeforcesLanguage[]>`  | Languages of a contest's submission form.                                                                               |

```ts
import { CodeforcesClient } from "@neoj/api/codeforces";

const client = new CodeforcesClient();
if (!(await client.login({ jsessionId, ftaa }))) {
    throw new Error("The Codeforces session is not valid.");
}

const languages = await client.getLanguagesForContest("1900");
console.log(languages.map((language) => language.id));
```

`CodeforcesSession` holds `jsessionId` (the `JSESSIONID` cookie) and `ftaa`
(the `70a7c28f3de` cookie). Codeforces rotates both cookies from time to time,
so read `client.session` after a call and persist the values it holds rather
than the ones you passed to `login()`.

`login()` follows a redirect to `/enter` as the signed-out signal. When
Cloudflare or the RCPC challenge answers instead of the page, it throws
`CodeforcesBlockedError` rather than returning `false`, because the cookies may
still be valid. `isCodeforcesBlockedPage(html)` exposes the detection. `neoj`
does not run a headless browser, so the caller has to finish the check manually.

The package does not submit to Codeforces. Cloudflare redirects every automated
POST to `/`, so `getLanguagesForContest()` only reads the language select of the
form and the CLI points at the browser page instead.

### Codeforces helpers

| Function                               | Description                                                  |
| -------------------------------------- | ------------------------------------------------------------ |
| `parseCodeforcesContestUrl(value)`     | Validates a contest or problem URL; returns `{ id, url }`.   |
| `parseCodeforcesContestPage(html, id)` | Parses a contest page into `ContestInfo`.                    |
| `parseCodeforcesProblemUrl(value)`     | Validates one of the two accepted URL forms.                 |
| `extractCodeforcesProblemRoute(value)` | Returns `{ contestId, index }`, with an uppercase index.     |
| `buildCodeforcesContestUrl(route)`     | The contest page.                                            |
| `buildCodeforcesProblemUrl(route)`     | The contest-path problem page.                               |
| `buildCodeforcesSubmitUrl(route)`      | The contest submission form (read-only: languages only).     |
| `stripCodeforcesTitleIndex(title)`     | Removes a leading `B.` style index from a title.             |
| `parseCodeforcesProblem(html, url)`    | Parses a problem page into `CodeforcesProblem`.              |
| `normalizeCodeforcesSession(session)`  | Trims both cookies and accepts a `name=value` pair for each. |
| `parseCodeforcesAccount(html)`         | Reads `{ username, signedIn }` from a page.                  |
| `isCodeforcesBlockedPage(html)`        | Whether the response is a Cloudflare or RCPC browser check.  |
| `parseCodeforcesLanguages(html)`       | Reads the language select of a submission form.              |

## Problem keys

`deriveProblemKey(url)` returns the stable `{ platform, slug }` key of a problem
URL without network access.

| Platform   | Slug                                  |
| ---------- | ------------------------------------- |
| AtCoder    | Task ID, such as `abc001_1`           |
| yukicoder  | `no<number>` or `id<number>`          |
| AOJ        | Problem ID, such as `ALDS1_1_A`       |
| Codeforces | Contest ID and index, such as `1234B` |
| MOFE       | `<contestSlug>_<taskSlug>`            |
| ShareOJ    | 22-character short ID                 |

AOJ's v1 and v2 URLs share one slug, as do Codeforces' contest and problemset
URLs, so re-downloading through either form keeps the same key. A ShareOJ
contest problem URL cannot be resolved offline; use the `key` returned by
`ShareOjClient.getProblem()` instead, or the value recorded in
`.neoj/problem.json`.

## Credentials

The package validates credentials but never reads or writes them. Pass the value
from your own storage:

- `normalizeRevelSession()` accepts a cookie value with or without the
  `REVEL_SESSION=` prefix.
- `normalizeCodeforcesSession()` accepts each of `JSESSIONID` and `70a7c28f3de`
  with or without its `name=` prefix.
- `normalizeYukicoderCredential()` accepts a token or API key with or without
  the `Bearer ` prefix.
- MOFE takes the `accessToken`, `client`, and `uid` header values as plain
  strings; `MofeClient` rejects empty values and control characters.
- ShareOJ takes an access token or refresh token as a plain string.

The normalizers and MOFE client reject empty values and characters that cannot
be sent in an HTTP header. Treat every credential as an account secret and keep
it out of logs and error output.

## Related

- [Platforms and integrations](../../platforms/)
- [Sessions and credential security](../../accounts/sessions-and-security/)
- [Credential storage](../../accounts/credential-storage/)
- [CLI reference](../cli/)
- [`packages/api/README.md`](https://github.com/e6nlaq/neoj/blob/main/packages/api/README.md)
