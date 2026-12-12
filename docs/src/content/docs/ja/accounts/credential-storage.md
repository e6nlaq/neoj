---
title: "認証情報の保存先"
description: "認証情報がどこに保存され、どのように暗号化され、どう削除されるかを説明します。"
---

`neoj` は各プラットフォームのセッションを [Bun secrets API](https://bun.sh/docs/runtime/secrets#overview) 経由で OS の資格情報ストレージに保存し、フォールバックとして [`env-paths`](https://github.com/sindresorhus/env-paths) が決定するユーザーごとのデータディレクトリ内の暗号化ファイルを使用します。

## 保存場所

デフォルトでは、認証情報はプラットフォームおよび認証情報名ごとに OS の資格情報ストレージへ保存されます。

| OS      | ストレージ                                         |
| ------- | -------------------------------------------------- |
| Linux   | secret service (libsecret、GNOME Keyring、KWallet) |
| macOS   | キーチェーン（Keychain）                           |
| Windows | 資格情報マネージャー（Credential Manager）         |

認証情報はサービス名 `dev.neoj.cli` の下に、`<platform>/<credential>`（例：`atcoder/revelSession` や `codeforces/jsessionId`）という名前で 1 エントリずつ保存されます。Windows ではローカル永続化（`persist: "local"`）で書き込まれるため、移動ユーザープロファイルによって他のマシンへ複製されることはありません。secrets API はエントリ一覧を列挙できないため、保存済み認証情報の名前のみ（値は含まない）をデータディレクトリ内の `auth-index.json` で管理します。

secret service デーモンのないヘッドレス Linux サーバーなど、OS の資格情報ストレージが使えない環境では、`neoj` は自動的に暗号化ファイルへフォールバックし、切り替え時に一度だけ通知します。

| OS      | フォールバック保存先                                 |
| ------- | ---------------------------------------------------- |
| Linux   | `~/.local/share/neoj-nodejs/auth.enc`                |
| macOS   | `~/Library/Application Support/neoj-nodejs/auth.enc` |
| Windows | `%LOCALAPPDATA%\neoj-nodejs\Data\auth.enc`           |

フォールバックファイルは、保存された認証情報の AES-256-GCM 暗号文を格納する JSON エンベロープ（`v`、`alg`、`iv`、`tag`、`data`）です。256 ビットの暗号鍵は初回に一度だけ生成され、同じディレクトリ内の別ファイル `auth.key` に保存されます。鍵が同じディスク上にあるため、バックアップ・スキャナー・ファイルをコピーする別プロセスからの露出は防げますが、あなたのユーザー権限でデータディレクトリ全体を読み取れる攻撃者からは保護できません。

環境変数 `NEOJ_SECRETS_BACKEND` で使用するバックエンドを強制指定できます。指定できる値は `auto`（デフォルト）、`os`、`file` です。

`auto` モードでは、データディレクトリに `auth.enc` が存在する場合は常に暗号化フォールバックファイルを使い、存在しない場合は OS の資格情報ストレージを使います。これによりプロセスをまたいでも選択が安定し、一度フォールバックファイルが書き込まれたあとに後続のコマンドが誤って空の OS ストアを読んでしまうことを防ぎます。両方のストアに認証情報がある場合は `auto` モードでは暗号化ファイルが優先されます。OS 資格情報ストレージにのみ存在する認証情報を読みたい場合は `NEOJ_SECRETS_BACKEND=os` を指定してください。すべてのプラットフォームからログアウトするとフォールバックファイルは削除されるため、その後は `auto` モードでも再び OS 資格情報ストレージが使われます。

## 保存される認証情報

- AtCoder はセッション Cookie を `revelSession` として保存します。
- Codeforces は 2 つのブラウザ Cookie を `jsessionId`（`JSESSIONID`）と `ftaa`（`70a7c28f3de`）として保存します。Codeforces はこれらをローテーションするため、レスポンスでどちらかの値が更新されたときは保存値も自動更新されます。
- yukicoder は CLI トークン（`method: "token"`, `token`, `expiresAt`）またはアカウント API キー（`method: "api-key"`, `apiKey`）を保存します。CLI トークンは発行から 24 時間で失効し、失効後はログアウト扱いになります。
- ShareOJ は `method: "password"` として `accessToken` と `refreshToken`、およびアクセストークンの `expiresAt` を保存します。アクセストークンは 24 時間以内に失効しますが、`neoj` はリフレッシュトークン（約 30 日間有効）を使って自動的に更新し、新しいペアを保存します。

yukicoder トークンは `Bearer` 認証情報として使われ、提出とログインユーザーの確認にのみ有効です。API キーはより広い権限を持つためパスワードと同様に扱ってください。ShareOJ のトークンと Codeforces の Cookie はブラウザでのログインと同等のアクセス権限を持つため、同様にパスワードとして扱う必要があります。

セッションの保存や削除のたびに認証情報は書き換えられ、プラットフォームのセッションが 1 つも残らなくなるとすべてのエントリが削除されます。

## パーミッション

- データディレクトリは `0700` で作成されます。
- POSIX システムでは、`neoj` がそこに書き出す各ファイル（`auth-index.json`、`auth.enc`、`auth.key`）は `0600` で作成されます。Windows などパーミッション変更に対応しないプラットフォームではスキップされます。
- 書き込みは同じディレクトリ内の一時ファイルに対して行い、そのあとリネームするため、処理が途中で中断されても不完全な認証情報ファイルが残ることはありません。

## 関連ドキュメント

- [ログイン・状態確認・ログアウト](../log-in-and-out/)
- [セッションと認証情報のセキュリティ](../sessions-and-security/)
