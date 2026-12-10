---
title: "エディタ補完"
description: "公開されている JSON Schema を neoj.toml に紐付けて、キー補完やホバー時の説明表示を有効にします。"
---

`neoj` は TOML 設定用の JSON Schema を公開しています。TOML ドキュメントに JSON Schema を関連付けられるエディタを使うと、設定キーの自動補完やホバー時の説明表示が利用できます。スキーマは `neoj` が設定検証に使う定義と同じソースから生成されているため、キー・デフォルト値・許容値は CLI が受け付ける仕様と一致しています。

```text
https://raw.githubusercontent.com/e6nlaq/neoj/main/schema/neoj.schema.json
```

## VS Code

[Even Better TOML](https://marketplace.visualstudio.com/items?itemName=tamasfe.even-better-toml) をインストールしてください。Taplo による TOML サポートが追加され、`#:schema` ディレクティブが使えるようになります。

`neoj init` はプロジェクトの `neoj.toml` の 1 行目にこのディレクティブを自動で書き込みます。以前に作成したプロジェクトの場合は、ファイルの先頭に手動で追加してください。

```toml
#:schema https://raw.githubusercontent.com/e6nlaq/neoj/main/schema/neoj.schema.json
```

このディレクティブはどのキーやテーブルよりも前に記述する必要があり、1 つのファイルに 1 つだけ記述できます。拡張機能側の追加設定は不要です。

## グローバル設定

`neoj` は `~/.neoj.toml` を自動生成しません。ファイルを作成するときに同じ 1 行目を追加してください。

```toml
#:schema https://raw.githubusercontent.com/e6nlaq/neoj/main/schema/neoj.schema.json

[login]
open_browser = false
```

## その他のエディタ

`#:schema` ディレクティブは Taplo の機能であるため、Taplo 言語サーバーを備えたエディタ（Zed、Helix、Taplo を導入した Neovim など）であれば同様に読み込まれます。

## オフライン利用

スキーマのコピーをローカルに保存し、ディレクティブでそのパスを指定できます。相対パスは TOML ファイルからの相対位置として解決されます。

```toml
#:schema ./path/to/neoj.schema.json
```

## 制限事項

- スキーマはエディタ上の補助機能です。`neoj` は実行時にもマージ後の設定を検証し、不明なキーを拒否します。
- URL は `main` ブランチを指しているため、最新の開発状態を反映しています。インストール済みのリリースよりあとに追加されたキーはエディタで補完されても、`neoj` 実行時には拒否されます。
- `[source]` と `[template]` の各キーはプロジェクト専用ですが、グローバルファイルとプロジェクトファイルは同じスキーマを共有しているため、`~/.neoj.toml` でもエディタ上は受け入れられます。設定した場合は `neoj` の実行時にエラーになります。
- このスキーマはまだ JSON Schema Store には登録されていないため、`#:schema` 行を記述したファイルでのみ有効になります。

## 次のステップ

- すべてのキーとデフォルト値は[設定リファレンス](../../reference/configuration/)を参照してください。
- [プロジェクトを設定する](../../workflow/configure-a-project/)
