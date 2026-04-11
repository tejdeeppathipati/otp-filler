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
  let runtimeInvalidated = false;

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
          console.error('[OTP Filler] sendMessage failed:', error.message);
        }
        return null;
      });
    } catch (error) {
      if (!markRuntimeInvalidated(error)) {
        console.error('[OTP Filler] sendMessage threw:', error.message);
      }
      return Promise.resolve(null);
    }
  }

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
    // Skip hidden, disabled inputs
    if (input.type === 'hidden' || input.disabled || input.readOnly) return 0;

    // For single-char inputs (segmented OTP boxes), don't skip if partially filled.
    // The user may have typed one digit manually — we still want to detect the group.
    const isSingleChar = isSingleCharacterInput(input);
    if (!isSingleChar && input.value && input.value.length > 0) return 0;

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

    // Tier 3b: Single-char input (segmented OTP box) — check if it's part of a group
    if (isSingleChar && (input.type === 'text' || input.type === 'number' || input.type === 'tel')) {
      score += 10; // Modest boost, nearby text will push it over threshold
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

  function isSingleCharacterInput(input) {
    const maxLen = Number.parseInt(input.maxLength, 10);
    const size = Number.parseInt(input.getAttribute('size') || '', 10);
    return maxLen === 1 || size === 1;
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
    return /\b(otp|code|token|verify|verification|passcode|auth)\b/.test(getInputHintText(input))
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

  function setInputValue(input, value) {
    const prototype = input instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeValueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

    if (!nativeValueSetter) return;
    nativeValueSetter.call(input, value);
  }

  // Use the browser's editing pipeline — this is the only way to reliably
  // set values on React/Vue/Angular controlled inputs. execCommand('insertText')
  // triggers the same internal path as a real keystroke.
  function execCommandInsert(input, value) {
    input.focus();
    // Select any existing content so we replace it
    input.select?.();
    // Some inputs don't support select(), fallback to setSelectionRange
    try { input.setSelectionRange(0, input.value.length); } catch {}
    return document.execCommand('insertText', false, value);
  }

  function dispatchKeyEvent(input, type, key) {
    try {
      input.dispatchEvent(new KeyboardEvent(type, {
        key,
        code: key.length === 1 ? `Digit${key}` : '',
        bubbles: true
      }));
    } catch {
      // Some sites do not allow synthetic keyboard events with full payloads.
    }
  }

  function dispatchBeforeInputEvent(input, value, inputType = 'insertText') {
    try {
      input.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType,
        data: value
      }));
    } catch {
      // beforeinput is optional in synthetic flows.
    }
  }

  function dispatchFillEvents(input, value, options = {}) {
    const { segmented = false } = options;

    if (segmented) {
      try {
        input.dispatchEvent(new InputEvent('input', {
          inputType: 'insertText',
          data: value,
          bubbles: true
        }));
      } catch {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));

    try {
      input.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText',
        data: value,
        bubbles: true
      }));
    } catch {
      // Some sites/polyfills do not allow constructing InputEvent cleanly.
    }
  }

  function dispatchPasteEvent(input, value) {
    let dataTransfer = null;

    try {
      dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', value);
    } catch {
      dataTransfer = null;
    }

    try {
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer || undefined
      });

      if (dataTransfer && !pasteEvent.clipboardData) {
        Object.defineProperty(pasteEvent, 'clipboardData', { value: dataTransfer });
      }

      input.dispatchEvent(pasteEvent);
    } catch {
      // ClipboardEvent construction is inconsistent across sites/browsers.
    }

    try {
      input.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertFromPaste',
        data: value
      }));
    } catch {
      // beforeinput is optional for this fallback path.
    }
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

  function fillBackingOtpInput(input, code) {
    setInputValue(input, code);
    dispatchFillEvents(input, code);
  }

  // ── Segmented OTP fill strategies ──────────────────────────
  // Every site handles segmented boxes differently. We try 3 approaches
  // in order and stop at the first one that fills all boxes.

  // Strategy A: Write to real clipboard → execCommand('paste').
  // Chrome extensions with clipboardRead + clipboardWrite permissions can do
  // execCommand('paste') — normal web pages can't, but extensions can.
  // This triggers the browser's REAL paste pipeline, which fires the site's
  // own paste handler. Most segmented OTP widgets auto-distribute pasted codes.
  // Zero user interaction required.
  async function tryClipboardPaste(inputs, code) {
    const first = inputs[0];
    if (!first || !document.contains(first)) return false;

    // Save whatever the user had on their clipboard so we can restore it
    let previousClipboard = '';
    try {
      previousClipboard = await navigator.clipboard.readText();
    } catch {
      // Can't read — we'll still try to write + paste
    }

    try {
      // Step 1: Write code to the real system clipboard
      await navigator.clipboard.writeText(code);
      console.log('[OTP Filler] Code written to clipboard');
    } catch (e) {
      console.log('[OTP Filler] Clipboard write failed:', e.message);
      return false;
    }

    // Step 2: Focus the first input and select any existing content
    first.focus();
    first.select?.();
    try { first.setSelectionRange(0, first.value.length); } catch {}

    // Step 3: Execute a REAL paste — browser reads from clipboard and
    // fires native paste events that the site's framework handles
    const pasted = document.execCommand('paste');
    console.log('[OTP Filler] execCommand paste result:', pasted);

    // Step 4: Restore the user's original clipboard content
    // Don't leave the OTP code sitting in their clipboard
    setTimeout(async () => {
      try {
        await navigator.clipboard.writeText(previousClipboard);
        console.log('[OTP Filler] Clipboard restored');
      } catch {
        // Best-effort restore — not critical
      }
    }, 500);

    return pasted;
  }

  // Strategy B: execCommand('insertText') with the FULL code on box 0.
  // Some sites detect multi-char input on the first box and auto-distribute.
  // If that doesn't work, try character-by-character riding auto-advance.
  async function tryExecCommandFill(inputs, code) {
    const first = inputs[0];
    if (!first || !document.contains(first)) return;

    // First attempt: insert full code into box 0 (some sites distribute)
    first.focus();
    first.select?.();
    try { first.setSelectionRange(0, first.value.length); } catch {}
    document.execCommand('insertText', false, code);

    // Check if the site auto-distributed
    await wait(50);
    const chars = code.split('').slice(0, inputs.length);
    if (areSegmentedInputsFilled(inputs, chars)) return;

    // Clear what we just did (full code in box 0 is wrong)
    first.focus();
    first.select?.();
    try { first.setSelectionRange(0, first.value.length); } catch {}
    document.execCommand('delete');

    // Second attempt: one char at a time, riding auto-advance
    first.focus();
    for (let i = 0; i < chars.length; i++) {
      document.execCommand('insertText', false, chars[i]);
      await wait(30);
    }
  }

  // Strategy C: Copy to clipboard + show "press Ctrl+V" toast.
  // When nothing else works, at least save the user from switching to Gmail.
  async function clipboardFallback(inputs, code, sender) {
    try {
      await navigator.clipboard.writeText(code);
      showToast(inputs[0], `Code from ${sender} copied — press Ctrl+V to paste`);
      return true;
    } catch {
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
        // Service worker may have restarted — reconnect after brief delay
        if (otpField && document.contains(otpField)) {
          setTimeout(() => {
            if (!port && !runtimeInvalidated) {
              connectPort();
              safeSendMessage({
                type: 'otp-field-found',
                timestamp: Date.now(),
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
    if (message.type === 'otp-code' && otpField) {
      fillCode(otpField, message.code, message.sender);
    }

    if (message.type === 'otp-timeout' && otpField) {
      showTooltip(otpField, 'No code found. Check your email manually.');
    }

    if (message.type === 'otp-error') {
      if (otpField) {
        const tooltip = message.error === 'auth_required'
          ? 'Connect Gmail from the extension popup to autofill this code.'
          : 'Gmail connection failed. Click the extension icon to reconnect.';
        showTooltip(otpField, tooltip);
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

    const segmentedInputs = getSegmentedOtpInputs(input);
    if (segmentedInputs && segmentedInputs.length > 1) {
      const chars = code.split('').slice(0, segmentedInputs.length);
      const backingInput = findBackingOtpInput(input, segmentedInputs, code);

      // Fill any hidden backing input (some frameworks use one under the hood)
      if (backingInput) {
        fillBackingOtpInput(backingInput, code);
      }

      // Run the strategy cascade
      (async () => {
        // Strategy A: Real clipboard + paste event
        console.log('[OTP Filler] Trying clipboard paste...');
        const pasteAttempted = await tryClipboardPaste(segmentedInputs, code);

        if (pasteAttempted) {
          await wait(100); // Let the site's paste handler process
          if (areSegmentedInputsFilled(segmentedInputs, chars)) {
            console.log('[OTP Filler] ✓ Clipboard paste succeeded');
            showToast(segmentedInputs[0], sender);
            return;
          }
        }

        // Strategy B: execCommand (full code on box 0, then char-by-char)
        console.log('[OTP Filler] Paste did not fill all boxes, trying execCommand...');
        await tryExecCommandFill(segmentedInputs, code);

        await wait(50);
        if (areSegmentedInputsFilled(segmentedInputs, chars)) {
          console.log('[OTP Filler] ✓ execCommand fill succeeded');
          showToast(segmentedInputs[0], sender);
          return;
        }

        // Strategy C: Copy to clipboard + "press Ctrl+V" notification
        // The user still doesn't have to open Gmail — just one keypress
        console.log('[OTP Filler] Programmatic fill failed, using clipboard fallback');
        const copied = await clipboardFallback(segmentedInputs, code, sender);

        if (!copied) {
          // Even clipboard failed — just show the code in the toast
          showToast(segmentedInputs[0], `Your code: ${code}`);
        }
      })();

      return;
    }

    // Check maxLength — don't fill truncated codes in single-field UIs
    if (input.maxLength > 0 && code.length > input.maxLength) {
      code = code.substring(0, input.maxLength);
    }

    // Focus the field
    input.focus();

    // Try execCommand first — it goes through the browser's editing pipeline
    // and React/Vue/Angular controlled inputs actually recognize it.
    const execWorked = execCommandInsert(input, code);

    if (!execWorked || input.value !== code) {
      // Fallback: native setter + synthetic events
      setInputValue(input, code);
      dispatchFillEvents(input, code);
    }

    showToast(input, sender);
  }

  // ============================================================
  // TOAST NOTIFICATION
  // ============================================================
  function showToast(input, sender) {
    const toast = document.createElement('div');
    // If sender is a full message (from clipboard fallback), use it directly
    const message = sender.includes('copied') || sender.includes('Your code')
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

    safeSendMessage({
      type: 'otp-field-found',
      timestamp: Date.now(),
      isUpgrade, // Tell background to restart polling with fresh timestamp
      pageContext: getPageContext()
    }).then(response => {
      if (!response) return;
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
