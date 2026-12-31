<samp>
<h1 align="center">@nw-union/nw-utils/lib/oidc</h1>

<p align="center">
NWU ID などでログインするための、最小限の OIDC クライアント。<br/> 外部依存はなく、標準 Web API だけを使うので Cloudflare Workers で動作します。
</p>

<br />

```typescript
import { newOidcClient, newOidcLogin } from "@nw-union/nw-utils/lib/oidc";

// 発行者の設定と公開鍵を使い回すため、リクエストごとに作り直さない
const oidc = newOidcClient({
  issuer: "https://id.nw-union.net/api/auth",
  clientId: "my-app",
  clientSecret,
});
const redirectUri = "https://my-app.example/auth/callback";

// 1. ログインを始める。login は暗号化か署名をした HttpOnly の Cookie に入れる
const login = newOidcLogin(); // { state, nonce, verifier }
const url = await oidc.authorizationUrl(login, {
  redirectUri,
  scope: "openid profile offline_access",
});

// 2. 戻ってきたら、Cookie の login と突き合わせてトークンに換える (Cookie は 1 回で消す)
const tokens = await oidc.exchange(new URL(request.url), login, { redirectUri });
if (isErr(tokens)) return tokens;
tokens.value.claims.sub;

// 3. 取り直す
const r = await oidc.refresh(refreshToken, { sub });

// 4. ログアウト (発行者が対応していなければ null)
const logout = await oidc.logoutUrl(idToken, { returnTo: "https://my-app.example/" });
```

## エラー

どの操作も `ResultAsync<…, OidcError>` を返します。

| `type`        | 意味                                                                            |
| ------------- | ------------------------------------------------------------------------------- |
| `OAuthError`  | 発行者が断った。コードは `error` (`access_denied`・`invalid_grant` など) に入る |
| `AuthError`   | 検証に失敗した (state・iss・ID トークンの署名やクレームなど)                    |
| `SystemError` | 発行者に届かない・応答や設定がおかしい                                          |

リフレッシュで `invalid_grant` のときだけログアウトにし、`SystemError` のときはセッションを残す、のように分けられます。

## 検証すること

- Discovery: `issuer` が設定と一致すること。エンドポイントが https であること
- 認可の応答: `state`・`iss` (RFC 9207)・パラメーターの重複
- ID トークン: 署名 (JWKS)・`iss`・`aud`・`azp`・`exp`・`nbf`・`nonce`・`sub`

## 扱わないこと

- Cookie・セッション・トークンの保存、戻り先 (`return_to`) の検証
- `client_secret_basic` 以外のクライアントの認証 (public クライアントを含む)
- implicit / hybrid フロー、PAR、JAR / JARM、DPoP、UserInfo、`at_hash` の検証

</samp>
