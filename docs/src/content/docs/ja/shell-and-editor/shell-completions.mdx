---
title: "シェル補完"
description: "bash、zsh、fish、または PowerShell 向けの補完スクリプトを生成します。"
---

`neoj` は bash、zsh、fish、PowerShell 向けの静的補完スクリプトを出力します。スクリプトは標準出力に書き出されるため、お使いのシェルの設定場所に合わせて読み込んでください。

```bash
neoj completions <shell>
neoj completion <shell>   # エイリアス
```

`<shell>` には `bash`、`zsh`、`fish`、`powershell` のいずれかを指定します。新しいコマンドやオプションが補完候補に反映されるよう、`neoj` をアップグレードしたあとはスクリプトを再生成してください。

## Bash

`~/.bashrc` に次の行を追加します。

```bash
eval "$(neoj completions bash)"
```

Bash は補完候補の横に説明を表示できないため、コマンド名・オプション名・値名のみが表示されます。

## Zsh

先に `compinit` を読み込んだうえで、`~/.zshrc` に次の行を追加します。

```zsh
eval "$(neoj completions zsh)"
```

`fpath` 上のディレクトリにスクリプトを配置することもできます。

```zsh
neoj completions zsh > "${fpath[1]}/_neoj"
```

生成されるスクリプトは `#compdef neoj` で始まっており、どちらの読み込み方法にも対応しています。ファイルを書き出したあとは再度 `compinit` を実行してください。

## Fish

Fish の補完ディレクトリにスクリプトを書き出します。

```fish
neoj completions fish > ~/.config/fish/completions/neoj.fish
```

Fish はこのディレクトリ内のファイルを自動的に読み込むため、追加の設定は不要です。

## PowerShell

PowerShell の補完には、ネイティブコマンドの引数コンプリーターに対応した PowerShell 7.2 以降が必要です。`$PROFILE` に次の行を追加してください。

```powershell
neoj completions powershell | Out-String | Invoke-Expression
```

Windows PowerShell 5.1 はネイティブ引数コンプリーターに対応していないため、`neoj` の補完は利用できません。

## 補完される内容

- コマンド、エイリアス（`d`、`c`、`o`、`h`、`langs`、`completion`）、および `login atcoder` や `stash save` などのサブコマンド。
- `neoj login atcoder` や `neoj stash save` のようなネストしたコマンドのオプション。
- ログインコマンド、`--service`、`neoj languages` 引数でのプラットフォーム名（`atcoder`、`shareoj`、`yukicoder` など）。
- `neoj login yukicoder --method` の `token` および `api-key`。
- `neoj completions` のシェル名。

`neoj download` や `neoj contest` の `<url>` 引数には補完候補がなく、`neoj` が引数に対してファイル名補完へフォールバックすることもありません。

## 次のステップ

- [CLI リファレンス](../../reference/cli/)
- [プロジェクトを設定する](../../workflow/configure-a-project/)
