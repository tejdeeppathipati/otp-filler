# OTP Filler

OTP Filler is a Manifest V3 Chromium extension for Chrome and Edge that watches for verification-code inputs, starts inbox polling only during an active verification flow, ranks recent emails against the current site, and autofills the best token it finds across connected Google or Microsoft inboxes.

## What It Does

1. `content.js` scans the current page for a likely verification field.
2. When a field is found, it sends page context like hostname and title to `background.js`.
3. `background.js` checks for at least one connected inbox, starts a short polling session, fetches recent messages, and extracts candidate verification tokens.
4. Candidate emails are ranked by token quality, verification language, recency, and site match across all connected inboxes.
5. The best token is sent back to the page and filled into the input with framework-friendly events.
6. Polling stops on success, timeout, disconnect, or page navigation.

## Runtime Flow

Editable FigJam runtime flow:

https://www.figma.com/online-whiteboard/create-diagram/4bf4523e-be43-4bd5-9dda-36959a1cd19f?utm_source=chatgpt&utm_content=edit_in_figjam&oai_id=&request_id=8f05f98c-2411-48cf-88a6-fe03eb60e280

```mermaid
flowchart LR
  A["Page loads"] --> B["content.js scans inputs"]
  B --> C{"Verification field found?"}
  C -- "No" --> D["MutationObserver watches DOM changes"]
  D --> B
  C -- "Yes" --> E["Collect page context<br/>hostname, title, site tokens"]
  E --> F["Send otp-field-found to background.js"]
  F --> G{"Any inbox connected?"}
  G -- "No" --> J["Send auth error to page / popup badge"]
  G -- "Yes" --> K
  K --> L["Fetch recent inbox messages from connected accounts"]
  L --> M["Fetch message details for unseen message IDs"]
  M --> N["Extract candidate verification tokens"]
  N --> O["Rank by token quality, verification language, recency, and site match"]
  O --> P{"Best candidate found?"}
  P -- "No" --> Q{"Timeout reached?"}
  Q -- "No" --> L
  Q -- "Yes" --> R["Send timeout to content.js"]
  P -- "Yes" --> S["Send otp-code to content.js"]
  S --> T["Fill input and dispatch input/change events"]
  T --> U["Show toast and save masked lastFill"]
  U --> V["Stop polling"]
  J --> V
  R --> V
  W["Popup disconnect"] --> X["Clear token, clear session state, stop polling"]
  Y["SPA navigation / pagehide"] --> Z["disconnectFlow in content.js"]
  Z --> V
```

## Code Map

Editable FigJam code map:

https://www.figma.com/online-whiteboard/create-diagram/75b8351c-1d82-4495-a432-ac8bed90d741?utm_source=chatgpt&utm_content=edit_in_figjam&oai_id=&request_id=7bf38754-fe53-4cbb-89df-4373d075a3ca

```mermaid
flowchart LR
  A["manifest.json"] --> B["background.js<br/>service worker"]
  A --> C["content.js<br/>page script"]
  A --> D["popup.html + popup.js<br/>action UI"]
  C --> E["Field scoring<br/>and page context"]
  C --> F["MutationObserver<br/>and reconnect logic"]
  C --> G["Input filling<br/>and toast UI"]
  C --> B
  D --> B
  B --> H["OAuth token management"]
  B --> I["Multi-account Gmail polling"]
  B --> J["Message parsing<br/>and candidate ranking"]
  B --> K["Session state<br/>poll timers, lastFill, badge"]
  H --> I
  I --> J
  J --> C
  K --> D
  L["icons/"] --> A
```

## File Guide

- `manifest.json`: extension wiring and permissions
- `background.js`: OAuth, multi-account Gmail polling, parsing, ranking, and session state
- `content.js`: page detection, DOM observation, reconnect flow, and autofill
- `popup.html` and `popup.js`: connect and status UI
- `icons/`: extension icons

Read order if you want to understand the repo quickly:

1. `manifest.json`
2. `content.js`
3. `background.js`
4. `popup.js`

## Token Model

This is a verification-token filler, not just an OTP filler.

The extractor currently supports:

- numeric tokens like `123456`
- mixed alphanumeric tokens like `JwSW4T`
- grouped numeric tokens like `123-456`
- short letter-only tokens like `aXUvf` when they are isolated like a code and close to verification language

It still does not treat arbitrary text as a candidate. That would create too many false positives across normal email copy.

Pure letter-only tokens are handled conservatively:

- they must be short
- they must appear on their own line
- they must be near verification language
- obvious normal words are rejected
- all-caps alphabetic words are rejected

That keeps support for cases like Notion-style `aXUvf` without turning every standalone word in an email into a candidate.

## Multi-Account Support

You can connect more than one Gmail account from the popup.

- the popup shows all connected inboxes
- polling checks recent mail across all connected accounts
- the winning candidate can come from either inbox
- the last-fill status includes which inbox supplied the code

## Battery / Polling Model

The extension does not poll Gmail continuously. Polling starts only after a likely verification field is detected on a page.

Current polling behavior:

- exponential backoff from fast early checks to slower later checks
- hard stop after 8 minutes
- seen-message caching so the same Gmail message details are not re-fetched every cycle
- reset on SPA navigation or disconnect

This keeps the service worker mostly idle outside active verification flows while still leaving room for slower edge cases like delayed GitHub or job-portal verification messages.

## Local Development

1. Open `chrome://extensions`.
2. Enable Developer Mode.
3. Click Load unpacked.
4. Select this project folder.
5. Open the extension popup and connect one or more Google inboxes. To enable Microsoft 365 / Outlook inboxes, add your Microsoft Entra app client ID in `background.js` first.
