// Codefill — Background Service Worker
// Inbox OAuth + API polling + email parsing + message routing

// ============================================================
// CONFIG
// ============================================================
const GOOGLE_CLIENT_ID = '52425761794-hscs6mnmcl10lt132qr62520ob07sc6c.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = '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';
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/userinfo.email'
].join(' ');
// Set this to your Microsoft Entra app client ID to enable Outlook/Microsoft 365 inboxes.
const MICROSOFT_CLIENT_ID = 'a2a86eb1-9cfd-4436-bafe-6a16ef72af76';
const MICROSOFT_SCOPES = [
  'offline_access',
  'Mail.Read',
  'User.Read'
].join(' ');
const REDIRECT_URL = chrome.identity.getRedirectURL();
const GMAIL_API = 'https://www.googleapis.com/gmail/v1/users/me';
const USERINFO_API = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MICROSOFT_AUTHORIZE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MICROSOFT_GRAPH_API = 'https://graph.microsoft.com/v1.0';
const CONNECTED_ACCOUNTS_STORAGE_KEY = 'connected_accounts';
const LEGACY_GMAIL_STORAGE_KEY = 'gmail_accounts';
const TOKEN_VAULT_DB_NAME = 'codefill_token_vault';
const TOKEN_VAULT_STORE_NAME = 'crypto_keys';
const TOKEN_VAULT_KEY_ID = 'account_token_key';
const OTP_KEYWORDS = [
  'verification code', 'login code', 'security code', 'temporary code',
  'one-time code', 'passcode', 'confirmation code', 'verification',
  'verify', 'otp', 'pin', 'token', 'code', 'temporary', 'confirm',
  'magic link'
];
const STRONG_VERIFICATION_KEYWORDS = [
  'verification code', 'login code', 'security code', 'temporary code',
  'one-time code', 'passcode', 'confirmation code', 'otp', 'pin',
  'magic link', 'sign in', 'login to', 'confirm your identity',
  'use this code', 'enter this code', 'sent you a code', 'we sent a code'
];
const VERIFICATION_LINK_KEYWORDS = [
  'verify your email', 'verify email', 'verify your account',
  'confirm your email', 'confirm email', 'confirm your account',
  'activate your account', 'activate account',
  'complete your registration', 'complete registration',
  'complete sign', 'finish signing', 'finish sign',
  'magic link', 'sign in link', 'login link', 'sign-in link',
  'click the link', 'click the button', 'click here to verify',
  'click here to confirm', 'click below', 'tap the link',
  'tap the button', 'use this link', 'open this link'
];
const VERIFICATION_LINK_BUTTON_PATTERNS = [
  /verify\s*(my|your)?\s*(email|account|identity)/i,
  /confirm\s*(my|your)?\s*(email|account|identity)/i,
  /activate\s*(my|your)?\s*account/i,
  /complete\s*(sign|registration|setup)/i,
  /sign\s*in/i,
  /log\s*in/i,
  /magic\s*link/i,
  /click\s*here/i,
  /verify\s*now/i,
  /confirm\s*now/i,
  /continue/i,
  /yes,?\s*this\s*(is|was)\s*me/i,
  /approve\s*sign/i,
  /get\s*started/i
];
const WEAK_VERIFICATION_KEYWORDS = [
  'verification', 'verify', 'token', 'code', 'temporary', 'confirm',
  'expires', 'expire', 'minutes', 'email address'
];
const MESSAGE_BRAND_STOPWORDS = new Set([
  'the', 'and', 'with', 'from', 'team', 'support', 'account', 'accounts',
  'security', 'verify', 'verification', 'code', 'codes', 'login', 'sign',
  'mail', 'email', 'noreply', 'no', 'reply', 'notify', 'notification',
  'notifications', 'updates', 'update', 'messages', 'message', 'help',
  'service', 'services', 'system', 'admin', 'portal', 'careers', 'career',
  'jobs', 'job', 'welcome', 'confirm', 'temporary', 'info', 'news',
  'promo', 'promotion', 'promotions', 'offers', 'offer', 'plus', 'gold',
  'microsoft', 'google', 'gmail', 'outlook'
]);
const ALPHA_CODE_FALSE_POSITIVES = new Set([
  'login', 'magic', 'click', 'email', 'notion', 'google', 'verify',
  'signin', 'signon', 'continue', 'account', 'secure', 'security',
  'password', 'support', 'thanks', 'hello', 'team', 'apple', 'microsoft'
]);
const SITE_TOKEN_STOPWORDS = new Set([
  'www', 'app', 'apps', 'auth', 'login', 'signin', 'sign', 'account',
  'accounts', 'dashboard', 'home', 'web', 'mail', 'beta', 'staging',
  'prod', 'test', 'admin', 'support', 'help', 'docs', 'com', 'net',
  'org', 'io', 'co', 'ai', 'dev', 'so', 'enter', 'verification',
  'verify', 'code', 'security', 'temporary', 'continue', 'welcome',
  'password', 'magic'
]);

const POLL_INTERVALS_MS = [
  2000, 3000, 5000, 8000, 13000, 21000, 30000
];
const POLL_TIMEOUT = 8 * 60 * 1000; // 8 minutes total
const MAX_RETRY = 3;
const SEEN_MESSAGE_CACHE_LIMIT = 250;
const STATS_STORAGE_KEY = 'lifetime_stats';
const EXTENSION_ENABLED_STORAGE_KEY = 'extension_enabled';
const AUTH_NOTICE_STORAGE_KEY = 'auth_notice';
const ESTIMATED_SECONDS_SAVED_PER_FILL = 22;
const ESTIMATED_TAB_SWITCHES_PER_FILL = 2;
const ESTIMATED_INBOX_OPENS_PER_FILL = 1;
const AUTH_CANCEL_SUPPRESSION_MS = 10 * 60 * 1000;
const MAX_CONNECTED_ACCOUNTS = 5;
const PROVIDER_GOOGLE = 'google';
const PROVIDER_MICROSOFT = 'microsoft';
const AUTO_OPEN_LINK_MIN_TOTAL_SCORE = 165;
const AUTO_OPEN_LINK_MIN_SITE_SCORE = 35;
const ACCESS_TOKEN_EXPIRY_SKEW_MS = 60 * 1000;
const MAX_REFRESH_FAILURES = 3;            // Only remove account after 3 consecutive failures
const REFRESH_FAILURE_WINDOW_MS = 30 * 60 * 1000; // Reset failure counter after 30 min of success

// ============================================================
// STATE
// ============================================================
const activePorts = new Map(); // tabId -> port
const pollTimers = new Map();  // tabId -> timeoutId
const pollStates = new Map();  // tabId -> poll session data
const pendingFillResults = new Map(); // tabId -> last delivered OTP candidate awaiting page confirmation
const refreshPromises = new Map(); // accountKey -> refresh promise
const refreshFailureCounts = new Map(); // accountKey -> { count, firstFailure }
let authFlowPromise = null;
let authSuppressedUntil = 0;
let tokenVaultKeyPromise = null;

function isAuthCancellationError(error) {
  const message = error?.message || '';
  return message.includes('User interaction required')
    || message.includes('The user did not approve')
    || message.includes('The user closed the window')
    || message.includes('Authorization page could not be loaded')
    || message.includes('User cancelled')
    || message.includes('canceled')
    || message.includes('cancelled');
}

async function getExtensionEnabled() {
  const data = await chrome.storage.local.get(EXTENSION_ENABLED_STORAGE_KEY);
  return data[EXTENSION_ENABLED_STORAGE_KEY] !== false;
}

async function setExtensionEnabled(enabled) {
  await chrome.storage.local.set({ [EXTENSION_ENABLED_STORAGE_KEY]: Boolean(enabled) });

  if (!enabled) {
    for (const tabId of [...pollTimers.keys()]) {
      stopPolling(tabId);
    }
  }

  updatePopupBadge('');
  return Boolean(enabled);
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function openTokenVaultDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(TOKEN_VAULT_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TOKEN_VAULT_STORE_NAME)) {
        db.createObjectStore(TOKEN_VAULT_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open token vault'));
  });
}

async function getTokenVaultKey() {
  if (!tokenVaultKeyPromise) {
    tokenVaultKeyPromise = (async () => {
      const db = await openTokenVaultDb();
      try {
        const readTx = db.transaction(TOKEN_VAULT_STORE_NAME, 'readonly');
        const store = readTx.objectStore(TOKEN_VAULT_STORE_NAME);
        let key = await idbRequest(store.get(TOKEN_VAULT_KEY_ID));

        if (!key) {
          key = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
          );
          const writeTx = db.transaction(TOKEN_VAULT_STORE_NAME, 'readwrite');
          await idbRequest(writeTx.objectStore(TOKEN_VAULT_STORE_NAME).put(key, TOKEN_VAULT_KEY_ID));
        }

        return key;
      } finally {
        db.close();
      }
    })().catch((error) => {
      tokenVaultKeyPromise = null;
      throw error;
    });
  }

  return tokenVaultKeyPromise;
}

function bytesToBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4 || 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function encryptStoredSecret(secret) {
  if (!secret) return null;

  const key = await getTokenVaultKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(secret)
  );

  return {
    v: 1,
    iv: bytesToBase64Url(iv),
    data: bytesToBase64Url(new Uint8Array(payload))
  };
}

async function decryptStoredSecret(payload) {
  if (!payload || typeof payload !== 'object' || !payload.iv || !payload.data) {
    return '';
  }

  const key = await getTokenVaultKey();
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlToBytes(payload.iv) },
    key,
    base64UrlToBytes(payload.data)
  );

  return new TextDecoder().decode(decrypted);
}

// ============================================================
// OAUTH
// ============================================================
async function getConnectedAccounts() {
  const [localData, sessionData] = await Promise.all([
    chrome.storage.local.get([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY]),
    chrome.storage.session.get([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY])
  ]);
  const storedAccounts = Array.isArray(localData[CONNECTED_ACCOUNTS_STORAGE_KEY])
    ? localData[CONNECTED_ACCOUNTS_STORAGE_KEY]
    : Array.isArray(localData[LEGACY_GMAIL_STORAGE_KEY])
      ? localData[LEGACY_GMAIL_STORAGE_KEY]
      : Array.isArray(sessionData[CONNECTED_ACCOUNTS_STORAGE_KEY])
        ? sessionData[CONNECTED_ACCOUNTS_STORAGE_KEY]
        : Array.isArray(sessionData[LEGACY_GMAIL_STORAGE_KEY])
          ? sessionData[LEGACY_GMAIL_STORAGE_KEY]
          : [];

  const resolvedAccounts = await Promise.all(storedAccounts.map(resolveStoredAccount));
  const normalizedAccounts = resolvedAccounts.filter(Boolean);
  const needsMigration = storedAccounts.some((account) =>
    Boolean(getAccountAccessToken(account))
      || Boolean(account?.refreshToken)
      || (!account?.accessTokenEncrypted && !account?.tokenEncrypted)
      || (account?.refreshToken && !account?.refreshTokenEncrypted)
  );

  if ((!localData[CONNECTED_ACCOUNTS_STORAGE_KEY] && normalizedAccounts.length) || (needsMigration && normalizedAccounts.length)) {
    await saveConnectedAccounts(normalizedAccounts);
    await Promise.all([
      chrome.storage.local.remove(LEGACY_GMAIL_STORAGE_KEY),
      chrome.storage.session.remove([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY])
    ]);
  }

  return normalizedAccounts;
}

async function saveConnectedAccounts(accounts) {
  const serializedAccounts = (await Promise.all(accounts.map(serializeAccountForStorage))).filter(Boolean);
  await chrome.storage.local.set({ [CONNECTED_ACCOUNTS_STORAGE_KEY]: serializedAccounts });
  await Promise.all([
    chrome.storage.local.remove(LEGACY_GMAIL_STORAGE_KEY),
    chrome.storage.session.remove([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY])
  ]);
}

function trimAccountsToLimit(accounts) {
  return accounts.slice(0, MAX_CONNECTED_ACCOUNTS);
}

function isMicrosoftConfigured() {
  return Boolean(MICROSOFT_CLIENT_ID && !MICROSOFT_CLIENT_ID.includes('PASTE_MICROSOFT_CLIENT_ID_HERE'));
}

function getAccountKey(account) {
  return `${account.provider || PROVIDER_GOOGLE}:${account.email}`;
}

function getAccountAccessToken(account) {
  return account?.accessToken || account?.token || '';
}

function normalizeStoredAccount(account) {
  if (!account?.email) return null;

  const accessToken = getAccountAccessToken(account);
  const refreshToken = typeof account.refreshToken === 'string' && account.refreshToken
    ? account.refreshToken
    : '';

  if (!accessToken && !refreshToken) return null;

  return {
    provider: account.provider === PROVIDER_MICROSOFT ? PROVIDER_MICROSOFT : PROVIDER_GOOGLE,
    email: String(account.email).toLowerCase(),
    displayName: account.displayName || account.email,
    accessToken,
    token: accessToken,
    refreshToken,
    expiresAt: Number.isFinite(account.expiresAt) ? account.expiresAt : 0,
    connectedAt: Number.isFinite(account.connectedAt) ? account.connectedAt : Date.now()
  };
}

async function resolveStoredAccount(account) {
  if (!account?.email) return null;

  let accessToken = getAccountAccessToken(account);
  let refreshToken = typeof account.refreshToken === 'string' && account.refreshToken
    ? account.refreshToken
    : '';

  try {
    if (!accessToken && (account.accessTokenEncrypted || account.tokenEncrypted)) {
      accessToken = await decryptStoredSecret(account.accessTokenEncrypted || account.tokenEncrypted);
    }
    if (!refreshToken && account.refreshTokenEncrypted) {
      refreshToken = await decryptStoredSecret(account.refreshTokenEncrypted);
    }
  } catch {
    return null;
  }

  return normalizeStoredAccount({
    ...account,
    accessToken,
    token: accessToken,
    refreshToken
  });
}

async function serializeAccountForStorage(account) {
  const normalizedAccount = normalizeStoredAccount(account);
  if (!normalizedAccount) return null;

  return {
    provider: normalizedAccount.provider,
    email: normalizedAccount.email,
    displayName: normalizedAccount.displayName,
    accessTokenEncrypted: await encryptStoredSecret(normalizedAccount.accessToken),
    refreshTokenEncrypted: normalizedAccount.refreshToken
      ? await encryptStoredSecret(normalizedAccount.refreshToken)
      : null,
    expiresAt: normalizedAccount.expiresAt,
    connectedAt: normalizedAccount.connectedAt
  };
}

async function upsertConnectedAccount(account) {
  const accounts = await getConnectedAccounts();
  const normalizedAccount = normalizeStoredAccount(account);
  if (!normalizedAccount) {
    return accounts;
  }

  const nextAccounts = trimAccountsToLimit([
    normalizedAccount,
    ...accounts.filter(existing => getAccountKey(existing) !== getAccountKey(normalizedAccount))
  ]);
  await saveConnectedAccounts(nextAccounts);
  await chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY);
  updatePopupBadge('');
  return nextAccounts;
}

async function removeConnectedAccount(email, provider = PROVIDER_GOOGLE, options = {}) {
  const accounts = await getConnectedAccounts();
  const nextAccounts = accounts.filter(account =>
    !(account.email === email && (account.provider || PROVIDER_GOOGLE) === provider)
  );
  await saveConnectedAccounts(nextAccounts);

  if (options.reason === 'token_expired') {
    await chrome.storage.local.set({
      [AUTH_NOTICE_STORAGE_KEY]: {
        type: 'token_expired',
        provider,
        email,
        time: Date.now()
      }
    });
    updatePopupBadge('!');
  } else {
    if (!nextAccounts.length) {
      await chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY);
    }
    updatePopupBadge('');
  }

  return nextAccounts;
}

async function fetchGoogleAccountProfile(accessToken) {
  const res = await fetch(USERINFO_API, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch user profile (${res.status})`);
  }

  const profile = await res.json();
  if (!profile.email) {
    throw new Error('Google account email missing from profile response');
  }

  return {
    provider: PROVIDER_GOOGLE,
    email: profile.email.toLowerCase(),
    displayName: profile.name || profile.email
  };
}

async function fetchMicrosoftAccountProfile(accessToken) {
  const res = await fetch(`${MICROSOFT_GRAPH_API}/me?$select=displayName,mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch Microsoft user profile (${res.status})`);
  }

  const profile = await res.json();
  const email = (profile.mail || profile.userPrincipalName || '').toLowerCase();
  if (!email) {
    throw new Error('Microsoft account email missing from profile response');
  }

  return {
    provider: PROVIDER_MICROSOFT,
    email,
    displayName: profile.displayName || email
  };
}

function encodeBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createPkceVerifier() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

async function createPkcePair() {
  const verifier = createPkceVerifier();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return {
    verifier,
    challenge: encodeBase64Url(new Uint8Array(digest))
  };
}

function parseOAuthRedirect(redirectResult) {
  const url = new URL(redirectResult);
  const queryParams = new URLSearchParams(url.search);
  const hashParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.substring(1) : url.hash);

  const error = queryParams.get('error') || hashParams.get('error');
  if (error) {
    const errorDescription = queryParams.get('error_description') || hashParams.get('error_description') || error;
    throw new Error(errorDescription);
  }

  return {
    code: queryParams.get('code') || hashParams.get('code') || '',
    accessToken: queryParams.get('access_token') || hashParams.get('access_token') || ''
  };
}

async function exchangeOAuthCode(tokenUrl, bodyParams) {
  const body = new URLSearchParams(bodyParams);
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error_description || payload.error || `Token exchange failed (${res.status})`);
  }

  return payload;
}

async function exchangeGoogleAuthCode(code, verifier) {
  return exchangeOAuthCode(GOOGLE_TOKEN_URL, {
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URL,
    code_verifier: verifier
  });
}

async function exchangeMicrosoftAuthCode(code, verifier) {
  return exchangeOAuthCode(MICROSOFT_TOKEN_URL, {
    client_id: MICROSOFT_CLIENT_ID,
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URL,
    code_verifier: verifier,
    scope: MICROSOFT_SCOPES
  });
}

async function refreshGoogleAccessToken(refreshToken) {
  return exchangeOAuthCode(GOOGLE_TOKEN_URL, {
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: refreshToken
  });
}

async function refreshMicrosoftAccessToken(refreshToken) {
  return exchangeOAuthCode(MICROSOFT_TOKEN_URL, {
    client_id: MICROSOFT_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: MICROSOFT_SCOPES
  });
}

function getTokenExpiryTime(expiresInSeconds) {
  const expiresInMs = Math.max(0, Number(expiresInSeconds || 0) * 1000);
  return expiresInMs ? (Date.now() + expiresInMs) : 0;
}

function buildGoogleAuthUrl(pkce, loginHint = '') {
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URL);
  authUrl.searchParams.set('scope', GOOGLE_SCOPES);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('include_granted_scopes', 'true');
  authUrl.searchParams.set('prompt', 'select_account consent');
  authUrl.searchParams.set('code_challenge', pkce.challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (loginHint) {
    authUrl.searchParams.set('login_hint', loginHint);
  }
  return authUrl;
}

function buildMicrosoftAuthUrl(pkce, loginHint = '') {
  const authUrl = new URL(MICROSOFT_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', MICROSOFT_CLIENT_ID);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URL);
  authUrl.searchParams.set('scope', MICROSOFT_SCOPES);
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('response_mode', 'query');
  authUrl.searchParams.set('code_challenge', pkce.challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (loginHint) {
    authUrl.searchParams.set('login_hint', loginHint);
  }
  return authUrl;
}

function getProviderLabel(provider) {
  return provider === PROVIDER_MICROSOFT ? 'Microsoft' : 'Google';
}

async function launchOAuthFlow(provider, loginHint = '', options = {}) {
  const { force = false } = options;
  const existingAccounts = await getConnectedAccounts();

  if (existingAccounts.length >= MAX_CONNECTED_ACCOUNTS) {
    console.warn('Maximum connected accounts reached.');
    return {
      error: 'max_accounts',
      accounts: getPublicAccounts(existingAccounts)
    };
  }

  if (provider === PROVIDER_MICROSOFT && !isMicrosoftConfigured()) {
    console.warn('Microsoft inbox support is not configured.');
    return {
      error: 'microsoft_not_configured',
      accounts: getPublicAccounts(existingAccounts)
    };
  }

  if (authFlowPromise) {
    return authFlowPromise;
  }

  if (!force && Date.now() < authSuppressedUntil) {
    console.warn('OAuth suppressed after recent cancellation.');
    return null;
  }

  authFlowPromise = (async () => {
    try {
      const pkce = await createPkcePair();
      const authUrl = provider === PROVIDER_MICROSOFT
        ? buildMicrosoftAuthUrl(pkce, loginHint)
        : buildGoogleAuthUrl(pkce, loginHint);

      const redirectResult = await chrome.identity.launchWebAuthFlow({
        url: authUrl.toString(),
        interactive: true
      });

      const redirectData = parseOAuthRedirect(redirectResult);
      let accessToken = redirectData.accessToken;
      let refreshToken = '';
      let expiresAt = 0;

      if (redirectData.code) {
        const tokenPayload = provider === PROVIDER_MICROSOFT
          ? await exchangeMicrosoftAuthCode(redirectData.code, pkce.verifier)
          : await exchangeGoogleAuthCode(redirectData.code, pkce.verifier);

        accessToken = tokenPayload.access_token || '';
        refreshToken = tokenPayload.refresh_token || '';
        expiresAt = getTokenExpiryTime(tokenPayload.expires_in);
      }

      if (!accessToken) {
        throw new Error('No access token returned');
      }

      authSuppressedUntil = 0;

      const profile = provider === PROVIDER_MICROSOFT
        ? await fetchMicrosoftAccountProfile(accessToken)
        : await fetchGoogleAccountProfile(accessToken);
      const accounts = await upsertConnectedAccount({
        provider,
        email: profile.email,
        displayName: profile.displayName,
        accessToken,
        token: accessToken,
        refreshToken,
        expiresAt,
        connectedAt: Date.now()
      });

      updatePopupBadge('');
      return {
        account: {
          provider,
          email: profile.email,
          displayName: profile.displayName
        },
        accounts,
        maxAccounts: MAX_CONNECTED_ACCOUNTS
      };
    } catch (err) {
      if (isAuthCancellationError(err)) {
        authSuppressedUntil = Date.now() + AUTH_CANCEL_SUPPRESSION_MS;
        for (const tabId of [...pollTimers.keys()]) {
          stopPolling(tabId);
        }
        updatePopupBadge('');
        return null;
      }

      console.error(`${getProviderLabel(provider)} OAuth failed:`, err.message);
      updatePopupBadge('!');
      return null;
    } finally {
      authFlowPromise = null;
    }
  })();

  return authFlowPromise;
}

async function replaceConnectedAccount(account) {
  const accounts = await getConnectedAccounts();
  const nextAccounts = accounts.map(existing =>
    getAccountKey(existing) === getAccountKey(account)
      ? normalizeStoredAccount(account)
      : existing
  ).filter(Boolean);
  await saveConnectedAccounts(nextAccounts);
  return nextAccounts;
}

async function refreshAccessToken(account, options = {}) {
  const normalizedAccount = normalizeStoredAccount(account);
  if (!normalizedAccount?.refreshToken) {
    return null;
  }

  const accountKey = getAccountKey(normalizedAccount);
  if (!options.force && refreshPromises.has(accountKey)) {
    return refreshPromises.get(accountKey);
  }

  const refreshPromise = (async () => {
    try {
      const payload = normalizedAccount.provider === PROVIDER_MICROSOFT
        ? await refreshMicrosoftAccessToken(normalizedAccount.refreshToken)
        : await refreshGoogleAccessToken(normalizedAccount.refreshToken);

      const nextAccount = normalizeStoredAccount({
        ...normalizedAccount,
        accessToken: payload.access_token || normalizedAccount.accessToken,
        token: payload.access_token || normalizedAccount.accessToken,
        refreshToken: payload.refresh_token || normalizedAccount.refreshToken,
        expiresAt: getTokenExpiryTime(payload.expires_in),
        connectedAt: normalizedAccount.connectedAt
      });

      if (!nextAccount?.accessToken) {
        throw new Error('Refresh did not return a usable access token');
      }

      await replaceConnectedAccount(nextAccount);
      await chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY);
      updatePopupBadge('');
      // Reset failure counter on success
      refreshFailureCounts.delete(accountKey);
      return nextAccount;
    } catch (error) {
      console.warn(`${getProviderLabel(normalizedAccount.provider)} token refresh failed:`, error.message);

      // Track consecutive failures instead of immediately nuking the account
      const failures = refreshFailureCounts.get(accountKey) || { count: 0, firstFailure: Date.now() };
      failures.count += 1;
      refreshFailureCounts.set(accountKey, failures);

      // If the failure window is old (>30 min since first failure), reset and treat as fresh failure
      if (Date.now() - failures.firstFailure > REFRESH_FAILURE_WINDOW_MS) {
        failures.count = 1;
        failures.firstFailure = Date.now();
      }

      console.warn(`${getProviderLabel(normalizedAccount.provider)} refresh failure ${failures.count}/${MAX_REFRESH_FAILURES} for ${normalizedAccount.email}`);

      if (failures.count >= MAX_REFRESH_FAILURES) {
        // Only remove after repeated failures — this is a real auth problem, not a blip
        console.warn(`Removing ${normalizedAccount.email} after ${MAX_REFRESH_FAILURES} consecutive refresh failures.`);
        refreshFailureCounts.delete(accountKey);
        await removeConnectedAccount(normalizedAccount.email, normalizedAccount.provider, { reason: 'token_expired' });
      } else {
        // Show a warning badge but keep the account alive
        updatePopupBadge('!');
      }
      return null;
    } finally {
      refreshPromises.delete(accountKey);
    }
  })();

  refreshPromises.set(accountKey, refreshPromise);
  return refreshPromise;
}

async function getValidAccessToken(account, options = {}) {
  const normalizedAccount = normalizeStoredAccount(account);
  if (!normalizedAccount) return '';

  const accessToken = getAccountAccessToken(normalizedAccount);
  const expiresAt = normalizedAccount.expiresAt || 0;
  const isFresh = accessToken && expiresAt && expiresAt > (Date.now() + ACCESS_TOKEN_EXPIRY_SKEW_MS);

  if (!options.forceRefresh && isFresh) {
    return accessToken;
  }

  if (!normalizedAccount.refreshToken) {
    return accessToken;
  }

  const refreshedAccount = await refreshAccessToken(normalizedAccount, { force: options.forceRefresh });
  return getAccountAccessToken(refreshedAccount);
}

async function ensureConnectedAccounts() {
  // OAuth must be user-initiated from the popup. Do not launch interactive
  // auth from background polling, or verification pages will keep reopening
  // provider account choosers whenever no inbox is connected.
  return getConnectedAccounts();
}

// ============================================================
// INBOX APIs
// ============================================================
async function fetchGoogleRecentMessages(account) {
  const accessToken = await getValidAccessToken(account);
  if (!accessToken) {
    // Don't nuke account — getValidAccessToken already tracks refresh failures
    console.warn('No valid access token for Gmail account:', account.email);
    return null;
  }

  // NOTE: Gmail search uses h=hours, d=days, m=MONTHS (no minutes option)
  const url = `${GMAIL_API}/messages?q=newer_than:1h&maxResults=15`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (res.status === 401) {
    console.warn('Gmail token expired for account:', account.email);
    const refreshedToken = await getValidAccessToken(account, { forceRefresh: true });
    if (!refreshedToken) return null;

    const retryRes = await fetch(url, {
      headers: { Authorization: `Bearer ${refreshedToken}` }
    });
    if (retryRes.status === 401) {
      // Double 401 after fresh refresh — refreshAccessToken tracks failure count
      console.warn('Gmail double 401 for account:', account.email);
      return null;
    }
    if (retryRes.status === 403) {
      console.warn('Gmail API rate limit or forbidden for account:', account.email);
      return null;
    }
    if (!retryRes.ok) {
      console.error('Gmail API error:', retryRes.status, 'account:', account.email);
      return null;
    }
    const retryPayload = await retryRes.json();
    return {
      messages: (retryPayload.messages || []).map(message => ({ ...message, provider: PROVIDER_GOOGLE }))
    };
  }

  if (res.status === 403) {
    console.warn('Gmail API rate limit or forbidden for account:', account.email);
    return null;
  }

  if (!res.ok) {
    console.error('Gmail API error:', res.status, 'account:', account.email);
    return null;
  }

  const payload = await res.json();
  return {
    messages: (payload.messages || []).map(message => ({ ...message, provider: PROVIDER_GOOGLE }))
  };
}

async function fetchGoogleMessageDetail(account, messageId) {
  const url = `${GMAIL_API}/messages/${messageId}?format=full`;
  try {
    const accessToken = await getValidAccessToken(account);
    if (!accessToken) {
      console.warn('No valid access token for Gmail detail fetch:', account.email);
      return null;
    }

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 401) {
      console.warn('Gmail token expired while fetching detail for account:', account.email);
      const refreshedToken = await getValidAccessToken(account, { forceRefresh: true });
      if (!refreshedToken) return null;
      const retryRes = await fetch(url, {
        headers: { Authorization: `Bearer ${refreshedToken}` }
      });
      if (retryRes.status === 401) {
        console.warn('Gmail double 401 on detail fetch:', account.email);
        return null;
      }
      if (!retryRes.ok) return null;
      return {
        ...(await retryRes.json()),
        provider: PROVIDER_GOOGLE
      };
    }
    if (!res.ok) return null;
    return {
      ...(await res.json()),
      provider: PROVIDER_GOOGLE
    };
  } catch {
    return null;
  }
}

async function fetchMicrosoftRecentMessages(account) {
  const accessToken = await getValidAccessToken(account);
  if (!accessToken) {
    console.warn('No valid access token for Microsoft account:', account.email);
    return null;
  }

  const url = `${MICROSOFT_GRAPH_API}/me/messages?$top=15&$orderby=receivedDateTime%20desc&$select=id,subject,bodyPreview,receivedDateTime,from`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (res.status === 401) {
    console.warn('Microsoft token expired for account:', account.email);
    const refreshedToken = await getValidAccessToken(account, { forceRefresh: true });
    if (!refreshedToken) return null;
    const retryRes = await fetch(url, {
      headers: { Authorization: `Bearer ${refreshedToken}` }
    });
    if (retryRes.status === 401) {
      console.warn('Microsoft double 401 for account:', account.email);
      return null;
    }
    if (retryRes.status === 403) {
      console.warn('Microsoft Graph forbidden for account:', account.email);
      return null;
    }
    if (!retryRes.ok) {
      console.error('Microsoft Graph error:', retryRes.status, 'account:', account.email);
      return null;
    }
    const retryPayload = await retryRes.json();
    return {
      messages: (retryPayload.value || []).map(message => ({ ...message, provider: PROVIDER_MICROSOFT }))
    };
  }

  if (res.status === 403) {
    console.warn('Microsoft Graph forbidden for account:', account.email);
    return null;
  }

  if (!res.ok) {
    console.error('Microsoft Graph error:', res.status, 'account:', account.email);
    return null;
  }

  const payload = await res.json();
  return {
    messages: (payload.value || []).map(message => ({ ...message, provider: PROVIDER_MICROSOFT }))
  };
}

async function fetchMicrosoftMessageDetail(account, messageId) {
  const url = `${MICROSOFT_GRAPH_API}/me/messages/${messageId}?$select=id,subject,bodyPreview,receivedDateTime,from,body`;
  try {
    const accessToken = await getValidAccessToken(account);
    if (!accessToken) {
      console.warn('No valid access token for Microsoft detail fetch:', account.email);
      return null;
    }

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 401) {
      console.warn('Microsoft token expired while fetching detail for account:', account.email);
      const refreshedToken = await getValidAccessToken(account, { forceRefresh: true });
      if (!refreshedToken) return null;
      const retryRes = await fetch(url, {
        headers: { Authorization: `Bearer ${refreshedToken}` }
      });
      if (retryRes.status === 401) {
        console.warn('Microsoft double 401 on detail fetch:', account.email);
        return null;
      }
      if (!retryRes.ok) return null;
      return {
        ...(await retryRes.json()),
        provider: PROVIDER_MICROSOFT
      };
    }
    if (!res.ok) return null;
    return {
      ...(await res.json()),
      provider: PROVIDER_MICROSOFT
    };
  } catch {
    return null;
  }
}

async function fetchRecentMessages(account) {
  return account.provider === PROVIDER_MICROSOFT
    ? fetchMicrosoftRecentMessages(account)
    : fetchGoogleRecentMessages(account);
}

async function fetchMessageDetail(account, messageId) {
  return account.provider === PROVIDER_MICROSOFT
    ? fetchMicrosoftMessageDetail(account, messageId)
    : fetchGoogleMessageDetail(account, messageId);
}

// ============================================================
// EMAIL PARSER
// ============================================================

// Walk MIME tree recursively to find text/html or text/plain parts
function extractBodyFromParts(parts) {
  if (!parts) return '';

  for (const part of parts) {
    if (part.mimeType === 'text/html' && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
    if (part.parts) {
      const nested = extractBodyFromParts(part.parts);
      if (nested) return nested;
    }
  }

  // Fallback to text/plain
  for (const part of parts) {
    if (part.mimeType === 'text/plain' && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
  }

  return '';
}

function decodeBase64Url(data) {
  try {
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    return decodeURIComponent(
      atob(base64).split('').map(c =>
        '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)
      ).join('')
    );
  } catch {
    return '';
  }
}

function getMessageBody(message) {
  if (message?.provider === PROVIDER_MICROSOFT) {
    return message.body?.content || message.bodyPreview || '';
  }

  if (!message?.payload) return '';

  // Single-part message
  if (message.payload.body?.data) {
    return decodeBase64Url(message.payload.body.data);
  }

  // Multipart message
  return extractBodyFromParts(message.payload.parts);
}

function getSenderName(message) {
  if (message?.provider === PROVIDER_MICROSOFT) {
    return message.from?.emailAddress?.name || message.from?.emailAddress?.address || 'Unknown';
  }

  const fromHeader = message?.payload?.headers?.find(
    h => h.name.toLowerCase() === 'from'
  );
  if (!fromHeader) return 'Unknown';
  // Extract name from "Name <email>" format
  const match = fromHeader.value.match(/^([^<]+)/);
  return match ? match[1].trim().replace(/"/g, '') : fromHeader.value;
}

function getSubject(message) {
  if (message?.provider === PROVIDER_MICROSOFT) {
    return message.subject || '';
  }

  const subjectHeader = message?.payload?.headers?.find(
    h => h.name.toLowerCase() === 'subject'
  );
  return subjectHeader?.value || '';
}

function getSenderEmail(message) {
  if (message?.provider === PROVIDER_MICROSOFT) {
    return (message.from?.emailAddress?.address || '').trim().toLowerCase();
  }

  const fromHeader = message?.payload?.headers?.find(
    h => h.name.toLowerCase() === 'from'
  );
  if (!fromHeader) return '';

  const match = fromHeader.value.match(/<([^>]+)>/);
  return (match ? match[1] : fromHeader.value).trim().toLowerCase();
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(Number.parseInt(n, 16)));
}

function normalizeText(text) {
  if (!text) return '';

  return decodeHtmlEntities(
    text
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function getMessageText(message) {
  // Combine subject, snippet, and decoded body so extraction works even when
  // the best token only appears in one representation of the email.
  return normalizeText([
    getSubject(message),
    message?.snippet || message?.bodyPreview || '',
    getMessageBody(message)
  ].filter(Boolean).join('\n'));
}

function getMessageTimestamp(message) {
  if (message?.provider === PROVIDER_MICROSOFT) {
    const value = Date.parse(message.receivedDateTime || '');
    return Number.isFinite(value) ? value : 0;
  }

  return Number.parseInt(message?.internalDate || '0', 10);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getKeywordMatches(text) {
  const pattern = OTP_KEYWORDS
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');

  return [...text.matchAll(new RegExp(pattern, 'gi'))];
}

function getSiteTokens(pageContext = {}) {
  const tokens = new Set();

  for (const token of pageContext.siteTokens || []) {
    const normalized = token.trim().toLowerCase();
    if (normalized.length >= 3 && !SITE_TOKEN_STOPWORDS.has(normalized) && !/^\d+$/.test(normalized)) {
      tokens.add(normalized);
    }
  }

  for (const token of (pageContext.hostname || '').split('.')) {
    const normalized = token.trim().toLowerCase();
    if (normalized.length >= 3 && !SITE_TOKEN_STOPWORDS.has(normalized) && !/^\d+$/.test(normalized)) {
      tokens.add(normalized);
    }
  }

  for (const token of ((pageContext.title || '').toLowerCase().match(/[a-z0-9]+/g) || [])) {
    if (token.length >= 4 && !SITE_TOKEN_STOPWORDS.has(token) && !/^\d+$/.test(token)) {
      tokens.add(token);
    }
  }

  for (const token of pageContext.pageBrandTokens || []) {
    const normalized = token.trim().toLowerCase();
    if (normalized.length >= 4 && !SITE_TOKEN_STOPWORDS.has(normalized) && !/^\d+$/.test(normalized)) {
      tokens.add(normalized);
    }
  }

  try {
    const url = new URL(pageContext.url || '');
    for (const token of `${url.pathname} ${url.search}`.toLowerCase().match(/[a-z0-9]+/g) || []) {
      if (token.length >= 4 && !SITE_TOKEN_STOPWORDS.has(token) && !/^\d+$/.test(token)) {
        tokens.add(token);
      }
    }
  } catch {
    // Ignore malformed page URLs.
  }

  return [...tokens];
}

function isPromisingMessage(message, messageText = '') {
  const haystack = normalizeText([
    getSubject(message),
    message?.snippet || '',
    messageText
  ].join(' ')).toLowerCase();

  return OTP_KEYWORDS.some(keyword => haystack.includes(keyword.toLowerCase()));
}

function getLineAt(text, index) {
  const start = text.lastIndexOf('\n', index) + 1;
  const end = text.indexOf('\n', index);
  return text.slice(start, end === -1 ? text.length : end).trim();
}

function isStandaloneCode(text, code) {
  return new RegExp(`(?:^|\\n)\\s*${escapeRegExp(code)}\\s*(?:\\n|$)`, 'i').test(text);
}

function isAlphaOnlyCodeCandidate(code, text, index, keywordMatches) {
  if (!/^[A-Za-z]{5,8}$/.test(code)) return false;
  if (!/[a-z]/.test(code)) return false; // reject all-caps words
  if (ALPHA_CODE_FALSE_POSITIVES.has(code.toLowerCase())) return false;
  if (!isStandaloneCode(text, code)) return false;
  if (getLineAt(text, index) !== code) return false;

  return nearestKeywordDistance(index, keywordMatches) <= 80;
}

function nearestKeywordDistance(index, keywordMatches) {
  if (!keywordMatches.length) return Number.POSITIVE_INFINITY;

  let minDistance = Number.POSITIVE_INFINITY;
  for (const match of keywordMatches) {
    const distance = Math.abs((match.index || 0) - index);
    if (distance < minDistance) {
      minDistance = distance;
    }
  }
  return minDistance;
}

function scoreCodeCandidate(code, index, text, keywordMatches) {
  let score = 0;
  const line = getLineAt(text, index).toLowerCase();
  const hasLetters = /[a-z]/i.test(code);
  const hasDigits = /\d/.test(code);
  const distance = nearestKeywordDistance(index, keywordMatches);
  const isAlphaOnly = /^[A-Za-z]+$/.test(code);

  if (hasLetters && hasDigits) score += 45;
  else if (isAlphaOnly) score += /[A-Z]/.test(code) ? 24 : 14;
  else if (/^\d{3,4}-\d{3,4}$/.test(code)) score += 40;
  else if (/^\d+$/.test(code)) score += 35;

  if (code.length === 6) score += 20;
  else if (code.length >= 4 && code.length <= 8) score += 12;

  if (distance <= 16) score += 50;
  else if (distance <= 48) score += 35;
  else if (distance <= 100) score += 20;

  if (OTP_KEYWORDS.some(keyword => line.includes(keyword.toLowerCase()))) {
    score += 25;
  }

  if (isStandaloneCode(text, code)) {
    score += 30;
  }

  const occurrences = [...text.matchAll(new RegExp(`\\b${escapeRegExp(code)}\\b`, 'g'))].length;
  if (occurrences > 1) {
    score += 8;
  }

  return score;
}

function extractCode(messageText) {
  if (!messageText) return null;

  const text = normalizeText(messageText);
  const keywordMatches = getKeywordMatches(text);
  const candidates = new Map();
  const patterns = [
    {
      regex: /\b(\d{3,4}[-\s]\d{3,4})\b/g,
      normalize: value => value.replace(/[-\s]+/g, '')
    },
    {
      regex: /\b(\d{4,8})\b/g,
      normalize: value => value
    },
    {
      regex: /\b([A-Za-z0-9]{4,10})\b/g,
      normalize: value => value
    }
  ];

  for (const { regex, normalize } of patterns) {
    for (const match of text.matchAll(regex)) {
      const rawCode = match[1];
      const code = normalize(rawCode).replace(/\s+/g, '');
      const index = match.index || 0;

      if (/^[A-Za-z]+$/.test(code) && !isAlphaOnlyCodeCandidate(code, text, index, keywordMatches)) {
        continue;
      }
      if (isFalsePositive(code, text, index)) continue;

      const key = `${code}:${index}`;
      if (!candidates.has(key)) {
        candidates.set(key, {
          code,
          score: scoreCodeCandidate(code, index, text, keywordMatches)
        });
      }
    }
  }

  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score);
  return ranked[0]?.score >= 55 ? ranked[0] : null;
}

// ============================================================
// VERIFICATION LINK EXTRACTION
// ============================================================

function extractVerificationLink(message) {
  const htmlBody = getMessageBody(message);
  const subject = getSubject(message).toLowerCase();
  const text = getMessageText(message).toLowerCase();

  // Check if the email is about verification/magic links
  const hasLinkKeyword = VERIFICATION_LINK_KEYWORDS.some(kw => text.includes(kw.toLowerCase()));
  const isVerificationEmail = hasLinkKeyword ||
    /magic\s*link/i.test(subject) ||
    /verify|confirm|activate|sign\s*in/i.test(subject);

  if (!isVerificationEmail) return null;

  // Strategy 1: Extract from HTML <a> tags — look for verification-like button links
  const links = [];
  if (htmlBody) {
    // Match <a> tags with href and their inner text
    const anchorRegex = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const match of htmlBody.matchAll(anchorRegex)) {
      const href = match[1].trim();
      const innerHtml = match[2];
      const innerText = innerHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

      // Skip non-http links
      if (!href.startsWith('http')) continue;
      // Skip unsubscribe, social, etc.
      if (/unsubscribe|opt.?out|privacy|terms|help|support|faq|social|twitter|facebook|instagram|linkedin/i.test(href)) continue;
      if (/unsubscribe|opt.?out|manage\s*preferences|privacy|terms/i.test(innerText)) continue;

      let score = 0;

      // Score based on link text matching verification patterns
      for (const pattern of VERIFICATION_LINK_BUTTON_PATTERNS) {
        if (pattern.test(innerText)) {
          score += 40;
          break;
        }
      }

      // Score based on URL patterns
      if (/verify|confirm|activate|magic|auth|token|signin|login|validate/i.test(href)) {
        score += 30;
      }

      // Score based on URL having a long token/hash (common in verification links)
      const urlPath = href.split('?')[0];
      const urlParams = href.split('?')[1] || '';
      if (/[a-f0-9]{20,}|[A-Za-z0-9_-]{30,}/i.test(urlPath + urlParams)) {
        score += 20;
      }

      // Check if the <a> tag looks like a button (inline styles or classes)
      const tagFull = match[0].toLowerCase();
      if (/style\s*=.*(?:background|padding|border-radius|display\s*:\s*(?:inline-)?block)/i.test(tagFull)) {
        score += 10;
      }
      if (/class\s*=.*(?:btn|button|cta)/i.test(tagFull)) {
        score += 10;
      }

      if (score >= 30) {
        links.push({ url: href, text: innerText, score });
      }
    }
  }

  // Strategy 2: Plain text URL extraction as fallback
  if (links.length === 0) {
    const plainText = getMessageText(message);
    const urlRegex = /https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi;
    for (const match of plainText.matchAll(urlRegex)) {
      const url = match[0].replace(/[.,;:!?)]+$/, ''); // trim trailing punctuation
      if (/unsubscribe|opt.?out|privacy|terms|help|support|faq/i.test(url)) continue;

      let score = 0;
      if (/verify|confirm|activate|magic|auth|token|signin|login|validate/i.test(url)) {
        score += 35;
      }
      if (/[a-f0-9]{20,}|[A-Za-z0-9_-]{30,}/i.test(url)) {
        score += 20;
      }

      if (score >= 30) {
        links.push({ url, text: '', score });
      }
    }
  }

  if (!links.length) return null;

  // Return the highest-scoring link
  links.sort((a, b) => b.score - a.score);
  return links[0];
}

function isFalsePositive(code, context, position) {
  const lowerCode = code.toLowerCase();

  if (/^[A-Za-z]+$/.test(code) && ALPHA_CODE_FALSE_POSITIVES.has(lowerCode)) return true;
  if (/^(https?|www|html5|css3|utf8|utf-8|gmail|google|notion|apple)$/i.test(lowerCode)) return true;

  // Date patterns: MM/DD/YYYY, DD/MM/YYYY, YYYY-MM-DD
  const before = context.substring(Math.max(0, position - 50), position);
  const after = context.substring(position + code.length, position + code.length + 50);
  const localBefore = before.substring(Math.max(0, before.length - 5));
  const localAfter = after.substring(0, 5);

  if (/[\/\-]/.test(localBefore.slice(-1)) || /^[\/\-]/.test(localAfter)) return true;

  // Order numbers: preceded by # or "order"
  if (/#\s*$/.test(before) || /order\s*#?\s*$/i.test(context.substring(Math.max(0, position - 20), position))) return true;

  // ZIP codes: after address-like text
  if (code.length === 5 && /(?:street|ave|blvd|road|city|state|zip|address)/i.test(
    context.substring(Math.max(0, position - 80), position)
  )) return true;

  // Phone numbers: 10+ digits or preceded by +/tel/phone
  if (/(?:phone|tel|call|mobile|fax)\s*:?\s*$/i.test(
    context.substring(Math.max(0, position - 20), position)
  )) return true;

  // Year: exactly 4 digits in 19xx or 20xx range
  if (code.length === 4 && /^(19|20)\d{2}$/.test(code)) return true;

  // Skip tokens that are obviously part of URLs, email addresses, or MIME metadata
  const surrounding = (before + after).toLowerCase();
  if (/[=@]/.test(localBefore.slice(-1)) || /^[=@]/.test(localAfter)) return true;
  if (/https?:\/\/|www\.|href|src=|charset|boundary|reply-to|content-type|utm_/.test(surrounding)) return true;
  if (/[./?&_%]/.test(localBefore.slice(-1)) || /^[./?&_%]/.test(localAfter)) return true;

  return false;
}

function scoreSiteMatch(message, messageText, pageContext) {
  const siteTokens = getSiteTokens(pageContext);
  if (!siteTokens.length) return 0;

  const senderName = getSenderName(message).toLowerCase();
  const senderEmail = getSenderEmail(message);
  const senderDomain = senderEmail.split('@')[1] || '';
  const subject = getSubject(message).toLowerCase();
  const body = messageText.toLowerCase();
  let score = 0;

  for (const token of siteTokens) {
    const exactToken = new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i');

    if (exactToken.test(senderDomain) || exactToken.test(senderName)) score += 60;
    else if (senderDomain.includes(token) || senderName.includes(token)) score += 45;

    if (exactToken.test(subject)) score += 35;
    if (exactToken.test(body)) score += 15;
  }

  return score;
}

function getVerificationContextScore(message, messageText = '') {
  const haystack = normalizeText([
    getSubject(message),
    message?.snippet || message?.bodyPreview || '',
    messageText
  ].join(' ')).toLowerCase();

  let score = 0;
  let strongMatches = 0;
  let weakMatches = 0;

  for (const keyword of STRONG_VERIFICATION_KEYWORDS) {
    if (haystack.includes(keyword.toLowerCase())) {
      strongMatches += 1;
      score += 30;
    }
  }

  for (const keyword of WEAK_VERIFICATION_KEYWORDS) {
    if (haystack.includes(keyword.toLowerCase())) {
      weakMatches += 1;
      score += 8;
    }
  }

  if (/\b(expire|expires|expired|valid for|within \d+ minutes?)\b/i.test(haystack)) {
    score += 18;
  }
  if (/\b(confirm your identity|complete your sign in|finish signing in|secure your account)\b/i.test(haystack)) {
    score += 24;
  }
  if (/\b(sent to (?:this|your) email|email address|use this code|enter this code)\b/i.test(haystack)) {
    score += 16;
  }

  return { score, strongMatches, weakMatches };
}

function getMessageBrandTokens(message) {
  const senderNameTokens = (getSenderName(message).toLowerCase().match(/[a-z0-9]+/g) || []);
  const senderDomainTokens = (getSenderEmail(message).split('@')[1] || '')
    .toLowerCase()
    .split(/[.\-]/g);
  const subjectTokens = (getSubject(message).toLowerCase().match(/[a-z0-9]+/g) || []);

  const tokens = new Set();
  for (const token of [...senderNameTokens, ...senderDomainTokens, ...subjectTokens]) {
    if (token.length < 4) continue;
    if (SITE_TOKEN_STOPWORDS.has(token) || MESSAGE_BRAND_STOPWORDS.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    tokens.add(token);
  }

  return [...tokens];
}

function getSiteMismatchPenalty(message, pageContext, siteScore) {
  const siteTokens = getSiteTokens(pageContext);
  if (!siteTokens.length || siteScore > 0) return 0;

  const siteTokenSet = new Set(siteTokens);
  const brandTokens = getMessageBrandTokens(message);
  if (!brandTokens.length) return 0;

  const mismatched = brandTokens.filter(token => !siteTokenSet.has(token));
  if (!mismatched.length) return 0;

  return mismatched.length >= 2 ? -65 : -40;
}

function buildMessageCandidate(message, pageContext, account) {
  const messageText = getMessageText(message);
  const codeMatch = extractCode(messageText);

  const emailTimestamp = getMessageTimestamp(message);
  const ageMs = emailTimestamp ? Date.now() - emailTimestamp : Number.POSITIVE_INFINITY;
  const siteScore = scoreSiteMatch(message, messageText, pageContext);
  const verificationContext = getVerificationContextScore(message, messageText);
  const mismatchPenalty = getSiteMismatchPenalty(message, pageContext, siteScore);
  const promising = isPromisingMessage(message, messageText) || verificationContext.strongMatches > 0;
  const recencyScore = ageMs <= 2 * 60 * 1000 ? 20 : ageMs <= 10 * 60 * 1000 ? 10 : 0;

  // If no OTP code found, try to extract a verification link
  if (!codeMatch) {
    const linkMatch = extractVerificationLink(message);
    if (!linkMatch) return null;

    if (!promising && siteScore <= 0 && verificationContext.score < 32) {
      return null;
    }

    const totalScore = linkMatch.score + siteScore + recencyScore + verificationContext.score + mismatchPenalty + (promising ? 18 : 0);

    return {
      code: null,
      codeScore: 0,
      verificationLink: linkMatch.url,
      verificationLinkText: linkMatch.text,
      sender: getSenderName(message),
      provider: account.provider || PROVIDER_GOOGLE,
      accountEmail: account.email,
      accountLabel: `${getProviderLabel(account.provider)} · ${account.displayName || account.email}`,
      siteScore,
      verificationScore: verificationContext.score,
      mismatchPenalty,
      totalScore,
      promising,
      emailTimestamp
    };
  }

  if (!promising && siteScore <= 0 && verificationContext.score < 32) {
    return null;
  }
  // The winning email is not just "latest code-like message". It should also
  // look like a verification email and match the site the user is currently on.
  const totalScore = codeMatch.score + siteScore + recencyScore + verificationContext.score + mismatchPenalty + (promising ? 18 : 0);

  return {
    code: codeMatch.code,
    codeScore: codeMatch.score,
    sender: getSenderName(message),
    provider: account.provider || PROVIDER_GOOGLE,
    accountEmail: account.email,
    accountLabel: `${getProviderLabel(account.provider)} · ${account.displayName || account.email}`,
    siteScore,
    verificationScore: verificationContext.score,
    mismatchPenalty,
    totalScore,
    promising,
    emailTimestamp
  };
}

function shouldAutoOpenVerificationLink(candidate) {
  if (!candidate?.verificationLink) return false;
  return candidate.totalScore >= AUTO_OPEN_LINK_MIN_TOTAL_SCORE
    && candidate.siteScore >= AUTO_OPEN_LINK_MIN_SITE_SCORE;
}

function getPublicAccounts(accounts) {
  return accounts.map(account => ({
    provider: account.provider || PROVIDER_GOOGLE,
    email: account.email,
    displayName: account.displayName || account.email,
    connectedAt: account.connectedAt || 0
  }));
}

function createEmptyStats() {
  return {
    fills: 0,
    tabSwitchesAvoided: 0,
    inboxOpensAvoided: 0,
    estimatedSecondsSaved: 0,
    lastFilledAt: 0
  };
}

function buildLastCodeRecord({
  fullCode = null,
  sender = '',
  provider = PROVIDER_GOOGLE,
  accountEmail = '',
  time = Date.now(),
  status = 'pending',
  verificationLink = null,
  statsSnapshot = null
} = {}) {
  return {
    fullCode,
    code: fullCode ? fullCode.substring(0, 2) + '****' : null,
    sender,
    provider,
    accountEmail,
    time,
    status,
    verificationLink,
    statsSnapshot
  };
}

function sanitizeStats(rawStats) {
  const base = createEmptyStats();
  if (!rawStats || typeof rawStats !== 'object') {
    return base;
  }

  return {
    fills: Number.isFinite(rawStats.fills) ? Math.max(0, rawStats.fills) : base.fills,
    tabSwitchesAvoided: Number.isFinite(rawStats.tabSwitchesAvoided)
      ? Math.max(0, rawStats.tabSwitchesAvoided)
      : base.tabSwitchesAvoided,
    inboxOpensAvoided: Number.isFinite(rawStats.inboxOpensAvoided)
      ? Math.max(0, rawStats.inboxOpensAvoided)
      : base.inboxOpensAvoided,
    estimatedSecondsSaved: Number.isFinite(rawStats.estimatedSecondsSaved)
      ? Math.max(0, rawStats.estimatedSecondsSaved)
      : base.estimatedSecondsSaved,
    lastFilledAt: Number.isFinite(rawStats.lastFilledAt)
      ? Math.max(0, rawStats.lastFilledAt)
      : base.lastFilledAt
  };
}

async function getLifetimeStats() {
  const data = await chrome.storage.local.get(STATS_STORAGE_KEY);
  return sanitizeStats(data[STATS_STORAGE_KEY]);
}

async function recordSuccessfulFill() {
  const stats = await getLifetimeStats();
  const nextStats = {
    fills: stats.fills + 1,
    tabSwitchesAvoided: stats.tabSwitchesAvoided + ESTIMATED_TAB_SWITCHES_PER_FILL,
    inboxOpensAvoided: stats.inboxOpensAvoided + ESTIMATED_INBOX_OPENS_PER_FILL,
    estimatedSecondsSaved: stats.estimatedSecondsSaved + ESTIMATED_SECONDS_SAVED_PER_FILL,
    lastFilledAt: Date.now()
  };

  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: nextStats });
  return nextStats;
}

function createPollState(tabId, fieldTimestamp, pageContext = {}, startTime = Date.now(), attempt = 0) {
  const state = {
    tabId,
    fieldTimestamp,
    startTime,
    pageContext,
    attempt,
    seenMessages: new Map(),
    failedCodes: new Set()
  };
  pollStates.set(tabId, state);
  return state;
}

async function persistPollState(tabId) {
  const state = pollStates.get(tabId);
  if (!state) return;

  await chrome.storage.session.set({
    [`poll_${tabId}`]: {
      tabId,
      fieldTimestamp: state.fieldTimestamp,
      startTime: state.startTime,
      pageContext: state.pageContext,
      attempt: state.attempt
    }
  });
}

function cacheSeenMessage(state, cacheKey, entry) {
  state.seenMessages.set(cacheKey, entry);

  while (state.seenMessages.size > SEEN_MESSAGE_CACHE_LIMIT) {
    const oldestKey = state.seenMessages.keys().next().value;
    state.seenMessages.delete(oldestKey);
  }
}

function getPollIntervalMs(attempt) {
  return POLL_INTERVALS_MS[Math.min(attempt, POLL_INTERVALS_MS.length - 1)];
}

async function disconnectGmail() {
  for (const tabId of [...pollTimers.keys()]) {
    stopPolling(tabId);
  }

  pollStates.clear();
  const allStorage = await chrome.storage.session.get(null);
  const pollKeys = Object.keys(allStorage).filter(key => key.startsWith('poll_'));
  await Promise.all([
    chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY),
    chrome.storage.local.remove([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY]),
    chrome.storage.session.remove([CONNECTED_ACCOUNTS_STORAGE_KEY, LEGACY_GMAIL_STORAGE_KEY, 'lastFill', ...pollKeys])
  ]);
  updatePopupBadge('');
}

// ============================================================
// POLLING
// ============================================================
async function startPolling(tabId, fieldTimestamp, pageContext = {}) {
  const accounts = await ensureConnectedAccounts();
  if (!accounts.length) {
    chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'auth_required' }).catch(() => {});
    return;
  }

  pendingFillResults.delete(tabId);
  createPollState(tabId, fieldTimestamp, pageContext);
  await persistPollState(tabId);
  pollLoop(tabId, 0);
}

async function pollLoop(tabId, retryCount) {
  const state = pollStates.get(tabId);
  if (!state) return;

  const { fieldTimestamp, startTime, pageContext, failedCodes } = state;
  const elapsed = Date.now() - startTime;

  // Timeout check
  if (elapsed > POLL_TIMEOUT) {
    chrome.tabs.sendMessage(tabId, { type: 'otp-timeout' }).catch(() => {});
    stopPolling(tabId);
    return;
  }

  const accounts = await getConnectedAccounts();
  if (!accounts.length) {
    if (retryCount < MAX_RETRY) {
      scheduleNext(tabId, retryCount + 1);
      return;
    }
    chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'auth_failed' }).catch(() => {});
    stopPolling(tabId);
    return;
  }

  try {
    const candidates = [];
    let sawMessages = false;

    for (const account of accounts) {
      const listResult = await fetchRecentMessages(account);

      if (!listResult?.messages?.length) {
        continue;
      }

      sawMessages = true;

      for (const msg of listResult.messages) {
        const cacheKey = `${account.provider || PROVIDER_GOOGLE}:${account.email}:${msg.id}`;
        const cached = state.seenMessages.get(cacheKey);

        if (cached) {
          if (!cached.tooOld && cached.candidate && !failedCodes.has(cached.candidate.code)) {
            candidates.push(cached.candidate);
          }
          continue;
        }

        const metadata = await fetchMessageDetail(account, msg.id);
        if (!metadata) continue;

        const subject = getSubject(metadata);
        const emailTimestamp = getMessageTimestamp(metadata);
        const tooOld = emailTimestamp < (fieldTimestamp - 30000); // 30s grace period

        const candidate = tooOld ? null : buildMessageCandidate(metadata, pageContext, account);
        cacheSeenMessage(state, cacheKey, {
          emailTimestamp,
          tooOld,
          candidate
        });

        if (candidate && !failedCodes.has(candidate.code)) {
          candidates.push(candidate);
        }
      }
    }

    if (!sawMessages) {
      scheduleNext(tabId, 0);
      return;
    }

    // Pick the highest-scoring candidate across recent emails so unrelated
    // codes from other services do not win just because they arrived later.
    const bestCandidate = candidates
      .sort((a, b) => b.totalScore - a.totalScore || b.emailTimestamp - a.emailTimestamp)[0];

    if (bestCandidate) {
      // Verification link candidate (no code, but has a link)
      if (!bestCandidate.code && bestCandidate.verificationLink) {
        const autoOpen = shouldAutoOpenVerificationLink(bestCandidate);
        chrome.tabs.sendMessage(tabId, {
          type: 'verification-link',
          url: bestCandidate.verificationLink,
          linkText: bestCandidate.verificationLinkText,
          sender: bestCandidate.sender,
          autoOpen
        }).catch(() => {});

        const stats = await recordSuccessfulFill();
        await chrome.storage.session.set({
          lastFill: {
            fullCode: null,
            code: null,
            verificationLink: bestCandidate.verificationLink,
            sender: bestCandidate.sender,
            provider: bestCandidate.provider,
            accountEmail: bestCandidate.accountEmail,
            time: Date.now(),
            statsSnapshot: stats
          }
        });

        stopPolling(tabId);
        return;
      }

      // OTP code candidate
      chrome.tabs.sendMessage(tabId, {
        type: 'otp-code',
        code: bestCandidate.code,
        sender: bestCandidate.sender
      }).catch(() => {});

      pendingFillResults.set(tabId, {
        fullCode: bestCandidate.code,
        sender: bestCandidate.sender,
        provider: bestCandidate.provider,
        accountEmail: bestCandidate.accountEmail,
        deliveredAt: Date.now()
      });

      chrome.storage.session.set({
        lastFill: buildLastCodeRecord({
          fullCode: bestCandidate.code,
          sender: bestCandidate.sender,
          provider: bestCandidate.provider,
          accountEmail: bestCandidate.accountEmail,
          status: 'pending'
        })
      }).catch(() => {});

      stopPolling(tabId);
      return;
    }

    scheduleNext(tabId, 0);
  } catch (err) {
    console.error('Poll error:', err.message);
    if (retryCount < MAX_RETRY) {
      scheduleNext(tabId, retryCount + 1);
    } else {
      chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'inbox_unavailable' }).catch(() => {});
      stopPolling(tabId);
    }
  }
}

function scheduleNext(tabId, retryCount) {
  const state = pollStates.get(tabId);
  if (!state) return;

  const interval = getPollIntervalMs(state.attempt);
  state.attempt += 1;
  persistPollState(tabId).catch(() => {});

  const timer = setTimeout(() => pollLoop(tabId, retryCount), interval);
  pollTimers.set(tabId, timer);
}

function stopPolling(tabId) {
  const timer = pollTimers.get(tabId);
  if (timer) clearTimeout(timer);
  pollTimers.delete(tabId);
  pollStates.delete(tabId);
  chrome.storage.session.remove(`poll_${tabId}`).catch(() => {});
}

// ============================================================
// MESSAGE HANDLING
// ============================================================
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'otp-keepalive') return;

  const tabId = port.sender?.tab?.id;
  if (!tabId) return;

  activePorts.set(tabId, port);

  port.onDisconnect.addListener(() => {
    activePorts.delete(tabId);
    // Don't stop polling immediately — content.js may reconnect after SW restart
    // Give it 5 seconds to reconnect before cleaning up
    setTimeout(() => {
      if (!activePorts.has(tabId)) {
        stopPolling(tabId);
      }
    }, 5000);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'otp-field-found') {
    const tabId = sender.tab?.id;
    if (!tabId) return;
    const pageContext = message.pageContext || {
      url: sender.tab?.url || '',
      hostname: (() => {
        try {
          return new URL(sender.tab?.url || '').hostname;
        } catch {
          return '';
        }
      })(),
      title: sender.tab?.title || '',
      siteTokens: []
    };

    getExtensionEnabled().then((enabled) => {
      if (!enabled) {
        chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'disabled' }).catch(() => {});
        sendResponse({ status: 'disabled' });
        return;
      }

      // If this is an upgrade (better OTP field found), restart polling with fresh timestamp
      if (message.isUpgrade && pollTimers.has(tabId)) {
        stopPolling(tabId);
        startPolling(tabId, message.timestamp || Date.now(), pageContext);
        sendResponse({ status: 'polling_restarted' });
        return;
      }

      // Don't start duplicate polls
      if (pollTimers.has(tabId)) {
        sendResponse({ status: 'already_polling' });
        return;
      }

      startPolling(tabId, message.timestamp || Date.now(), pageContext);
      sendResponse({ status: 'polling_started' });
    });
    return true;
  }

  if (message.type === 'otp-disconnect') {
    const tabId = sender.tab?.id;
    if (tabId) stopPolling(tabId);
  }

  if (message.type === 'otp-retry') {
    const tabId = sender.tab?.id;
    if (!tabId) return;

    const pageContext = message.pageContext || {
      url: sender.tab?.url || '',
      hostname: (() => {
        try {
          return new URL(sender.tab?.url || '').hostname;
        } catch {
          return '';
        }
      })(),
      title: sender.tab?.title || '',
      siteTokens: []
    };

    const existingState = pollStates.get(tabId);
    const failedCode = typeof message.failedCode === 'string' ? message.failedCode.trim() : '';

    if (existingState && failedCode) {
      const existingTimer = pollTimers.get(tabId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        pollTimers.delete(tabId);
      }
      existingState.failedCodes.add(failedCode);
      pendingFillResults.delete(tabId);
      existingState.fieldTimestamp = Date.now();
      existingState.pageContext = pageContext;
      existingState.startTime = Date.now();
      existingState.attempt = 0;
      persistPollState(tabId).catch(() => {});
      pollLoop(tabId, 0);
      sendResponse({ status: 'retrying' });
      return true;
    }

    stopPolling(tabId);
    pendingFillResults.delete(tabId);
    startPolling(tabId, Date.now(), pageContext);
    sendResponse({ status: 'retry_started' });
    return true;
  }

  if (message.type === 'otp-fill-result') {
    const tabId = sender.tab?.id;
    if (!tabId) {
      sendResponse({ success: false });
      return false;
    }

    const pending = pendingFillResults.get(tabId);
    if (!pending) {
      sendResponse({ success: false, reason: 'no_pending_fill' });
      return false;
    }

    const deliveredRecently = (Date.now() - pending.deliveredAt) <= 10 * 60 * 1000;
    const matchesCode = !message.code || message.code === pending.fullCode;
    if (!deliveredRecently || !matchesCode) {
      sendResponse({ success: false, reason: 'stale_or_mismatch' });
      return false;
    }

    if (!message.success) {
      chrome.storage.session.set({
        lastFill: buildLastCodeRecord({
          fullCode: pending.fullCode,
          sender: pending.sender,
          provider: pending.provider,
          accountEmail: pending.accountEmail,
          status: message.reason === 'manual_required' ? 'manual_required' : 'failed'
        })
      }).catch(() => {});
      sendResponse({ success: true, status: 'manual_required' });
      return false;
    }

    pendingFillResults.delete(tabId);
    recordSuccessfulFill().then(async (stats) => {
      await chrome.storage.session.set({
        lastFill: buildLastCodeRecord({
          fullCode: pending.fullCode,
          sender: pending.sender,
          provider: pending.provider,
          accountEmail: pending.accountEmail,
          status: 'filled',
          statsSnapshot: stats
        })
      });
      sendResponse({ success: true });
    }).catch(() => {
      sendResponse({ success: false, reason: 'record_failed' });
    });
    return true;
  }

  if (message.type === 'get-status') {
    Promise.all([
      chrome.storage.session.get(['lastFill']),
      chrome.storage.local.get([AUTH_NOTICE_STORAGE_KEY])
    ]).then(async ([sessionData, localData]) => {
      const accounts = await getConnectedAccounts();
      const stats = await getLifetimeStats();
      const enabled = await getExtensionEnabled();
      const lastFill = sessionData.lastFill?.fullCode ? sessionData.lastFill : null;
      sendResponse({
        enabled,
        connected: accounts.length > 0,
        accounts: getPublicAccounts(accounts),
        lastFill,
        stats,
        authNotice: localData[AUTH_NOTICE_STORAGE_KEY] || null,
        maxAccounts: MAX_CONNECTED_ACCOUNTS
      });
    });
    return true; // async sendResponse
  }

  if (message.type === 'open-verification-link') {
    const url = typeof message.url === 'string' ? message.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) {
      sendResponse({ success: false });
      return false;
    }

    chrome.tabs.create({ url, active: true }).then(() => {
      sendResponse({ success: true });
    }).catch(() => {
      sendResponse({ success: false });
    });
    return true;
  }

  if (message.type === 'connect-gmail' || message.type === 'connect-google') {
    launchOAuthFlow(PROVIDER_GOOGLE, '', { force: true }).then(async result => {
      if (result && !result.error) {
        await Promise.all([
          chrome.storage.session.remove('lastFill'),
          chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY)
        ]);
      }
      const accounts = await getConnectedAccounts();
      sendResponse({
        success: Boolean(result && !result.error),
        error: result?.error || null,
        accounts: getPublicAccounts(accounts),
        maxAccounts: MAX_CONNECTED_ACCOUNTS
      });
    });
    return true;
  }

  if (message.type === 'connect-microsoft') {
    launchOAuthFlow(PROVIDER_MICROSOFT, '', { force: true }).then(async result => {
      if (result && !result.error) {
        await Promise.all([
          chrome.storage.session.remove('lastFill'),
          chrome.storage.local.remove(AUTH_NOTICE_STORAGE_KEY)
        ]);
      }
      const accounts = await getConnectedAccounts();
      sendResponse({
        success: Boolean(result && !result.error),
        error: result?.error || null,
        accounts: getPublicAccounts(accounts),
        maxAccounts: MAX_CONNECTED_ACCOUNTS
      });
    });
    return true;
  }

  if (message.type === 'disconnect-gmail' || message.type === 'disconnect-inboxes') {
    disconnectGmail().then(() => {
      sendResponse({ success: true });
    }).catch(() => {
      sendResponse({ success: false });
    });
    return true;
  }

  if (message.type === 'remove-account') {
    removeConnectedAccount(
      String(message.email || '').toLowerCase(),
      message.provider === PROVIDER_MICROSOFT ? PROVIDER_MICROSOFT : PROVIDER_GOOGLE
    ).then((accounts) => {
      sendResponse({
        success: true,
        accounts: getPublicAccounts(accounts),
        maxAccounts: MAX_CONNECTED_ACCOUNTS
      });
    }).catch(() => {
      sendResponse({ success: false });
    });
    return true;
  }

  if (message.type === 'set-enabled') {
    setExtensionEnabled(message.enabled !== false).then((enabled) => {
      sendResponse({ success: true, enabled });
    }).catch(() => {
      sendResponse({ success: false });
    });
    return true;
  }
});

// ============================================================
// SERVICE WORKER RECOVERY
// ============================================================
chrome.runtime.onStartup.addListener(async () => {
  updatePopupBadge('');

  // Check for in-progress polls after browser restart
  const allStorage = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(allStorage)) {
    if (key.startsWith('poll_') && value.tabId) {
      const elapsed = Date.now() - value.startTime;
      if (elapsed < POLL_TIMEOUT) {
        createPollState(
          value.tabId,
          value.fieldTimestamp,
          value.pageContext || {},
          value.startTime,
          value.attempt || 0
        );
        pollLoop(value.tabId, 0);
      } else {
        chrome.storage.session.remove(key).catch(() => {});
      }
    }
  }
});

// Content scripts are declared in manifest.json (static injection).
// No need for registerContentScripts — manifest handles it reliably.

// ============================================================
// POPUP BADGE
// ============================================================
function updatePopupBadge(text) {
  chrome.action.setBadgeText({ text: text || '' });
  chrome.action.setBadgeBackgroundColor({ color: text ? '#e74c3c' : '#2ecc71' });
}
