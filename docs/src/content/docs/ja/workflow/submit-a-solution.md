---
title: "解答を提出する"
description: "ソースコードをプレビューして提出先を確認し、保存済みセッションを使って提出します。"
---

```bash
neoj submit
neoj submit src/main.cpp
neoj s                        # エイリアス
neoj submits                  # エイリアス
```

`neoj submit` は `.neoj/problem.json` に記録されている問題へ解答を提出するため、先に問題をダウンロードしておく必要があります。AtCoder、ShareOJ、yukicoder に対応しています。Codeforces の提出はブラウザ上で行います（[自動提出がブロックされる場合](#自動提出がブロックされる場合)を参照）。

ワークスペースに問題 URL が記録されていない場合（`neoj d blank` または `neoj d blank/<id>`）、提出の代わりに手動提出用としてソースコードをクリップボードへコピーします（[blank ワークスペース](#blank-ワークスペース)を参照）。

## 提出前の準備

`neoj.toml` を持つ初期化済みプロジェクト、ダウンロード済みの問題、および `neoj test` と同じ `[languages.<key>]` セクションが必要です。

```toml
[source]
folder = "src"
default = "src/main.cpp"

[languages.cpp]
source = "src/**/*.cpp"
compile = ["g++", "-std=c++23", "-O2", "-o", "{outfile}", "{source}"]
run = ["{outfile}"]
submit = { atcoder = "<id>" }
```

`submit` は各プラットフォームと、その提出フォームで使われる言語 ID を対応付けます。キーが設定されていない場合、コマンドは利用可能な ID 一覧を表示して終了コード `1` で終了します。`neoj languages <platform>` を実行すればいつでも同じ一覧を確認でき、設定済みの ID には `*` が付き、`--filter` で絞り込むこともできます（プラットフォームを省略すると現在の問題が使われます）。適切な ID を `neoj.toml` に書くか、1 回の実行だけオプションで指定してください。

```bash
neoj languages atcoder --filter python
neoj submit --platform-language <id>
```

Codeforces ではブラウザの提出フォームで使われている ID を指定します（一覧に表示されるテーブルは Web ページのものと同じです）。

`neoj submit` はソースファイルをコンパイルしません。サンプルを確認してから提出したい場合は先に `neoj test` を実行するか、`neoj test --submit` で 2 つの手順をまとめて実行してください。

```bash
neoj test --submit
neoj test -s
```

`neoj test -s` はビルドとサンプルテストを実行し、すべての実行ケースが通過した場合にのみ同じソースと言語で提出します。提出時には後述の通常 `neoj submit` の動作（プレビュー、確認プロンプト、presubmit コマンド、`[submit]` 設定）がすべてそのまま適用されます。1 つでも失敗したケースがあれば提出は行われず、その旨が表示されます。

## プレビュー・待機・提出

コマンドは提出するテキストのプレビューを表示し、確認（デフォルトは **No**）を求めてから数秒待機したのちに提出します。

```text
Submitting src/main.cpp (languages.cpp, AtCoder)
12 line(s), 214 B

 1 | #include <bits/stdc++.h>
 2 | using namespace std;
...
11 |     return 0;
12 | }

Submit src/main.cpp to AtCoder? (y/N)
```

プレビューは先頭と末尾それぞれ `submit.preview_lines` 行（デフォルト 5 行）を実際の行番号付きで表示します。ファイルが十分短い場合は全文を表示します。その後カウントダウンが走るため、途中でも Ctrl-C で取り消せます（デフォルトは 3 秒）。

| オプション         | 効果                                 |
| ------------------ | ------------------------------------ |
| `--yes`            | 確認プロンプトをスキップします。     |
| `--wait <seconds>` | 今回の実行だけ待機時間を変更します。 |
| `--no-wait`        | 待機せず即座に提出します。           |
| `--ignore-limit`   | サイズ上限を超えていても送信します。 |

`--yes` がスキップするのは確認プロンプトのみで、待機時間は通常通り実行されます。確認または待機中にキャンセルした場合は提出せずに終了コード `0` で終了します。

## ソースコードのサイズ上限

`neoj submit` は（`presubmit` 適用後の）送信テキストの UTF-8 バイトサイズをプラットフォームの公開上限と比較します。上限は AtCoder が 512 KiB、Codeforces が 256 KiB、yukicoder と ShareOJ が 128 KiB です。上限を超えている場合、プレビュー表示やネットワーク通信を行う前に停止し、超過バイト数を報告します。

```text
The source is 140.0 KiB (143,360 bytes), over the yukicoder limit of 128 KiB (131,072 bytes). Shorten it by at least 12.0 KiB, or pass --ignore-limit to submit anyway.
```

上限値はプラットフォーム側の仕様であり変更される可能性があります。この表が更新される前に上限が変わった場合は、1 回だけ `--ignore-limit` を渡すか、`[submit]` テーブルで `check_limit = false` を設定してチェックを無効化してください。チェックをスキップした実行ではその旨が表示されます。`neoj languages <platform>` のヘッダーにも使用している上限が表示されます。

確認プロンプト、待機時間、ブラウザ起動の挙動は `[submit]` テーブルで設定できます。

```toml
[submit]
confirm = true
wait = 3
open = true
clip = "never"
preview_lines = 5
check_limit = true
```

提出に成功すると、`neoj` は提出 ID と URL を表示し、ブラウザでそのページを開きます。ブラウザを起動できない場合は警告のみを出します。ターミナルに留まりたい場合は `--no-open` を指定する（または `submit.open = false` を設定する）ことができます。

## 自動ログイン

有効なセッションが保存されていない場合、`neoj submit` は自動的にログインフローを開始します。ログインをキャンセルした場合は終了コード `0`、ログインに失敗した場合は `1` で終了します。自動ログインせずエラーにして手動で `neoj login <platform>` を実行したい場合は、`login.auto_login = false` を設定してください。

詳細は[ログイン・状態確認・ログアウト](../../accounts/log-in-and-out/)を参照してください。

## 提出テキストの前処理（presubmit）

マクロ展開やコメント削除などの変換ステップが必要な言語では、言語設定に `presubmit` を記述できます。

```toml
[languages.cpp]
source = "src/**/*.cpp"
run = ["{outfile}"]
presubmit = ["python", "tools/expand.py", "{source}", "{outfile}"]
```

コマンドはプロジェクトルートで実行されます。`{source}` はソースファイルの絶対パス、`{outfile}` は元の拡張子を保った一時ファイルのパスです。提出するテキストを `{outfile}` に書き出すか、コマンドに `{outfile}` が含まれない場合は標準出力へ書き出してください。元のソースファイルが変更されることはなく、一時ディレクトリは処理後に削除されます。

環境変数には `NEOJ_PLATFORM`、`NEOJ_PROBLEM_URL`、`NEOJ_LANGUAGE` が渡されます。コマンドが失敗した場合、タイムアウト（デフォルト 30 秒）した場合、出力が空だった場合、または `submit.presubmit_output_limit`（デフォルト 8 MiB）を超えた場合は、標準エラー出力を表示して提出を中止します。1 回だけ元のファイルをそのまま提出したい場合は `--no-presubmit` を指定し、タイムアウトを延ばしたい場合は `submit.presubmit_timeout` を増やしてください。

## blank ワークスペース

```bash
neoj d blank
neoj d blank/scratch
neoj submit
```

`neoj d blank` や `neoj d blank/<id>` で作成したワークスペースには問題 URL がないため、提出先が存在しません。この場合 `neoj submit` はエラーにする代わりに言語の `presubmit` コマンドを実行して通常のプレビューを表示し、テキストをクリップボードへコピーします。

```text
Copying src/main.cpp (languages.cpp, blank workspace)
12 line(s), 214 B

 1 | #include <bits/stdc++.h>
...
Copied the source to the clipboard for manual submission.
```

ここでは `submit.clip` の設定は適用されず、常にコピーが行われます。クリップボードが利用できない場合は終了コード `1` で停止します。確認プロンプト、待機時間、ログイン、言語 ID の照合、プラットフォームのサイズチェックは行われません。`--wait`、`--no-wait`、`--open`、`--no-open`、`--yes` は無視され、`--platform-language` はプラットフォームが存在しないため拒否されます。`--language` と `--no-presubmit` は引き続き使用できます。`presubmit` の環境変数には `NEOJ_PLATFORM=blank` と空の `NEOJ_PROBLEM_URL` が渡されます。

## 提出せずに確認する（ドライラン）

```bash
neoj submit --dry-run
```

`--dry-run` は `presubmit` コマンドを実行してプレビューとサイズを表示しますが、ログイン、プラットフォームへの通信、言語 ID の解決、クリップボードへのコピーは行いません。`--wait`、`--no-wait`、`--open`、`--no-open`、`--yes` は無視され、`--platform-language` とは併用できません。blank ワークスペースでは `Copying` プレビューを表示し、クリップボードは変更しません。

## クリップボードにコピーを残す

`submit.clip` で提出テキストをクリップボードへコピーするかどうかを制御できます。

```toml
[submit]
clip = "never"   # デフォルト
# clip = "always"  # presubmit 後にコピーしてから提出
# clip = "fail"    # 提出に失敗したときだけコピー
```

`"always"` の場合、クリップボードが利用できなくても警告を出すだけで提出は続行されます。`"fail"` は自動提出がブロックされたときに便利で、ブラウザの提出フォームへすぐ貼り付けられる状態にしてくれます（この場合も終了コードは `1` になります）。blank ワークスペースではコピー自体が主目的であるため、`submit.clip` に関係なく常にコピーされます。

## 自動提出がブロックされる場合

AtCoder はコンテスト開催期間外の提出に Cloudflare/Turnstile を適用するため、自動提出が安定して動作するのはコンテスト期間内のみです。デフォルト（`submit.atcoder_fallback = "clip"`）では、ブロックされる可能性が極めて高い以下の場合に `neoj submit` は送信を試みません。

- 記録されているコンテスト期間が終了している
- コンテストがまだ開始していない
- 常設コンテスト（終了年が 3000 年）である
- コンテスト ID が `adt_`（AtCoder Daily Training）で始まる

この場合でも `presubmit` の実行とプレビュー表示は行われ、`submit.clip` が `"never"` 以外ならテキストをクリップボードへコピーして終了コード `1` で終了します。ブラウザで提出ページを開いて貼り付けてください。既知の期間内でも強行したい場合は `submit.atcoder_fallback = false` を設定します。

フォールバックが発動しない場合でも、次の条件では提出前に警告が表示されます。

- 現在時刻が `neoj download` で記録されたコンテスト期間外である
- 提出ページに Turnstile チャレンジが含まれている

AtCoder にリクエストを拒否された場合、エラーメッセージに提出ページの URL が含まれます。ブラウザで開いてそこから提出してください（`submit.clip = "fail"` にしておくと貼り付けがスムーズです）。

### ブラウザのユーザースクリプト経由で提出する

`submit.atcoder_fallback = "userscript"`（または 1 回だけ `--browser`）を指定すると、これらの問題をクリップボードへのコピーではなく、自分のブラウザから提出します。まずスクリプトを導入します。

```sh
neoj userscript install
```

ループバック専用の HTTP サーバーからスクリプトを配信し、`.user.js` の URL をブラウザで開きます。Tampermonkey などのユーザースクリプトマネージャーで導入を承認し、コマンドが表示する設定を `neoj.toml` に追加してください。

```toml
[submit]
atcoder_fallback = "userscript"
```

スクリプトは AtCoder の提出ページと、提出後に遷移する提出一覧でのみ動作し、それ以外のページでは何もしません。

`neoj submit` は `127.0.0.1` で短命なサーバーを起動し、URL フラグメントにワンタイムトークンを付けた提出フォームを開いて、ジョブをスクリプトへ引き渡します。スクリプトは言語を選択してソースを書き込み、ページ上の本物の Turnstile ウィジェットを待ちます。ブラウザでチャレンジを完了すると、通常のフォームを 1 回だけ POST してリダイレクト先へ移動します。neoj は Turnstile を解読・再利用・回避しません。使われるのは、ブラウザ自身があなたのために発行したトークンです。

やり取りの上限は `submit.browser_timeout`（デフォルト 120 秒）です。スクリプトが 10 秒以内に接続しなければ警告を表示します。タイムアウトした場合やブラウザが失敗を報告した場合、`neoj submit` は `submit.clip` に従ってテキストをコピーし、終了コード `1` で終了します。1 回だけ連携を飛ばしてクリップボードへフォールバックするには `--no-browser` を指定します。

提出にはブラウザ側で AtCoder にログインしている必要があります。CLI のセッションは提出自体には不要です。利用できる場合は、新しい提出 ID を表示するために問題の提出一覧を読み取ります（最大 30 秒のベストエフォート確認）。ユーザースクリプトは、手動で行うのと同じフォーム入力と送信を行うだけです。

`neoj userscript print` はスクリプトを標準出力へ書き出すため、ファイルとして保存したり自分で配信したりできます。

```sh
neoj userscript print > neoj-atcoder.user.js
```

yukicoder は Web フォームと同じ API で提出を受け付けるため、コンテスト期間の記録や制限はありません。

Codeforces は自動化された POST リクエストに対してすべて `/` へのリダイレクトを返します。提出フォームが非ブラウザクライアントを弾く Cloudflare チェックの背後にあるため、`neoj submit` は Codeforces へ POST しません。代わりに提出ページの URL を表示してブラウザからの提出を案内します。`--dry-run` でのプレビューや `submit.clip`（例：`"always"`）によるクリップボードコピーは利用可能です。ダウンロード、サンプル取得、言語一覧、セッション確認は通常通り動作します。Gym やグループの問題は対象外です。

ShareOJ の提出には `neoj login shareoj` のログイン情報を用いた公式 API を使用します。コンテスト URL からダウンロードした問題はそのコンテストへ提出されます。事前に Web サイト上でコンテストへ参加登録しておいてください（未参加の場合はその旨のメッセージを出して停止します）。また ShareOJ ではプロフィールの作成が必須です（未作成の場合は <https://www.share-oj.net/my/settings> で作成してください）。提出は 1 分間に 2 回までのレート制限があり、制限に達した場合は待機すべき時間を表示します。問題のテストケース準備中、ジャッジメンテナンス中、または一時的にジャッジできない状態では時間をおいて再試行するよう案内します。ShareOJ が提出を受理すると即座に返り、提出ページの URL を表示します（コンテスト提出の場合はコンテスト固有の URL になります）。

## 関連ドキュメント

- [サンプルテストのビルドと実行](../build-and-run-tests/)
- [ログイン・状態確認・ログアウト](../../accounts/log-in-and-out/)
- [設定リファレンス](../../reference/configuration/)
- [CLI リファレンス](../../reference/cli/)
