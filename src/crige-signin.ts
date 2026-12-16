/**
 * Sign in with Crige (Crige's "Crige sign-in for your App" contract).
 *
 * Every request that reaches the app carries a `CRIGE-Identity` header, a short-lived ES256 JWT
 * signed by Crige. It is accepted only with issuer https://accounts.crige.com, a valid `exp`,
 * a non-empty `sub`, and the audience exactly `app.<CRIGE_APP_ID>`.
 */
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify } from "jose";

const ISSUER = "https://accounts.crige.com";
const remoteKeys = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));

type KeySource = Parameters<typeof jwtVerify>[1];

/** Test hook: lets local tests verify against their own keys. Production uses Crige's keys. */
let keySource: KeySource = remoteKeys;
export function setKeySourceForTests(k: KeySource) {
  keySource = k;
}

export type Identity = { sub: string; email: string; name: string };

/**
 * Local development only: DEV_LOCAL_JWKS (a JWKS as JSON) replaces Crige's keys, and only when
 * the request is addressed to this computer. A deployed Worker is never reached as localhost.
 */
function keysFor(request: Request, devJwks: string | undefined): KeySource {
  const host = new URL(request.url).hostname;
  if (devJwks && (host === "127.0.0.1" || host === "localhost")) {
    return createLocalJWKSet(JSON.parse(devJwks));
  }
  return keySource;
}

export async function crigeIdentity(
  request: Request,
  appId: string | undefined,
  devJwks?: string,
): Promise<Identity | null> {
  const id = (appId ?? "").trim();
  if (!id) return null;
  const token = request.headers.get("crige-identity");
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, keysFor(request, devJwks), {
      issuer: ISSUER,
      audience: `app.${id}`,
      algorithms: ["ES256"],
      requiredClaims: ["exp", "sub"],
    });
    // jose also accepts a list of audiences containing ours; the contract says exactly ours.
    if (payload.aud !== `app.${id}`) return null;
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    return {
      sub: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      name: typeof payload.name === "string" ? payload.name : "",
    };
  } catch {
    return null;
  }
}
