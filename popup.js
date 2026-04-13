// Codefill — Popup Script

const statusText = document.getElementById('statusText');
const heroTitle = document.getElementById('heroTitle');
const heroSection = document.querySelector('.hero');
const authNotice = document.getElementById('authNotice');
const authNoticeText = document.getElementById('authNoticeText');
const detailsPanel = document.getElementById('detailsPanel');
const accountsBox = document.getElementById('accountsBox');
const accountsMeta = document.getElementById('accountsMeta');
const accountsList = document.getElementById('accountsList');
const settingsBtn = document.getElementById('settingsBtn');
const settingsMenu = document.getElementById('settingsMenu');
const toggleManageBtn = document.getElementById('toggleManageBtn');
const disconnectAllBtn = document.getElementById('disconnectAllBtn');
const lastFillDivider = document.getElementById('lastFillDivider');
const lastFillBox = document.getElementById('lastFillBox');
const lastFillTime = document.getElementById('lastFillTime');
const lastFillTop = document.getElementById('lastFillTop');
const lastFillCode = document.getElementById('lastFillCode');
const lastFillSource = document.getElementById('lastFillSource');
const lastFillEmpty = document.getElementById('lastFillEmpty');
const lastFillEmptyText = document.getElementById('lastFillEmptyText');
const revealCodeBtn = document.getElementById('revealCodeBtn');
const copyCodeBtn = document.getElementById('copyCodeBtn');
const statsDivider = document.getElementById('statsDivider');
const statsBox = document.getElementById('statsBox');
const statsFills = document.getElementById('statsFills');
const statsTabSwitches = document.getElementById('statsTabSwitches');
const statsTimeSaved = document.getElementById('statsTimeSaved');
const connectGoogleBtn = document.getElementById('connectGoogleBtn');
const connectMicrosoftBtn = document.getElementById('connectMicrosoftBtn');
const themeToggle = document.getElementById('themeToggle');
const enabledToggle = document.getElementById('enabledToggle');
const toast = document.getElementById('toast');

const MAX_CONNECTED_ACCOUNTS = 5;
const THEME_STORAGE_KEY = 'popup_theme';
const EMPTY_STATE_INDEX_KEY = 'popup_empty_state_index';
const DARK_THEME = 'dark';
const LIGHT_THEME = 'light';
const RECENT_FILL_WINDOW_MS = 30 * 60 * 1000;
const EMPTY_LAST_FILL_MESSAGES = [
  'Waiting for the next verification code.',
  'Nothing recent yet. Link an inbox and trigger a verification flow.',
  'The next code will show up here when a sign-in flow starts.',
  'No recent code. Open a sign-in flow and this panel will update.'
];
const EMPTY_LAST_FILL_NO_ACCOUNT_MESSAGES = [
  'Link a Gmail or Microsoft inbox to start catching verification codes.',
  'No inbox linked yet. Add one and this panel will update when a fill happens.',
  'Link an account first. Recent verification codes will show up here.'
];

let currentAccounts = [];
let currentLastFill = null;
let currentStats = null;
let currentMaxAccounts = MAX_CONNECTED_ACCOUNTS;
let currentTheme = LIGHT_THEME;
let currentEnabled = true;
let currentAuthNotice = null;
let managingAccounts = false;
let revealLastFillCode = false;
let toastTimer = null;
let emptyStateTimer = null;
let emptyStateMessageIndex = 0;

function getTimeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return 'over a day ago';
}

function formatSavedTime(totalSeconds) {
  if (totalSeconds < 60) return '<1m';

  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.round((minutes / 60) * 10) / 10;
  if (hours < 10) return `${hours}h`;
  return `${Math.round(hours)}h`;
}

function getAccountSubtitle(account) {
  const domain = account.email.split('@')[1];
  if (!domain) {
    return '';
  }
  return '';
}

function getDisplayCode(lastFill) {
  if (!lastFill) return '';
  if (!lastFill.fullCode) return '';
  if (revealLastFillCode) return lastFill.fullCode;

  const visiblePrefix = lastFill.fullCode.slice(0, Math.min(2, lastFill.fullCode.length));
  return `${visiblePrefix}***`;
}

function getLastCodeStatusText(lastFill) {
  if (!lastFill) return '';
  if (lastFill.status === 'manual_required') return 'Code copied. Paste it into the page.';
  if (lastFill.status === 'pending') return 'Code found. Trying to fill it now.';
  if (lastFill.status === 'filled') return '';
  if (lastFill.status === 'failed') return 'Code found, but autofill was blocked on the page.';
  return '';
}

function renderLastFillCode() {
  lastFillCode.textContent = getDisplayCode(currentLastFill);
  const hasLastFill = Boolean(currentLastFill?.fullCode);
  revealCodeBtn.classList.toggle('hidden', !hasLastFill);
  copyCodeBtn.classList.toggle('hidden', !hasLastFill);
  revealCodeBtn.disabled = !hasLastFill;
  copyCodeBtn.disabled = !hasLastFill;
}

function stopEmptyStateTyping() {
  if (emptyStateTimer) {
    clearTimeout(emptyStateTimer);
    emptyStateTimer = null;
  }
}

function startEmptyStateTyping() {
  stopEmptyStateTyping();

  const messages = currentAccounts.length > 0
    ? EMPTY_LAST_FILL_MESSAGES
    : EMPTY_LAST_FILL_NO_ACCOUNT_MESSAGES;
  const message = messages[emptyStateMessageIndex % messages.length];
  let charIndex = 0;

  lastFillEmptyText.textContent = '';

  function tick() {
    charIndex += 1;
    lastFillEmptyText.textContent = message.slice(0, charIndex);

    if (charIndex < message.length) {
      emptyStateTimer = setTimeout(tick, 22);
      return;
    }

    emptyStateMessageIndex = (emptyStateMessageIndex + 1) % messages.length;
    chrome.storage.local.set({ [EMPTY_STATE_INDEX_KEY]: emptyStateMessageIndex }).catch(() => {});
  }

  emptyStateTimer = setTimeout(tick, 80);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove('hidden');
  requestAnimationFrame(() => toast.classList.add('visible'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    setTimeout(() => toast.classList.add('hidden'), 180);
  }, 1400);
}

function setEnabledState(enabled) {
  currentEnabled = Boolean(enabled);
  enabledToggle.dataset.enabled = String(currentEnabled);
}

function setTheme(theme) {
  currentTheme = theme === DARK_THEME ? DARK_THEME : LIGHT_THEME;
  document.documentElement.dataset.theme = currentTheme;
  chrome.storage.local.set({ [THEME_STORAGE_KEY]: currentTheme }).catch(() => {});
}

function toggleTheme() {
  setTheme(currentTheme === DARK_THEME ? LIGHT_THEME : DARK_THEME);
}

function hydrateTheme() {
  chrome.storage.local.get(THEME_STORAGE_KEY, (data) => {
    const preferred = data?.[THEME_STORAGE_KEY];
    const systemPrefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme(preferred || (systemPrefersDark ? DARK_THEME : LIGHT_THEME));
  });
}

function hydrateEmptyStateIndex() {
  chrome.storage.local.get(EMPTY_STATE_INDEX_KEY, (data) => {
    emptyStateMessageIndex = Number.isInteger(data?.[EMPTY_STATE_INDEX_KEY])
      ? data[EMPTY_STATE_INDEX_KEY]
      : 0;
  });
}

function renderAccounts(accounts) {
  accountsList.replaceChildren();

  for (const account of accounts) {
    const row = document.createElement('div');
    row.className = 'account-row';

    const copy = document.createElement('div');
    copy.className = 'account-copy';
    const dot = document.createElement('span');
    dot.className = 'account-dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'account-name';
    name.textContent = account.email;

    const detail = document.createElement('div');
    detail.className = 'account-detail';
    detail.textContent = getAccountSubtitle(account);

    const removeButton = document.createElement('button');
    removeButton.className = `account-remove${managingAccounts ? '' : ' hidden'}`;
    removeButton.type = 'button';
    removeButton.setAttribute('aria-label', `Remove ${account.email}`);
    removeButton.textContent = '×';
    removeButton.addEventListener('click', () => removeAccount(account));

    text.append(name);
    if (detail.textContent) {
      text.append(detail);
    }
    copy.append(dot, text);
    row.append(copy, removeButton);
    accountsList.appendChild(row);
  }
}

function setManagingAccounts(nextManaging) {
  managingAccounts = Boolean(nextManaging);
  renderAccounts(currentAccounts);
  toggleManageBtn.textContent = managingAccounts ? 'Done managing' : 'Manage inboxes';
}

function removeAccount(account) {
  chrome.runtime.sendMessage({
    type: 'remove-account',
    email: account.email,
    provider: account.provider
  }, (response) => {
    if (chrome.runtime.lastError || !response?.success) {
      showToast('Could not remove inbox');
      return;
    }

    updateUI(
      response.accounts || [],
      currentLastFill,
      currentStats,
      response.maxAccounts || currentMaxAccounts,
      currentEnabled,
      currentAuthNotice
    );
    showToast('Inbox removed');
  });
}

function updateStatusWithConnectError(response) {
  showToast(
    response?.error === 'max_accounts'
      ? 'Inbox limit reached'
      : response?.error === 'microsoft_not_configured'
        ? 'Microsoft setup needed'
        : 'Connection failed'
  );
}

function getAuthNoticeMessage(authState) {
  if (!authState || authState.type !== 'token_expired') {
    return '';
  }

  const providerLabel = authState.provider === 'microsoft' ? 'Microsoft' : 'Google';
  const email = authState.email ? ` for ${authState.email}` : '';
  return `${providerLabel} inbox access expired${email}. Connect again.`;
}

function updateUI(accounts, lastFill, stats, maxAccounts = MAX_CONNECTED_ACCOUNTS, enabled = true, authState = null) {
  currentAccounts = accounts;
  currentStats = stats;
  currentMaxAccounts = maxAccounts || MAX_CONNECTED_ACCOUNTS;
  currentEnabled = enabled !== false;
  currentAuthNotice = authState || null;
  revealLastFillCode = false;

  const connected = accounts.length > 0;
  const accountCount = accounts.length;
  const atAccountLimit = accountCount >= currentMaxAccounts;
  const hasStats = Boolean(stats && stats.fills > 0);
  const hasRecentLastFill = Boolean(
    lastFill?.fullCode &&
    Number.isFinite(lastFill.time) &&
    (Date.now() - lastFill.time) <= RECENT_FILL_WINDOW_MS
  );
  currentLastFill = hasRecentLastFill ? lastFill : null;
  setEnabledState(currentEnabled);

  heroTitle.textContent = currentEnabled ? 'Connected' : 'Paused';
  statusText.textContent = `${accountCount} / ${currentMaxAccounts}`;
  accountsMeta.textContent = `${accountCount} / ${currentMaxAccounts}`;
  heroSection.classList.toggle('hidden', connected);
  authNotice.classList.toggle('hidden', !currentAuthNotice);
  authNoticeText.textContent = getAuthNoticeMessage(currentAuthNotice);

  connectGoogleBtn.disabled = atAccountLimit;
  connectMicrosoftBtn.disabled = atAccountLimit;

  connectGoogleBtn.textContent = atAccountLimit ? 'Limit Reached' : 'Link Gmail';
  connectMicrosoftBtn.textContent = atAccountLimit ? 'Limit Reached' : 'Link Microsoft';
  accountsBox.classList.toggle('hidden', !connected);
  settingsBtn.classList.toggle('hidden', !connected);
  settingsMenu.classList.add('hidden');
  toggleManageBtn.textContent = managingAccounts ? 'Done managing' : 'Manage inboxes';

  if (connected) {
    renderAccounts(accounts);
  } else {
    accountsList.replaceChildren();
    managingAccounts = false;
  }

  if (hasRecentLastFill) {
    lastFillBox.classList.remove('hidden');
    lastFillTime.textContent = getTimeAgo(lastFill.time);
    lastFillTop.classList.remove('hidden');
    lastFillSource.classList.remove('hidden');
    lastFillEmpty.classList.add('hidden');
    renderLastFillCode();
    const statusText = getLastCodeStatusText(lastFill);
    const sourceBits = [];
    if (lastFill.sender) sourceBits.push(lastFill.sender);
    if (lastFill.accountEmail) sourceBits.push(lastFill.accountEmail);
    const sourceLine = sourceBits.join(' · ');
    lastFillSource.textContent = statusText
      ? [sourceLine, statusText].filter(Boolean).join(' — ')
      : sourceLine;
    stopEmptyStateTyping();
  } else {
    lastFillBox.classList.remove('hidden');
    lastFillTime.textContent = '';
    lastFillTop.classList.add('hidden');
    lastFillSource.classList.add('hidden');
    lastFillCode.textContent = '';
    lastFillSource.textContent = '';
    lastFillEmpty.classList.remove('hidden');
    renderLastFillCode();
    startEmptyStateTyping();
  }

  if (hasStats) {
    statsBox.classList.remove('hidden');
    statsFills.textContent = String(stats.fills);
    statsTabSwitches.textContent = String(stats.tabSwitchesAvoided || 0);
    statsTimeSaved.textContent = formatSavedTime(stats.estimatedSecondsSaved || 0);
  } else {
    statsBox.classList.add('hidden');
    statsFills.textContent = '0';
    statsTabSwitches.textContent = '0';
    statsTimeSaved.textContent = '0m';
  }

  lastFillDivider.classList.toggle('hidden', !connected);
  statsDivider.classList.toggle('hidden', !hasStats || (!connected && !hasRecentLastFill));
  detailsPanel.classList.toggle('hidden', !connected && !hasStats);
}

function handleConnectResponse(response) {
  if (response?.success) {
    updateUI(
      response.accounts || [],
      null,
      currentStats,
      response.maxAccounts || currentMaxAccounts,
      currentEnabled,
      null
    );
    showToast('Inbox linked');
    return;
  }

  updateUI(
    currentAccounts,
    null,
    currentStats,
    response?.maxAccounts || currentMaxAccounts,
    currentEnabled,
    currentAuthNotice
  );
  updateStatusWithConnectError(response);
}

function refreshStatus() {
  chrome.runtime.sendMessage({ type: 'get-status' }, (response) => {
    if (chrome.runtime.lastError) {
      updateUI([], null, null);
      return;
    }

    updateUI(
      response.accounts || [],
      response.lastFill || null,
      response.stats || null,
      response.maxAccounts || MAX_CONNECTED_ACCOUNTS,
      response.enabled,
      response.authNotice || null
    );
  });
}

chrome.storage.onChanged.addListener((changes) => {
  if (
    changes.lastFill ||
    changes.lifetime_stats ||
    changes.connected_accounts ||
    changes.extension_enabled ||
    changes.auth_notice
  ) {
    refreshStatus();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshStatus();
  }
});

window.addEventListener('focus', refreshStatus);

refreshStatus();

connectGoogleBtn.addEventListener('click', () => {
  connectGoogleBtn.textContent = 'Connecting...';
  connectGoogleBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-google' }, (response) => {
    handleConnectResponse(response);
  });
});

connectMicrosoftBtn.addEventListener('click', () => {
  connectMicrosoftBtn.textContent = 'Connecting...';
  connectMicrosoftBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-microsoft' }, (response) => {
    handleConnectResponse(response);
  });
});

toggleManageBtn.addEventListener('click', () => {
  setManagingAccounts(!managingAccounts);
  settingsMenu.classList.add('hidden');
});

disconnectAllBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'disconnect-inboxes' }, (response) => {
    settingsMenu.classList.add('hidden');

    if (response?.success) {
      updateUI([], null, currentStats, currentMaxAccounts, currentEnabled, null);
      showToast('All inboxes disconnected');
      return;
    }

    updateUI(currentAccounts, currentLastFill, currentStats, currentMaxAccounts, currentEnabled, currentAuthNotice);
    showToast('Disconnect failed');
  });
});

themeToggle.addEventListener('click', toggleTheme);

enabledToggle.addEventListener('click', () => {
  const nextEnabled = !currentEnabled;
  enabledToggle.disabled = true;

  chrome.runtime.sendMessage({ type: 'set-enabled', enabled: nextEnabled }, (response) => {
    enabledToggle.disabled = false;

    if (chrome.runtime.lastError || !response?.success) {
      return;
    }

    updateUI(
      currentAccounts,
      currentLastFill,
      currentStats,
      currentMaxAccounts,
      response.enabled,
      currentAuthNotice
    );
    showToast(response.enabled ? 'Autofill on' : 'Autofill off');
  });
});

settingsBtn.addEventListener('click', () => {
  settingsMenu.classList.toggle('hidden');
});

revealCodeBtn.addEventListener('click', () => {
  if (!currentLastFill?.fullCode) return;
  revealLastFillCode = !revealLastFillCode;
  renderLastFillCode();
});

copyCodeBtn.addEventListener('click', async () => {
  if (!currentLastFill?.fullCode) return;

  try {
    await navigator.clipboard.writeText(currentLastFill.fullCode);
    showToast('Code copied');
  } catch {
    showToast('Could not copy code');
  }
});

document.addEventListener('click', (event) => {
  if (!settingsMenu.classList.contains('hidden') && !settingsMenu.parentElement.contains(event.target)) {
    settingsMenu.classList.add('hidden');
  }

  if (managingAccounts && !settingsBtn.closest('.panel').contains(event.target)) {
    setManagingAccounts(false);
  }
});

hydrateTheme();
hydrateEmptyStateIndex();
