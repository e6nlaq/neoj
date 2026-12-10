---
title: "neoj のインストール"
description: "npm または Bun から CLI をインストールするか、お使いのプラットフォーム向けのスタンドアロンバイナリをダウンロードします。"
---

`neoj` は npm 上で `@neoj/cli` として公開されています。このパッケージには小さな Node.js ランチャーが含まれており、お使いのプラットフォーム向けのビルド済みバイナリを起動します。そのため Bun をインストールする必要はなく、インストールスクリプトを許可する必要もありません。

## npm でインストール

```bash
npm install -g @neoj/cli
```

## Bun でインストール

```bash
bun add -g @neoj/cli
```

npm も Bun も `@neoj/cli` のインストールスクリプトは実行しません（そもそもパッケージにインストールスクリプトが含まれていません）。ランチャーがインストール先のツリーから `@neoj/cli-<platform>` を探してバイナリを実行するため、npm 12 以降のデフォルト設定や、スクリプトをブロックする Bun のデフォルト設定のまま動作します。

## ビルド済みバイナリ

Node.js の起動コストを省きたい場合は、各 [GitHub Release](https://github.com/e6nlaq/neoj/releases) に添付されているスタンドアロン実行ファイルをダウンロードできます。各リリースではプラットフォームごとに 1 つの zip アーカイブが公開されており、実行バイナリ、`LICENSE` ファイル、`THIRD_PARTY_NOTICES.txt`（埋め込まれた Bun ランタイムおよびバンドルされた npm 依存関係のライセンス表記）が含まれています。

- `neoj-<version>-linux-x64.zip`
- `neoj-<version>-linux-arm64.zip`
- `neoj-<version>-darwin-x64.zip`
- `neoj-<version>-darwin-arm64.zip`
- `neoj-<version>-windows-x64.zip`

お使いの環境に合ったアーカイブをダウンロードして展開し、実行権限を付与して `PATH` の通った場所に配置してください。

```bash
unzip neoj-<version>-linux-x64.zip
chmod +x neoj-<version>-linux-x64/neoj
mv neoj-<version>-linux-x64/neoj ~/bin/neoj
```

macOS ではバイナリが未署名のため、初回実行時に Gatekeeper によってブロックされる場合があります。必要に応じて隔離属性（quarantine）を削除してください。

```bash
xattr -d com.apple.quarantine ~/bin/neoj
```

すべてのアセットの SHA-256 チェックサムは、同じリリース内の `SHA256SUMS.txt` に公開されています。

## サポート対象プラットフォーム

| プラットフォーム    | npm パッケージ           |
| ------------------- | ------------------------ |
| Linux x64 (glibc)   | `@neoj/cli-linux-x64`    |
| Linux arm64 (glibc) | `@neoj/cli-linux-arm64`  |
| macOS x64           | `@neoj/cli-darwin-x64`   |
| macOS arm64         | `@neoj/cli-darwin-arm64` |
| Windows x64         | `@neoj/cli-win32-x64`    |

Linux バイナリは glibc にリンクされています。Alpine Linux やその他の musl ベースのディストリビューションはまだサポートされていません。

ランチャーの実行には Node.js 18 以上が必要です。スタンドアロンバイナリにはランタイムの依存関係はありません。

## インストールの確認

```bash
neoj --help
```

## 次のステップ

- [最初の問題をダウンロードする](../first-problem/)
- [プラットフォームにログインする](../../accounts/log-in-and-out/)
