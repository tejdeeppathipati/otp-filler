// OTP Filler — Popup Script

const statusDot = document.getElementById('statusDot');
const statusBadgeText = document.getElementById('statusBadgeText');
const statusText = document.getElementById('statusText');
const statusNote = document.getElementById('statusNote');
const accountsBox = document.getElementById('accountsBox');
const accountsCount = document.getElementById('accountsCount');
const accountsList = document.getElementById('accountsList');
const lastFillBox = document.getElementById('lastFillBox');
const lastFillTime = document.getElementById('lastFillTime');
const lastFillCode = document.getElementById('lastFillCode');
const lastFillSource = document.getElementById('lastFillSource');
const connectBtn = document.getElementById('connectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');

const ACCOUNT_ACCENTS = [
  ['#38d6ff', '#2f7cff'],
  ['#b9ff3b', '#38d6ff'],
  ['#ffb85c', '#ff5ea8'],
  ['#9b8cff', '#38d6ff']
];

let currentLastFill = null;

function getTimeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return 'over a day ago';
}

function hashString(value) {
  let hash = 0;
  for (const char of value) {
    hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  }
  return Math.abs(hash);
}

function getAccountInitials(account) {
  const source = account.displayName && account.displayName !== account.email
    ? account.displayName
    : account.email.split('@')[0];

  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const initials = parts.slice(0, 2).map(part => part[0].toUpperCase()).join('');
  return initials || account.email[0].toUpperCase();
}

function renderAccounts(accounts) {
  accountsList.replaceChildren();

  for (const account of accounts) {
    const [start, end] = ACCOUNT_ACCENTS[hashString(account.email) % ACCOUNT_ACCENTS.length];

    const card = document.createElement('div');
    card.className = 'account-card';

    const badge = document.createElement('div');
    badge.className = 'account-badge';
    badge.style.setProperty('--accent-start', start);
    badge.style.setProperty('--accent-end', end);
    badge.textContent = getAccountInitials(account);

    const copy = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'account-name';
    name.textContent = account.displayName || account.email;

    const email = document.createElement('div');
    email.className = 'account-email';
    email.textContent = account.email;

    copy.append(name, email);
    card.append(badge, copy);
    accountsList.appendChild(card);
  }
}

function updateUI(accounts, lastFill) {
  currentLastFill = lastFill;
  connectBtn.disabled = false;
  disconnectBtn.disabled = false;

  const connected = accounts.length > 0;
  const accountCount = accounts.length;

  statusDot.className = `status-dot ${connected ? 'connected' : 'disconnected'}`;
  statusBadgeText.textContent = connected ? 'Live' : 'Offline';
  statusNote.textContent = connected ? 'Multi-inbox matching enabled' : 'No inbox connected';
  statusText.textContent = connected
    ? `Armed across ${accountCount} Gmail inbox${accountCount === 1 ? '' : 'es'}. When a verification field appears, OTP Filler wakes up, checks recent mail, and fills the best match.`
    : 'Link Gmail and let OTP Filler wake up only when a real verification flow starts.';

  connectBtn.textContent = connected ? 'Add Another Gmail' : 'Connect Gmail';
  accountsBox.classList.toggle('hidden', !connected);
  disconnectBtn.classList.toggle('hidden', !connected);
  accountsCount.textContent = `${accountCount} live`;

  if (connected) {
    renderAccounts(accounts);
  } else {
    accountsList.replaceChildren();
  }

  if (lastFill) {
    lastFillBox.classList.remove('hidden');
    lastFillTime.textContent = getTimeAgo(lastFill.time);
    lastFillCode.textContent = lastFill.code;
    lastFillSource.textContent = lastFill.accountEmail
      ? `From ${lastFill.sender} via ${lastFill.accountEmail}`
      : `From ${lastFill.sender}`;
  } else {
    lastFillBox.classList.add('hidden');
    lastFillTime.textContent = '';
    lastFillCode.textContent = '';
    lastFillSource.textContent = '';
  }
}

chrome.runtime.sendMessage({ type: 'get-status' }, (response) => {
  if (chrome.runtime.lastError) {
    updateUI([], null);
    return;
  }

  updateUI(response.accounts || [], response.lastFill || null);
});

connectBtn.addEventListener('click', () => {
  connectBtn.textContent = 'Connecting...';
  connectBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-gmail' }, (response) => {
    connectBtn.disabled = false;

    if (response?.success) {
      updateUI(response.accounts || [], currentLastFill);
      return;
    }

    updateUI([], currentLastFill);
    statusText.textContent = 'Connection failed. Try again.';
  });
});

disconnectBtn.addEventListener('click', () => {
  disconnectBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'disconnect-gmail' }, (response) => {
    disconnectBtn.disabled = false;

    if (response?.success) {
      updateUI([], null);
      return;
    }

    statusText.textContent = 'Disconnect failed. Try again.';
  });
});
