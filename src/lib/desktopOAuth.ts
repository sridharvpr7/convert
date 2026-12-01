// ============================================================
// CONVET PULSE — Windows Desktop Google OAuth PKCE Flow (RFC 8252)
// Direct Authorization Code Flow with PKCE S256 and Localhost Loopback.
// Authenticates into Firebase Auth using signInWithCredential().
// ============================================================

import type { User as FirebaseUser } from 'firebase/auth';

export const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface OAuthTokens {
  id_token: string;
  access_token: string;
}

export type DesktopOAuthEnv = Record<string, string | undefined>;

export interface DesktopTokenExchangeInput {
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface DesktopOAuthDeps {
  env?: DesktopOAuthEnv;
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  openUrl?: (url: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  authenticateFirebase?: (idToken: string, accessToken?: string) => Promise<FirebaseUser>;
}

/**
 * Returns the configured Google Desktop Client ID from environment variables.
 */
export function getGoogleDesktopClientId(env?: DesktopOAuthEnv): string {
  if (env) {
    const raw = env.VITE_GOOGLE_DESKTOP_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || '';
    return typeof raw === 'string' ? raw.trim() : '';
  }
  const viteRaw =
    import.meta.env &&
    (import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_ID || import.meta.env.VITE_GOOGLE_CLIENT_ID || '');
  return typeof viteRaw === 'string' ? viteRaw.trim() : '';
}

/**
 * Returns the configured Google Desktop Client Secret from environment variables.
 * Exclusively reads VITE_GOOGLE_DESKTOP_CLIENT_SECRET to prevent confidential Web OAuth secrets
 * from being used in desktop builds.
 */
export function getGoogleDesktopClientSecret(env?: DesktopOAuthEnv): string {
  if (env) {
    const raw = env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET || '';
    return typeof raw === 'string' ? raw.trim() : '';
  }
  const viteRaw =
    import.meta.env && typeof import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET === 'string'
      ? import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET
      : '';
  return viteRaw.trim();
}

/**
 * Validates that both the Google Desktop OAuth Client ID and Desktop Client Secret
 * are configured before starting the loopback listener or opening the system browser.
 */
export function validateDesktopOAuthConfig(config: {
  clientId: string;
  clientSecret: string;
}): void {
  if (!config.clientId.trim()) {
    throw new Error(
      'Google Desktop OAuth Client ID is not configured.\n' +
      'Please create a "Desktop app" OAuth Client ID in Google Cloud Console ' +
      'and configure VITE_GOOGLE_DESKTOP_CLIENT_ID.'
    );
  }

  if (!config.clientSecret.trim()) {
    throw new Error(
      'Google Desktop OAuth Client Secret is not configured.\n' +
      'Windows Google Sign-In requires VITE_GOOGLE_DESKTOP_CLIENT_SECRET from your Google Cloud "Desktop app" OAuth credential. ' +
      'Configure VITE_GOOGLE_DESKTOP_CLIENT_SECRET in GitHub Actions secrets or .env.local before building.'
    );
  }
}

/**
 * Encodes a buffer or array of bytes into a URL-safe Base64 string (no padding).
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Generates a cryptographically random, URL-safe string.
 */
export function generateRandomString(length = 64): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes).slice(0, length);
}

/**
 * Computes PKCE code_challenge from code_verifier using SHA-256.
 */
export async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

/**
 * Constructs the Google OAuth 2.0 authorization URL with PKCE S256 parameters.
 * Never includes client_secret in browser-facing URLs.
 */
export function buildGoogleAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  const authParams = new URLSearchParams({
    client_id: params.clientId.trim(),
    redirect_uri: params.redirectUri.trim(),
    response_type: 'code',
    scope: 'openid email profile',
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    state: params.state,
    prompt: 'select_account',
  });

  return `${GOOGLE_OAUTH_AUTH_URL}?${authParams.toString()}`;
}

/**
 * Constructs the application/x-www-form-urlencoded payload for Google's token endpoint.
 * Enforces presence of both Desktop Client ID and Desktop Client Secret.
 */
export function buildGoogleTokenExchangeParams(
  input: DesktopTokenExchangeInput
): URLSearchParams {
  validateDesktopOAuthConfig({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
  });

  if (!input.code.trim()) {
    throw new Error('Authorization code is missing for Google token exchange.');
  }
  if (!input.codeVerifier.trim()) {
    throw new Error('PKCE code_verifier is missing for Google token exchange.');
  }
  if (!input.redirectUri.trim()) {
    throw new Error('Redirect URI is missing for Google token exchange.');
  }

  return new URLSearchParams({
    client_id: input.clientId.trim(),
    client_secret: input.clientSecret.trim(),
    code: input.code,
    code_verifier: input.codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: input.redirectUri.trim(),
  });
}

/**
 * Builds the fetch URL and RequestInit for Google OAuth authorization code token exchange.
 */
export function buildGoogleTokenExchangeRequest(input: DesktopTokenExchangeInput): {
  url: string;
  init: RequestInit;
} {
  const tokenParams = buildGoogleTokenExchangeParams(input);
  return {
    url: GOOGLE_OAUTH_TOKEN_URL,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: tokenParams.toString(),
    },
  };
}

/**
 * Redacts the configured client secret if an upstream error message echoes it back.
 */
function redactSecret(message: string, clientSecret: string): string {
  if (!clientSecret) return message;
  return message.split(clientSecret).join('[REDACTED]');
}

/**
 * Executes direct desktop Google OAuth with PKCE S256 and localhost loopback.
 */
export async function loginWithGoogleDesktopPKCE(
  onStatus?: (status: string) => void,
  signal?: AbortSignal,
  deps?: DesktopOAuthDeps
): Promise<FirebaseUser> {
  const clientId = getGoogleDesktopClientId(deps?.env);
  const clientSecret = getGoogleDesktopClientSecret(deps?.env);

  // Validate configuration before opening loopback listener or launching external browser
  validateDesktopOAuthConfig({ clientId, clientSecret });

  onStatus?.('Preparing secure loopback listener...');

  // 1. Generate PKCE code_verifier and code_challenge
  const codeVerifier = generateRandomString(64);
  const codeChallenge = await generateCodeChallenge(codeVerifier);
  const state = generateRandomString(32);

  // 2. Start native Rust localhost loopback listener on ephemeral port
  const invoke =
    deps?.invoke ??
    (await import('@tauri-apps/api/core')).invoke;

  const prepared = await invoke<{ port: number }>('start_oauth_listener');
  const port = prepared.port;
  const redirectUri = `http://127.0.0.1:${port}`;

  if (signal?.aborted) {
    await invoke('cancel_oauth_listener').catch(() => {});
    throw new Error('Sign-in was cancelled.');
  }

  // 3. Construct Google OAuth 2.0 Authorization URL
  const authUrl = buildGoogleAuthorizationUrl({
    clientId,
    redirectUri,
    codeChallenge,
    state,
  });

  onStatus?.('Opening default browser for Google Sign-In...');

  // 4. Open authorization URL in user's default system browser (Chrome/Edge/Firefox)
  const openUrl =
    deps?.openUrl ??
    (await import('@tauri-apps/plugin-opener')).openUrl;
  await openUrl(authUrl);

  onStatus?.('Waiting for Google Sign-In completion in your browser...');

  // Listen for abort signal while waiting
  const abortHandler = () => {
    invoke('cancel_oauth_listener').catch(() => {});
  };
  signal?.addEventListener('abort', abortHandler, { once: true });

  let callbackResult: { code: string; state: string };
  try {
    // 5. Await the loopback callback with timeout
    callbackResult = await invoke<{ code: string; state: string }>('wait_for_oauth_callback', {
      expectedState: state,
      timeoutSeconds: 120,
    });
  } catch (err) {
    await invoke('cancel_oauth_listener').catch(() => {});
    if (signal?.aborted) {
      throw new Error('Sign-in was cancelled.');
    }
    throw err;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
  }

  // 6. Double-check CSRF state
  if (callbackResult.state !== state) {
    throw new Error('OAuth state mismatch: Possible cross-site request forgery attempt.');
  }

  onStatus?.('Exchanging authorization code...');

  // 7. Exchange authorization code for Google ID token and Access token
  const { url: tokenUrl, init: tokenInit } = buildGoogleTokenExchangeRequest({
    clientId,
    clientSecret,
    code: callbackResult.code,
    codeVerifier,
    redirectUri,
  });

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const tokenRes = await fetchImpl(tokenUrl, tokenInit);

  if (!tokenRes.ok) {
    const errorData = await tokenRes.json().catch(() => ({}));
    const rawDesc =
      typeof errorData.error_description === 'string' && errorData.error_description
        ? errorData.error_description
        : typeof errorData.error === 'string' && errorData.error
          ? errorData.error
          : 'Token exchange failed';
    const desc = redactSecret(rawDesc, clientSecret);
    if (desc.includes('client_secret is missing')) {
      throw new Error(
        'Google token exchange error: client_secret is missing. ' +
        'Please ensure VITE_GOOGLE_DESKTOP_CLIENT_SECRET is configured in GitHub Actions secrets or .env.local.'
      );
    }
    throw new Error(`Google token exchange error: ${desc}`);
  }

  const tokens = (await tokenRes.json()) as OAuthTokens;
  if (!tokens.id_token) {
    throw new Error('Google did not return an ID token in response.');
  }

  onStatus?.('Finalizing Firebase desktop session...');

  // 8. Authenticate into Firebase with GoogleAuthProvider.credential
  if (deps?.authenticateFirebase) {
    return deps.authenticateFirebase(tokens.id_token, tokens.access_token);
  }

  const [{ GoogleAuthProvider, signInWithCredential }, { requireFirebaseAuth }] = await Promise.all([
    import('firebase/auth'),
    import('./firebase'),
  ]);
  const auth = requireFirebaseAuth();
  const credential = GoogleAuthProvider.credential(tokens.id_token, tokens.access_token);
  const userCredential = await signInWithCredential(auth, credential);

  return userCredential.user;
}

/**
 * Cancels any active desktop OAuth loopback listener.
 */
export async function cancelDesktopOAuth(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_oauth_listener');
  } catch {
    // safe ignore
  }
}
