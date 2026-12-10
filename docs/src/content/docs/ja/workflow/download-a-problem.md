---
title: "問題をダウンロードする"
description: "問題 URL からサンプルと問題文を取得する、または blank で空のワークスペースを開始します。"
---

```bash
neoj download <url>
neoj d <url>          # エイリアス
```

Aizu Online Judge、AtCoder、Codeforces、ShareOJ、または yukicoder の問題 URL を受け取り、設定されたテストケースディレクトリをその問題のサンプルで置き換えます。また、`blank` および `blank/<id>` を指定すると、プラットフォームに接続せず空のワークスペースを開始できます。

```bash
neoj d https://atcoder.jp/contests/abc300/tasks/abc300_a
neoj d https://yukicoder.me/problems/no/480
neoj d https://onlinejudge.u-aizu.ac.jp/courses/lesson/1/ALDS1/1/ALDS1_1_A
neoj d https://codeforces.com/contest/1900/problem/B
neoj d https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z
neoj d https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A
```

yukicoder では、`/problems/no/<number>` と `/problems/<problem-id>` の両方の URL を受け付けます。これらは異なる識別子であり、同じ数値でも形式によって別の問題を指すことがあります。ダウンロードできるのは公開されている問題のみです。yukicoder の CLI トークンや API キーでは HTML 問題ページの認証ができないため、非公開問題にはまだ対応していません。

AOJ では、v1 URL（`https://judge.u-aizu.ac.jp/onlinejudge/description.jsp?id=<id>`）、v2 の `/problems/<id>` URL、v2 のコース URL（`https://onlinejudge.u-aizu.ac.jp/courses/lesson/<...>/<id>`）の 3 形式を受け付けます。いずれも問題 ID で識別されるため、別の形式の URL で再ダウンロードしてもスタッシュや作業ファイルは維持されます。v2 ページはクライアント側で問題文を描画するため、サンプルは常に v1 ページから読み取ります。v1 URL に `lang=ja` パラメータが付いている場合はそれが尊重され、記録されるタイトルの言語が日本語になります（それ以外は英語ページが使われます）。

Codeforces では、`/contest/<contest-id>/problem/<index>` と `/problemset/problem/<contest-id>/<index>` の URL を受け付けます。どちらも同じ問題として識別され、同じスタッシュキーを共有します。問題文は公開されているためダウンロードにセッションは不要です。`neoj` は通常のコンテストのみを対象とするため、Gym、グループ、acmsguru の URL は拒否されます。

ShareOJ では、アドレスバーに表示される 22 文字の ID を使った `https://www.share-oj.net/problems/<id>` と、コンテスト内の問題順ラベル（`A`, `B`, ..., `Z`, `AA`, ...）を使ったコンテスト問題 URL `https://www.share-oj.net/contests/<contest-id>/<label>`（例：`.../6hxOlRWKFEHO8PdlMXxVPN/A`）を受け付けます。どちらも同じ問題に解決されるため、同じスタッシュキーを共有します。ログインは不要です。

公開済みの問題は公式の公開 API から読み取ります。インラインテキストではなくファイルとして公開されている大きなサンプルはダウンロードされ、SHA-256 ハッシュで検証されます。コンテスト開催中は問題が公開されていないため公開サンプルエンドポイントが 404 を返しますが、その場合 `neoj` はコンテストの問題文からサンプルを読み取ります。これにより、テストフォルダには問題文に表示されているサンプルがそのまま入ります。サンプルチェック機能にのみ存在し問題文に記載されていないサンプルは、サンプルファイルなしでダウンロードされます。コンテスト開始前は API が未ログイン閲覧者に対して問題 ID を隠すため、コンテスト問題を解決できません。

## コンテストから問題を選ぶ

```bash
neoj contest https://atcoder.jp/contests/abc300
neoj c https://codeforces.com/contest/1900
neoj c https://yukicoder.me/contests/500
neoj c https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN
neoj c https://kenkoooo.com/atcoder/#/contest/show/d3b87410-248e-417a-83f8-788a45609b6e
neoj c <problem-url>       # その問題が属するコンテストを一覧表示
neoj c --problem B         # プロンプトを省略して B を選択
```

`neoj contest`（エイリアス `neoj c`）はコンテストの問題一覧を取得し、対話的なセレクターに表示します。各選択肢は `A - N-choice question` のように `<label> - <title>` 形式で表示され、現在の問題がそのコンテストに属している場合は `(current)` マークが付いて初期選択されます。問題を選ぶと、テストケースフォルダの置き換えやテンプレートの再適用を含め、`neoj download` と同じ手順でダウンロードが行われます。

対応しているコンテストは、AtCoder、AtCoder Problems バーチャルコンテスト、Codeforces（通常コンテストのみ）、ShareOJ、yukicoder です。コンテスト URL でも問題 URL でも渡すことができ、問題 URL を渡した場合はその問題が初期選択されます。URL を省略した場合、`neoj` は前回の `neoj contest` で記録されたコンテストを使用し、なければ記録された問題 URL からコンテストを推測します。`--problem <label>`（大文字・小文字を区別しない。例：`b`）を指定するとプロンプトをスキップしてダウンロードできます（標準入力がターミナルでない場合は必須です）。Ctrl-C または Esc を押すとダウンロードせずにキャンセルされます。

AtCoder Problems のバーチャルコンテストは、アドレスバーに表示されるページ URL（`#/contest/show/<id>`）で一覧表示できます。サイト上では選択された問題に `1` から `N` の番号が振られるため、`neoj` はその番号をラベルとして使い、元の問題ラベルはタイトル内に残します（例：`1 - A. N-choice question`）。一覧表示できるのは公開バーチャルコンテストのみです。開始前のコンテストは一覧の代わりに開始時刻を表示します。共有の問題カタログは一度ダウンロードされると OS のキャッシュディレクトリに 24 時間キャッシュされ、更新に失敗した場合は警告を出して古いコピーを使います。コンテスト自体は毎回取得されます。

コンテストからのダウンロードに成功すると、コンテスト URL が `.neoj/problem.json` に記録されます。これにより次回の `neoj c` で同じコンテストが開き、`neoj open --contest` でそのコンテストページを開けるようになります。`neoj download <problem-url>` を直接実行すると、記録されていたコンテスト URL はクリアされます。

開始前・非公開・問題が公開されていないコンテストでは、一覧の代わりにエラーを報告します。Codeforces の Gym やグループコンテスト、AOJ、ShareOJ の単独問題は対象外です。単独の問題は `neoj download <url>` で直接ダウンロードしてください。

## 問題なしで開始する

```bash
neoj d blank
neoj d blank/scratch
```

`blank` はネットワークリクエストをスキップし、テストケースディレクトリ（デフォルトでは `test/`）を空ディレクトリとして作り直します。`template.enable = true` の場合はテンプレートを適用します。その後、ワークスペースを `{ "platform": "blank", "slug": "default" }` として記録します。このキーが常に記録されるため、`neoj download` を一度も実行していないプロジェクトと blank ワークスペースを区別できます。`neoj pwd` は `Workspace: blank/default` を表示し、`neoj open` は問題 URL が記録されていないことを報告し、`neoj reset --testcase` はエラーにならずテストケースを空にします。`neoj submit` も利用可能で、手動提出用にソースコードをクリップボードへコピーします。手動テストケースを追加する前にクリーンな状態から始めたい場合や、まだダウンロードする問題が決まっていない場合に便利です。

`blank/default` には固有の問題 ID がないため、スタッシュできません。`neoj stash`（`save`、`apply`、`pop`、`drop`）は失敗し、`stash.auto_stash` と `stash.auto_apply` もこのワークスペースをスキップするため、他の問題へ切り替えても何も保存されず、`neoj d blank` でスタッシュが復元されることもありません。スタッシュを持てるワークスペースを使いたい場合は `neoj d blank/<id>` を実行してください。

`blank/<id>` も同様に動作しますが、指定した ID を `{ "platform": "blank", "slug": "<id>" }` として記録します。これによりワークスペースがスタッシュ ID を持つため、`neoj stash save` で `.neoj/stash/blank/<id>/` にファイルが保存され、`neoj stash list`、`apply`、`pop`、`drop` が通常通り動作します。`<id>` に使える文字は英数字、`.`、`_`、`-` のみで、先頭は英数字である必要があります。問題 URL は持たないため、`neoj open` はその旨を報告し、`neoj reset --testcase` はテストケースをクリアし、`neoj submit` はソースをクリップボードへコピーします。

`neoj download` を一度も実行していないプロジェクトでは問題が一切記録されていないため、`neoj open`、`neoj stash`、`neoj reset --testcase` は問題が記録されていないことを報告します。その状態で空のワークスペースを始めるには `neoj d blank` を実行してください。

`stash.auto_stash = true` の場合、テストケースディレクトリがクリアされる前に、直前の問題で `stash.include` に一致するファイルが保存されます。`stash.auto_apply` は直前の問題と異なる場合にそのワークスペースのスタッシュを復元するため、`neoj d blank/scratch` とすれば以前の作業内容を呼び戻せます。復元されるのは対象ワークスペースのスタッシュのみなので、単なる `blank` でスタッシュが復元されることはありません。

## 実行前の準備

このコマンドには `neoj.toml` を持つプロジェクトが必要です。まだ作成していない場合は、空のディレクトリで [`neoj init`](../../start/first-problem/) を実行してください。`neoj` はカレントディレクトリから上位ディレクトリに向かってリポジトリルートまで最も近い `neoj.toml` を探索するため、プロジェクト内のサブディレクトリからでも実行できます。

## コマンドの処理内容

1. 対応するプラットフォームインテグレーションを通じて問題を取得します。
2. `stash.auto_stash = true` かつ問題が切り替わった場合、前の問題の作業ファイルを保存します。
3. テストケースフォルダ（デフォルトでは `test/`）を、サンプルごとに 1 組の `sample-*.in` と `sample-*.out` で置き換えます。手動で作成したケースなど、もともと置いてあったファイルは削除されます。
4. `template.enable = true` の場合、問題が変わっていなくてもプロジェクトテンプレートを `src/` に適用します。
5. `stash.auto_apply = true` かつ問題が切り替わり、該当するスタッシュが存在する場合、ダウンロードした問題のスタッシュを復元します。
6. 問題 URL を `.neoj/problem.json` に記録します。AtCoder の場合はコンテスト開催期間も記録され、yukicoder では URL のみが保存されます。`neoj contest` 経由のダウンロードではコンテスト URL も記録されます。

`neoj d blank` は問題取得とスタッシュ復元をスキップし、テンプレート適用後に `.neoj/problem.json` を更新（`blank/default` として記録）します。`neoj d blank/<id>` は指定された ID の blank キーを保持するため、ワークスペース固有のスタッシュを持てます。

同じ問題を再ダウンロードした場合もテストケースフォルダは更新され、テンプレートも再適用されます。そのため、`template.folder` と `source.folder` の両方にあるファイルは上書きされ、`template.mode = "replace"` の場合は `source.folder` 内のその他のファイルも削除されます。問題が変わっていない状態でテンプレートを再適用する際は警告が表示されます。スタッシュの再適用は行われません。

完了時のサマリーには書き出したサンプル数が表示されます。`download.show_sample = true` を設定すると、各サンプルの内容もあわせて表示されます。見出しには書き出された `.in` ファイルが表示され、その下に `Input` と `Output` ブロックが続きます。

```text
Sample 1  test/sample-1.in
  Input
  │ 1 2
  Output
  │ 3
```

長いサンプルも省略されず全文が表示されます。

## エラーが発生した場合

- 問題取得に失敗した場合、既存のテストケースには一切手をつけません。フォルダが置き換えられるのは問題取得が成功したあとだけです。
- AtCoder の問題が 404 を返し、かつ未ログインの場合は、`neoj login atcoder` の実行を提案するエラーを表示します。
- 存在しない問題を指す yukicoder URL は、サイト自体は HTTP 200 を返す場合でも、問題ページが見つからないエラーとして報告されます。
- サンプルを持たない問題では、テストケースフォルダが空ディレクトリとして作り直されます。
- `neoj d blank` でテンプレート適用中に失敗した場合、以前のテストケースと `.neoj/problem.json` が元に戻されます。
- サポートされている 3 形式に従わない AOJ URL は、期待される形式を明示したメッセージとともに拒否されます。

## 関連ドキュメント

- [フォルダやファイル名を変更する](../configure-a-project/)
- [サンプルテストをビルドして実行する](../build-and-run-tests/)
- [解答テンプレートを適用する](../configure-a-project/#テンプレートを適用する)
- [問題ごとに作業内容をスタッシュ・復元する](../stash-and-restore/)
- [CLI リファレンス](../../reference/cli/)
