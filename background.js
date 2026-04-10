// OTP Filler — Background Service Worker
// Gmail OAuth + API polling + email parsing + message routing

// ============================================================
// CONFIG
// ============================================================
const CLIENT_ID = '52425761794-hscs6mnmcl10lt132qr62520ob07sc6c.apps.googleusercontent.com';
const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly';
const REDIRECT_URL = chrome.identity.getRedirectURL();
const GMAIL_API = 'https://www.googleapis.com/gmail/v1/users/me';

const POLL_FAST_INTERVAL = 3000;   // 3s for first 15s
const POLL_SLOW_INTERVAL = 5000;   // 5s after
const POLL_FAST_DURATION = 15000;  // fast phase lasts 15s
const POLL_TIMEOUT = 180000;       // 3 minutes total
const MAX_RETRY = 3;

// ============================================================
// STATE
// ============================================================
const activePorts = new Map(); // tabId -> port
const pollTimers = new Map();  // tabId -> timeoutId

// ============================================================
// OAUTH
// ============================================================
async function getAccessToken() {
  const token = await chrome.storage.session.get('gmail_token');
  if (token.gmail_token) {
    return token.gmail_token;
  }
  return launchOAuthFlow();
}

async function launchOAuthFlow() {
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', CLIENT_ID);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URL);
  authUrl.searchParams.set('scope', SCOPES);

  try {
    const redirectResult = await chrome.identity.launchWebAuthFlow({
      url: authUrl.toString(),
      interactive: true
    });

    const url = new URL(redirectResult);
    const params = new URLSearchParams(url.hash.substring(1));
    const accessToken = params.get('access_token');

    if (!accessToken) {
      throw new Error('No access token in redirect');
    }

    await chrome.storage.session.set({ gmail_token: accessToken });
    return accessToken;
  } catch (err) {
    console.error('OAuth failed:', err.message);
    updatePopupBadge('!');
    return null;
  }
}

async function clearTokenAndRetry() {
  await chrome.storage.session.remove('gmail_token');
  return launchOAuthFlow();
}

// ============================================================
// GMAIL API
// ============================================================
async function fetchRecentMessages(token) {
  const url = `${GMAIL_API}/messages?q=newer_than:2m&maxResults=5`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });

  if (res.status === 401) {
    const newToken = await clearTokenAndRetry();
    if (!newToken) return null;
    const retry = await fetch(url, {
      headers: { Authorization: `Bearer ${newToken}` }
    });
    if (!retry.ok) return null;
    return retry.json();
  }

  if (res.status === 403) {
    console.warn('Gmail API rate limit or forbidden');
    return null;
  }

  if (!res.ok) {
    console.error('Gmail API error:', res.status);
    return null;
  }

  return res.json();
}

async function fetchMessageDetail(token, messageId) {
  const url = `${GMAIL_API}/messages/${messageId}?format=full`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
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
  if (!message?.payload) return '';

  // Single-part message
  if (message.payload.body?.data) {
    return decodeBase64Url(message.payload.body.data);
  }

  // Multipart message
  return extractBodyFromParts(message.payload.parts);
}

function getSenderName(message) {
  const fromHeader = message?.payload?.headers?.find(
    h => h.name.toLowerCase() === 'from'
  );
  if (!fromHeader) return 'Unknown';
  // Extract name from "Name <email>" format
  const match = fromHeader.value.match(/^([^<]+)/);
  return match ? match[1].trim().replace(/"/g, '') : fromHeader.value;
}

function getSubject(message) {
  const subjectHeader = message?.payload?.headers?.find(
    h => h.name.toLowerCase() === 'subject'
  );
  return subjectHeader?.value || '';
}

// Check if message subject looks like it might contain an OTP
function isPromisingMessage(message) {
  const subject = getSubject(message).toLowerCase();
  const otpKeywords = [
    'verif', 'code', 'otp', 'one-time', 'passcode', 'pin',
    'confirm', 'security', 'login', 'sign in', 'sign-in',
    'authenticate', 'two-factor', '2fa', 'mfa'
  ];
  return otpKeywords.some(kw => subject.includes(kw));
}

function extractCode(bodyText) {
  if (!bodyText) return null;

  // Strip HTML tags
  const text = bodyText.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));

  const OTP_KEYWORDS = [
    'code', 'otp', 'verification', 'verify', 'one-time',
    'passcode', 'pin', 'token', 'password'
  ];

  // Strategy 1: Keyword-adjacent digit match
  // Find keywords, then look for 4-8 digit sequences within 100 chars
  for (const keyword of OTP_KEYWORDS) {
    const kwRegex = new RegExp(keyword, 'gi');
    let kwMatch;
    while ((kwMatch = kwRegex.exec(text)) !== null) {
      const start = Math.max(0, kwMatch.index - 100);
      const end = Math.min(text.length, kwMatch.index + keyword.length + 100);
      const window = text.substring(start, end);

      const digitMatches = [...window.matchAll(/\b(\d{4,8})\b/g)];
      for (const dm of digitMatches) {
        const code = dm[1];
        if (isFalsePositive(code, window, dm.index)) continue;
        return code;
      }
    }
  }

  // Strategy 2: If exactly one 4-8 digit sequence exists, use it
  const allDigits = [...text.matchAll(/\b(\d{4,8})\b/g)];
  const validDigits = allDigits.filter(
    dm => !isFalsePositive(dm[1], text, dm.index)
  );
  if (validDigits.length === 1) {
    return validDigits[0][1];
  }

  return null;
}

function isFalsePositive(code, context, position) {
  // Date patterns: MM/DD/YYYY, DD/MM/YYYY, YYYY-MM-DD
  const before = context.substring(Math.max(0, position - 5), position);
  const after = context.substring(position + code.length, position + code.length + 5);

  if (/[\/\-]/.test(before.slice(-1)) || /^[\/\-]/.test(after)) return true;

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

  return false;
}

// ============================================================
// POLLING
// ============================================================
async function startPolling(tabId, fieldTimestamp) {
  const token = await getAccessToken();
  if (!token) {
    chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'auth_failed' }).catch(() => {});
    return;
  }

  // Save poll state for service worker recovery
  await chrome.storage.session.set({
    [`poll_${tabId}`]: {
      tabId,
      fieldTimestamp,
      startTime: Date.now()
    }
  });

  pollLoop(tabId, fieldTimestamp, Date.now(), 0);
}

async function pollLoop(tabId, fieldTimestamp, startTime, retryCount) {
  const elapsed = Date.now() - startTime;

  // Timeout check
  if (elapsed > POLL_TIMEOUT) {
    chrome.tabs.sendMessage(tabId, { type: 'otp-timeout' }).catch(() => {});
    stopPolling(tabId);
    return;
  }

  const token = await getAccessToken();
  if (!token) {
    if (retryCount < MAX_RETRY) {
      scheduleNext(tabId, fieldTimestamp, startTime, retryCount + 1, elapsed);
      return;
    }
    chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'auth_failed' }).catch(() => {});
    stopPolling(tabId);
    return;
  }

  try {
    const listResult = await fetchRecentMessages(token);
    if (!listResult?.messages?.length) {
      scheduleNext(tabId, fieldTimestamp, startTime, 0, elapsed);
      return;
    }

    // Pre-filter: only fetch full body for promising messages
    for (const msg of listResult.messages) {
      const metadata = await fetchMessageDetail(token, msg.id);
      if (!metadata) continue;

      // Check if subject looks promising before parsing body
      // For efficiency, skip non-OTP-looking emails
      const subject = getSubject(metadata);
      const isPromising = isPromisingMessage(metadata);

      // If not promising by subject, check if it's the only recent message
      // (some services send OTP with generic subjects)
      if (!isPromising && listResult.messages.length > 1) continue;

      const body = getMessageBody(metadata);
      const code = extractCode(body);

      if (code) {
        const sender = getSenderName(metadata);
        chrome.tabs.sendMessage(tabId, {
          type: 'otp-code',
          code,
          sender
        }).catch(() => {});

        // Save last fill info for popup
        await chrome.storage.session.set({
          lastFill: { code: code.substring(0, 2) + '****', sender, time: Date.now() }
        });

        stopPolling(tabId);
        return;
      }
    }

    scheduleNext(tabId, fieldTimestamp, startTime, 0, elapsed);
  } catch (err) {
    console.error('Poll error:', err.message);
    if (retryCount < MAX_RETRY) {
      scheduleNext(tabId, fieldTimestamp, startTime, retryCount + 1, elapsed);
    } else {
      chrome.tabs.sendMessage(tabId, { type: 'otp-error', error: 'gmail_unavailable' }).catch(() => {});
      stopPolling(tabId);
    }
  }
}

function scheduleNext(tabId, fieldTimestamp, startTime, retryCount, elapsed) {
  const interval = elapsed < POLL_FAST_DURATION ? POLL_FAST_INTERVAL : POLL_SLOW_INTERVAL;
  const timer = setTimeout(() => pollLoop(tabId, fieldTimestamp, startTime, retryCount), interval);
  pollTimers.set(tabId, timer);
}

function stopPolling(tabId) {
  const timer = pollTimers.get(tabId);
  if (timer) clearTimeout(timer);
  pollTimers.delete(tabId);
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

    // Don't start duplicate polls
    if (pollTimers.has(tabId)) {
      sendResponse({ status: 'already_polling' });
      return;
    }

    startPolling(tabId, message.timestamp || Date.now());
    sendResponse({ status: 'polling_started' });
  }

  if (message.type === 'otp-disconnect') {
    const tabId = sender.tab?.id;
    if (tabId) stopPolling(tabId);
  }

  if (message.type === 'get-status') {
    chrome.storage.session.get(['gmail_token', 'lastFill']).then(data => {
      sendResponse({
        connected: !!data.gmail_token,
        lastFill: data.lastFill || null
      });
    });
    return true; // async sendResponse
  }

  if (message.type === 'connect-gmail') {
    launchOAuthFlow().then(token => {
      sendResponse({ success: !!token });
    });
    return true;
  }
});

// ============================================================
// SERVICE WORKER RECOVERY
// ============================================================
chrome.runtime.onStartup.addListener(async () => {
  // Check for in-progress polls after browser restart
  const allStorage = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(allStorage)) {
    if (key.startsWith('poll_') && value.tabId) {
      const elapsed = Date.now() - value.startTime;
      if (elapsed < POLL_TIMEOUT) {
        pollLoop(value.tabId, value.fieldTimestamp, value.startTime, 0);
      } else {
        chrome.storage.session.remove(key).catch(() => {});
      }
    }
  }
});

// Register content scripts programmatically
chrome.runtime.onInstalled.addListener(async () => {
  try {
    await chrome.scripting.registerContentScripts([{
      id: 'otp-detector',
      matches: ['*://*/*'],
      js: ['content.js'],
      runAt: 'document_idle',
      allFrames: true
    }]);
  } catch (err) {
    // Script may already be registered
    if (!err.message?.includes('already registered')) {
      console.error('Failed to register content script:', err);
    }
  }
});

// ============================================================
// POPUP BADGE
// ============================================================
function updatePopupBadge(text) {
  chrome.action.setBadgeText({ text: text || '' });
  chrome.action.setBadgeBackgroundColor({ color: text ? '#e74c3c' : '#2ecc71' });
}
