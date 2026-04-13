// Codefill — Content Script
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
  const RETRY_SIGNAL_COOLDOWN_MS = 5000;
  const LINK_TOAST_REPEAT_COOLDOWN_MS = 10 * 60 * 1000;
  const OPENED_LINK_REPEAT_COOLDOWN_MS = 10 * 60 * 1000;
  const AUTH_NOTICE_COOLDOWN_MS = 30 * 60 * 1000;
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
    /magic link/i,
    /confirm your identity/i,
    /pin code/i
  ];
  // Patterns that indicate "check your email for a link" pages (no input field)
  const MAGIC_LINK_PAGE_PATTERNS = [
    /check your email/i,
    /check your inbox/i,
    /we(?:'ve)?\s+(?:just\s+)?(?:sent|emailed)\s+(?:you\s+)?a?\s*(?:magic\s+)?link/i,
    /click the link\s+(?:in|we)/i,
    /click the (?:verification|confirmation) link/i,
    /open the link/i,
    /verify.{0,30}(?:link|email)/i,
    /confirmation link/i,
    /magic link/i,
    /(?:sign|log)\s*in\s+link/i,
    /we sent (?:a |an )?(?:email|link)/i,
    /(?:verification|confirmation|login|sign.?in) (?:email|link) (?:has been |was )?sent/i,
    /email.{0,20}on its way/i
  ];
  const OTP_ERROR_PATTERNS = [
    /\b(?:invalid|incorrect|wrong)\s+(?:verification\s+)?code\b/i,
    /\bcode\b.*\b(?:invalid|incorrect|wrong|expired|does not match|did not match)\b/i,
    /\b(?:verification|sign in|login)\s+(?:failed|unsuccessful)\b/i,
    /\b(?:please|try)\s+again\b/i,
    /\b(?:sign in|login)\s+again\b/i,
    /\bexpired\b/i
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
  let magicLinkPage = false; // true when page looks like "check your email for a link"
  let port = null;
  let observer = null;
  let observerTimer = null;
  let fieldScore = 0;
  let runtimeInvalidated = false;
  let activeToast = null;
  let activeTooltip = null;
  let feedbackTimer = null;
  let pendingManualRecovery = null;
  let lastRetrySignalAt = 0;
  let lastLinkToastKey = '';
  let lastLinkToastAt = 0;
  let lastOpenedVerificationLinkUrl = '';
  let lastOpenedVerificationLinkAt = 0;
  let lastAuthNoticeKey = '';
  let lastAuthNoticeAt = 0;
  let lastReportedFillKey = '';
  let lastReportedFillAt = 0;

  function isRecoverableRuntimeError(error) {
    const message = error?.message || '';
    return message.includes('Extension context invalidated')
      || message.includes('Receiving end does not exist')
      || message.includes('The message port closed before a response was received');
  }

  function markRuntimeInvalidated(error) {
    if (isRecoverableRuntimeError(error)) {
      runtimeInvalidated = true;
      port = null;
      return true;
    }
    return false;
  }

  function safeSendMessage(message) {
    if (runtimeInvalidated) {
      return Promise.resolve(null);
    }

    try {
      return Promise.resolve(chrome.runtime.sendMessage(message)).catch((error) => {
        if (!markRuntimeInvalidated(error)) {
          console.error('[Codefill] sendMessage failed:', error.message);
        }
        return null;
      });
    } catch (error) {
      if (!markRuntimeInvalidated(error)) {
        console.error('[Codefill] sendMessage threw:', error.message);
      }
      return Promise.resolve(null);
    }
  }

  function shouldShowAuthNotice(key) {
    const now = Date.now();
    if (lastAuthNoticeKey === key && (now - lastAuthNoticeAt) < AUTH_NOTICE_COOLDOWN_MS) {
      return false;
    }
    lastAuthNoticeKey = key;
    lastAuthNoticeAt = now;
    return true;
  }

  function clearFeedback() {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }

    if (activeToast) {
      activeToast.remove();
      activeToast = null;
    }

    if (activeTooltip) {
      activeTooltip.remove();
      activeTooltip = null;
    }
  }

  function clearManualRecovery() {
    if (!pendingManualRecovery) return;

    if (pendingManualRecovery.cleanup) {
      pendingManualRecovery.cleanup();
    }
    pendingManualRecovery = null;
  }

  function reportFillSuccess(code, sender) {
    if (!code) return;

    const key = `${code}::${sender || ''}::${location.href}`;
    const now = Date.now();
    if (lastReportedFillKey === key && (now - lastReportedFillAt) < 15000) {
      return;
    }

    lastReportedFillKey = key;
    lastReportedFillAt = now;
    safeSendMessage({
      type: 'otp-fill-result',
      success: true,
      code,
      sender
    });
  }

  function reportFillFailure(code, sender, reason = 'manual_required') {
    if (!code) return;

    const key = `failure::${code}::${sender || ''}::${location.href}::${reason}`;
    const now = Date.now();
    if (lastReportedFillKey === key && (now - lastReportedFillAt) < 15000) {
      return;
    }

    lastReportedFillKey = key;
    lastReportedFillAt = now;
    safeSendMessage({
      type: 'otp-fill-result',
      success: false,
      code,
      sender,
      reason
    });
  }

  // ============================================================
  // OTP FIELD DETECTION
  // ============================================================
  function getPageBrandTokens() {
    const sources = [
      document.title || '',
      document.querySelector('h1')?.textContent || '',
      document.querySelector('h2')?.textContent || '',
      document.querySelector('[aria-label*="company" i]')?.textContent || '',
      (document.body?.innerText || '').slice(0, 800)
    ];

    const tokens = new Set();
    for (const source of sources) {
      for (const token of (source.toLowerCase().match(/[a-z0-9]+/g) || [])) {
        if (token.length < 4) continue;
        if (PAGE_TOKEN_STOPWORDS.has(token)) continue;
        if (/^\d+$/.test(token)) continue;
        tokens.add(token);
      }
    }

    return [...tokens].slice(0, 24);
  }

  function getPageContext() {
    const hostname = window.location.hostname.toLowerCase();
    const siteTokens = hostname.split('.')
      .map(token => token.trim().toLowerCase())
      .filter(token => token.length >= 3 && !PAGE_TOKEN_STOPWORDS.has(token));

    return {
      url: window.location.href,
      hostname,
      title: document.title || '',
      siteTokens: [...new Set(siteTokens)],
      pageBrandTokens: getPageBrandTokens()
    };
  }

  function scoreInput(input) {
    if (input.type === 'hidden' || input.disabled || input.readOnly) return 0;

    const isSingleChar = isSingleCharacterInput(input);
    if (!isSingleChar && input.value && input.value.length > 0) return 0;

    let score = 0;

    // Tier 1: autocomplete attribute (highest confidence)
    if (input.autocomplete === 'one-time-code') return 100;

    // Tier 2: name/id patterns
    const nameId = ((input.name || '') + ' ' + (input.id || '')).toLowerCase();

    if (/\b(otp|mfa|2fa|two.?factor)\b/.test(nameId)) score += 60;
    else if (/\b(verification.?code|verify.?code|auth.?code|pin.?code)\b/.test(nameId)) score += 50;
    else if (/\bcode\b/.test(nameId) && !/\b(promo|discount|coupon|zip|postal|area|country|currency)\b/.test(nameId)) {
      score += 20;
    }
    // Detect sequential pin-code-N naming pattern
    else if (/\bpin.?code.?\d/.test(nameId)) score += 50;

    // Tier 3: maxlength heuristic
    const maxLen = Number.parseInt(input.maxLength, 10);
    if (maxLen >= 4 && maxLen <= 8 && (input.type === 'text' || input.type === 'number' || input.type === 'tel')) {
      score += 15;
    }

    // Tier 3b: Single-char input (segmented OTP box)
    if (isSingleChar && (input.type === 'text' || input.type === 'number' || input.type === 'tel')) {
      score += 10;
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

    if (input.id) {
      const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (label) texts.push(label.textContent);
    }

    let el = input.parentElement;
    for (let i = 0; i < 3 && el; i++) {
      texts.push(el.textContent?.substring(0, 200) || '');
      el = el.parentElement;
    }

    if (input.placeholder) texts.push(input.placeholder);

    const ariaLabel = input.getAttribute('aria-label');
    if (ariaLabel) texts.push(ariaLabel);

    return texts.join(' ');
  }

  function isSingleCharacterInput(input) {
    const maxLen = Number.parseInt(input.maxLength, 10);
    const size = Number.parseInt(input.getAttribute('size') || '', 10);
    if (maxLen === 1 || size === 1) return true;

    // Detect visually narrow inputs (sites that use CSS width instead of maxLength)
    const rect = input.getBoundingClientRect();
    if (rect.width > 0 && rect.width <= 55 && rect.height > 0) {
      // Check if there are multiple similar-width inputs nearby (segmented pattern)
      const parent = input.parentElement?.parentElement || input.parentElement;
      if (parent) {
        const siblings = [...parent.querySelectorAll('input')].filter(inp => {
          if (inp.type === 'hidden' || inp.disabled) return false;
          const r = inp.getBoundingClientRect();
          return r.width > 0 && r.width <= 55 && Math.abs(r.width - rect.width) < 10;
        });
        if (siblings.length >= 4) return true;
      }
    }

    return false;
  }

  function getInputHintText(input) {
    return [
      input.name || '',
      input.id || '',
      input.placeholder || '',
      input.autocomplete || '',
      input.getAttribute('aria-label') || ''
    ].join(' ').toLowerCase();
  }

  function looksLikeOtpInput(input) {
    return /\b(otp|code|token|verify|verification|passcode|auth|pin)\b/.test(getInputHintText(input))
      || input.autocomplete === 'one-time-code';
  }

  function isLikelyHiddenInput(input) {
    if (input.type === 'hidden') return true;
    const rect = input.getBoundingClientRect();
    const style = window.getComputedStyle(input);
    return rect.width === 0
      || rect.height === 0
      || style.display === 'none'
      || style.visibility === 'hidden'
      || style.opacity === '0';
  }

  function getFillableInputs(root) {
    return [...root.querySelectorAll('input')].filter(input => {
      if (!document.contains(input)) return false;
      if (input.type === 'hidden' || input.disabled || input.readOnly) return false;
      const rect = input.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  }

  function getSegmentedOtpInputs(anchorInput) {
    if (!isSingleCharacterInput(anchorInput)) return null;

    const anchorRect = anchorInput.getBoundingClientRect();
    const maxRowOffset = Math.max(20, anchorRect.height * 0.75);
    let current = anchorInput.parentElement;

    while (current && current !== document.body) {
      const candidates = getFillableInputs(current).filter(input => {
        if (!isSingleCharacterInput(input)) return false;
        const rect = input.getBoundingClientRect();
        return Math.abs(rect.top - anchorRect.top) <= maxRowOffset;
      });

      if (candidates.length >= 4 && candidates.includes(anchorInput)) {
        return candidates
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .slice(0, 8);
      }

      current = current.parentElement;
    }

    return null;
  }

  function findBackingOtpInput(anchorInput, segmentedInputs, code) {
    const segmentedSet = new Set(segmentedInputs);
    let current = anchorInput.parentElement;

    while (current && current !== document.body) {
      const candidates = [...current.querySelectorAll('input, textarea')].filter(input => {
        if (segmentedSet.has(input)) return false;
        if (input.disabled || input.readOnly) return false;
        if (!looksLikeOtpInput(input)) return false;
        return true;
      });

      const ranked = candidates
        .map(input => {
          const maxLen = Number.parseInt(input.maxLength, 10);
          let score = 0;

          if (input.autocomplete === 'one-time-code') score += 90;
          if (looksLikeOtpInput(input)) score += 50;
          if (isLikelyHiddenInput(input)) score += 25;
          if (maxLen === -1 || Number.isNaN(maxLen) || maxLen >= code.length) score += 15;
          if (input.form && anchorInput.form && input.form === anchorInput.form) score += 10;

          return { input, score };
        })
        .filter(candidate => candidate.score >= 70)
        .sort((a, b) => b.score - a.score);

      if (ranked.length > 0) {
        return ranked[0].input;
      }

      current = current.parentElement;
    }

    return null;
  }

  // ============================================================
  // INPUT VALUE SETTING
  // ============================================================

  function setInputValue(input, value) {
    const prototype = input instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeValueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

    if (!nativeValueSetter) return;
    nativeValueSetter.call(input, value);
  }

  // Fill an input so React/Vue/Angular/Knockout accept the value.
  // Key trick: reset React's _valueTracker BEFORE dispatching the input event.
  // Without this, React compares the new value against its tracker, sees they
  // match (native setter already updated it), and SILENTLY IGNORES the event.
  // Source: https://github.com/facebook/react/issues/11488
  function fillInputFrameworkAware(input, value) {
    const lastValue = input.value;

    // Step 1: set DOM value via native setter
    setInputValue(input, value);

    // Step 2: reset React's _valueTracker so it sees the change as new
    const tracker = input._valueTracker;
    if (tracker) {
      tracker.setValue(lastValue);
    }

    // Step 3: dispatch events — React listens for 'input' via delegation
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function dispatchFillEvents(input, value) {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillBackingOtpInput(input, code) {
    setInputValue(input, code);
    dispatchFillEvents(input, code);
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function areSegmentedInputsFilled(inputs, chars) {
    return chars.every((char, index) => {
      const value = inputs[index]?.value || '';
      return value === char;
    });
  }

  // ============================================================
  // SEGMENTED OTP FILL STRATEGIES
  // ============================================================

  // Re-query segmented inputs from the DOM. Framework re-renders replace DOM
  // nodes, so references from before a fill are stale.
  async function refindSegmentedInputs(expectedCount, maxRetries = 5) {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const candidates = [...document.querySelectorAll('input')].filter(inp => {
        if (inp.type === 'hidden' || inp.disabled || inp.readOnly) return false;
        const rect = inp.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        return isSingleCharacterInput(inp);
      });

      if (candidates.length >= expectedCount) {
        return candidates
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .slice(0, expectedCount);
      }

      await wait(50);
    }
    return null;
  }

  // Strategy 1: Synthetic paste event on the first input.
  // Nearly every OTP component library (react-otp-input, Vuetify, hand-rolled)
  // has an onPaste handler that reads clipboardData, splits the text, and
  // distributes across all boxes. We don't need execCommand('paste') — we
  // construct a ClipboardEvent with a DataTransfer containing the full code.
  function trySyntheticPaste(inputs, code) {
    const first = inputs[0];
    if (!first) return false;

    first.focus();

    try {
      const clipboardData = {
        getData(type) {
          return type === 'text/plain' || type === 'text' ? code : '';
        },
        types: ['text/plain']
      };

      const pasteEvent = new Event('paste', {
        bubbles: true,
        cancelable: true,
        composed: true
      });
      Object.defineProperty(pasteEvent, 'clipboardData', {
        configurable: true,
        value: clipboardData
      });

      first.dispatchEvent(pasteEvent);
      return true;
    } catch (e) {
      return false;
    }
  }

  function isGreenhouseSecurityInput(input) {
    return Boolean(
      input?.dataset?.testId?.startsWith('security-input-')
      || input?.closest?.('[data-provides="login-security-code"]')
    );
  }

  async function tryGreenhouseSecurityCodeFill(inputs, code) {
    const first = inputs[0];
    if (!first) return false;

    const targetCode = code.slice(0, inputs.length);
    const chars = targetCode.split('');
    first.focus();
    first.select?.();

    const previousValue = first.value;
    setInputValue(first, targetCode);

    const tracker = first._valueTracker;
    if (tracker) {
      tracker.setValue(previousValue);
    }

    try {
      first.dispatchEvent(new InputEvent('beforeinput', {
        inputType: 'insertFromPaste',
        data: targetCode,
        bubbles: true,
        cancelable: true
      }));
    } catch {
      // Ignore browsers that reject synthetic beforeinput construction.
    }

    first.dispatchEvent(new Event('input', { bubbles: true }));
    first.dispatchEvent(new Event('change', { bubbles: true }));

    await wait(120);
    const freshAfterLongInput = await refindSegmentedInputs(inputs.length, 2) || inputs;
    if (areSegmentedInputsFilled(freshAfterLongInput, targetCode.split(''))) {
      return true;
    }

    const pasted = trySyntheticPaste([first], targetCode);
    if (pasted) {
      await wait(160);
      const freshAfterPaste = await refindSegmentedInputs(inputs.length, 2) || inputs;
      if (areSegmentedInputsFilled(freshAfterPaste, targetCode.split(''))) {
        return true;
      }
    }

    let currentInputs = await refindSegmentedInputs(inputs.length, 2) || inputs;
    for (let i = 0; i < chars.length; i++) {
      const activeCandidate = document.activeElement;
      let box = isGreenhouseSecurityInput(activeCandidate)
        ? activeCandidate
        : currentInputs[i];

      if (!box || !document.contains(box)) {
        currentInputs = await refindSegmentedInputs(inputs.length, 2) || currentInputs;
        box = currentInputs[i];
      }

      if (!box || !document.contains(box)) {
        continue;
      }

      box.focus();
      box.select?.();

      const key = chars[i];
      const lastValue = box.value;
      const keyCode = /^\d$/.test(key)
        ? `Digit${key}`
        : /^[a-z]$/i.test(key)
          ? `Key${key.toUpperCase()}`
          : '';

      box.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        code: keyCode,
        bubbles: true,
        composed: true
      }));

      try {
        box.dispatchEvent(new InputEvent('beforeinput', {
          inputType: 'insertText',
          data: key,
          bubbles: true,
          cancelable: true,
          composed: true
        }));
      } catch {
        // Ignore beforeinput construction failures.
      }

      setInputValue(box, key);
      const tracker = box._valueTracker;
      if (tracker) {
        tracker.setValue(lastValue);
      }

      box.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText',
        data: key,
        bubbles: true,
        composed: true
      }));
      box.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      box.dispatchEvent(new KeyboardEvent('keyup', {
        key,
        code: keyCode,
        bubbles: true,
        composed: true
      }));

      await wait(45);
      currentInputs = await refindSegmentedInputs(inputs.length, 1) || currentInputs;
    }

    const freshAfterKeyboard = await refindSegmentedInputs(inputs.length, 2) || currentInputs;
    return areSegmentedInputsFilled(freshAfterKeyboard, chars);
  }

  // Strategy 2: _valueTracker reset + native setter, one box at a time.
  // After each fill, re-query the DOM because framework re-renders may
  // replace all input nodes.
  async function fillSegmentedOneByOne(inputs, code) {
    const chars = code.split('').slice(0, inputs.length);
    const inputCount = inputs.length;
    let currentInputs = inputs;

    for (let i = 0; i < chars.length; i++) {
      let box = currentInputs[i];

      // Re-find if stale (framework replaced DOM nodes after previous fill)
      if (!box || !document.contains(box)) {
        const fresh = await refindSegmentedInputs(inputCount);
        if (fresh) {
          currentInputs = fresh;
          box = currentInputs[i];
        }
        if (!box || !document.contains(box)) {
          continue;
        }
      }

      // Skip already-filled boxes
      if (box.value === chars[i]) continue;

      box.focus();
      fillInputFrameworkAware(box, chars[i]);
      await wait(80);
    }
  }

  // Strategy 3: Keyboard event simulation — type each character one at a time.
  // Some React/Angular controlled inputs reject programmatic value setting but
  // respond to InputEvent with inputType 'insertText'.
  async function fillSegmentedViaKeyboard(inputs, code) {
    const chars = code.split('').slice(0, inputs.length);
    const inputCount = inputs.length;
    let currentInputs = inputs;

    for (let i = 0; i < chars.length; i++) {
      let box = currentInputs[i];

      if (!box || !document.contains(box)) {
        const fresh = await refindSegmentedInputs(inputCount);
        if (fresh) {
          currentInputs = fresh;
          box = currentInputs[i];
        }
        if (!box || !document.contains(box)) continue;
      }

      if (box.value === chars[i]) continue;

      box.focus();

      // Clear existing value
      if (box.value) {
        box.value = '';
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }

      // Simulate real keyboard typing
      const key = chars[i];
      const keyCode = /^\d$/.test(key)
        ? `Digit${key}`
        : /^[a-z]$/i.test(key)
          ? `Key${key.toUpperCase()}`
          : '';

      box.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        code: keyCode,
        bubbles: true
      }));
      box.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: key, bubbles: true, cancelable: true }));

      // Set value via native setter
      const lastValue = box.value;
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(box, key);
      } else {
        box.value = key;
      }

      const tracker = box._valueTracker;
      if (tracker) {
        tracker.setValue(lastValue);
      }

      box.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: key, bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keyup', {
        key,
        code: keyCode,
        bubbles: true
      }));
      box.dispatchEvent(new Event('change', { bubbles: true }));

      await wait(110);
    }
  }

  // Strategy 4: Clipboard fallback — copy code and show a durable prompt near
  // the OTP boxes so the user knows manual paste is required.
  async function clipboardFallback(inputs, code, sender) {
    const anchor = inputs[0];
    try {
      await navigator.clipboard.writeText(code);
      reportFillFailure(code, sender, 'manual_required');
      if (anchor) {
        showTooltip(anchor, 'Could not fill automatically. Code copied. Paste it into the boxes.');
      }
      return true;
    } catch {
      reportFillFailure(code, sender, 'manual_required');
      if (anchor) {
        showTooltip(anchor, `Could not fill automatically. Paste this code: ${code}`);
      }
      return false;
    }
  }

  function isVisibleAction(element) {
    if (!element || !document.contains(element)) return false;
    if (element.disabled) return false;

    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getActionText(element) {
    const value = element.value || '';
    const text = element.innerText || element.textContent || '';
    const aria = element.getAttribute('aria-label') || '';
    const title = element.getAttribute('title') || '';
    return `${value} ${text} ${aria} ${title}`.trim().toLowerCase();
  }

  function scoreVerificationAction(element, anchorInput) {
    const text = getActionText(element);
    if (!text) return -1;
    if (/\b(resend|send new code|new code|back|cancel|close|help)\b/.test(text)) return -1;

    let score = 0;
    if (/\b(verify|continue|submit|next|confirm|sign in|log in|login|complete|finish)\b/.test(text)) score += 100;
    if (element.type === 'submit') score += 40;
    if (element.form && anchorInput.form && element.form === anchorInput.form) score += 20;
    if (anchorInput.form && anchorInput.form.contains(element)) score += 20;

    const elementRect = element.getBoundingClientRect();
    const inputRect = anchorInput.getBoundingClientRect();
    const verticalDistance = Math.abs(elementRect.top - inputRect.bottom);
    const horizontalDistance = Math.abs(elementRect.left - inputRect.left);
    score -= Math.min(60, Math.round(verticalDistance / 12));
    score -= Math.min(30, Math.round(horizontalDistance / 20));

    return score;
  }

  function findVerificationAction(anchorInput) {
    const candidateSelectors = [
      'button',
      'input[type="submit"]',
      'input[type="button"]',
      '[role="button"]'
    ].join(',');

    const sources = [];
    if (anchorInput.form) sources.push(anchorInput.form);

    let current = anchorInput.parentElement;
    while (current && current !== document.body) {
      sources.push(current);
      current = current.parentElement;
    }
    sources.push(document.body);

    const seen = new Set();
    const ranked = [];

    for (const source of sources) {
      const candidates = source.matches?.(candidateSelectors)
        ? [source]
        : [...source.querySelectorAll(candidateSelectors)];

      for (const candidate of candidates) {
        if (seen.has(candidate) || !isVisibleAction(candidate)) continue;
        seen.add(candidate);
        const score = scoreVerificationAction(candidate, anchorInput);
        if (score >= 70) {
          ranked.push({ candidate, score });
        }
      }

      if (ranked.length > 0) break;
    }

    ranked.sort((a, b) => b.score - a.score);
    return ranked[0]?.candidate || null;
  }

  function maybeAutoSubmit(anchorInput) {
    const action = findVerificationAction(anchorInput);
    if (!action) return false;

    setTimeout(() => {
      if (isVisibleAction(action)) {
        action.click();
      }
    }, 120);

    return true;
  }

  function getCurrentOtpValue(input) {
    if (!input || !document.contains(input)) return '';

    const segmentedInputs = getSegmentedOtpInputs(input);
    if (segmentedInputs && segmentedInputs.length > 1) {
      return segmentedInputs.map(field => field.value || '').join('').trim();
    }

    return (input.value || '').trim();
  }

  function getRetrySignalRoot() {
    if (!otpField || !document.contains(otpField)) return null;

    if (otpField.form) return otpField.form;

    let current = otpField.parentElement;
    while (current && current !== document.body) {
      const textLength = (current.innerText || current.textContent || '').trim().length;
      if (textLength >= 20) {
        return current;
      }
      current = current.parentElement;
    }

    return document.body;
  }

  function detectVerificationError() {
    const root = getRetrySignalRoot();
    if (!root) return false;

    const text = normalizeRetryText(root.innerText || root.textContent || '');
    if (!text) return false;

    return OTP_ERROR_PATTERNS.some(pattern => pattern.test(text));
  }

  function normalizeRetryText(text) {
    return text.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function signalRetryIfNeeded() {
    if (!otpField || !document.contains(otpField)) return;
    if (Date.now() - lastRetrySignalAt < RETRY_SIGNAL_COOLDOWN_MS) return;
    if (!detectVerificationError()) return;

    const failedCode = getCurrentOtpValue(otpField);
    if (!failedCode) return;

    lastRetrySignalAt = Date.now();
    safeSendMessage({
      type: 'otp-retry',
      failedCode,
      pageContext: getPageContext()
    });
    showTooltip(otpField, 'Code rejected. Looking for a newer match…');
  }

  function watchForSingleInputRecovery(input, code) {
    clearManualRecovery();

    const handleResolvedPaste = () => {
      if (!document.contains(input)) {
        clearManualRecovery();
        return;
      }

      if (input.value === code) {
        clearManualRecovery();
        reportFillSuccess(code, 'manual-recovery');
        maybeAutoSubmit(input);
        showToast(input, 'Code entered. Continuing…');
      }
    };
    const timer = setTimeout(() => {
      clearManualRecovery();
    }, 20000);

    input.addEventListener('input', handleResolvedPaste);
    input.addEventListener('change', handleResolvedPaste);
    pendingManualRecovery = {
      cleanup: () => {
        input.removeEventListener('input', handleResolvedPaste);
        input.removeEventListener('change', handleResolvedPaste);
        clearTimeout(timer);
      }
    };
  }

  function watchForSegmentedRecovery(inputs, chars) {
    clearManualRecovery();

    const watchedInputs = [...inputs];
    const handleResolvedPaste = async () => {
      const freshInputs = await refindSegmentedInputs(watchedInputs.length, 2) || watchedInputs;
      if (areSegmentedInputsFilled(freshInputs, chars)) {
        clearManualRecovery();
        reportFillSuccess(chars.join(''), 'manual-recovery');
        maybeAutoSubmit(freshInputs[0]);
        showToast(freshInputs[0], 'Code entered. Continuing…');
      }
    };
    const timer = setTimeout(() => {
      clearManualRecovery();
    }, 20000);

    watchedInputs.forEach((input) => {
      input.addEventListener('input', handleResolvedPaste);
      input.addEventListener('change', handleResolvedPaste);
    });
    pendingManualRecovery = {
      cleanup: () => {
        watchedInputs.forEach((input) => {
          input.removeEventListener('input', handleResolvedPaste);
          input.removeEventListener('change', handleResolvedPaste);
        });
        clearTimeout(timer);
      }
    };
  }

  function trySyntheticPasteIntoInput(input, code) {
    input.focus();

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', code);

      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });

      input.dispatchEvent(pasteEvent);
      return true;
    } catch {
      return false;
    }
  }

  async function copyCodeForManualPaste(input, code) {
    try {
      await navigator.clipboard.writeText(code);
      const pasted = trySyntheticPasteIntoInput(input, code);

      if (pasted) {
        await wait(80);
        if (input.value === code) {
          maybeAutoSubmit(input);
          showToast(input, 'Code entered. Continuing…');
          return true;
        }
      }

      watchForSingleInputRecovery(input, code);
      reportFillFailure(code, 'manual-recovery', 'manual_required');
      showTooltip(input, 'Could not fill automatically. Code copied. Paste it here.');
      return false;
    } catch {
      reportFillFailure(code, 'manual-recovery', 'manual_required');
      showTooltip(input, `Could not fill automatically. Paste this code: ${code}`);
      return false;
    }
  }

  // ============================================================
  // PORT MANAGEMENT (keepalive + reconnect)
  // ============================================================
  function connectPort() {
    if (runtimeInvalidated) return;

    try {
      port = chrome.runtime.connect({ name: 'otp-keepalive' });
      port.onDisconnect.addListener(() => {
        port = null;
        const shouldReconnect = (otpField && document.contains(otpField)) || magicLinkPage;
        if (shouldReconnect) {
          setTimeout(() => {
            if (!port && !runtimeInvalidated) {
              connectPort();
              safeSendMessage({
                type: 'otp-field-found',
                timestamp: Date.now(),
                isMagicLink: !otpField && magicLinkPage,
                pageContext: getPageContext()
              });
            }
          }, 1000);
        }
      });
    } catch (error) {
      markRuntimeInvalidated(error);
      port = null;
    }
  }

  // ============================================================
  // MESSAGE HANDLING
  // ============================================================
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'otp-code') {
      // Re-scan if otpField was lost (DOM re-render, service worker restart)
      if (!otpField || !document.contains(otpField)) {
        scanForField();
      }
      if (otpField) {
        fillCode(otpField, message.code, message.sender);
      } else {
        // Last resort: find any plausible input and try to fill it
        const allInputs = [...document.querySelectorAll('input')];
        const best = allInputs
          .map(inp => ({ inp, score: scoreInput(inp) }))
          .filter(x => x.score >= 20)
          .sort((a, b) => b.score - a.score)[0];
        if (best) {
          fillCode(best.inp, message.code, message.sender);
        }
      }
    }

    if (message.type === 'verification-link') {
      handleVerificationLink(message.url, message.sender, message.linkText, Boolean(message.autoOpen));
    }

    if (message.type === 'otp-timeout') {
      if (otpField) {
        showTooltip(otpField, 'No code found. Check your email manually.');
      } else if (magicLinkPage) {
        showLinkToast('No verification link found. Check your email manually.', null);
      }
    }

    if (message.type === 'otp-error') {
      const isLinkPage = magicLinkPage && !otpField;
      if (otpField) {
        const tooltip = message.error === 'auth_required'
          ? 'Connect a Google or Microsoft inbox from the extension popup to autofill this code.'
          : message.error === 'auth_failed'
            ? 'Inbox access expired. Reconnect from the extension popup.'
          : message.error === 'disabled'
            ? 'Verification autofill is turned off in the extension popup.'
          : 'Inbox connection failed. Click the extension icon to reconnect.';
        if (message.error !== 'auth_required' && message.error !== 'auth_failed' || shouldShowAuthNotice(`field:${message.error}`)) {
          showTooltip(otpField, tooltip);
        }
      } else if (isLinkPage && message.error === 'auth_required') {
        if (shouldShowAuthNotice('link:auth_required')) {
          showLinkToast('Connect an inbox from the extension popup to auto-open verification links.', null);
        }
      } else if (isLinkPage && message.error === 'auth_failed') {
        if (shouldShowAuthNotice('link:auth_failed')) {
          showLinkToast('Inbox access expired. Reconnect from the extension popup to open verification links.', null);
        }
      }
    }
  });

  // ============================================================
  // INPUT FILLING
  // ============================================================
  function fillCode(input, code, sender) {
    if (!document.contains(input)) return;
    if (input.readOnly || input.disabled) return;

    const segmentedInputs = getSegmentedOtpInputs(input);
    if (segmentedInputs && segmentedInputs.length > 1) {
      const chars = code.split('').slice(0, segmentedInputs.length);
      const backingInput = findBackingOtpInput(input, segmentedInputs, code);
      const isGreenhouseWidget = segmentedInputs.every(isGreenhouseSecurityInput);

      if (backingInput) {
        fillBackingOtpInput(backingInput, code);
      }

      // Run the strategy cascade
      (async () => {
        if (isGreenhouseWidget) {
          const greenhouseFilled = await tryGreenhouseSecurityCodeFill(segmentedInputs, code);
          if (greenhouseFilled) {
            const freshGreenhouseInputs = await refindSegmentedInputs(segmentedInputs.length, 2) || segmentedInputs;
            clearManualRecovery();
            reportFillSuccess(chars.join(''), sender);
            showToast(freshGreenhouseInputs[0], sender);
            maybeAutoSubmit(freshGreenhouseInputs[0]);
            return;
          }
        }

        // Strategy 1: Synthetic paste — let the component distribute
        const pasted = trySyntheticPaste(segmentedInputs, code);

        if (pasted) {
          await wait(150);
          // Re-query in case paste triggered re-render
          const freshAfterPaste = await refindSegmentedInputs(segmentedInputs.length, 2) || segmentedInputs;
        if (areSegmentedInputsFilled(freshAfterPaste, chars)) {
          clearManualRecovery();
          reportFillSuccess(chars.join(''), sender);
          showToast(freshAfterPaste[0], sender);
          maybeAutoSubmit(freshAfterPaste[0]);
          return;
          }
        }

        // Strategy 2: _valueTracker + native setter, one at a time
        await fillSegmentedOneByOne(segmentedInputs, code);

        await wait(100);
        const freshAfterFill = await refindSegmentedInputs(segmentedInputs.length, 2) || segmentedInputs;
        if (areSegmentedInputsFilled(freshAfterFill, chars)) {
          clearManualRecovery();
          reportFillSuccess(chars.join(''), sender);
          showToast(freshAfterFill[0], sender);
          maybeAutoSubmit(freshAfterFill[0]);
          return;
        }

        // Strategy 3: keyboard-style typing for OTP widgets that ignore plain
        // setter-based updates but respond to real input semantics.
        await fillSegmentedViaKeyboard(freshAfterFill, code);

        await wait(140);
        const freshAfterKeyboard = await refindSegmentedInputs(segmentedInputs.length, 2) || freshAfterFill;
        if (areSegmentedInputsFilled(freshAfterKeyboard, chars)) {
          clearManualRecovery();
          reportFillSuccess(chars.join(''), sender);
          showToast(freshAfterKeyboard[0], sender);
          maybeAutoSubmit(freshAfterKeyboard[0]);
          return;
        }

        // Strategy 4: Copy to clipboard + toast
        const copied = await clipboardFallback(segmentedInputs, code, sender);

        if (copied) {
          watchForSegmentedRecovery(segmentedInputs, chars);
        }
      })();

      return;
    }

    // Single-field fill — also uses _valueTracker reset
    if (input.maxLength > 0 && code.length > input.maxLength) {
      code = code.substring(0, input.maxLength);
    }

    input.focus();
    fillInputFrameworkAware(input, code);

    // Some sites revert programmatic fills or ignore framework events.
    // If the value does not stick, fall back to clipboard recovery.
    setTimeout(() => {
      if (!document.contains(input)) return;
      if (input.value === code) {
        clearManualRecovery();
        reportFillSuccess(code, sender);
        showToast(input, sender);
        maybeAutoSubmit(input);
        return;
      }

      copyCodeForManualPaste(input, code).catch(() => {});
    }, 80);
  }

  // ============================================================
  // VERIFICATION LINK HANDLING
  // ============================================================
  function openVerificationLink(url) {
    const now = Date.now();
    if (
      url === lastOpenedVerificationLinkUrl &&
      (now - lastOpenedVerificationLinkAt) < OPENED_LINK_REPEAT_COOLDOWN_MS
    ) {
      return Promise.resolve(false);
    }

    return safeSendMessage({ type: 'open-verification-link', url }).then((response) => {
      if (response?.success) {
        lastOpenedVerificationLinkUrl = url;
        lastOpenedVerificationLinkAt = now;
        return true;
      }
      return false;
    });
  }

  function handleVerificationLink(url, sender, linkText, autoOpen = false) {

    if (autoOpen) {
      openVerificationLink(url).then((opened) => {
        if (opened) {
          showLinkToast(`${sender} verification link opened`, url, true);
          return;
        }
        showLinkToast(`${sender} sent a verification link`, url, false);
      });
      return;
    }

    showLinkToast(`${sender} sent a verification link`, url, false);
  }

  function showLinkToast(message, url, alreadyOpened = false) {
    const toastKey = `${message}::${url || ''}`;
    const now = Date.now();
    if (!url && toastKey === lastLinkToastKey && (now - lastLinkToastAt) < LINK_TOAST_REPEAT_COOLDOWN_MS) {
      return;
    }
    lastLinkToastKey = toastKey;
    lastLinkToastAt = now;

    // Remove any existing link toast
    const existing = document.getElementById('__otp-filler-link-toast');
    if (existing) existing.remove();

    const container = document.createElement('div');
    container.id = '__otp-filler-link-toast';
    Object.assign(container.style, {
      position: 'fixed',
      zIndex: '2147483647',
      bottom: '20px',
      right: '20px',
      maxWidth: '340px',
      background: '#1a1a2e',
      color: '#e0e0e0',
      borderRadius: '12px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      boxShadow: '0 8px 32px rgba(0,0,0,0.35)',
      transition: 'opacity 0.3s ease, transform 0.3s ease',
      opacity: '0',
      transform: 'translateY(10px)',
      overflow: 'hidden'
    });

    const inner = document.createElement('div');
    Object.assign(inner.style, {
      padding: '14px 16px'
    });

    const msgEl = document.createElement('div');
    msgEl.textContent = message;
    Object.assign(msgEl.style, {
      fontSize: '13px',
      lineHeight: '1.4',
      marginBottom: url ? '10px' : '0'
    });
    inner.appendChild(msgEl);

    if (url) {
      const btnRow = document.createElement('div');
      Object.assign(btnRow.style, {
        display: 'flex',
        gap: '8px'
      });

      const openBtn = document.createElement('button');
      openBtn.textContent = alreadyOpened ? 'Open again' : 'Open now';
      Object.assign(openBtn.style, {
        flex: '1',
        padding: '8px 14px',
        border: 'none',
        borderRadius: '8px',
        background: '#7c5cff',
        color: '#fff',
        fontSize: '13px',
        fontWeight: '600',
        cursor: 'pointer',
        fontFamily: 'inherit'
      });
      openBtn.addEventListener('click', () => {
        openVerificationLink(url).then(() => {
          container.style.opacity = '0';
          container.style.transform = 'translateY(10px)';
          setTimeout(() => container.remove(), 300);
        });
      });

      const dismissBtn = document.createElement('button');
      dismissBtn.textContent = 'Dismiss';
      Object.assign(dismissBtn.style, {
        padding: '8px 14px',
        border: '1px solid rgba(255,255,255,0.15)',
        borderRadius: '8px',
        background: 'transparent',
        color: '#aaa',
        fontSize: '13px',
        fontWeight: '500',
        cursor: 'pointer',
        fontFamily: 'inherit'
      });
      dismissBtn.addEventListener('click', () => {
        container.style.opacity = '0';
        container.style.transform = 'translateY(10px)';
        setTimeout(() => container.remove(), 300);
      });

      btnRow.append(openBtn, dismissBtn);
      inner.appendChild(btnRow);
    }

    container.appendChild(inner);
    document.body.appendChild(container);

    requestAnimationFrame(() => {
      container.style.opacity = '1';
      container.style.transform = 'translateY(0)';
    });

    // Auto-dismiss after 15s if it has a link, 5s if just a message
    const dismissTime = url ? 15000 : 5000;
    setTimeout(() => {
      if (document.contains(container)) {
        container.style.opacity = '0';
        container.style.transform = 'translateY(10px)';
        setTimeout(() => container.remove(), 300);
      }
    }, dismissTime);
  }

  // ============================================================
  // MAGIC LINK PAGE DETECTION
  // ============================================================
  function scanForMagicLinkPage() {
    // Don't scan if we already found an OTP field — codes take priority
    if (otpField) return false;

    // Get visible page text (limit to avoid perf issues)
    const bodyText = (document.body?.innerText || '').substring(0, 3000);

    for (const pattern of MAGIC_LINK_PAGE_PATTERNS) {
      if (pattern.test(bodyText)) {
        return true;
      }
    }
    return false;
  }

  function onMagicLinkPageFound() {
    if (magicLinkPage) return; // already detected
    magicLinkPage = true;
    connectPort();

    safeSendMessage({
      type: 'otp-field-found',
      timestamp: Date.now(),
      isMagicLink: true,
      pageContext: getPageContext()
    }).then(response => {
      if (!response) return;
    }).catch(err => {
      console.error('[Codefill] Failed to reach background (magic link):', err.message);
    });
  }

  // ============================================================
  // TOAST NOTIFICATION
  // ============================================================
  function showToast(input, sender) {
    clearFeedback();
    const toast = document.createElement('div');
    const message = (sender.includes('copied') || sender.includes('Your code'))
      ? sender
      : `Filled code from ${sender}`;
    toast.textContent = message;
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

    const rect = input.getBoundingClientRect();
    toast.style.top = `${Math.max(8, rect.top - 40)}px`;
    toast.style.left = `${rect.left}px`;

    document.body.appendChild(toast);
    activeToast = toast;

    requestAnimationFrame(() => {
      toast.style.opacity = '1';
    });

    feedbackTimer = setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => {
        if (activeToast === toast) {
          toast.remove();
          activeToast = null;
        }
      }, 300);
    }, TOAST_DURATION_MS);
  }

  function showTooltip(input, message) {
    clearFeedback();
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
    activeTooltip = tip;
    requestAnimationFrame(() => { tip.style.opacity = '1'; });

    feedbackTimer = setTimeout(() => {
      tip.style.opacity = '0';
      setTimeout(() => {
        if (activeTooltip === tip) {
          tip.remove();
          activeTooltip = null;
        }
      }, 300);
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
        signalRetryIfNeeded();
        if (!scanForField() && !magicLinkPage && scanForMagicLinkPage()) {
          onMagicLinkPageFound();
        }
      }, OBSERVER_DEBOUNCE_MS);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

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
    clearManualRecovery();
    clearFeedback();
    if (notifyBackground) {
      safeSendMessage({ type: 'otp-disconnect' });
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
    magicLinkPage = false;
    fieldScore = 0;
    lastRetrySignalAt = 0;
    lastLinkToastKey = '';
    lastLinkToastAt = 0;
    lastOpenedVerificationLinkUrl = '';
    lastOpenedVerificationLinkAt = 0;
    stopObserver();
  }

  // ============================================================
  // FIELD FOUND HANDLER
  // ============================================================
  function onFieldFound(field, score) {
    const isUpgrade = !!otpField;
    otpField = field;
    fieldScore = score || 0;
    connectPort();

    safeSendMessage({
      type: 'otp-field-found',
      timestamp: Date.now(),
      isUpgrade,
      pageContext: getPageContext()
    }).then(response => {
      if (!response) return;
    }).catch(err => {
      console.error('[Codefill] Failed to reach background:', err.message);
    });

    if (score < HIGH_CONFIDENCE_FIELD_SCORE) {
      startObserver();
    }
  }

  // ============================================================
  // INIT
  // ============================================================
  function scanForField() {
    if (otpField && !document.contains(otpField)) {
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

    if (bestScore >= 30 && bestInput) {
      if (otpField && bestScore <= fieldScore) {
        return true;
      }

      if (otpField && bestInput === otpField) {
        return true;
      }

      onFieldFound(bestInput, bestScore);
      if (bestScore >= HIGH_CONFIDENCE_FIELD_SCORE) {
        stopObserver();
      } else {
        startObserver();
      }
      return true;
    }
    return false;
  }

  function init() {

    if (!scanForField()) {
      // No OTP input found — check if this is a "check your email for a link" page
      if (scanForMagicLinkPage()) {
        onMagicLinkPageFound();
      } else {
      }
      startObserver();
    }

    // SPA navigation: re-scan when the URL changes
    let lastUrl = location.href;
    const urlObserver = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        magicLinkPage = false;
        disconnectFlow(true);
        setTimeout(() => {
          if (!scanForField()) {
            if (scanForMagicLinkPage()) {
              onMagicLinkPageFound();
            }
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
