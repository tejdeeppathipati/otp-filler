// OTP Filler — Content Script
// OTP field detection, input filling, toast notification, port keepalive

(() => {
  // Guard against double-injection
  if (window.__otpFillerInjected) return;
  window.__otpFillerInjected = true;

  // ============================================================
  // CONFIG
  // ============================================================
  const OBSERVER_DEBOUNCE_MS = 100;
  const OBSERVER_TIMEOUT_MS = 10000;
  const TOAST_DURATION_MS = 3000;

  // ============================================================
  // STATE
  // ============================================================
  let otpField = null;
  let port = null;
  let observer = null;
  let observerTimer = null;

  // ============================================================
  // OTP FIELD DETECTION
  // ============================================================
  function scoreInput(input) {
    // Skip hidden, disabled, or already-filled inputs
    if (input.type === 'hidden' || input.disabled || input.readOnly) return 0;
    if (input.value && input.value.length > 0) return 0;

    let score = 0;

    // Tier 1: autocomplete attribute (highest confidence)
    if (input.autocomplete === 'one-time-code') return 100;

    // Tier 2: name/id patterns
    const nameId = ((input.name || '') + ' ' + (input.id || '')).toLowerCase();

    // High confidence OTP patterns
    if (/\b(otp|mfa|2fa|two.?factor)\b/.test(nameId)) score += 60;
    // Medium confidence
    else if (/\b(verification.?code|verify.?code|auth.?code)\b/.test(nameId)) score += 50;
    // Lower confidence "code" — needs context
    else if (/\bcode\b/.test(nameId) && !/\b(promo|discount|coupon|zip|postal|area|country|currency)\b/.test(nameId)) {
      score += 20; // needs nearby text boost
    }

    // Tier 3: maxlength heuristic
    const maxLen = parseInt(input.maxLength);
    if (maxLen >= 4 && maxLen <= 8 && (input.type === 'text' || input.type === 'number' || input.type === 'tel')) {
      score += 15;
    }

    // Tier 4: nearby text boost
    const nearbyText = getNearbyText(input).toLowerCase();
    const otpTextPatterns = [
      'verification', 'verify', 'enter code', 'enter your code',
      'one-time', 'otp', 'security code', 'confirmation code',
      'passcode', 'enter the code', 'digit code'
    ];
    if (otpTextPatterns.some(p => nearbyText.includes(p))) {
      score += 30;
    }

    return score;
  }

  function getNearbyText(input) {
    const texts = [];

    // Check labels
    if (input.id) {
      const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (label) texts.push(label.textContent);
    }

    // Check parent elements (up to 3 levels)
    let el = input.parentElement;
    for (let i = 0; i < 3 && el; i++) {
      texts.push(el.textContent?.substring(0, 200) || '');
      el = el.parentElement;
    }

    // Check placeholder
    if (input.placeholder) texts.push(input.placeholder);

    // Check aria-label
    if (input.ariaLabel) texts.push(input.ariaLabel);

    return texts.join(' ');
  }

  function findOTPField() {
    const inputs = document.querySelectorAll('input');
    let bestInput = null;
    let bestScore = 0;

    for (const input of inputs) {
      const score = scoreInput(input);
      if (score > bestScore) {
        bestScore = score;
        bestInput = input;
      }
    }

    // Minimum threshold: score must be >= 30
    if (bestScore >= 30 && bestInput) {
      return bestInput;
    }
    return null;
  }

  // ============================================================
  // PORT MANAGEMENT (keepalive + reconnect)
  // ============================================================
  function connectPort() {
    try {
      port = chrome.runtime.connect({ name: 'otp-keepalive' });
      port.onDisconnect.addListener(() => {
        port = null;
        // Service worker may have restarted — reconnect after brief delay
        if (otpField && document.contains(otpField)) {
          setTimeout(() => {
            if (!port) {
              connectPort();
              chrome.runtime.sendMessage({
                type: 'otp-field-found',
                timestamp: Date.now()
              }).catch(() => {});
            }
          }, 1000);
        }
      });
    } catch {
      port = null;
    }
  }

  // ============================================================
  // MESSAGE HANDLING
  // ============================================================
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'otp-code' && otpField) {
      fillCode(otpField, message.code, message.sender);
    }

    if (message.type === 'otp-timeout' && otpField) {
      showTooltip(otpField, 'No code found. Check your email manually.');
    }

    if (message.type === 'otp-error') {
      if (otpField) {
        showTooltip(otpField, 'Gmail connection failed. Click the extension icon to reconnect.');
      }
    }
  });

  // ============================================================
  // INPUT FILLING
  // ============================================================
  function fillCode(input, code, sender) {
    // Safety checks from CEO review error map
    if (!document.contains(input)) return;
    if (input.readOnly || input.disabled) return;

    // Check maxLength — don't fill truncated codes
    if (input.maxLength > 0 && code.length > input.maxLength) {
      code = code.substring(0, input.maxLength);
    }

    // Focus the field
    input.focus();

    // Set value using native setter to bypass React/Vue/Angular overrides
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value'
    ).set;
    nativeInputValueSetter.call(input, code);

    // Dispatch events for framework compatibility
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new InputEvent('input', {
      inputType: 'insertText',
      data: code,
      bubbles: true
    }));

    showToast(input, sender);
  }

  // ============================================================
  // TOAST NOTIFICATION
  // ============================================================
  function showToast(input, sender) {
    const toast = document.createElement('div');
    toast.textContent = `Filled code from ${sender}`;
    Object.assign(toast.style, {
      position: 'fixed',
      zIndex: '2147483647',
      background: '#1a1a2e',
      color: '#e0e0e0',
      padding: '8px 16px',
      borderRadius: '8px',
      fontSize: '13px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
      transition: 'opacity 0.3s ease',
      opacity: '0',
      pointerEvents: 'none'
    });

    // Position near the input field
    const rect = input.getBoundingClientRect();
    toast.style.top = `${Math.max(8, rect.top - 40)}px`;
    toast.style.left = `${rect.left}px`;

    document.body.appendChild(toast);

    // Fade in
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
    });

    // Auto-dismiss
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, TOAST_DURATION_MS);
  }

  function showTooltip(input, message) {
    const tip = document.createElement('div');
    tip.textContent = message;
    Object.assign(tip.style, {
      position: 'fixed',
      zIndex: '2147483647',
      background: '#333',
      color: '#fff',
      padding: '6px 12px',
      borderRadius: '6px',
      fontSize: '12px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
      opacity: '0',
      transition: 'opacity 0.3s ease',
      pointerEvents: 'none'
    });

    const rect = input.getBoundingClientRect();
    tip.style.top = `${Math.max(8, rect.top - 36)}px`;
    tip.style.left = `${rect.left}px`;

    document.body.appendChild(tip);
    requestAnimationFrame(() => { tip.style.opacity = '1'; });

    setTimeout(() => {
      tip.style.opacity = '0';
      setTimeout(() => tip.remove(), 300);
    }, 5000);
  }

  // ============================================================
  // MUTATION OBSERVER (for SPAs)
  // ============================================================
  function startObserver() {
    if (observer) return;

    let debounceTimer = null;

    observer = new MutationObserver(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const field = findOTPField();
        if (field) {
          onFieldFound(field);
          stopObserver();
        }
      }, OBSERVER_DEBOUNCE_MS);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Auto-disconnect after timeout
    observerTimer = setTimeout(stopObserver, OBSERVER_TIMEOUT_MS);
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (observerTimer) {
      clearTimeout(observerTimer);
      observerTimer = null;
    }
  }

  // ============================================================
  // FIELD FOUND HANDLER
  // ============================================================
  function onFieldFound(field) {
    otpField = field;
    connectPort();

    chrome.runtime.sendMessage({
      type: 'otp-field-found',
      timestamp: Date.now()
    }).catch(() => {});
  }

  // ============================================================
  // INIT
  // ============================================================
  function init() {
    const field = findOTPField();
    if (field) {
      onFieldFound(field);
    } else {
      // No field found yet — watch for dynamic additions
      startObserver();
    }
  }

  // Run on document_idle (page is loaded)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
