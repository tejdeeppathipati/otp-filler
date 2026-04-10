// OTP Filler — Popup Script

const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const lastFillBox = document.getElementById('lastFillBox');
const lastFillText = document.getElementById('lastFillText');
const connectBtn = document.getElementById('connectBtn');
const connectedInfo = document.getElementById('connectedInfo');
const disconnectBtn = document.getElementById('disconnectBtn');

function updateUI(connected, lastFill) {
  statusDot.className = `dot ${connected ? 'connected' : 'disconnected'}`;
  statusText.textContent = connected ? 'Connected to Gmail' : 'Not connected';

  connectBtn.classList.toggle('hidden', connected);
  connectedInfo.classList.toggle('hidden', !connected);
  disconnectBtn.classList.toggle('hidden', !connected);

  if (lastFill) {
    lastFillBox.classList.remove('hidden');
    const timeAgo = getTimeAgo(lastFill.time);
    lastFillText.textContent = `${lastFill.code} from ${lastFill.sender} (${timeAgo})`;
  } else {
    lastFillBox.classList.add('hidden');
  }
}

function getTimeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return 'over a day ago';
}

// Load status
chrome.runtime.sendMessage({ type: 'get-status' }, (response) => {
  if (chrome.runtime.lastError) {
    updateUI(false, null);
    return;
  }
  updateUI(response.connected, response.lastFill);
});

// Connect button
connectBtn.addEventListener('click', () => {
  connectBtn.textContent = 'Connecting...';
  connectBtn.disabled = true;

  chrome.runtime.sendMessage({ type: 'connect-gmail' }, (response) => {
    if (response?.success) {
      updateUI(true, null);
    } else {
      connectBtn.textContent = 'Connect Gmail';
      connectBtn.disabled = false;
      statusText.textContent = 'Connection failed. Try again.';
    }
  });
});

// Disconnect button
disconnectBtn.addEventListener('click', async () => {
  await chrome.storage.session.remove('gmail_token');
  updateUI(false, null);
});
