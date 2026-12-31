import { beforeAll, describe, expect, it } from "bun:test";
import { type Jwk, type JwtPayload, signJwt } from "../jwt/index.js";
import { unwrap, unwrapErr } from "../rslt/testing.js";
import { newOidcClient, newOidcLogin, type OidcConfig } from "./index.js";

const ISSUER = "https://id.example/api/auth";
const REDIRECT = "https://app.example/auth/callback";
const NOW = 1_800_000_000;
const login = { state: "s1", nonce: "n1", verifier: "v".repeat(43) };

type Key = { privateKey: CryptoKey; jwk: Jwk };
const genKey = async (kid: string): Promise<Key> => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    privateKey: pair.privateKey,
    jwk: { ...jwk, kty: "OKP", kid, alg: "EdDSA" },
  };
};

let k1: Key;
let k2: Key;
beforeAll(async () => {
  k1 = await genKey("k1");
  k2 = await genKey("k2");
});

const idToken = (claims: JwtPayload = {}, key = k1, kid = "k1") =>
  signJwt(
    {
      iss: ISSUER,
      sub: "u1",
      aud: "app",
      iat: NOW,
      exp: NOW + 600,
      nonce: "n1",
      ...claims,
    },
    key.privateKey,
    { alg: "EdDSA", kid },
  );

const tokenBody = async (extra: Record<string, unknown> = {}) => ({
  access_token: "at",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "rt",
  id_token: await idToken(),
  ...extra,
});

// 発行者の fake。フィールドを書き換えて応答を変える
const setup = (cfg: Partial<OidcConfig> = {}) => {
  const op = {
    metadata: {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
      end_session_endpoint: `${ISSUER}/end-session`,
      id_token_signing_alg_values_supported: ["EdDSA"],
      authorization_response_iss_parameter_supported: true,
    } as Record<string, unknown>,
    metadataStatus: 200,
    jwksStatus: 200,
    keys: [k1.jwk],
    token: { status: 200, body: null as unknown },
    now: NOW,
    calls: [] as { url: string; init: RequestInit }[],
  };
  const client = newOidcClient({
    issuer: ISSUER,
    clientId: "app",
    clientSecret: "secret",
    now: () => new Date(op.now * 1000),
    fetch: async (url, init) => {
      op.calls.push({ url, init });
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json(op.metadata, { status: op.metadataStatus });
      if (url.endsWith("/jwks"))
        return Response.json({ keys: op.keys }, { status: op.jwksStatus });
      return typeof op.token.body === "string"
        ? new Response(op.token.body, { status: op.token.status })
        : Response.json(op.token.body ?? (await tokenBody()), {
            status: op.token.status,
          });
    },
    ...cfg,
  });
  const count = (suffix: string) =>
    op.calls.filter((c) => c.url.endsWith(suffix)).length;
  return { op, client, count };
};

const callback = (params: Record<string, string | null> = {}) => {
  const url = new URL(REDIRECT);
  const all = { code: "c1", state: "s1", iss: ISSUER, ...params };
  for (const [k, v] of Object.entries(all))
    if (v !== null) url.searchParams.set(k, v);
  return url;
};

const opts = { redirectUri: REDIRECT };

describe("newOidcLogin", () => {
  it("毎回ちがう、43 文字の値を作る", () => {
    const a = newOidcLogin();
    const b = newOidcLogin();
    const all = [...Object.values(a), ...Object.values(b)];
    expect(new Set(all).size).toBe(6);
    for (const v of all) expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("authorizationUrl", () => {
  it("認可 URL を作る", async () => {
    const { client } = setup();
    // RFC 7636 Appendix B の例
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const url = new URL(
      unwrap(
        await client.authorizationUrl(
          { ...login, verifier },
          { redirectUri: REDIRECT, scope: "openid profile" },
        ),
      ),
    );
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "app",
      redirect_uri: REDIRECT,
      scope: "openid profile",
      state: "s1",
      nonce: "n1",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
  });

  it("エンドポイントに元からあるクエリを残す", async () => {
    const { op, client } = setup();
    op.metadata.authorization_endpoint = `${ISSUER}/authorize?tenant=a`;
    const url = unwrap(await client.authorizationUrl(login, opts));
    expect(new URL(url).searchParams.get("tenant")).toBe("a");
  });
});

describe("発行者の設定", () => {
  it("使い回し、1 時間で取り直す", async () => {
    const { op, client, count } = setup();
    await client.authorizationUrl(login, opts);
    await client.authorizationUrl(login, opts);
    expect(count("openid-configuration")).toBe(1);
    op.now += 3600;
    await client.authorizationUrl(login, opts);
    expect(count("openid-configuration")).toBe(2);
  });

  it("失敗は覚えず、次に取り直す", async () => {
    const { op, client } = setup();
    op.metadataStatus = 503;
    const e = unwrapErr(await client.authorizationUrl(login, opts));
    expect(e.type).toBe("SystemError");
    op.metadataStatus = 200;
    unwrap(await client.authorizationUrl(login, opts));
  });

  const bad: [string, Record<string, unknown>][] = [
    ["issuer が違う", { issuer: "https://evil.example" }],
    ["token_endpoint がない", { token_endpoint: undefined }],
    ["http のエンドポイント", { token_endpoint: "http://id.example/token" }],
    [
      "authorization_endpoint が URL でない",
      { authorization_endpoint: "javascript:alert(1)" },
    ],
    [
      "対応している alg がない",
      { id_token_signing_alg_values_supported: ["HS256"] },
    ],
  ];
  for (const [name, metadata] of bad)
    it(`${name}なら SystemError`, async () => {
      const { op, client } = setup();
      Object.assign(op.metadata, metadata);
      const e = unwrapErr(await client.authorizationUrl(login, opts));
      expect(e.type).toBe("SystemError");
    });

  it("http の発行者は allowInsecure のときだけ使える", async () => {
    const issuer = "http://localhost:8787";
    const metadata = {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
    };
    const strict = setup({ issuer });
    Object.assign(strict.op.metadata, metadata);
    unwrapErr(await strict.client.authorizationUrl(login, opts));
    expect(strict.op.calls).toHaveLength(0);

    const loose = setup({ issuer, allowInsecure: true });
    loose.op.metadata = metadata;
    unwrap(await loose.client.authorizationUrl(login, opts));
  });

  it("通信の例外は SystemError", async () => {
    const cause = new TypeError("network");
    const { client } = setup({ fetch: () => Promise.reject(cause) });
    const e = unwrapErr(await client.authorizationUrl(login, opts));
    expect(e.type).toBe("SystemError");
    expect(e.cause).toBe(cause);
  });
});

describe("exchange", () => {
  it("コードをトークンに換える", async () => {
    const { op, client } = setup({
      clientId: "app",
      clientSecret: "a b:+/é",
    });
    const tokens = unwrap(await client.exchange(callback(), login, opts));
    expect(tokens).toMatchObject({
      accessToken: "at",
      expiresIn: 3600,
      refreshToken: "rt",
      claims: { sub: "u1" },
    });

    const req = op.calls.find((c) => c.url.endsWith("/token"));
    expect(req?.init.method).toBe("POST");
    expect(req?.init.redirect).toBe("manual");
    expect(new Headers(req?.init.headers).get("Authorization")).toBe(
      `Basic ${btoa("app:a+b%3A%2B%2F%C3%A9")}`,
    );
    expect(Object.fromEntries(req?.init.body as URLSearchParams)).toEqual({
      grant_type: "authorization_code",
      code: "c1",
      redirect_uri: REDIRECT,
      code_verifier: login.verifier,
    });
  });

  const badCallbacks: [string, Record<string, string | null>][] = [
    ["state が違う", { state: "other" }],
    ["state がない", { state: null }],
    ["iss が違う", { iss: "https://evil.example" }],
    ["iss がない", { iss: null }],
    ["code がない", { code: null }],
    ["state が違うエラー応答", { state: "other", error: "access_denied" }],
  ];
  for (const [name, params] of badCallbacks)
    it(`${name}なら AuthError にし、コードを送らない`, async () => {
      const { client, count } = setup();
      const e = unwrapErr(await client.exchange(callback(params), login, opts));
      expect(e.type).toBe("AuthError");
      expect(count("/token")).toBe(0);
    });

  it("同じパラメーターが 2 つあれば AuthError", async () => {
    const { client } = setup();
    const url = callback();
    url.searchParams.append("code", "c2");
    const e = unwrapErr(await client.exchange(url, login, opts));
    expect(e.type).toBe("AuthError");
  });

  it("空の state どうしは一致とみなさない", async () => {
    const { client } = setup();
    const e = unwrapErr(
      await client.exchange(
        callback({ state: "" }),
        { ...login, state: "" },
        opts,
      ),
    );
    expect(e.type).toBe("AuthError");
  });

  it("発行者が iss に対応していなければ、iss はなくてよい", async () => {
    const { op, client } = setup();
    op.metadata.authorization_response_iss_parameter_supported = undefined;
    unwrap(await client.exchange(callback({ iss: null }), login, opts));
  });

  it("発行者が断ったら OAuthError", async () => {
    const { client } = setup();
    const e = unwrapErr(
      await client.exchange(
        callback({
          code: null,
          error: "access_denied",
          error_description: "no",
        }),
        login,
        opts,
      ),
    );
    expect(e).toMatchObject({
      type: "OAuthError",
      error: "access_denied",
      details: ["no"],
    });
  });
});

describe("ID トークンの検証", () => {
  const exchangeWith = async (token: string) => {
    const { op, client } = setup();
    op.token.body = await tokenBody({ id_token: token });
    return client.exchange(callback(), login, opts);
  };

  const bad: [string, JwtPayload][] = [
    ["iss が違う", { iss: "https://evil.example" }],
    ["aud が違う", { aud: "other" }],
    ["nonce が違う", { nonce: "other" }],
    ["nonce がない", { nonce: undefined }],
    ["期限切れ", { exp: NOW - 31 }],
    ["exp がない", { exp: undefined }],
    ["iat がない", { iat: undefined }],
    ["sub がない", { sub: undefined }],
    ["sub が空", { sub: "" }],
    ["aud が複数で azp がない", { aud: ["app", "other"] }],
    ["azp が違う", { azp: "other" }],
  ];
  for (const [name, claims] of bad)
    it(`${name}なら AuthError`, async () => {
      const e = unwrapErr(await exchangeWith(await idToken(claims)));
      expect(e.type).toBe("AuthError");
    });

  it("aud が複数でも、azp が自分なら通す", async () => {
    unwrap(
      await exchangeWith(await idToken({ aud: ["app", "other"], azp: "app" })),
    );
  });

  it("30 秒までの期限のずれは許す", async () => {
    unwrap(await exchangeWith(await idToken({ exp: NOW - 29 })));
  });

  it("別の鍵の署名なら AuthError", async () => {
    const e = unwrapErr(await exchangeWith(await idToken({}, k2, "k1")));
    expect(e.type).toBe("AuthError");
  });

  it("alg: none なら AuthError", async () => {
    const [, payload] = (await idToken()).split(".");
    const header = btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "");
    const e = unwrapErr(await exchangeWith(`${header}.${payload}.`));
    expect(e.type).toBe("AuthError");
  });

  it("鍵を使い回し、発行者が鍵を替えたら取り直す", async () => {
    const { op, client, count } = setup();
    unwrap(await client.exchange(callback(), login, opts));
    unwrap(await client.exchange(callback(), login, opts));
    expect(count("/jwks")).toBe(1);

    op.keys = [k2.jwk];
    op.token.body = await tokenBody({ id_token: await idToken({}, k2, "k2") });
    unwrap(await client.exchange(callback(), login, opts));
    expect(count("/jwks")).toBe(2);
  });
});

describe("トークンの応答", () => {
  const bad: [string, number, unknown][] = [
    ["5xx は error があっても", 500, { error: "invalid_grant" }],
    ["JSON でない応答は", 200, "<html>"],
    ["リダイレクトは", 302, ""],
    ["error のない 4xx は", 400, {}],
    ["access_token がなければ", 200, { token_type: "Bearer" }],
    ["Bearer 以外は", 200, { access_token: "at", token_type: "DPoP" }],
    ["id_token がなければ", 200, { access_token: "at", token_type: "Bearer" }],
  ];
  for (const [name, status, body] of bad)
    it(`${name} SystemError`, async () => {
      const { op, client } = setup();
      op.token = { status, body };
      const e = unwrapErr(await client.exchange(callback(), login, opts));
      expect(e.type).toBe("SystemError");
    });
});

describe("refresh", () => {
  it("トークンを取り直す (nonce はなくてよい)", async () => {
    const { op, client } = setup();
    op.token.body = await tokenBody({
      refresh_token: "rt2",
      id_token: await idToken({ nonce: undefined }),
    });
    const tokens = unwrap(await client.refresh("rt", { sub: "u1" }));
    expect(tokens.refreshToken).toBe("rt2");
    expect(tokens.claims?.sub).toBe("u1");
    const req = op.calls.find((c) => c.url.endsWith("/token"));
    expect(Object.fromEntries(req?.init.body as URLSearchParams)).toEqual({
      grant_type: "refresh_token",
      refresh_token: "rt",
    });
  });

  it("リフレッシュトークンと ID トークンは省略されることがある", async () => {
    const { op, client } = setup();
    op.token.body = { access_token: "at", token_type: "bearer" };
    expect(unwrap(await client.refresh("rt"))).toEqual({
      accessToken: "at",
      expiresIn: null,
      refreshToken: null,
      idToken: null,
      claims: null,
    });
  });

  it("取り消されていたら OAuthError (invalid_grant)", async () => {
    const { op, client } = setup();
    op.token = { status: 400, body: { error: "invalid_grant" } };
    expect(unwrapErr(await client.refresh("rt"))).toMatchObject({
      type: "OAuthError",
      error: "invalid_grant",
    });
  });

  it("別のユーザーの ID トークンなら AuthError", async () => {
    const { client } = setup();
    const e = unwrapErr(await client.refresh("rt", { sub: "u2" }));
    expect(e.type).toBe("AuthError");
  });
});

describe("鍵を取れないとき", () => {
  it("code もリフレッシュトークンも使わずに SystemError にする", async () => {
    const { op, client, count } = setup();
    op.jwksStatus = 503;
    const refreshed = unwrapErr(await client.refresh("rt"));
    expect(refreshed.type).toBe("SystemError");
    const exchanged = unwrapErr(await client.exchange(callback(), login, opts));
    expect(exchanged.type).toBe("SystemError");
    expect(count("/token")).toBe(0);

    op.jwksStatus = 200;
    unwrap(await client.refresh("rt"));
  });

  it("取り直したばかりの鍵で確かめられなければ、もう取り直さない", async () => {
    const { op, client, count } = setup();
    op.keys = [k2.jwk];
    const e = unwrapErr(await client.refresh("rt"));
    expect(e.type).toBe("AuthError");
    expect(count("/jwks")).toBe(1);
  });
});

describe("logoutUrl", () => {
  it("ログアウトの URL を作る", async () => {
    const { client } = setup();
    const url = new URL(
      unwrap(
        await client.logoutUrl("idt", { returnTo: "https://app.example/" }),
      ) ?? "",
    );
    expect(url.origin + url.pathname).toBe(`${ISSUER}/end-session`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      id_token_hint: "idt",
      client_id: "app",
      post_logout_redirect_uri: "https://app.example/",
    });
  });

  it("発行者が対応していなければ null", async () => {
    const { op, client } = setup();
    op.metadata.end_session_endpoint = undefined;
    const r = await client.logoutUrl("idt", { returnTo: "/" });
    expect(unwrap(r)).toBeNull();
  });
});
