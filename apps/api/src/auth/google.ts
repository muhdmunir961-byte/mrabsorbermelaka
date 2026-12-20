import { createRemoteJWKSet, jwtVerify } from 'jose';
import { env } from '../env.js';
import { conflict } from '../errors.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
  nonce: string | null;
}

export function googleConfigured(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI);
}

export function requireGoogleConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  if (!googleConfigured()) {
    throw conflict('Google login belum dikonfigurasi pada pelayan ini.');
  }
  return {
    clientId: env.GOOGLE_CLIENT_ID as string,
    clientSecret: env.GOOGLE_CLIENT_SECRET as string,
    redirectUri: env.GOOGLE_REDIRECT_URI as string,
  };
}

export function buildGoogleAuthUrl(state: string, nonce: string): string {
  const { clientId, redirectUri } = requireGoogleConfig();
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export function isEmailAllowed(email: string): boolean {
  const [local, domainRaw] = email.split('@');
  const domain = domainRaw?.toLowerCase() ?? '';
  if (!local || !domain || email.split('@').length !== 2) return false;
  if (env.GOOGLE_ALLOWED_DOMAINS.length === 0) return true;
  return env.GOOGLE_ALLOWED_DOMAINS.includes(domain);
}

/**
 * Exchange the authorization code and verify the returned OIDC ID token.
 * The nonce check is done by the caller against the signed state cookie.
 */
export async function exchangeGoogleCode(code: string): Promise<GoogleIdentity> {
  const { clientId, clientSecret, redirectUri } = requireGoogleConfig();

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const payload = (await response.json().catch(() => null)) as {
    id_token?: unknown;
    error?: unknown;
  } | null;
  if (!response.ok || typeof payload?.id_token !== 'string') {
    throw conflict('Pengesahan Google gagal. Sila cuba lagi.');
  }

  const { payload: claims } = await jwtVerify(payload.id_token, GOOGLE_JWKS, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: clientId,
  });

  const sub = typeof claims.sub === 'string' ? claims.sub : null;
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null;
  const emailVerified = claims.email_verified === true;
  if (!sub || !email || !emailVerified) {
    throw conflict('Akaun Google perlu mempunyai e-mel yang disahkan.');
  }
  if (!isEmailAllowed(email)) {
    throw conflict('Domain e-mel akaun Google ini tidak dibenarkan.');
  }

  return {
    sub,
    email,
    name: typeof claims.name === 'string' ? claims.name : null,
    nonce: typeof claims.nonce === 'string' ? claims.nonce : null,
  };
}
