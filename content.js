// OTP Filler — Content Script
// OTP field detection, input filling, toast notification, port keepalive

(() => {
  // Guard against double-injection
  if (window.__otpFillerInjected) return;
  if (window.top !== window) return;
  window.__otpFillerInjected = true;

  // ============================================================
  // CONFIG
  // ============================================================
  const OBSERVER_DEBOUNCE_MS = 100;
  const OBSERVER_TIMEOUT_MS = 60000; // 60s — SPAs can show OTP fields much later
  const TOAST_DURATION_MS = 3000;
  const HIGH_CONFIDENCE_FIELD_SCORE = 60;
  const OTP_NEARBY_PATTERNS = [
    /verification/i,
    /verify/i,
    /enter (?:the )?(?:login )?code/i,
    /one[- ]?time/i,
    /otp/i,
    /security code/i,
    /confirmation code/i,
    /passcode/i,
    /digit code/i,
    /login code/i,
    /temporary .*code/i,
    /sent (?:you )?a code/i,
    /check your email/i,
    /emailed you/i,
    /sent to your email/i,
    /sign[ -]?up code/i,
    /login with email/i,
    /paste (?:the |your )?code/i,
    /code we sent/i,
    /use the code/i,
    /magic link/i
  ];
  const PAGE_TOKEN_STOPWORDS = new Set([
    'www', 'app', 'apps', 'auth', 'login', 'signin', 'sign', 'account',
    'accounts', 'dashboard', 'home', 'www2', 'web', 'mail', 'beta',
    'staging', 'prod', 'test', 'admin', 'support', 'help', 'docs',
    'com', 'net', 'org', 'io', 'co', 'ai', 'dev', 'so'
  ]);

  // ============================================================
  // STATE
  // ============================================================
  let otpField = null;
  let port = null;
  let observer = null;
  let observerTimer = null;
  let fieldScore = 0; // Track the score of the current best field

  // ============================================================
  // OTP FIELD DETECTION
  // ============================================================
  // The page context is sent to the background worker so Gmail results can be
  // ranked against the current site when multiple verification emails arrive.
  function getPageContext() {
    const hostname = window.location.hostname.toLowerCase();
    const siteTokens = hostname.split('.')
      .map(token => token.trim().toLowerCase())
      .filter(token => token.length >= 3 && !PAGE_TOKEN_STOPWORDS.has(token));

    return {
      url: window.location.href,
      hostname,
      title: document.title || '',
      siteTokens: [...new Set(siteTokens)]
    };
  }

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
    const maxLen = Number.parseInt(input.maxLength, 10);
    if (maxLen >= 4 && maxLen <= 8 && (input.type === 'text' || input.type === 'number' || input.type === 'tel')) {
      score += 15;
    }

    // Tier 4: nearby text boost
    const nearbyText = getNearbyText(input).toLowerCase();
    if (OTP_NEARBY_PATTERNS.some(pattern => pattern.test(nearbyText))) {
      score += 30;
    }

    // Tier 5: placeholder text hint
    const placeholder = (input.placeholder || '').toLowerCase();
    if (/code|otp|verify|paste/i.test(placeholder)) {
      score += 25;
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
    const ariaLabel = input.getAttribute('aria-label');
    if (ariaLabel) texts.push(ariaLabel);

    return texts.join(' ');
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
                timestamp: Date.now(),
                pageContext: getPageContext()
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
        scanForField();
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

  function disconnectFlow(notifyBackground = true) {
    if (notifyBackground) {
      chrome.runtime.sendMessage({ type: 'otp-disconnect' }).catch(() => {});
    }

    if (port) {
      try {
        port.disconnect();
      } catch {
        // Ignore disconnect errors from torn-down runtimes.
      }
      port = null;
    }

    otpField = null;
    fieldScore = 0;
    stopObserver();
  }

  // ============================================================
  // FIELD FOUND HANDLER
  // ============================================================
  function onFieldFound(field, score) {
    const isUpgrade = !!otpField; // Was there a previous field?
    otpField = field;
    fieldScore = score || 0;
    console.log('[OTP Filler] Sending otp-field-found to background...', isUpgrade ? '(UPGRADE from previous field)' : '');
    connectPort();

    chrome.runtime.sendMessage({
      type: 'otp-field-found',
      timestamp: Date.now(),
      isUpgrade, // Tell background to restart polling with fresh timestamp
      pageContext: getPageContext()
    }).then(response => {
      console.log('[OTP Filler] Background responded:', response);
    }).catch(err => {
      console.error('[OTP Filler] Failed to reach background:', err.message);
    });

    // For multi-step flows: keep watching for an even better field
    // (e.g., email input found first, then OTP input appears on step 2)
    // Only stop observing if we have a very high-confidence field
    if (score < HIGH_CONFIDENCE_FIELD_SCORE) {
      console.log('[OTP Filler] Score < 60, keeping observer alive for potential upgrade...');
      startObserver();
    }
  }

  // ============================================================
  // INIT
  // ============================================================
  function scanForField() {
    if (otpField && !document.contains(otpField)) {
      // SPAs often replace the old form node entirely. Reset so a fresh field
      // can be detected and re-announced to the background worker.
      otpField = null;
      fieldScore = 0;
    }

    const allInputs = document.querySelectorAll('input');
    let bestInput = null;
    let bestScore = 0;

    allInputs.forEach(inp => {
      const score = scoreInput(inp);
      if (score > bestScore) {
        bestScore = score;
        bestInput = inp;
      }
    });

    // Only act if we found a qualifying field
    if (bestScore >= 30 && bestInput) {
      // If we already have a field, only upgrade if the new one scores higher
      // This handles multi-step logins: email input found first, then code input appears
      if (otpField && bestScore <= fieldScore) {
        return true; // Already have an equal-or-better field
      }

      // Skip if this is the exact same DOM element we already found
      if (otpField && bestInput === otpField) {
        return true;
      }

      console.log('[OTP Filler] OTP field found! Score:', bestScore, '| el:', bestInput.name || bestInput.id || bestInput.type);
      onFieldFound(bestInput, bestScore);
      if (bestScore >= HIGH_CONFIDENCE_FIELD_SCORE) {
        stopObserver();
      } else {
        // Keep watching low-confidence matches because multi-step auth flows
        // often render a better input after the first candidate appears.
        startObserver();
      }
      return true;
    }
    return false;
  }

  function init() {
    console.log('[OTP Filler] content.js loaded on:', window.location.href);

    if (!scanForField()) {
      console.log('[OTP Filler] No OTP field found yet, watching for changes...');
      startObserver();
    }

    // SPA navigation: re-scan when the URL changes (pushState/popstate)
    let lastUrl = location.href;
    const urlObserver = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        console.log('[OTP Filler] SPA navigation detected:', lastUrl);
        // Reset state for new "page"
        disconnectFlow(true);
        // Small delay for the new page to render
        setTimeout(() => {
          if (!scanForField()) {
            startObserver();
          }
        }, 500);
      }
    });
    urlObserver.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('pagehide', () => {
      disconnectFlow(true);
    });
  }

  // Run on document_idle (page is loaded)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
