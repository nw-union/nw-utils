import { beforeAll, describe, expect, it } from "bun:test";
import { AuthError } from "../../error.js";
import { isErr, type Result } from "../rslt/index.js";
import {
  type Jwks,
  type JwsAlg,
  type JwtPayload,
  signJwt,
  verifyJwt,
} from "./index.js";

const NOW = Math.floor(Date.now() / 1000);

const unwrap = <T, E>(r: Result<T, E>): T => {
  if (isErr(r))
    throw new Error(`expected Success but got Failure: ${String(r.error)}`);
  return r.value;
};

const errMessage = <T>(r: Result<T, AuthError>): string => {
  if (!isErr(r)) throw new Error("expected Failure but got Success");
  expect(r.error.code).toBe("Auth Error");
  return r.error.message;
};

const genParams: Record<
  JwsAlg,
  RsaHashedKeyGenParams | EcKeyGenParams | Algorithm
> = {
  EdDSA: { name: "Ed25519" },
  ES256: { name: "ECDSA", namedCurve: "P-256" },
  ES384: { name: "ECDSA", namedCurve: "P-384" },
  RS256: {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
};

const genKey = async (alg: JwsAlg, kid: string) => {
  const pair = (await crypto.subtle.generateKey(genParams[alg], true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    privateKey: pair.privateKey,
    jwk: { ...jwk, kty: jwk.kty ?? "", kid, alg },
  };
};

const payload = (extra: JwtPayload = {}): JwtPayload => ({
  iss: "https://issuer.example",
  aud: "https://api.example",
  sub: "user1",
  iat: NOW,
  exp: NOW + 3600,
  ...extra,
});

describe("verifyJwt: アルゴリズム", () => {
  for (const alg of ["EdDSA", "ES256", "ES384", "RS256"] as const) {
    it(`${alg} の署名を検証できる`, async () => {
      const { privateKey, jwk } = await genKey(alg, "k1");
      const token = await signJwt(payload(), privateKey, { alg, kid: "k1" });
      const r = unwrap(await verifyJwt(token, { keys: [jwk] }));
      expect(r.payload.sub).toBe("user1");
      expect(r.header).toEqual({ typ: "JWT", alg, kid: "k1" });
    });
  }
});

describe("verifyJwt: EdDSA", () => {
  let key: Awaited<ReturnType<typeof genKey>>;
  let other: Awaited<ReturnType<typeof genKey>>;
  let jwks: Jwks;

  beforeAll(async () => {
    key = await genKey("EdDSA", "k1");
    other = await genKey("EdDSA", "k2");
    jwks = { keys: [other.jwk, key.jwk] };
  });

  const opts = {
    issuer: "https://issuer.example",
    audience: "https://api.example",
    typ: "at+jwt",
    requiredClaims: ["exp", "sub"],
  };
  const sign = (p: JwtPayload = payload(), typ = "at+jwt", kid = "k1") =>
    signJwt(p, key.privateKey, { alg: "EdDSA", kid, typ });

  it("すべての条件を満たせば Success", async () => {
    const r = unwrap(await verifyJwt(await sign(), jwks, opts));
    expect(r.payload).toEqual(payload());
  });

  it("typ は大文字小文字と application/ を無視する", async () => {
    unwrap(
      await verifyJwt(await sign(payload(), "application/AT+JWT"), jwks, opts),
    );
  });

  it("aud が配列でも, 期待値を含めばよい", async () => {
    const p = payload({
      aud: ["https://other.example", "https://api.example"],
    });
    unwrap(await verifyJwt(await sign(p), jwks, opts));
  });

  it("kid がなければ, 合う鍵を順に試す", async () => {
    const token = await signJwt(payload(), key.privateKey, { alg: "EdDSA" });
    unwrap(await verifyJwt(token, jwks));
  });

  it("clockTolerance の範囲なら期限切れでも通す", async () => {
    const p = payload({ exp: NOW - 5 });
    unwrap(
      await verifyJwt(await sign(p), jwks, { ...opts, clockTolerance: 30 }),
    );
  });

  it.each([
    ["期限切れ", () => sign(payload({ exp: NOW - 10 })), "expired"],
    ["exp ちょうど", () => sign(payload({ exp: NOW - 1 })), "expired"],
    ["nbf より前", () => sign(payload({ nbf: NOW + 60 })), "not yet valid"],
    ["exp が数値でない", () => sign(payload({ exp: "x" as never })), "exp"],
    ["typ が違う", () => sign(payload(), "JWT"), "typ"],
    ["iss が違う", () => sign(payload({ iss: "https://evil.example" })), "iss"],
    ["aud が違う", () => sign(payload({ aud: "https://evil.example" })), "aud"],
    ["sub がない", () => sign(payload({ sub: undefined })), "sub"],
    [
      "kid が JWKS にない",
      () => sign(payload(), "at+jwt", "k9"),
      "no matching key",
    ],
  ])("拒否する: %s", async (_, make, msg) => {
    expect(errMessage(await verifyJwt(await make(), jwks, opts))).toContain(
      msg,
    );
  });

  it("別の鍵の署名は拒否する", async () => {
    const token = await signJwt(payload(), other.privateKey, {
      alg: "EdDSA",
      kid: "k1",
    });
    expect(errMessage(await verifyJwt(token, jwks))).toContain("signature");
  });

  it("ペイロードを書き換えたら拒否する", async () => {
    const [h, , s] = (await sign()).split(".");
    const forged = btoa(JSON.stringify(payload({ sub: "admin" })))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(errMessage(await verifyJwt(`${h}.${forged}.${s}`, jwks))).toContain(
      "signature",
    );
  });

  it("alg: none は拒否する", async () => {
    const enc = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, "");
    const token = `${enc({ alg: "none" })}.${enc(payload())}.`;
    expect(errMessage(await verifyJwt(token, jwks))).toContain("alg");
  });

  it("algorithms にない alg は拒否する", async () => {
    const r = await verifyJwt(await sign(), jwks, { algorithms: ["RS256"] });
    expect(errMessage(r)).toContain("not allowed");
  });

  it("鍵の alg が違えば使わない", async () => {
    const r = await verifyJwt(await sign(), {
      keys: [{ ...key.jwk, alg: "ES256" }],
    });
    expect(errMessage(r)).toContain("no matching key");
  });

  it.each(["not-a-jwt", "a.b", "a.b.c.d", "!!.e30.", "e30.e30.AA"])(
    "JWT でない文字列は拒否する: %p",
    async (token) => {
      errMessage(await verifyJwt(token, jwks));
    },
  );
});
