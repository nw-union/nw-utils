<samp>
<h1 align="center">@nw-union/nw-utils/lib/err</h1>

<p align="center">
標準の <code>Error</code> を継承し、種類を文字列リテラルの <code>type</code> で持つエラー。<br/>
スタックトレースと <code>cause</code> を持ちながら、<code>match</code> で漏れなく分岐できます。
</p>

<br />

```typescript
import { NotFoundError, type AppError } from "@nw-union/nw-utils/lib/err";
import { match } from "@nw-union/nw-utils/lib/match";

const findUser = (id: string): ResultAsync<User, AppError> => ...;

const status = (e: AppError) =>
  match(e)
    .with({ type: "ValidationError" }, () => 400)
    .with({ type: "AuthError" }, () => 401)
    .with({ type: "NotFoundError" }, () => 404)
    .with({ type: "SystemError" }, () => 500)
    .exhaustive(); // 分岐が足りないと型エラー
```

## エラー

| クラス            | `type`              | 使うところ                                  |
| ----------------- | ------------------- | ------------------------------------------- |
| `SystemError`     | `"SystemError"`     | システム起因 (DB・ストレージ・外部サービス) |
| `ValidationError` | `"ValidationError"` | 入力の誤り                                  |
| `NotFoundError`   | `"NotFoundError"`   | データが見つからない                        |
| `AuthError`       | `"AuthError"`       | 認証できない                                |

型 `AppError` はこの 4 つの判別共用体、`UserError` は `SystemError` 以外の 3 つです。

```typescript
new SystemError(message, details?, cause?);
```

| プロパティ | 内容                                                         |
| ---------- | ------------------------------------------------------------ |
| `type`     | 種類 (文字列リテラル)                                        |
| `name`     | `type` と同じ。スタックトレースの先頭に出る                  |
| `message`  | メッセージ                                                   |
| `details`  | 詳細 (`readonly string[]`。どのフィールドがなぜだめか、など) |
| `cause`    | 元のエラー (標準の Error の cause と同じ意味)                |
| `stack`    | スタックトレース                                             |

`JSON.stringify` しても `message`・`stack`・`cause` が残ります (標準の `Error` ではこれらが列挙されず、`{}` になります)。

## アプリ独自のエラーを作る

`BaseError` を継承し、`type` を文字列リテラルを返すゲッターにします。自分の判別共用体を作れば、同じように `match` で分岐できます。

```typescript
import { BaseError, type AppError } from "@nw-union/nw-utils/lib/err";

export class ConflictError extends BaseError {
  get type() {
    return "ConflictError" as const;
  }
}

export type MyError = AppError | ConflictError;
```

`type` をフィールド (`readonly type = "ConflictError"`) にしないでください。スタックトレースは `super()` の中で作られ、そのとき `name` (= `type`) を読みます。子クラスのフィールドは `super()` の後に入るので、フィールドだと、スタックトレースの先頭が正しい種類になりません。

## ヘルパー

| 関数                       | 説明                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `isAppError(e)`            | `AppError` かどうか (型ガード)                                                                                                    |
| `toAppError(e)`            | 何でも `AppError` にする。`AppError` はそのまま、それ以外は `SystemError` (Error なら `cause` に入れる)。`rslt.try` の onError 用 |
| `mergeValidationError(es)` | 複数の `ValidationError` を、`details` を連結して 1 つにする                                                                      |

## ルートの `error.ts` との違い

`@nw-union/nw-utils` (ルート) の `AppError` などは、`code` で見分けるクラスです。`code` の型がただの `string` なので、形が同じクラスを型で見分けられず、`exhaustive()` で漏れを見つけられません。`lib/err` はその後継で、`code` の代わりに文字列リテラルの `type` を持ちます。

</samp>
