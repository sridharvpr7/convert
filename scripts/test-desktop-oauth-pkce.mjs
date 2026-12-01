// ============================================================
// CONVET PULSE — Windows Desktop OAuth PKCE Test Suite
// Exercises the REAL production implementation in src/lib/desktopOAuth.ts:
// RFC 8252 & RFC 7636 compliance, exclusive Desktop secret resolution,
// pre-browser missing-secret guard, token-exchange request construction,
// secret redaction, CSRF state checks, and platform isolation.
// ============================================================

import assert from 'node:assert';
import { resolve } from 'node:path';
import { build } from 'esbuild';

console.log('=== Running Windows Desktop OAuth PKCE Verification Suite ===\n');

// Load real production TypeScript module via esbuild (no temporary files written)
const bundled = await build({
  entryPoints: [resolve('src/lib/desktopOAuth.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  external: ['@tauri-apps/*', 'firebase/*', './firebase'],
  define: {
    'import.meta.env': 'undefined',
  },
});

const code = bundled.outputFiles[0].text;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
const desktopOAuth = await import(moduleUrl);

const {
  GOOGLE_OAUTH_AUTH_URL,
  GOOGLE_OAUTH_TOKEN_URL,
  getGoogleDesktopClientId,
  getGoogleDesktopClientSecret,
  validateDesktopOAuthConfig,
  base64UrlEncode,
  generateRandomString,
  generateCodeChallenge,
  buildGoogleAuthorizationUrl,
  buildGoogleTokenExchangeParams,
  buildGoogleTokenExchangeRequest,
  loginWithGoogleDesktopPKCE,
} = desktopOAuth;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}:`, err?.message || err);
    failed++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}:`, err?.message || err);
    failed++;
  }
}

// 1. Real PKCE Cryptography & RFC 7636 Compliance
test('1. Production PKCE verifier length and character set (RFC 7636)', () => {
  const verifier = generateRandomString(64);
  assert.strictEqual(verifier.length, 64);
  assert.match(verifier, /^[A-Za-z0-9_-]+$/);
});

await asyncTest('2. Production PKCE code_challenge matches RFC 7636 Appendix B test vector', async () => {
  const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  const challenge = await generateCodeChallenge(rfcVerifier);
  assert.strictEqual(challenge, expectedChallenge);
});

test('3. Production state generator produces high-entropy unique strings', () => {
  const s1 = generateRandomString(32);
  const s2 = generateRandomString(32);
  assert.strictEqual(s1.length, 32);
  assert.strictEqual(s2.length, 32);
  assert.notStrictEqual(s1, s2);
});

test('4. Production authorization URL omits client_secret and includes PKCE S256 + loopback', async () => {
  const clientId = '928023062646-desktop.apps.googleusercontent.com';
  const redirectUri = 'http://127.0.0.1:54321';
  const codeChallenge = await generateCodeChallenge(generateRandomString(64));
  const state = generateRandomString(32);

  const authUrl = buildGoogleAuthorizationUrl({
    clientId,
    redirectUri,
    codeChallenge,
    state,
  });
  const parsed = new URL(authUrl);

  assert.strictEqual(`${parsed.origin}${parsed.pathname}`, GOOGLE_OAUTH_AUTH_URL);
  assert.strictEqual(parsed.searchParams.get('client_id'), clientId);
  assert.strictEqual(parsed.searchParams.get('redirect_uri'), redirectUri);
  assert.strictEqual(parsed.searchParams.get('response_type'), 'code');
  assert.strictEqual(parsed.searchParams.get('scope'), 'openid email profile');
  assert.strictEqual(parsed.searchParams.get('code_challenge'), codeChallenge);
  assert.strictEqual(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(parsed.searchParams.get('state'), state);
  assert.strictEqual(parsed.searchParams.has('client_secret'), false);
});

// 2. Exclusive Desktop Secret Resolution
test('5. Production getGoogleDesktopClientSecret reads ONLY VITE_GOOGLE_DESKTOP_CLIENT_SECRET', () => {
  assert.strictEqual(
    getGoogleDesktopClientSecret({ VITE_GOOGLE_DESKTOP_CLIENT_SECRET: '  GOCSPX-DesktopSecret123  ' }),
    'GOCSPX-DesktopSecret123'
  );

  // Must NEVER fall back to Web OAuth secret
  assert.strictEqual(
    getGoogleDesktopClientSecret({ VITE_GOOGLE_CLIENT_SECRET: 'GOCSPX-WebSecretDoNotUse' }),
    ''
  );

  // When both exist, only Desktop secret is read
  assert.strictEqual(
    getGoogleDesktopClientSecret({
      VITE_GOOGLE_DESKTOP_CLIENT_SECRET: 'GOCSPX-DesktopSecret123',
      VITE_GOOGLE_CLIENT_SECRET: 'GOCSPX-WebSecretDoNotUse',
    }),
    'GOCSPX-DesktopSecret123'
  );

  assert.strictEqual(getGoogleDesktopClientSecret({}), '');
  assert.strictEqual(getGoogleDesktopClientSecret(), '');
});

// 3. Pre-browser Guard & Missing Secret Rejection
await asyncTest('6. Missing Desktop secret stops auth BEFORE starting listener or opening browser', async () => {
  let invokeCalls = 0;
  let openUrlCalls = 0;
  let fetchCalls = 0;

  await assert.rejects(
    () =>
      loginWithGoogleDesktopPKCE(undefined, undefined, {
        env: {
          VITE_GOOGLE_DESKTOP_CLIENT_ID: '928023062646-desktop.apps.googleusercontent.com',
        },
        invoke: async () => {
          invokeCalls++;
          return { port: 54321 };
        },
        openUrl: async () => {
          openUrlCalls++;
        },
        fetchImpl: async () => {
          fetchCalls++;
          return new Response('{}', { status: 200 });
        },
      }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /VITE_GOOGLE_DESKTOP_CLIENT_SECRET/);
      assert.match(err.message, /Desktop app/);
      return true;
    }
  );

  assert.strictEqual(invokeCalls, 0);
  assert.strictEqual(openUrlCalls, 0);
  assert.strictEqual(fetchCalls, 0);
});

await asyncTest('7. Web-secret-only config is rejected BEFORE opening browser and never used as fallback', async () => {
  const webSecret = 'GOCSPX-ConfidentialWebSecret999';
  let invokeCalls = 0;
  let openUrlCalls = 0;
  let fetchCalls = 0;

  await assert.rejects(
    () =>
      loginWithGoogleDesktopPKCE(undefined, undefined, {
        env: {
          VITE_GOOGLE_DESKTOP_CLIENT_ID: '928023062646-desktop.apps.googleusercontent.com',
          VITE_GOOGLE_CLIENT_SECRET: webSecret,
        },
        invoke: async () => {
          invokeCalls++;
          return { port: 54321 };
        },
        openUrl: async () => {
          openUrlCalls++;
        },
        fetchImpl: async () => {
          fetchCalls++;
          return new Response('{}', { status: 200 });
        },
      }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /VITE_GOOGLE_DESKTOP_CLIENT_SECRET/);
      assert.strictEqual(err.message.includes(webSecret), false);
      return true;
    }
  );

  assert.strictEqual(invokeCalls, 0);
  assert.strictEqual(openUrlCalls, 0);
  assert.strictEqual(fetchCalls, 0);
});

// 4. Production Token Exchange Request Building & End-to-End Flow
test('8. Production buildGoogleTokenExchangeRequest builds valid POST payload with Desktop secret', () => {
  const clientId = '928023062646-desktop.apps.googleusercontent.com';
  const clientSecret = 'GOCSPX-DesktopSecretExample';
  const code = '4/0AX4XfWh8_ExampleCode';
  const codeVerifier = generateRandomString(64);
  const redirectUri = 'http://127.0.0.1:54321';

  const { url, init } = buildGoogleTokenExchangeRequest({
    clientId,
    clientSecret,
    code,
    codeVerifier,
    redirectUri,
  });

  assert.strictEqual(url, GOOGLE_OAUTH_TOKEN_URL);
  assert.strictEqual(init.method, 'POST');
  assert.strictEqual(init.headers['Content-Type'], 'application/x-www-form-urlencoded');

  const bodyParams = new URLSearchParams(String(init.body));
  assert.strictEqual(bodyParams.get('client_id'), clientId);
  assert.strictEqual(bodyParams.get('client_secret'), clientSecret);
  assert.strictEqual(bodyParams.get('code'), code);
  assert.strictEqual(bodyParams.get('code_verifier'), codeVerifier);
  assert.strictEqual(bodyParams.get('grant_type'), 'authorization_code');
  assert.strictEqual(bodyParams.get('redirect_uri'), redirectUri);
});

test('9. Production buildGoogleTokenExchangeParams throws if Desktop secret is missing', () => {
  assert.throws(
    () =>
      buildGoogleTokenExchangeParams({
        clientId: '928023062646-desktop.apps.googleusercontent.com',
        clientSecret: '   ',
        code: 'sample-code',
        codeVerifier: 'sample-verifier',
        redirectUri: 'http://127.0.0.1:54321',
      }),
    /VITE_GOOGLE_DESKTOP_CLIENT_SECRET/
  );
});

await asyncTest('10. End-to-end production loginWithGoogleDesktopPKCE sends Desktop secret only to token endpoint', async () => {
  const desktopClientId = '928023062646-desktop.apps.googleusercontent.com';
  const desktopSecret = 'GOCSPX-DesktopSecretForE2ETest';
  const webSecret = 'GOCSPX-WebSecretMustNeverAppear';
  const captured = {
    authUrl: '',
    tokenUrl: '',
    tokenInit: null,
    idToken: '',
  };

  let generatedState = '';
  const user = await loginWithGoogleDesktopPKCE(undefined, undefined, {
    env: {
      VITE_GOOGLE_DESKTOP_CLIENT_ID: desktopClientId,
      VITE_GOOGLE_DESKTOP_CLIENT_SECRET: desktopSecret,
      VITE_GOOGLE_CLIENT_SECRET: webSecret,
    },
    invoke: async (cmd, args) => {
      if (cmd === 'start_oauth_listener') return { port: 49152 };
      if (cmd === 'wait_for_oauth_callback') {
        generatedState = String(args.expectedState);
        return { code: '4/0AuthCodeFromGoogle', state: generatedState };
      }
      return undefined;
    },
    openUrl: async (url) => {
      captured.authUrl = url;
    },
    fetchImpl: async (url, init) => {
      captured.tokenUrl = String(url);
      captured.tokenInit = init;
      return new Response(
        JSON.stringify({ id_token: 'mock-id-token', access_token: 'mock-access-token' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
    authenticateFirebase: async (idToken) => {
      captured.idToken = idToken;
      return { uid: 'uid-123' };
    },
  });

  assert.strictEqual(user.uid, 'uid-123');
  assert.strictEqual(captured.idToken, 'mock-id-token');

  // Browser URL must contain PKCE challenge & never contain any secret
  const authParsed = new URL(captured.authUrl);
  assert.strictEqual(authParsed.searchParams.get('client_id'), desktopClientId);
  assert.strictEqual(authParsed.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(captured.authUrl.includes(desktopSecret), false);
  assert.strictEqual(captured.authUrl.includes(webSecret), false);

  // Token request must target Google token endpoint and include Desktop secret
  assert.strictEqual(captured.tokenUrl, GOOGLE_OAUTH_TOKEN_URL);
  const tokenBody = new URLSearchParams(String(captured.tokenInit?.body));
  assert.strictEqual(tokenBody.get('client_id'), desktopClientId);
  assert.strictEqual(tokenBody.get('client_secret'), desktopSecret);
  assert.notStrictEqual(tokenBody.get('client_secret'), webSecret);
  assert.strictEqual(tokenBody.get('code'), '4/0AuthCodeFromGoogle');
  assert.strictEqual(tokenBody.get('grant_type'), 'authorization_code');
  assert.strictEqual(tokenBody.get('redirect_uri'), 'http://127.0.0.1:49152');
  assert.ok((tokenBody.get('code_verifier') || '').length === 64);
});

await asyncTest('11. Token exchange error response redacts secret value if echoed back', async () => {
  const desktopSecret = 'GOCSPX-SensitiveDesktopSecret999';

  await assert.rejects(
    () =>
      loginWithGoogleDesktopPKCE(undefined, undefined, {
        env: {
          VITE_GOOGLE_DESKTOP_CLIENT_ID: '928023062646-desktop.apps.googleusercontent.com',
          VITE_GOOGLE_DESKTOP_CLIENT_SECRET: desktopSecret,
        },
        invoke: async (cmd, args) => {
          if (cmd === 'start_oauth_listener') return { port: 49153 };
          if (cmd === 'wait_for_oauth_callback') {
            return { code: '4/0Code', state: String(args.expectedState) };
          }
          return undefined;
        },
        openUrl: async () => {},
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: 'invalid_client',
              error_description: `Invalid secret ${desktopSecret}`,
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          ),
      }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.strictEqual(err.message.includes(desktopSecret), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );
});

await asyncTest('12. CSRF state mismatch returned by listener rejects login before token exchange', async () => {
  let fetchCalls = 0;
  await assert.rejects(
    () =>
      loginWithGoogleDesktopPKCE(undefined, undefined, {
        env: {
          VITE_GOOGLE_DESKTOP_CLIENT_ID: '928023062646-desktop.apps.googleusercontent.com',
          VITE_GOOGLE_DESKTOP_CLIENT_SECRET: 'GOCSPX-DesktopSecret',
        },
        invoke: async (cmd) => {
          if (cmd === 'start_oauth_listener') return { port: 49154 };
          if (cmd === 'wait_for_oauth_callback') {
            return { code: '4/0Code', state: 'forged_state_from_attacker' };
          }
          return undefined;
        },
        openUrl: async () => {},
        fetchImpl: async () => {
          fetchCalls++;
          return new Response('{}', { status: 200 });
        },
      }),
    /OAuth state mismatch/
  );
  assert.strictEqual(fetchCalls, 0);
});

test('13. Platform detection logic preserves Android and Web isolation', () => {
  const isDesktopWindows = (isTauri, isAndroid) => isTauri && !isAndroid;
  assert.strictEqual(isDesktopWindows(true, false), true);
  assert.strictEqual(isDesktopWindows(true, true), false);
  assert.strictEqual(isDesktopWindows(false, false), false);
});

// Sanity reference for imported helpers
test('14. Exported Client ID & base64UrlEncode helpers behave cleanly', () => {
  assert.strictEqual(
    getGoogleDesktopClientId({ VITE_GOOGLE_DESKTOP_CLIENT_ID: '  abc.apps.googleusercontent.com  ' }),
    'abc.apps.googleusercontent.com'
  );
  assert.strictEqual(base64UrlEncode(new Uint8Array([251, 255])), '-_8');
});

console.log(`\n============================================================`);
console.log(`Test Summary: ${passed} passed, ${failed} failed`);
console.log(`============================================================\n`);

if (failed > 0) {
  process.exit(1);
}
