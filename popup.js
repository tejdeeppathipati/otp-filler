// OTP Filler — Popup Script

const statusDot = document.getElementById('statusDot');
const statusBadgeText = document.getElementById('statusBadgeText');
const statusText = document.getElementById('statusText');
const statusNote = document.getElementById('statusNote');
const detailsPanel = document.getElementById('detailsPanel');
const accountsBox = document.getElementById('accountsBox');
const accountsCount = document.getElementById('accountsCount');
const accountsList = document.getElementById('accountsList');
const lastFillDivider = document.getElementById('lastFillDivider');
const lastFillBox = document.getElementById('lastFillBox');
const lastFillTime = document.getElementById('lastFillTime');
const lastFillCode = document.getElementById('lastFillCode');
const lastFillSource = document.getElementById('lastFillSource');
const statsDivider = document.getElementById('statsDivider');
const statsBox = document.getElementById('statsBox');
const statsFills = document.getElementById('statsFills');
const statsTabSwitches = document.getElementById('statsTabSwitches');
const statsTimeSaved = document.getElementById('statsTimeSaved');
const connectGoogleBtn = document.getElementById('connectGoogleBtn');
const connectMicrosoftBtn = document.getElementById('connectMicrosoftBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const MAX_CONNECTED_ACCOUNTS = 5;

let currentAccounts = [];
let currentLastFill = null;
let currentStats = null;
let currentMaxAccounts = MAX_CONNECTED_ACCOUNTS;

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

function getAccountInitials(account) {
  const source = account.displayName && account.displayName !== account.email
    ? account.displayName
    : account.email.split('@')[0];

  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const initials = parts.slice(0, 2).map(part => part[0].toUpperCase()).join('');
  return initials || account.email[0].toUpperCase();
}

function getAccountSubtitle(account) {
  const providerLabel = account.provider === 'microsoft' ? 'Microsoft' : 'Google';
  if (account.displayName && account.displayName !== account.email) {
    return `${providerLabel} · ${account.email}`;
  }

  const domain = account.email.split('@')[1];
  return domain ? `${providerLabel} · ${domain}` : `${providerLabel} inbox`;
}

function renderAccounts(accounts) {
  accountsList.replaceChildren();

  for (const account of accounts) {
    const card = document.createElement('div');
    card.className = 'account-card';

    const badge = document.createElement('div');
    badge.className = 'account-badge';
    badge.textContent = getAccountInitials(account);

    const copy = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'account-name';
    name.textContent = account.displayName && account.displayName !== account.email
      ? account.displayName
      : account.email;

    const email = document.createElement('div');
    email.className = 'account-email';
    email.textContent = getAccountSubtitle(account);

    copy.append(name, email);
    card.append(badge, copy);
    accountsList.appendChild(card);
  }
}

function updateUI(accounts, lastFill, stats, maxAccounts = MAX_CONNECTED_ACCOUNTS) {
  currentAccounts = accounts;
  currentLastFill = lastFill;
  currentStats = stats;
  currentMaxAccounts = maxAccounts || MAX_CONNECTED_ACCOUNTS;
  connectGoogleBtn.disabled = false;
  connectMicrosoftBtn.disabled = false;
  disconnectBtn.disabled = false;

  const connected = accounts.length > 0;
  const accountCount = accounts.length;
  const accountLabel = `${accountCount} inbox${accountCount === 1 ? '' : 'es'}`;
  const atAccountLimit = accountCount >= currentMaxAccounts;

  statusDot.className = `status-dot ${connected ? 'connected' : 'disconnected'}`;
  statusBadgeText.textContent = connected ? 'Ready' : 'Offline';
  statusText.textContent = connected
    ? `Watching ${accountLabel}. It wakes only when a verification field appears, then checks recent mail and fills the best match.`
    : 'Connect a Google or Microsoft inbox and it will wait for a real verification screen before checking mail.';
  statusNote.textContent = connected
    ? `${accountCount}/${currentMaxAccounts} connected`
    : `Google Workspace and Microsoft 365 supported`;
  accountsCount.textContent = `${accountLabel} / ${currentMaxAccounts} max`;
  connectGoogleBtn.textContent = atAccountLimit ? 'Limit Reached' : connected ? 'Add Google' : 'Connect Google';
  connectMicrosoftBtn.textContent = atAccountLimit ? 'Limit Reached' : connected ? 'Add Microsoft' : 'Connect Microsoft';
  connectGoogleBtn.disabled = atAccountLimit;
  connectMicrosoftBtn.disabled = atAccountLimit;

  accountsBox.classList.toggle('hidden', !connected);
  disconnectBtn.classList.toggle('hidden', !connected);

  if (connected) {
    renderAccounts(accounts);
  } else {
    accountsList.replaceChildren();
  }

  if (lastFill) {
    lastFillBox.classList.remove('hidden');
    lastFillTime.textContent = getTimeAgo(lastFill.time);
    lastFillCode.textContent = lastFill.code;
    const providerLabel = lastFill.provider === 'microsoft' ? 'Microsoft' : 'Google';
    lastFillSource.textContent = lastFill.accountEmail
      ? `${lastFill.sender} via ${providerLabel} · ${lastFill.accountEmail}`
      : `${lastFill.sender}`;
  } else {
    lastFillBox.classList.add('hidden');
    lastFillTime.textContent = '';
    lastFillCode.textContent = '';
    lastFillSource.textContent = '';
  }

  const hasStats = Boolean(stats && stats.fills > 0);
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

  lastFillDivider.classList.toggle('hidden', !connected || !lastFill);
  statsDivider.classList.toggle('hidden', !hasStats || (!connected && !lastFill));
  detailsPanel.classList.toggle('hidden', !connected && !lastFill && !hasStats);
}

chrome.runtime.sendMessage({ type: 'get-status' }, (response) => {
  if (chrome.runtime.lastError) {
    updateUI([], null);
    return;
  }

  updateUI(
    response.accounts || [],
    response.lastFill || null,
    response.stats || null,
    response.maxAccounts || MAX_CONNECTED_ACCOUNTS
  );
});

function updateStatusWithConnectError(response) {
  statusText.textContent = response?.error === 'max_accounts'
    ? `You can connect up to ${response.maxAccounts || currentMaxAccounts} inboxes.`
    : response?.error === 'microsoft_not_configured'
      ? 'Microsoft inbox support needs a Microsoft app client ID in background.js.'
      : 'Connection failed. Try again.';
}

function handleConnectResponse(response) {
  if (response?.success) {
    updateUI(
      response.accounts || [],
      currentLastFill,
      currentStats,
      response.maxAccounts || currentMaxAccounts
    );
    return;
  }

  updateUI(
    currentAccounts,
    currentLastFill,
    currentStats,
    response?.maxAccounts || currentMaxAccounts
  );
  updateStatusWithConnectError(response);
}

connectGoogleBtn.addEventListener('click', () => {
  connectGoogleBtn.textContent = 'Connecting...';
  connectGoogleBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-google' }, (response) => {
    connectGoogleBtn.disabled = false;
    handleConnectResponse(response);
  });
});

connectMicrosoftBtn.addEventListener('click', () => {
  connectMicrosoftBtn.textContent = 'Connecting...';
  connectMicrosoftBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-microsoft' }, (response) => {
    connectMicrosoftBtn.disabled = false;
    handleConnectResponse(response);
  });
});

disconnectBtn.addEventListener('click', () => {
  disconnectBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'disconnect-gmail' }, (response) => {
    disconnectBtn.disabled = false;

    if (response?.success) {
      updateUI([], null, currentStats, currentMaxAccounts);
      return;
    }

    updateUI(currentAccounts, currentLastFill, currentStats, currentMaxAccounts);
    statusText.textContent = 'Disconnect failed. Try again.';
  });
});
