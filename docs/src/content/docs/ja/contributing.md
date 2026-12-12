---
title: "neoj への貢献"
description: "Issue での報告方法と、コードのビルド・チェック・リリースの手順。"
---

貢献は **GitHub Issue のみ** 受け付けています。プルリクエストは受け付けていないため、作成しないでください。作成されたプルリクエストはレビューせずにクローズします。

- 不具合は **Bug report** の Issue テンプレートで報告してください。
- 機能の提案は **Feature request** の Issue テンプレートを使ってください。
- 使い方の質問は [Discussions](https://github.com/e6nlaq/neoj/discussions) へどうぞ。

よい報告には、実行したコマンド、期待した結果、実際に起きたことが含まれます。`neoj --version` の出力と、関連する設定やエラーメッセージも添えてください。セッション Cookie などの認証情報は絶対に含めないでください。

## コードを動かす

この節では、プロジェクトのビルドとチェックの実行方法を説明します。手元で不具合を調べたり、Issue に書く前に修正を確かめたりするときに役立ちます。問題を報告するだけならコードを書く必要はありません。

### リポジトリのセットアップ

```bash
bun install
bun run hooks
```

`bun run hooks` は Lefthook の pre-commit フックをインストールします。このパッケージにはインストールスクリプトが含まれていないため、`@neoj/cli` をインストールしても npm と Bun は何も実行しません。

### チェックの実行

```bash
bun test           # ユニットテスト
bun run format     # コードのフォーマット
bun run lint       # Oxlint による lint
bun run typecheck  # TypeScript による型チェック
bun run build      # CLI を dist/ にバンドルし、@neoj/api の型宣言を出力
```

pre-commit フックはフォーマット・lint・型チェックを実行します。

### コミットメッセージ

コミットは [Conventional Commits](https://www.conventionalcommits.org/) に従います。例：`docs: restructure the guides`、`feat: add problem metadata`。

## リリース手順

リリースは `Release` GitHub Actions ワークフロー（`.github/workflows/release.yml`）から手動で行います。

1. バージョンを全箇所で更新します。`bun run set-version 0.1.0` がルートの `package.json`、各 `packages/*/package.json`、`@neoj/*` の完全一致のバージョン指定、`bun.lock` を書き換えます。そのあと `bun install` を実行してコミットし、`main` にマージしてください。バージョンが食い違うと `test/package-versions.test.ts` が失敗します。
2. Actions タブで **Release** ワークフローを開いて実行します（ドライランとして実行することもできます）。バージョンはルートの `package.json` から読み取られます。
3. ワークフローはバージョンと、すべてのパッケージが未公開であることを確認します。そのうえで、Linux・macOS・Windows 向けのスタンドアロンバイナリをコンパイルします。続いて `THIRD_PARTY_NOTICES.txt` を生成し（`bun run notices <output>`、このファイルはコミットしません）、バイナリ・このファイル・`LICENSE` を GitHub Release 用の zip アーカイブにまとめます。さらに各バイナリを `@neoj/cli-<platform>` パッケージに配置し、プラットフォームパッケージ、`@neoj/api`、`@neoj/cli` の順に依存関係どおりに公開します。最後に zip アーカイブとチェックサムを添付した GitHub Release に `v<version>` のタグを付けます。

公開対象のすべてのパッケージ（`@neoj/cli`、`@neoj/api`、5 つの `@neoj/cli-<platform>`）について、npmjs.com で npm の trusted publishing を設定する必要があります。設定値は、リポジトリをこのリポジトリ、ワークフローファイルを `release.yml`、environment は指定しないとします。ワークフローは `npm publish --ignore-scripts --provenance` で公開し、`--fetch-timeout=120000` で透明性ログのリトライ問題を回避します。

trusted publishing はパッケージが存在しないと設定できないため、`@neoj/api` とプラットフォームパッケージの初回公開はメンテナが行います。先にコンパイル済みバイナリを `packages/cli-<platform>/` へコピーし、ラッパー以外のすべてを公開してください。

```bash
for package in cli-linux-x64 cli-linux-arm64 cli-darwin-x64 cli-darwin-arm64 cli-win32-x64 api; do
    (cd "packages/$package" && npm publish --access public)
done
```

ラッパーは最後に公開します。リポジトリのルートで `npm publish --access public` を実行してください。

バイナリは `bun build --compile` で作成し、プロジェクトのテンプレートを埋め込んでいるため、スタンドアロンの実行ファイルからも `neoj init` が動作します。コンパイル済みのバイナリはコミットしません。`@neoj/cli` の tarball には `bin/neoj.js` の Node.js ランチャーだけが含まれ、これが `@neoj/cli-<platform>` のバイナリを起動します。このパッケージにはインストールスクリプトがないため、インストールスクリプトをブロックする npm 12 のデフォルト設定でも動作します。

## 関連ページ

- [プラットフォームと連携](../platforms/)では、連携の構造について説明しています。
