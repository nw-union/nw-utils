<samp>
<h1 align="center">@nw-union/nw-utils/lib/url</h1>

<p align="center">
URL の判定と、URL に載せられる文字列 (Base64URL) への変換。<br/> 標準 Web API だけを使うので、ブラウザでも Cloudflare Workers でも動作します。
</p>

<br />

```typescript
import {
  base64urlToBytes,
  bytesToBase64url,
  isHttpUrl,
} from "@nw-union/nw-utils/lib/url";

isHttpUrl("https://example.com"); // true
isHttpUrl("javascript:alert(1)"); // false

const id = bytesToBase64url(crypto.getRandomValues(new Uint8Array(16))); // 22 文字

const bytes = base64urlToBytes(id); // Result<Uint8Array, Error>
if (isErr(bytes)) return bytes;
```

## 関数

| 関数                      | 戻り値                      | 説明                                                                                          |
| ------------------------- | --------------------------- | --------------------------------------------------------------------------------------------- |
| `isHttpUrl(value)`        | `boolean`                   | http(s) の URL か。外から来た URL を href / src に埋め込む前の確認に使う。相対 URL は `false` |
| `bytesToBase64url(bytes)` | `string`                    | バイト列を Base64URL (パディングなし) にする                                                  |
| `base64urlToBytes(value)` | `Result<Uint8Array, Error>` | Base64URL (パディングなし) をバイト列に戻す                                                   |

`base64urlToBytes` は、`[A-Za-z0-9_-]` 以外の文字 (`=` を含む) があるか、長さが Base64 としてありえないときに Failure になります。

UUID の短縮には `lib/uuid` の `toShortUuid` / `fromShortUuid` を使ってください。

</samp>
