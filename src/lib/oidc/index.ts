/**
 * 外部依存のない最小限の OIDC クライアント (Relying Party)
 *
 * oauth4webapi のうち、NWU ID でのログインに必要なものだけを標準 Web API で実装したもの
 * (Cloudflare Workers 環境対応)
 *
 * - 認可コードフロー + PKCE (S256)・state・nonce、リフレッシュ、RP-Initiated Logout の URL
 * - クライアントの認証は `client_secret_basic` だけ (秘密を持てるサーバー側で使う)
 * - ID トークンは、クレームに加えて署名も JWKS で検証する
 * - Cookie・セッション・トークンの保存は扱わない
 *
 * 詳細は README.md
 */
import { AuthError, BaseError, SystemError } from "../err/index.js";
import {
  type Jwk,
  type Jwks,
  type JwsAlg,
  type JwtPayload,
  verifyJwt,
} from "../jwt/index.js";
import {
  err,
  isErr,
  ok,
  type Result,
  type ResultAsync,
  rslt,
} from "../rslt/index.js";
import { bytesToBase64url } from "../url/index.js";

// ----------------------------------------------------------------------------
// 型
// ----------------------------------------------------------------------------

export type OidcConfig = {
  /** 発行者 (iss)。Discovery の `issuer` と完全に一致すること */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** http の発行者・エンドポイントを許す (ローカル開発用)。既定 false */
  allowInsecure?: boolean;
  /** 1 回の通信のタイムアウト (ミリ秒)。既定 5000 */
  timeout?: number;
  /** ID トークンの期限の許容誤差 (秒)。既定 30 */
  clockTolerance?: number;
  /** 通信に使う関数 (テスト用)。既定はグローバルの fetch */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** 現在時刻 (テスト用)。既定 `new Date()` */
  now?: () => Date;
};

/** ログインの途中 (発行者へ行って戻るまで) 覚えておく値。ブラウザにひもづけて、改ざんされない形で保存する */
export type OidcLogin = {
  state: string;
  nonce: string;
  verifier: string;
};

export type OidcClaims = JwtPayload & {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
};

export type OidcTokens = {
  accessToken: string;
  /** アクセストークンの有効期間 (秒)。応答になければ null */
  expiresIn: number | null;
  /** 応答になければ null (offline_access を要求していないときなど) */
  refreshToken: string | null;
  idToken: string;
  /** 検証済みの ID トークンのクレーム */
  claims: OidcClaims;
};

/** リフレッシュの応答では ID トークンは省略できるので、`idToken` と `claims` は null のことがある (どちらも null か、どちらもある) */
export type OidcRefreshedTokens = Omit<OidcTokens, "idToken" | "claims"> &
  (Pick<OidcTokens, "idToken" | "claims"> | { idToken: null; claims: null });

/**
 * 発行者が OAuth のエラーを返した (`access_denied`・`invalid_grant` など)
 *
 * エラーコードは `error`、`error_description` は `details` に入る
 */
export class OAuthError extends BaseError {
  get type() {
    return "OAuthError" as const;
  }
  readonly error: string;

  constructor(error: string, description?: string) {
    super(
      `OAuth error: ${error}`,
      description === undefined ? [] : [description],
    );
    this.error = error;
  }
}

/**
 * - `OAuthError`: 発行者が断った
 * - `AuthError`: 検証に失敗した (state・iss・ID トークンなど)
 * - `SystemError`: 発行者に届かない・応答や設定がおかしい
 */
export type OidcError = OAuthError | AuthError | SystemError;

export type OidcClient = {
  /** ログインのためにブラウザを送る先。`scope` の既定は "openid" (指定するときも openid を含める) */
  authorizationUrl(
    login: OidcLogin,
    options: { redirectUri: string; scope?: string },
  ): ResultAsync<string, OidcError>;
  /**
   * 戻ってきた URL (code と state が付いている) を確かめ、トークンに換える
   *
   * `redirectUri` は authorizationUrl に渡したものと同じにする
   */
  exchange(
    callback: URL,
    login: OidcLogin,
    options: { redirectUri: string },
  ): ResultAsync<OidcTokens, OidcError>;
  /**
   * トークンを取り直す。取り消し・期限切れなら `OAuthError` (`error: "invalid_grant"`)
   *
   * `refreshToken` が null で返ったら、いまのものを使い続ける。
   * `sub` を渡すと、ID トークンが同じユーザーのものかも確かめる
   */
  refresh(
    refreshToken: string,
    options?: { sub?: string },
  ): ResultAsync<OidcRefreshedTokens, OidcError>;
  /** ログアウトのためにブラウザを送る先。発行者が対応していなければ null */
  logoutUrl(
    idToken: string,
    options: { returnTo: string },
  ): ResultAsync<string | null, OidcError>;
};

// ----------------------------------------------------------------------------
// クライアント
// ----------------------------------------------------------------------------

/** ログインごとに使い捨てる state・nonce・PKCE の code_verifier を作る */
export const newOidcLogin = (): OidcLogin => ({
  state: randomString(),
  nonce: randomString(),
  verifier: randomString(),
});

/**
 * OIDC のクライアントを作る
 *
 * 作るだけでは通信しない。発行者の設定 (Discovery) と公開鍵 (JWKS) は、最初に使うときに取り、
 * クライアントの中で使い回す。効かせるには、クライアントをモジュールの変数などに置いて使い回す
 */
export const newOidcClient = (cfg: OidcConfig): OidcClient => {
  const now = cfg.now ?? (() => new Date());

  // --- 通信 ---

  // Workers は redirect: "error" に対応していないので manual にし、200 以外として弾く
  const request = (url: string, init: RequestInit) =>
    rslt.tryAsync(
      async () => {
        const res = await (cfg.fetch ?? fetch)(url, {
          ...init,
          redirect: "manual",
          signal: AbortSignal.timeout(cfg.timeout ?? 5000),
        });
        const body: unknown = await res.json().catch((e: unknown) => {
          // JSON でない本文は null にし、途中で切れたときなどは通信の失敗にする
          if (e instanceof SyntaxError) return null;
          throw e;
        });
        return { status: res.status, body: isObject(body) ? body : null };
      },
      (e) => new SystemError(`request failed: ${url}`, [], e),
    );

  const getJson = async (url: string): ResultAsync<JsonObject, SystemError> => {
    const r = await request(url, { headers: { Accept: "application/json" } });
    if (isErr(r)) return r;
    const { status, body } = r.value;
    return status === 200 && body
      ? ok(body)
      : system(`unexpected response: ${url} (status ${status})`);
  };

  // --- 発行者の設定と公開鍵 ---

  const isAllowedUrl = (value: unknown): value is string => {
    if (typeof value !== "string") return false;
    try {
      const { protocol } = new URL(value);
      return (
        protocol === "https:" ||
        (protocol === "http:" && cfg.allowInsecure === true)
      );
    } catch {
      return false;
    }
  };

  const loadProvider = async (): ResultAsync<Provider, SystemError> => {
    if (!isAllowedUrl(cfg.issuer)) return system("issuer must be an https URL");
    const r = await getJson(
      `${cfg.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
    );
    if (isErr(r)) return r;
    const m = r.value;
    if (m.issuer !== cfg.issuer)
      return system(`unexpected issuer in metadata: ${String(m.issuer)}`);

    const {
      authorization_endpoint: authorization,
      token_endpoint: token,
      jwks_uri: jwks,
      end_session_endpoint: endSession,
    } = m;
    if (
      !isAllowedUrl(authorization) ||
      !isAllowedUrl(token) ||
      !isAllowedUrl(jwks) ||
      (endSession !== undefined && !isAllowedUrl(endSession))
    )
      return system("missing or invalid endpoint in metadata");

    const supported = m.id_token_signing_alg_values_supported;
    const algorithms = Array.isArray(supported)
      ? ALGS.filter((a) => supported.includes(a))
      : ALGS;
    if (algorithms.length === 0)
      return system("no supported ID token signing alg in metadata");

    return ok({
      authorization,
      token,
      jwks,
      endSession: endSession ?? null,
      algorithms,
      sendsIss: m.authorization_response_iss_parameter_supported === true,
    });
  };

  const loadJwks = async (url: string): ResultAsync<Jwks, SystemError> => {
    const r = await getJson(url);
    if (isErr(r)) return r;
    const { keys } = r.value;
    return Array.isArray(keys)
      ? ok({ keys: keys.filter(isObject) as Jwk[] })
      : system("invalid JWKS");
  };

  const providerCache = newCache<Provider>(PROVIDER_TTL_MS, now);
  const jwksCache = newCache<Jwks>(JWKS_TTL_MS, now);

  const getProvider = async (): ResultAsync<Provider, SystemError> => {
    const hit = providerCache.get();
    if (hit) return ok(hit);
    return rslt.map(providerCache.set)(await loadProvider());
  };

  const fetchJwks = async (provider: Provider) =>
    rslt.map(jwksCache.set)(await loadJwks(provider.jwks));

  // --- ID トークン ---

  const verifyIdToken = async (
    provider: Provider,
    keys: { jwks: Jwks; cached: boolean },
    idToken: string,
    expected: { nonce?: string; sub?: string },
  ): ResultAsync<OidcClaims, OidcError> => {
    const verify = (jwks: Jwks) =>
      verifyJwt(idToken, jwks, {
        issuer: cfg.issuer,
        audience: cfg.clientId,
        requiredClaims: ["iss", "sub", "aud", "exp", "iat"],
        algorithms: provider.algorithms,
        clockTolerance: cfg.clockTolerance ?? 30,
        currentDate: now(),
      });

    let verified = await verify(keys.jwks);
    // 使い回した鍵で確かめられなければ、発行者が鍵を替えたのかもしれないので、1 回だけ取り直す
    if (isErr(verified) && keys.cached) {
      const jwks = await fetchJwks(provider);
      if (isErr(jwks)) return jwks;
      verified = await verify(jwks.value);
    }
    if (isErr(verified))
      return err(
        new AuthError(
          "invalid ID token",
          [verified.error.message],
          verified.error,
        ),
      );

    const claims = verified.value.payload;
    if (typeof claims.sub !== "string" || claims.sub === "")
      return auth("invalid ID token: sub must be a non-empty string");
    // aud が複数なら azp は必須。azp があれば、自分あてであること
    if (Array.isArray(claims.aud) && claims.aud.length > 1 && !claims.azp)
      return auth("invalid ID token: missing azp");
    if (claims.azp !== undefined && claims.azp !== cfg.clientId)
      return auth("invalid ID token: unexpected azp");
    if (expected.nonce !== undefined && claims.nonce !== expected.nonce)
      return auth("invalid ID token: unexpected nonce");
    if (expected.sub !== undefined && claims.sub !== expected.sub)
      return auth("invalid ID token: unexpected sub");
    return ok(claims as OidcClaims);
  };

  // --- トークンエンドポイント ---

  const requestTokens = async (
    provider: Provider,
    params: Record<string, string>,
    expected: { nonce?: string; sub?: string },
  ): ResultAsync<OidcRefreshedTokens, OidcError> => {
    // 鍵は先に取っておく。code とリフレッシュトークンは 1 回しか使えないことがあり、
    // 使った後に鍵を取れないと、受け取った新しいトークンを返せずに失ってしまう
    const cached = jwksCache.get();
    const jwks = cached ? ok(cached) : await fetchJwks(provider);
    if (isErr(jwks)) return jwks;

    const r = await request(provider.token, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: basicAuth(cfg.clientId, cfg.clientSecret),
      },
      body: new URLSearchParams(params),
    });
    if (isErr(r)) return r;

    const { status, body } = r.value;
    if (status >= 400 && status < 500 && typeof body?.error === "string")
      return err(new OAuthError(body.error, optionalString(body, DESCRIPTION)));
    if (status !== 200 || !body)
      return system(`unexpected token response (status ${status})`);

    // エラーには値を載せない (トークンのことがあるため)
    const { access_token, token_type, refresh_token, id_token } = body;
    if (!isNonEmptyString(access_token))
      return system("invalid token response: access_token");
    if (typeof token_type !== "string" || token_type.toLowerCase() !== "bearer")
      return system("invalid token response: token_type");
    if (refresh_token !== undefined && !isNonEmptyString(refresh_token))
      return system("invalid token response: refresh_token");
    if (id_token !== undefined && !isNonEmptyString(id_token))
      return system("invalid token response: id_token");

    const expiresIn = Number(body.expires_in ?? Number.NaN);
    const tokens = {
      accessToken: access_token,
      expiresIn: Number.isFinite(expiresIn) ? expiresIn : null,
      refreshToken: refresh_token ?? null,
    };
    if (id_token === undefined)
      return ok({ ...tokens, idToken: null, claims: null });
    const claims = await verifyIdToken(
      provider,
      { jwks: jwks.value, cached: cached !== null },
      id_token,
      expected,
    );
    if (isErr(claims)) return claims;
    return ok({ ...tokens, idToken: id_token, claims: claims.value });
  };

  // --- 操作 ---

  return {
    authorizationUrl: async (login, { redirectUri, scope = "openid" }) => {
      if (!isValidLogin(login)) return auth("invalid login");
      const provider = await getProvider();
      if (isErr(provider)) return provider;
      return ok(
        withParams(provider.value.authorization, {
          response_type: "code",
          client_id: cfg.clientId,
          redirect_uri: redirectUri,
          scope,
          state: login.state,
          nonce: login.nonce,
          code_challenge: await codeChallenge(login.verifier),
          code_challenge_method: "S256",
        }),
      );
    },

    exchange: async (callback, login, { redirectUri }) => {
      if (!isValidLogin(login)) return auth("invalid login");
      const provider = await getProvider();
      if (isErr(provider)) return provider;
      const code = parseCallback(callback.searchParams, {
        state: login.state,
        issuer: cfg.issuer,
        requireIss: provider.value.sendsIss,
      });
      if (isErr(code)) return code;
      const tokens = await requestTokens(
        provider.value,
        {
          grant_type: "authorization_code",
          code: code.value,
          redirect_uri: redirectUri,
          code_verifier: login.verifier,
        },
        { nonce: login.nonce },
      );
      if (isErr(tokens)) return tokens;
      return tokens.value.idToken === null
        ? system("invalid token response: missing id_token")
        : ok(tokens.value);
    },

    refresh: async (refreshToken, { sub } = {}) => {
      const provider = await getProvider();
      if (isErr(provider)) return provider;
      return requestTokens(
        provider.value,
        { grant_type: "refresh_token", refresh_token: refreshToken },
        { sub },
      );
    },

    logoutUrl: async (idToken, { returnTo }) => {
      const provider = await getProvider();
      if (isErr(provider)) return provider;
      const { endSession } = provider.value;
      return ok(
        endSession === null
          ? null
          : withParams(endSession, {
              id_token_hint: idToken,
              client_id: cfg.clientId,
              post_logout_redirect_uri: returnTo,
            }),
      );
    },
  };
};

// ----------------------------------------------------------------------------
// 内部
// ----------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

/** 発行者の設定のうち、使うもの */
type Provider = {
  authorization: string;
  token: string;
  jwks: string;
  endSession: string | null;
  algorithms: JwsAlg[];
  /** 認可の応答に必ず iss を付けるか (RFC 9207) */
  sendsIss: boolean;
};

const PROVIDER_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;
const ALGS: JwsAlg[] = ["EdDSA", "ES256", "ES384", "RS256"];
const DESCRIPTION = "error_description";

const system = (message: string): Result<never, SystemError> =>
  err(new SystemError(`OIDC: ${message}`));
const auth = (message: string): Result<never, AuthError> =>
  err(new AuthError(`OIDC: ${message}`));

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string =>
  typeof v === "string" && v !== "";
const optionalString = (o: JsonObject, key: string): string | undefined => {
  const v = o[key];
  return typeof v === "string" ? v : undefined;
};

// 空の値どうしが一致して検証を通ることがないようにする
const isValidLogin = (login: OidcLogin): boolean =>
  isNonEmptyString(login.state) &&
  isNonEmptyString(login.nonce) &&
  isNonEmptyString(login.verifier);

// 取れた値だけを覚える。通信中の Promise は覚えない
// (Workers では、別のリクエストが始めた通信を待てないため)
const newCache = <T>(ttl: number, now: () => Date) => {
  let hit: { at: number; value: T } | null = null;
  return {
    get: (): T | null =>
      hit && now().getTime() - hit.at < ttl ? hit.value : null,
    set: (value: T): T => {
      hit = { at: now().getTime(), value };
      return value;
    },
  };
};

// 認可の応答を確かめ、code を取り出す。
// error を見るのは state と iss を確かめた後 (偽の応答を、発行者が断ったものとして扱わない)
const parseCallback = (
  params: URLSearchParams,
  expected: { state: string; issuer: string; requireIss: boolean },
): Result<string, OAuthError | AuthError> => {
  for (const name of ["state", "iss", "code", "error"])
    if (params.getAll(name).length > 1)
      return auth(`duplicate response parameter: ${name}`);

  if (params.get("state") !== expected.state) return auth("unexpected state");
  const iss = params.get("iss");
  if (iss === null ? expected.requireIss : iss !== expected.issuer)
    return auth("unexpected iss");

  const error = params.get("error");
  if (error !== null)
    return err(new OAuthError(error, params.get(DESCRIPTION) ?? undefined));
  const code = params.get("code");
  return code ? ok(code) : auth("missing code");
};

const withParams = (url: string, params: Record<string, string>): string => {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
};

// 32 バイトの乱数 (Base64URL で 43 文字。code_verifier の下限と同じ)
const randomString = (): string =>
  bytesToBase64url(crypto.getRandomValues(new Uint8Array(32)));

const codeChallenge = async (verifier: string): Promise<string> =>
  bytesToBase64url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );

// RFC 6749 2.3.1: id と secret は form-urlencoded にしてからつなぐ
const basicAuth = (id: string, secret: string): string =>
  `Basic ${btoa(`${formEncode(id)}:${formEncode(secret)}`)}`;
const formEncode = (v: string): string =>
  new URLSearchParams({ v }).toString().slice("v=".length);
