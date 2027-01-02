---
title: "API クライアント"
description: "CLI をインストールせずに @neoj/api から同じプラットフォームクライアントを利用する方法。"
---

`@neoj/api` は [`neoj`](https://github.com/e6nlaq/neoj) の内部で使われているプラットフォームクライアントパッケージです。CLI の HTTP リクエスト、URL 検証、HTML/JSON パース処理をまとめて提供しているため、他のツールからも CLI を入れずに同じクライアントを利用できます。このパッケージは認証情報ファイルの読み書きを一切行わず、CLI への依存もありません。

`@neoj/api` は非公式クライアントであり、Aizu Online Judge、AtCoder、AtCoder Problems、Codeforces、MOFE、ShareOJ、yukicoder のいずれとも提携・公認関係にありません。自己責任のもと、各プラットフォームの利用規約とレート制限を遵守してご利用ください。

このパッケージは ESM 専用で、Node.js 26 以降が必要です。組み込みの `Temporal` API を使用するため、TypeScript から利用する場合は `lib` に `ESNext.Temporal`（TypeScript 6 以降、または同等の `lib` 指定）が必要です。Bun からは TypeScript ソースが直接読み込まれ、Node.js からはコンパイル済み ESM ビルドが読み込まれます。

## インストールとエントリーポイント

```console
npm install @neoj/api
```

| インポート                   | 内容                                                       |
| ---------------------------- | ---------------------------------------------------------- |
| `@neoj/api`                  | 以下のすべてのモジュールを再エクスポート                   |
| `@neoj/api/atcoder`          | AtCoder の問題・言語・提出クライアント                     |
| `@neoj/api/atcoder-problems` | AtCoder Problems バーチャルコンテストクライアント          |
| `@neoj/api/yukicoder`        | yukicoder の問題・デバイスフローログイン・提出クライアント |
| `@neoj/api/mofe`             | MOFE の問題・コンテスト・ログイン・言語・提出クライアント  |
| `@neoj/api/shareoj`          | ShareOJ の問題・ログイン・ランタイム・提出クライアント     |
| `@neoj/api/contest`          | コンテスト URL、問題一覧、`ContestRoute`                   |
| `@neoj/api/aoj`              | AOJ 問題クライアント                                       |
| `@neoj/api/codeforces`       | Codeforces 問題・言語クライアント                          |
| `@neoj/api/problem`          | `Problem`、`ProblemSample`、`ProblemKey`、`ProblemClient`  |
| `@neoj/api/problem-key`      | `deriveProblemKey`                                         |
| `@neoj/api/errors`           | `isTimeoutError`                                           |
| `@neoj/api/user-agent`       | クライアントが送信する `User-Agent` 文字列                 |

## クイックスタート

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

## 共通の型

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

`Problem` は全クライアント共通の結果型です。どのクライアントも渡された `url` をそのまま保持するため、呼び出し側はユーザーがダウンロードした正確な URL を記録できます。

- `samples` は問題文の記載順です。改行コードは `\n` に正規化され、プラットフォームが付与する末尾改行は取り除かれます。
- `timeLimitSeconds` と `memoryLimitMiB` は、プラットフォームが制限値を返した場合に設定されます（単位はそれぞれ秒と MiB）。AOJ と yukicoder はサンプルとは別に制限値を取得し、取得に失敗したり不正な値だったりしてもダウンロードは失敗させず、これらを省略します。
- `key` はクライアント側で安定したキーが確定できる場合（すべての MOFE・ShareOJ 問題を含む）に設定されます。ShareOJ のコンテスト問題 URL のように API 経由で問題 ID を解決する必要がある場合に必須です。
- `startTime` と `endTime` は AtCoder でのみ記録されます（`AtCoderProblem` では両方必須）。

## コンテスト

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

`parseContestUrl(value)` は AtCoder、AtCoder Problems バーチャルコンテスト、Codeforces、MOFE、ShareOJ、yukicoder のコンテスト URL 形式を受け付け、正規化された `ContestRoute` を返します。Codeforces の問題 URL も通常コンテストを特定できるため受け付けます（その他の問題 URL は先にコンテストページへ解決します）。Gym やグループコンテスト、AOJ、単独の ShareOJ 問題 URL は拒否されます。

各クライアントは `getContest(contestId)` を公開しており、プラットフォーム表示順の問題一覧を返します。HTTP 通信やパースの詳細はクライアント内に閉じているため、呼び出し側は `ContestInfo` だけを扱えば済みます。コンテスト一覧はキャッシュされず、利用できないコンテストや問題が非表示のコンテストでは具体的なエラーを投げます。AtCoder Problems バーチャルコンテストではタイトルや所属コンテスト解決のために巨大な共有カタログが必要ですが、パッケージ自体はキャッシュしないため、複数回呼ぶ場合は `fetchAtCoderProblemsProblems()` の結果を再利用するか、独自ローダーを `AtCoderProblemsClient` に渡してください。

## リクエストとエラー処理

すべてのクライアントは共通のルールに従います。

- リクエストは 15 秒でタイムアウトし、自動リトライは行いません。
- プラットフォーム側でクライアントを識別できるよう、すべてのリクエストで `USER_AGENT`（`neoj/<version> (+<repository>)`）を送信します。
- 通信失敗やタイムアウトは、プラットフォーム名を含むメッセージの `Error` でラップされ、元のエラーは `cause` に保持されます。
- サポート外の URL が渡された場合、URL パーサーはリクエストを発行する前に `TypeError` を投げます。

問題取得で 2xx 以外のレスポンスが返った場合は、ステータスを保持するエラークラスが投げられます。

| プラットフォーム | エラークラス                    | 追加フィールド                                  |
| ---------------- | ------------------------------- | ----------------------------------------------- |
| AtCoder          | `AtCoderProblemRequestError`    | `status`                                        |
| yukicoder        | `YukicoderProblemRequestError`  | `status`                                        |
| AOJ              | `AojProblemRequestError`        | `status`                                        |
| Codeforces       | `CodeforcesProblemRequestError` | `status`                                        |
| MOFE             | `MofeApiError`                  | `status`, `code`, `detail`, `retryAfterSeconds` |
| ShareOJ          | `ShareOjApiError`               | `status`, `code`                                |

`isTimeoutError(error)` は `AbortSignal.timeout()` の `TimeoutError` と `ETIMEDOUT` を返すトランスポートの両方を判別します。

```ts
import { isTimeoutError } from "@neoj/api/errors";

try {
    await client.getProblem(url);
} catch (error) {
    if (isTimeoutError(error)) {
        // プラットフォームが 15 秒以内に応答しなかった
    }
}
```

## AtCoder

`AtCoderClient` は任意の `REVEL_SESSION` Cookie を送信します。コンストラクタ引数は不要です。

| メンバー                                 | 戻り値                                          | 説明                                                                               |
| ---------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| `login(revelSession)`                    | `Promise<boolean>`                              | `/settings` で Cookie を検証し、以降のリクエスト用に保持します。拒否時は `false`。 |
| `csrfToken`                              | `string \| undefined`                           | セッション Cookie に含まれる CSRF トークン（存在する場合）。                       |
| `username`                               | `string \| undefined`                           | 直近の `login()` 成功時に読み取ったアカウント名。                                  |
| `getContest(contestId)`                  | `Promise<ContestInfo>`                          | コンテストの問題一覧を取得します（設定済みならセッションを使用）。                 |
| `getProblem(url)`                        | `Promise<AtCoderProblem>`                       | 問題ページのサンプルとコンテスト開催期間を取得します。                             |
| `getSubmitPage(url)`                     | `Promise<AtCoderSubmitPage>`                    | 問題の提出フォームを取得・キャッシュします。                                       |
| `getLanguages(url)`                      | `Promise<AtCoderLanguage[]>`                    | その問題で受け付けられる言語一覧を取得します。                                     |
| `getLanguagesForContest(contestId)`      | `Promise<AtCoderLanguage[]>`                    | 問題をダウンロードせずにコンテストの言語一覧を取得します。                         |
| `getLatestSubmission(url)`               | `Promise<AtCoderSubmissionResult \| undefined>` | その問題の最新提出を取得します。一覧を読めない場合は `undefined`。                 |
| `getSubmission(url)`                     | `Promise<AtCoderSubmission>`                    | 提出ページから判定・言語・実行時間・メモリを取得します。                           |
| `getMySubmissions(query, options?)`      | `Promise<AtCoderSubmission[]>`                  | コンテスト（および任意のタスク）の自分の提出を新しい順に一覧取得します。           |
| `submit(url, languageId, source, page?)` | `Promise<AtCoderSubmissionResult>`              | ソースを提出します。キャッシュ済み `page` を渡すと追加リクエストを省けます。       |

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

`submissionId` は省略可能です。AtCoder が提出 ID なしでリダイレクトし最新提出も読み取れなかった場合でも、`submissionUrl` は提出一覧ページを指すため呼び出し側で案内できます。

`getSubmission()` と `getMySubmissions()` はログイン中のアカウントのページを読むため、セッション Cookie が必要です。`redirect: "manual"` を使うため、`/login` へのリダイレクトはサインインページを返さずエラーになります。AtCoder の提出 ID はコンテスト内でのみ一意なので、`getSubmission()` は `/contests/<contestId>/submissions/<id>` 形式の URL を受け取ります。`getMySubmissions()` は `AtCoderMySubmissionsQuery`（`contestId` と任意の `taskId`）と任意の `limit` を受け取り、新しい順に返します。各 `AtCoderSubmission` は `id`、`contestId`、`url`、任意の `problemUrl`、`language`、`submittedAt`、`timeMs`、`memoryKb` と `pending` を持ちます。

AtCoder はコンテスト期間外に Turnstile ウィジェットを表示するため、自動提出が安定するのはコンテスト期間中のみです。`AtCoderSubmitPage.hasTurnstile` でウィジェットの有無を確認できます。Turnstile に拒否された場合、`submit()` は `AtCoderTurnstileError` を投げ、その `submitUrl` がブラウザから提出できるページを示します（提出は作成されていません）。`getLatestSubmission(url)` はその問題の最新提出を取得するため、ブラウザ経由の提出を確認するポーリングに使えます。

### AtCoder ヘルパー関数

| 関数                                                                          | 説明                                                                                   |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `parseAtCoderContestUrl(value)`                                               | `/contests/<id>` または `/contests/<id>/tasks` を検証し `{ id, url }` を返す。         |
| `parseAtCoderContestPage(html, contestId)`                                    | 問題一覧ページを `ContestInfo` にパース。                                              |
| `parseAtCoderProblemUrl(value)`                                               | `/contests/<contestId>/tasks/<taskId>` を検証し URL を返す。                           |
| `parseAtCoderProblem(html, url)`                                              | 問題ページ HTML を `AtCoderProblem`（タイトル、サンプル、コンテスト期間）にパース。    |
| `parseAtCoderTask(value)`                                                     | 問題 URL から `{ contestId, taskId }` を返す。                                         |
| `normalizeRevelSession(value)`                                                | 任意の `REVEL_SESSION=` 接頭辞を取り除き値を検証。                                     |
| `parseAtCoderUsername(html)`                                                  | ページからアカウント名を読み取る（読めない場合は `undefined`）。                       |
| `parseAtCoderSubmissionUrl(value)`                                            | `/contests/<id>/submissions/<id>` を検証し `{ contestId, submissionId, url }` を返す。 |
| `buildAtCoderSubmissionUrl(contestId, submissionId)`                          | 正規化された提出ページ URL。                                                           |
| `parseAtCoderSubmissionDetail(html, contestId, submissionId, submissionUrl?)` | 提出ページ HTML を `AtCoderSubmission` にパース。                                      |
| `parseAtCoderSubmissionList(html, contestId, taskId?)`                        | 提出一覧ページ HTML を `AtCoderSubmission[]` にパース。                                |
| `isAtCoderPendingVerdict(verdict)`                                            | 判定が `WJ`、`WR`、`JUDGING`、`WAITING` のいずれかなら `true`。                        |
| `buildAtCoderContestUrl(value)`                                               | 問題 URL に対応するコンテストページ URL。                                              |
| `buildAtCoderSubmissionsUrl(value)`                                           | その問題に対する自分の提出一覧 URL。                                                   |
| `buildAtCoderSubmitUrl(value)`                                                | `taskScreenName` 選択済みの提出フォーム URL。                                          |
| `parseAtCoderSubmitPage(html, submitUrl, task)`                               | 提出フォーム HTML を `AtCoderSubmitPage` にパース。                                    |
| `parseAtCoderLatestSubmission(html, contestId)`                               | 提出一覧ページから最新の提出 ID を読み取る。                                           |

`login()` は `/settings` から `/login` へのリダイレクトを未ログイン判定のシグナルとして使用します。HTTP 200 でサインインフォームを描画するページは検出されず、その場合 `username` は `undefined` のままになります。

## AtCoder Problems

`AtCoderProblemsClient` は AtCoder Problems のバーチャルコンテストの問題一覧を取得します。内部のコンテストエンドポイントと共有の `/atcoder/resources/problems.json` カタログを読み取ります。ログインや提出機能はなく、一覧の各問題は通常の AtCoder 問題です。

| メンバー                | 戻り値                 | 説明                                                             |
| ----------------------- | ---------------------- | ---------------------------------------------------------------- |
| `getContest(contestId)` | `Promise<ContestInfo>` | バーチャルコンテストを取得し、サイト上の順序で問題をマッピング。 |

コンストラクタに `loadProblems` 関数を渡すと、カタログ取得リクエストを差し替えられます。

`getContest()` はサイト上の番号（`1`〜`N`）をラベルとし、元のラベルをタイトル内に残します（例：`1 - A. N-choice question`）。開始前のコンテストは拒否して開始時刻を報告します。公開コンテストは問題一覧を返し、404 は未存在または非公開として報告します。ミリ秒単位の開始タイムスタンプは秒に正規化されます。

カタログは問題 ID をタイトルと所属コンテストに対応付けます。カタログに載っていない問題でも、問題 ID をタイトル・問題 ID から推測したコンテスト ID を使って一覧に含まれます。カタログはサイズが大きく更新も 1 日 1 回程度なので、複数回呼ぶ場合はキャッシュしてローダーを渡してください。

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

パッケージ自体はカタログをキャッシュしません（CLI 側では OS キャッシュディレクトリに 24 時間保存しています）。

### AtCoder Problems ヘルパー関数

| 関数                                        | 説明                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `parseAtCoderProblemsContestUrl(value)`     | `https://kenkoooo.com/atcoder/#/contest/show/<uuid>` を検証し `{ id, url }` を返す。 |
| `parseAtCoderProblemsContestId(value)`      | バーチャルコンテスト UUID をトリムして検証。                                         |
| `buildAtCoderProblemsContestUrl(contestId)` | 正規化されたバーチャルコンテストページ URL。                                         |
| `parseAtCoderProblemsContestDetails(value)` | コンテストエンドポイントのレスポンスを検証。                                         |
| `parseAtCoderProblemsProblems(value)`       | 問題カタログを検証。                                                                 |
| `fetchAtCoderProblemsProblems()`            | 問題カタログを取得して検証。                                                         |

## yukicoder

`YukicoderClient` は yukicoder の公開 API とコンテストページにアクセスします。

| メンバー                                             | 戻り値                                    | 説明                                                   |
| ---------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------ |
| `getContest(contestId)`                              | `Promise<ContestInfo>`                    | コンテストページの問題テーブルを取得。                 |
| `getProblem(url, credential?)`                       | `Promise<YukicoderProblem>`               | 公開 API からタイトルとサンプルを取得。                |
| `getProblemSummary(url, credential?)`                | `Promise<YukicoderProblemSummary>`        | 公開 API から問題番号・タイトル・コンテストを取得。    |
| `requestDeviceCode(clientName)`                      | `Promise<YukicoderDeviceCode>`            | デバイス認可フローを開始。                             |
| `pollDeviceToken(deviceCode, options?)`              | `Promise<YukicoderDeviceToken>`           | ユーザーが承認するかコードが失効するまでポーリング。   |
| `getLanguages()`                                     | `Promise<YukicoderLanguage[]>`            | 提出フォームで使われる公開言語一覧を取得。             |
| `submit(problemUrl, credential, languageId, source)` | `Promise<YukicoderSubmissionResult>`      | ソースを提出し、新しい提出情報を返す。                 |
| `getStatuses()`                                      | `Promise<YukicoderStatus[]>`              | `/v1/statuses` から判定ステータスの ID と分類を取得。  |
| `getSubmission(submissionId, credential)`            | `Promise<YukicoderSubmissionInfo>`        | 公式 `/v1/submissions/{id}` API で 1 件の提出を取得。  |
| `getAuthUser(credential)`                            | `Promise<YukicoderAuthUser \| undefined>` | アカウント情報を取得（認証情報拒否時は `undefined`）。 |
| `checkCredential(credential)`                        | `Promise<boolean>`                        | API が認証情報を受け付けるかどうかを返す。             |

```ts
import { YukicoderClient } from "@neoj/api/yukicoder";

const client = new YukicoderClient();
const code = await client.requestDeviceCode("neoj");
console.log(`Open ${code.verificationUriComplete}`);

const token = await client.pollDeviceToken(code);
const result = await client.submit(problemUrl, token.accessToken, "1", source);
```

`pollDeviceToken()` は `authorization_pending` と `slow_down`（間隔を 5 秒加算）に従い、`access_denied`、`expired_token`、`invalid_grant`、`unsupported_grant_type` を具体的なメッセージで報告します。テスト時に実待機を避けるため `options.sleep` と `options.now` を渡せます。

`getProblem()` は `/problems/no/<number>` と `/problems/<id>` の両方を受け付けます。タイトルは `/v1/problems/...`、サンプルは `/v1/problems/.../samples` から読み取り、タイトルには問題番号を付けて返します（例: `No.480 合計`）。提出 API には問題番号が必要なため、`submit()` は ID 形式の場合に先に `/v1/problems/<id>` で解決します。`getProblemSummary()` は同じ `/v1/problems/...` エンドポイントから概要だけを読み取ります。未公開問題では API が問題番号を返さないため、`getProblem()` のタイトルには `No.<n>` を付けず、`getProblemSummary()` は `number` と `contestId` を省略します。

`getProblem()`、`getProblemSummary()`、`fetchYukicoderContestUrl()` は任意のアカウント API キーを `credential` 引数として受け付け、問題 API（`/v1/problems/...`）へ `Authorization: Bearer <key>` として送信するため、非公開問題も読み取れます。キーなしでは匿名で問題を取得し、404 や 403 には `neoj login yukicoder --method api-key` を促すヒントを含めます。キーが拒否された 401 や 403 では再ログインを促します。`getContest()` は HTML を取得し、認証情報を送信しません。

デバイスフローのトークンは提出専用です。アカウントの API キーはより広い権限を持つためパスワード同様に扱ってください。パッケージはどちらも `credential` 引数として受け付け、保存は行いません。

`getSubmission()` は `/v1/submissions/{id}` を Bearer 認証で読み取ります。このエンドポイントはサイトサポーター限定で、デバイスフローのトークンではなくアカウントの API キーを受け付けます。レスポンスは `YukicoderSubmissionInfo`（`id`、任意の `problemId`、`problemUrl`、`languageId`、`firstStatus`、`timeMs`、`score`、`submittedAt`、`status` から求めた現在の `verdict`）に正規化されます。401 や 403 では `status` を持つ `YukicoderSubmissionRequestError` を投げ、公開提出ページへフォールバックすることはありません。`getStatuses()` は `id`、`category`、任意の `description` を持つ `YukicoderStatus` を返します。

### yukicoder ヘルパー関数

| 関数                                           | 説明                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| `parseYukicoderContestUrl(value)`              | `/contests/<numericId>` を検証し `{ id, url }` を返す。                         |
| `parseYukicoderContestPage(html, id)`          | コンテストページを `ContestInfo` にパース。                                     |
| `parseYukicoderProblemUrl(value)`              | `/problems/no/<n>` または `/problems/<id>` URL を検証。                         |
| `parseYukicoderProblemRoute(value)`            | `{ kind: "no" \| "id", number }` を返す。                                       |
| `normalizeYukicoderCredential(value)`          | 任意の `Bearer ` 接頭辞を取り除き、ヘッダーに不正な値を拒否。                   |
| `isYukicoderJudgingStatus(statuses, status)`   | ステータス ID が `judging` 分類に属するかを判定。未知のステータスは `false`。   |
| `buildYukicoderSubmissionsUrl(value)`          | その問題に対する自分の提出一覧 URL。                                            |
| `fetchYukicoderContestUrl(value, credential?)` | 公開 API からコンテストページ URL を解決（単独問題では失敗）。                  |
| `parseYukicoderAuthUser(value)`                | `/v1/authUser` レスポンスから `{ id, name }` を読み取り、不正フィールドを除外。 |

## MOFE

`MofeClient` は問題、コンテスト、認証、言語、提出に `https://api.mofecoder.com/api` の MOFE API を使用します。認証ヘッダーは `MofeAuthHeaders`（`accessToken`、`client`、`uid`）として呼び出しごとに渡し、内部には保存しません。

| メンバー                                        | 戻り値                          | 説明                                                                                  |
| ----------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------- |
| `getProblem(url, auth?)`                        | `Promise<MofeProblem>`          | タスクのサンプルを取得し、`<contestSlug>_<taskSlug>` 形式の問題キーを付与。           |
| `getContest(contestSlug, auth?)`                | `Promise<ContestInfo>`          | 表示位置とタイトル付きでコンテストのタスク一覧を取得。                                |
| `login(name, password)`                         | `Promise<MofeTokens>`           | `/api/auth/sign_in` でサインインし、`expiry` を含むセッションヘッダーを返す。         |
| `validateToken(auth)`                           | `Promise<boolean>`              | `/api/auth/validate_token` で検証。`false` は HTTP 401 を意味する。                   |
| `getLanguages()`                                | `Promise<MofeLanguage[]>`       | `/api/languages` から全言語を取得（無効・レガシー言語を含む）。                       |
| `getSubmission(url, auth?)`                     | `Promise<MofeSubmissionInfo>`   | 提出 1 件と判定状況を取得。                                                           |
| `getMySubmissions(contestSlug, auth, options?)` | `Promise<MofeSubmissionInfo[]>` | サインイン中のアカウントのコンテスト提出を新しい順に一覧取得。                        |
| `submit(url, auth, languageKey, source)`        | `Promise<MofeSubmission>`       | `?lang=<key>` 付きで `source` を `text/plain` として POST し、提出ページ URL を返す。 |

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

`getProblem()` と `getContest()` は `auth` を渡した場合のみ認証ヘッダーを付与するため、保存済みセッションを使うか匿名で取得するかを呼び出し側で選べます。`login()` はレスポンスヘッダーの `access-token`、`client`、`uid`、`expiry` を読み取り、いずれかが欠落・不正な場合は例外を投げます。`validateToken()` は HTTP 401 のみを未ログインとして扱い、それ以外の非 2xx は `MofeApiError` を投げます。

`submit()` の `submissionId` はレスポンスボディに提出 ID が含まれる場合のみ返されます。ID がなければ `submissionUrl` は `/contests/<contestSlug>/submissions/me`、あれば `/contests/<contestSlug>/submissions/<id>` を指します。MOFE は提出成功時に空のボディを返すことがあります。

`getSubmission()` は提出ページ URL と任意の認証ヘッダーテーブルを受け取り、レスポンスを `MofeSubmissionInfo`（`id`、`contestSlug`、`url`、任意の `problemUrl`、`language`、`submittedAt`、`timeMs`、`memoryKb`、`judgeStatus` と `verdict`・`pending`）に正規化します。`getMySubmissions()` は認証が必須で `{ taskSlug?, limit? }` を受け取ります。タスクのフィルタはコンテスト一覧を取得した後にクライアント側で適用されます。

`MofeApiError` は `status`、パース済みの `body`（JSON でなければ生テキスト）、`code`、`detail`、整数の `Retry-After` ヘッダーから読み取った `retryAfterSeconds` を保持します。提出時のエラーは CLI が解釈し、403 と 422 では Web サイトで確認すべき事項を、425 と 429 では待機時間を表示します。

### MOFE ヘルパー関数

| 関数                                           | 説明                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `parseMofeProblemRoute(value)`                 | `/contests/<contestSlug>/tasks/<taskSlug>` を検証し両スラッグを返す。                                                           |
| `parseMofeProblemUrl(value)`                   | 問題 URL を検証し正規化された `URL` を返す。                                                                                    |
| `buildMofeProblemUrl(contestSlug, taskSlug)`   | 正規化された問題ページ URL。                                                                                                    |
| `parseMofeContestUrl(value)`                   | `/contests/<contestSlug>` または `/tasks` を検証し `{ id, url }` を返す。                                                       |
| `buildMofeContestUrl(contestSlug)`             | コンテストページ URL。                                                                                                          |
| `parseMofeSubmissionUrl(value)`                | `/contests/<contestSlug>/submissions/<id>` を検証し `{ contestSlug, submissionId, url }` を返す。`/submissions/me` 一覧は拒否。 |
| `buildMofeSubmissionsUrl(contestSlug)`         | コンテストの自分の提出一覧 URL。                                                                                                |
| `buildMofeSubmissionUrl(contestSlug, id)`      | コンテストの 1 件の提出ページ URL。                                                                                             |
| `isMofePendingStatus(status)`                  | ステータスまたは判定状況が未確定なら `true`。                                                                                   |
| `deriveMofeProblemSlug(contestSlug, taskSlug)` | 安定した問題スラッグ `<contestSlug>_<taskSlug>` を返す。                                                                        |
| `parseMofeRetryAfterSeconds(response)`         | 整数の `Retry-After` ヘッダーを秒数として読み取り、なければ `undefined`。                                                       |

URL パーサーは `https://mofecoder.com` と `https://www.mofecoder.com` の両方を受け付け、`www` なしのオリジンに正規化します。スラッグは `^[A-Za-z0-9][A-Za-z0-9._-]*$` に一致する必要があります。MOFE の単独問題ページは拒否されます。

## ShareOJ

`ShareOjClient` は問題、認証、ランタイム、提出に ShareOJ の公式 API を使用します。トークンは呼び出しごとに渡し、内部には保存しません。

| メンバー                                            | 戻り値                                         | 説明                                                                         |
| --------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `getContest(contestShortId)`                        | `Promise<ContestInfo>`                         | 公開 API からコンテストの問題一覧を取得。                                    |
| `getProblem(url)`                                   | `Promise<ShareOjProblem>`                      | 直接 URL またはコンテスト問題 URL からサンプルと `key` を取得。              |
| `login(username, password)`                         | `Promise<ShareOjTokens \| ShareOjChallenge>`   | メールアドレス＋パスワードログインを開始。                                   |
| `continueChallenge(username, challenge, responses)` | `Promise<ShareOjTokens \| ShareOjChallenge>`   | MFA または新しいパスワード設定チャレンジに応答。                             |
| `refresh(refreshToken)`                             | `Promise<ShareOjTokens>`                       | リフレッシュトークンを新しいトークンペアと交換。                             |
| `getMe(token)`                                      | `Promise<string \| undefined>`                 | `/auth/me` でアクセストークンを検証しユーザー ID を返す。                    |
| `getMyProfile(token)`                               | `Promise<ShareOjProfile \| null \| undefined>` | 公開プロフィールを取得（未作成は `null`、応答解析不可は `undefined`）。      |
| `getRuntimeStatus()`                                | `Promise<ShareOjRuntimeStatus>`                | ランタイム一覧、旧ランタイムの置換・互換エイリアス、メンテナンス状態を取得。 |
| `getRuntimes()`                                     | `Promise<ShareOjRuntime[]>`                    | 提出に使えるランタイム一覧を取得。                                           |
| `getMySubmissions(token, options?)`                 | `Promise<ShareOjSubmissionInfo[]>`             | サインイン中のユーザーの提出を新しい順に取得。サーバーは最大 50 件を返す。   |
| `getSubmission(token, submissionId)`                | `Promise<ShareOjSubmissionInfo>`               | サインイン中のユーザーの提出 1 件と判定状況を取得。                          |
| `submit(token, request)`                            | `Promise<ShareOjSubmission>`                   | ソースを提出（サーバーは HTTP 202 で受理）。                                 |

```ts
import { decodeShareOjShortId, ShareOjClient } from "@neoj/api/shareoj";

const client = new ShareOjClient();
const auth = await client.login(email, password);
if ("name" in auth) {
    // チャレンジを継続してログインを完了させる
} else {
    const problem = await client.getProblem(problemUrl);
    const runtimes = await client.getRuntimes();
    await client.submit(auth.accessToken, {
        // `key.slug` は短い ID であり、API には UUID を渡す
        problemId: decodeShareOjShortId(problem.key!.slug),
        runtime: runtimes[0]!.id,
        source,
    });
}
```

`getProblem()` は問題ページ URL、裸の UUID、裸の 22 文字ショート ID、またはコンテスト問題 URL（`/contests/<id>/<label>`）を受け付けます。コンテスト URL は `/contests/<uuid>` 経由で解決されるため、返される `key` には元問題のショート ID が入ります（コンテスト URL 単体ではオフライン変換できません）。

`getMySubmissions()` は `/my/submissions` から `ShareOjSubmissionInfo` を返します（最大 50 件、ソースコードなし）。コンテストや問題でのサーバー側フィルタはないため、呼び出し側で絞り込みます。`options.limit` は返す件数を切り詰めます。`getSubmission()` は `/my/submissions/{uuid}` で 1 件の完全なレコードを読み取り、UUID または 22 文字ショート ID を受け付けます。どちらもアクセストークンが必要で、401 は `status: 401` の `ShareOjApiError` として報告されるため、呼び出し側でリフレッシュと再試行ができます。

サンプルはインラインテキストまたはファイル参照です。ファイルは ShareOJ の HTTPS オリジン必須で、リダイレクトは各ホップが HTTPS かつ ShareOJ のオリジンである場合のみ追従します。ダウンロードしたバイト列をデコード前に `size` と `sha256` で検証します。失敗時は `ShareOjSampleDownloadError`、API エラー時は `ShareOjApiError`（ボディのエラーコードや `Retry-After` による `retryAfterSeconds` を保持）が投げられます。公開サンプルエンドポイントは公開済み問題のみを返すため、コンテスト開催中で未公開（404）の場合は問題文 Markdown からサンプルを読み取ります。サンプル見出しのない問題文では空の `samples` 配列が返ります。

### ShareOJ ヘルパー関数

| 関数                                                         | 説明                                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `parseShareOjProblemUrl(value)`                              | `https://www.share-oj.net/problems/<shortId>` を検証。                                                                                           |
| `parseShareOjContestUrl(value)`                              | `/contests/<shortId>` を検証し `{ id, url }` を返す。                                                                                            |
| `parseShareOjContestDetail(value, shortId)`                  | API のコンテストボディを `ContestInfo` へ変換。                                                                                                  |
| `parseShareOjContestProblemUrl(value)`                       | `{ contestShortId, label }` を返す。                                                                                                             |
| `parseShareOjProblemId(value)`                               | 問題 URL、UUID、ショート ID を API 用 UUID に正規化。                                                                                            |
| `parseShareOjUuid(value)`                                    | UUID をトリム・小文字化して検証。                                                                                                                |
| `decodeShareOjShortId(shortId)`                              | 22 文字ショート ID を UUID に変換。                                                                                                              |
| `encodeShareOjShortId(uuid)`                                 | UUID を 22 文字ショート ID に変換。                                                                                                              |
| `parseShareOjProblemLabel(label)`                            | `A`, `B`, ..., `AA` を 0 始まりのインデックスに変換。                                                                                            |
| `encodeShareOjProblemLabel(index)`                           | 0 始まりのインデックスをコンテストラベルに変換。                                                                                                 |
| `parseShareOjMarkdownSamples(markdown)`                      | コンテスト問題文の Markdown からサンプルを読み取る。                                                                                             |
| `extractShareOjShortId(value)`                               | 検証済み問題 URL からショート ID を抽出。                                                                                                        |
| `parseShareOjSubmissionId(value)`                            | 提出 UUID または 22 文字ショート ID を API 用 UUID に正規化。                                                                                    |
| `parseShareOjSubmissionUrl(value)`                           | `/my/submissions/<id>`、`/contests/<contest>/my-submissions/<id>`、`/submissions/<id>` を検証し `{ id, shortId, contestShortId?, url }` を返す。 |
| `parseShareOjSubmissionInfo(value)`                          | `/my/submissions` または `/my/submissions/{id}` の提出オブジェクトを `ShareOjSubmissionInfo` にパース。                                          |
| `buildShareOjContestUrl(contestShortId)`                     | コンテストページ URL。                                                                                                                           |
| `buildShareOjProblemSubmissionsUrl(shortId)`                 | 問題の自分の提出一覧 URL。                                                                                                                       |
| `buildShareOjContestSubmissionsUrl(contestShortId, label)`   | コンテスト問題 1 問に対する自分の提出一覧 URL。                                                                                                  |
| `buildShareOjSubmissionUrl(submissionUuid, contestShortId?)` | 提出成功後に表示される提出ページ URL。                                                                                                           |

## Aizu Online Judge

`AojClient` はサンプル HTML を配信する v1 問題文ページから問題を取得します（v2 サイトはクライアント側で問題ページを描画するため）。

| メンバー          | 戻り値                | 説明                                      |
| ----------------- | --------------------- | ----------------------------------------- |
| `getProblem(url)` | `Promise<AojProblem>` | v1 問題文ページ経由で ID から問題を取得。 |

受け付ける URL 形式：

- `https://judge.u-aizu.ac.jp/onlinejudge/description.jsp?id=<id>`
- `https://onlinejudge.u-aizu.ac.jp/problems/<id>`
- `https://onlinejudge.u-aizu.ac.jp/courses/lesson/<...>/<id>`

v1 URL の `lang` パラメータで `ja` または `en` を選択できます（それ以外は `en`）。サンプル見出しはどちらでも英語のため、変化するのはタイトルのみです。

| 関数                                      | 説明                                                   |
| ----------------------------------------- | ------------------------------------------------------ |
| `parseAojProblemId(value)`                | `ALDS1_1_A` や `0001` などの問題 ID をトリムして検証。 |
| `parseAojProblemUrl(value)`               | サポートされている任意の URL 形式を検証。              |
| `extractAojProblemId(value)`              | 検証済み URL から問題 ID を抽出。                      |
| `resolveAojPageLanguage(url)`             | v1 URL に対して `ja` または `en` を返す。              |
| `buildAojDescriptionUrl(problemId, lang)` | リクエストに使用する v1 問題文 URL。                   |
| `parseAojProblem(html, url)`              | v1 問題文ページ HTML を `AojProblem` にパース。        |

## Codeforces

`CodeforcesClient` はサインイン済みブラウザが保持する 2 つの Cookie を再利用します。コンストラクタ引数は不要です。

| メンバー                            | 戻り値                           | 説明                                                                                                     |
| ----------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `login(session)`                    | `Promise<boolean>`               | `/settings/general` で `{ jsessionId, ftaa }` を検証し以降のリクエスト用に保持。未ログイン時は `false`。 |
| `session`                           | `CodeforcesSession \| undefined` | 最新レスポンス後の Cookie（ローテーション反映済み）。                                                    |
| `username`                          | `string \| undefined`            | 直近の `login()` 成功時に読み取ったアカウント名。                                                        |
| `getContest(contestId)`             | `Promise<ContestInfo>`           | 通常コンテストの問題テーブルを取得。                                                                     |
| `getProblem(url)`                   | `Promise<CodeforcesProblem>`     | 問題ページを取得してサンプルをパース。                                                                   |
| `getLanguagesForContest(contestId)` | `Promise<CodeforcesLanguage[]>`  | コンテスト提出フォームの言語一覧を取得。                                                                 |

```ts
import { CodeforcesClient } from "@neoj/api/codeforces";

const client = new CodeforcesClient();
if (!(await client.login({ jsessionId, ftaa }))) {
    throw new Error("The Codeforces session is not valid.");
}

const languages = await client.getLanguagesForContest("1900");
console.log(languages.map((language) => language.id));
```

`CodeforcesSession` は `jsessionId`（`JSESSIONID` Cookie）と `ftaa`（`70a7c28f3de` Cookie）を保持します。Codeforces はこれらを随時ローテーションするため、呼び出し後に `client.session` を読み取ってそちらを永続化してください。

`login()` は `/enter` へのリダイレクトを未ログイン判定のシグナルとします。ページの代わりに Cloudflare や RCPC チャレンジが返された場合は、Cookie 自体は有効な可能性があるため `false` ではなく `CodeforcesBlockedError` を投げます。検出には `isCodeforcesBlockedPage(html)` も公開されています。`neoj` はヘッドレスブラウザを実行しないため、呼び出し側で手動解除が必要です。

このパッケージは Codeforces への提出を行いません。Cloudflare がすべての自動 POST を `/` にリダイレクトするため、`getLanguagesForContest()` はフォームの言語選択肢を読むだけにとどまり、CLI はブラウザのページを案内します。

### Codeforces ヘルパー関数

| 関数                                   | 説明                                                           |
| -------------------------------------- | -------------------------------------------------------------- |
| `parseCodeforcesContestUrl(value)`     | コンテスト URL または問題 URL を検証し `{ id, url }` を返す。  |
| `parseCodeforcesContestPage(html, id)` | コンテストページを `ContestInfo` にパース。                    |
| `parseCodeforcesProblemUrl(value)`     | サポートされている 2 形式のいずれかの URL を検証。             |
| `extractCodeforcesProblemRoute(value)` | `{ contestId, index }`（大文字インデックス）を返す。           |
| `buildCodeforcesContestUrl(route)`     | コンテストページ URL。                                         |
| `buildCodeforcesProblemUrl(route)`     | コンテストパス形式の問題ページ URL。                           |
| `buildCodeforcesSubmitUrl(route)`      | コンテスト提出フォーム URL（読み取り専用：言語取得のみ）。     |
| `stripCodeforcesTitleIndex(title)`     | タイトル先頭の `B.` のようなインデックスを除去。               |
| `parseCodeforcesProblem(html, url)`    | 問題ページ HTML を `CodeforcesProblem` にパース。              |
| `normalizeCodeforcesSession(session)`  | 両 Cookie をトリムし、それぞれ `name=value` 形式も受け付ける。 |
| `parseCodeforcesAccount(html)`         | ページから `{ username, signedIn }` を読み取る。               |
| `isCodeforcesBlockedPage(html)`        | Cloudflare または RCPC ブラウザチェック画面かどうかを判定。    |
| `parseCodeforcesLanguages(html)`       | 提出フォームの言語セレクトボックスを読み取る。                 |

## 問題キー

`deriveProblemKey(url)` はネットワーク通信なしで問題 URL から安定した `{ platform, slug }` キーを返します。

| プラットフォーム | スラッグ                                   |
| ---------------- | ------------------------------------------ |
| AtCoder          | 問題 ID（例：`abc001_1`）                  |
| yukicoder        | `no<number>` または `id<number>`           |
| AOJ              | 問題 ID（例：`ALDS1_1_A`）                 |
| Codeforces       | コンテスト ID＋インデックス（例：`1234B`） |
| MOFE             | `<contestSlug>_<taskSlug>`                 |
| ShareOJ          | 22 文字ショート ID                         |

AOJ の v1 / v2 URL や Codeforces の contest / problemset URL はそれぞれ同じスラッグを共有するため、別形式で再ダウンロードしても同じキーが保たれます。ShareOJ のコンテスト問題 URL はオフライン解決できないため、`ShareOjClient.getProblem()` が返す `key` か `.neoj/problem.json` の値を使用してください。

## 認証情報の正規化

このパッケージは認証情報の検証を行いますが、読み書きは一切行いません。独自のストレージから値を渡してください。

- `normalizeRevelSession()` は `REVEL_SESSION=` 接頭辞の有無にかかわらず Cookie 値を受け付けます。
- `normalizeCodeforcesSession()` は `JSESSIONID` と `70a7c28f3de` それぞれについて `name=` 接頭辞の有無にかかわらず受け付けます。
- `normalizeYukicoderCredential()` は `Bearer ` 接頭辞の有無にかかわらずトークンまたは API キーを受け付けます。
- MOFE は `accessToken`、`client`、`uid` の各ヘッダー値をプレーン文字列として受け取ります。`MofeClient` が空値や制御文字を拒否します。
- ShareOJ はアクセストークンやリフレッシュトークンをプレーン文字列として受け取ります。

いずれの正規化関数と MOFE クライアントも空値や HTTP ヘッダーに送信できない文字を拒否します。すべての認証情報はアカウントの機密情報として扱い、ログやエラー出力に含めないでください。

## 関連ドキュメント

- [プラットフォームと連携](../../platforms/)
- [セッションと認証情報のセキュリティ](../../accounts/sessions-and-security/)
- [認証情報の保存先](../../accounts/credential-storage/)
- [CLI リファレンス](../cli/)
- [`packages/api/README.md`](https://github.com/e6nlaq/neoj/blob/main/packages/api/README.md)
