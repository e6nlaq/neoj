---
title: "neoj の概要"
description: "neoj の競技プログラミング向けワークフローと主な機能を紹介します。"
---

`neoj` は、競技プログラミングの問題に取り組むためのコマンドラインツールです。プロジェクト内で、問題のサンプル取得、解答のテスト、対応プラットフォームへの提出を行えます。

## 基本の流れ

空のディレクトリでプロジェクトを初期化し、問題のサンプルを取得します。ソースコードを書いたら、テストを実行します。

```bash
neoj init
neoj download https://atcoder.jp/contests/abc300/tasks/abc300_a
neoj test
```

`neoj` は現在の問題を `.neoj/problem.json` に記録します。問題を切り替えるときは、ソースコードや手動テストケースなどをスタッシュして、あとから復元できます。詳しい流れは[最初の問題を解く](./first-problem/)を、プロジェクト内のファイル構成は[ワークスペースの構成](../workflow/workspace/)を参照してください。

解答を提出するときは `neoj submit` を実行します。提出方法はプラットフォームによって異なります。一部では自動提出できますが、Codeforces ではブラウザから提出し、AOJ の提出にはまだ対応していません。詳しくは[プラットフォームと連携](../platforms/)を参照してください。

## サンプルテスト以外の機能

`neoj handmade` でテストケースを手入力したり、ジェネレーターと参照解答を使って `neoj generate` でケースを作ったりできます。対話型問題や複数の正解がある問題では、`neoj test` にインタラクターやチェッカーを設定できます。詳しくは[テストの実行](../workflow/build-and-run-tests/)と[ランダムテストケースの生成](../workflow/random-test-cases/)を参照してください。

## プラットフォームによって使える機能が異なる

`neoj` は AOJ、AtCoder、Codeforces、ShareOJ、yukicoder の問題をダウンロードできます。また、AtCoder Problems のバーチャルコンテストから問題を選べます。ログインや提出の対応状況はプラットフォームごとに異なるため、[プラットフォームと連携](../platforms/)で確認してください。

## はじめる

- [neoj をインストールする](./install/)
- [最初の問題を解く](./first-problem/)
- [プロジェクトのファイルと設定を知る](../workflow/workspace/)
- [neoj・oj・cpg を比較する](./compare-tools/)
