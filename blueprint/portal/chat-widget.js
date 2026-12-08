/* Blueprint — AI chat widget (canonical chrome)
 *
 * Stakeholder exploration tool. Calls /api/chat (Cloudflare Pages Function,
 * or Vercel function — endpoint contract is the same) which proxies to an
 * LLM with the blueprint docs preloaded as system context.
 *
 * Usage: include <script src="/chat-widget.js" defer></script> on any page.
 * No-op on pages where window.PROTO_CHAT_DISABLED is true.
 *
 * Endpoint: /api/chat — see ./functions/api/chat.js (Cloudflare Pages
 * Function). Without that endpoint deployed (e.g., local file:// serving),
 * the widget shows a "not configured" message instead of attempting requests.
 *
 * Origin: extracted from the origin consumer's 2026-05-24 polish pass.
 * Promoted to canonical chrome 2026-05-25 after the consumer product name in
 * the header was excised (it was the last product-name leak in the Pattern B
 * chrome surface). Added to PATTERN_B_CHROME_FILES manifest the same day.
 */
(function () {
  // ── manifest-derived copy (wave 86) ──────────────────────────────
  // The widget's subtitle, greeting, and quick prompts derive from
  // _meta/index.json instead of shipping baked-in claims: the prior copy
  // attested "Claude has read the docs" (false on a zero-doc stamp) and
  // carried the source project's doc list + quick prompts ("viral loop",
  // "Phase 3") into every consumer. Schema: CONVENTIONS.md § "Chat widget
  // manifest block" — `chat.suggestions: [string]` optional; doc count from
  // docs.tiers[].docs[]. Pure function; node-testable via
  // require('./chat-widget.js').deriveChatMeta (smoke.mjs exercises it).
  function deriveChatMeta(manifest) {
    let docCount = 0;
    const tiers = manifest && manifest.docs && Array.isArray(manifest.docs.tiers) ? manifest.docs.tiers : [];
    for (const t of tiers) if (t && Array.isArray(t.docs)) docCount += t.docs.length;
    const custom = manifest && manifest.chat && Array.isArray(manifest.chat.suggestions)
      ? manifest.chat.suggestions.filter((s) => typeof s === 'string' && s.trim() && s.length <= 80).slice(0, 6)
      : [];
    return {
      docCount,
      subtitle: docCount > 0
        ? `Grounded in the ${docCount} doc${docCount === 1 ? '' : 's'} here · ask anything`
        : 'Docs not published yet · ask about the prototype',
      greeting: docCount > 0
        ? `I'm grounded in the ${docCount} doc${docCount === 1 ? '' : 's'} published in this portal. Ask about any decision, gap, or recommendation — I'll say so when something isn't covered.`
        : "No docs are published in this portal yet, so answers are limited to what's deployed. Ask away — I'll say so when something isn't covered.",
      suggestions: custom.length ? custom : [
        "What's the biggest gap?",
        "What's the riskiest assumption?",
        'What decisions are already locked?',
        "What's out of scope?"
      ],
    };
  }
  // chatAccessMode (ADR-0010, wave 88): the manifest's chat.access controls
  // whether the widget mounts at all. Absent/invalid → 'off' — chat is opt-in
  // per deployment, never on by default. 'turnstile' is schema-recognized but
  // its widget half ships in the d2 follow-up, so it does NOT mount yet (the
  // deploy gate refuses stakeholder deploys declaring it).
  function chatAccessMode(manifest) {
    const a = manifest && manifest.chat && manifest.chat.access;
    return a === 'open-capped' || a === 'turnstile' ? a : 'off';
  }
  if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') { module.exports = { deriveChatMeta, chatAccessMode, renderMd }; }
  if (typeof window === 'undefined' || window.PROTO_CHAT_DISABLED) return;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => {
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') node.innerHTML = v;
      else node.setAttribute(k, v);
    });
    children.flat().forEach(c => {
      if (c == null) return;
      node.appendChild(c.nodeType ? c : document.createTextNode(c));
    });
    return node;
  }

  // ─────────────── styles (scoped) ───────────────
  const style = document.createElement('style');
  style.textContent = `
    .chat-fab {
      position: fixed;
      bottom: 90px; right: 16px;
      width: 56px; height: 56px;
      border-radius: 28px;
      background: var(--brand-600, hsl(235, 75%, 50%));
      color: white;
      box-shadow: 0 8px 24px rgba(0,0,0,0.2);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
      cursor: pointer;
      z-index: 45;
      transition: transform 200ms;
    }
    .chat-fab:hover { transform: scale(1.05); }
    .chat-window {
      position: fixed;
      bottom: 158px; right: 16px;
      width: min(380px, calc(100vw - 32px));
      height: min(560px, calc(100vh - 200px));
      background: white;
      border-radius: 16px;
      box-shadow: 0 12px 40px rgba(0,0,0,0.25);
      display: none;
      flex-direction: column;
      overflow: hidden;
      z-index: 45;
      font-family: var(--font-body, system-ui);
    }
    .chat-window.open { display: flex; }
    .chat-header {
      background: hsl(220, 30%, 12%);
      color: white;
      padding: 14px 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .chat-header strong { font-family: var(--font-display, system-ui); font-size: 15px; }
    .chat-header small { color: hsl(0, 0%, 70%); font-size: 11px; display: block; margin-top: 2px; }
    .chat-header button { color: hsl(0, 0%, 70%); font-size: 20px; cursor: pointer; background: none; border: none; }
    .chat-messages {
      flex: 1;
      padding: 16px;
      overflow-y: auto;
      background: hsl(35, 25%, 98%);
    }
    .chat-msg {
      max-width: 85%;
      padding: 10px 14px;
      border-radius: 14px;
      margin-bottom: 10px;
      font-size: 14px;
      line-height: 1.45;
    }
    .chat-msg.user {
      background: hsl(235, 75%, 50%);
      color: white;
      margin-left: auto;
      border-bottom-right-radius: 4px;
    }
    .chat-msg.bot {
      background: white;
      color: hsl(220, 30%, 12%);
      border: 1px solid hsl(220, 18%, 90%);
      border-bottom-left-radius: 4px;
    }
    .chat-msg.system {
      background: hsl(45, 85%, 95%);
      color: hsl(45, 85%, 25%);
      font-size: 12px;
      font-style: italic;
      text-align: center;
      max-width: 100%;
    }
    /* rendered-markdown elements inside bot bubbles (wave 2026-06-25) */
    .chat-msg.bot p { margin: 0 0 8px; }
    .chat-msg.bot p:last-child { margin-bottom: 0; }
    .chat-msg.bot ul, .chat-msg.bot ol { margin: 6px 0; padding-left: 19px; }
    .chat-msg.bot li { margin: 3px 0; }
    .chat-msg.bot strong { font-weight: 700; }
    .chat-msg.bot em { font-style: italic; }
    .chat-msg.bot code { background: hsl(220,18%,94%); border-radius: 4px; padding: 1px 5px; font-size: 12px; font-family: ui-monospace, monospace; }
    .chat-msg.bot a { color: hsl(174,80%,32%); word-break: break-word; }
    .chat-input {
      padding: 12px;
      border-top: 1px solid hsl(220, 18%, 90%);
      background: white;
      display: flex;
      gap: 8px;
    }
    .chat-input input {
      flex: 1;
      padding: 10px 12px;
      border: 1px solid hsl(220, 18%, 90%);
      border-radius: 20px;
      font: inherit;
      font-size: 14px;
    }
    .chat-input button {
      padding: 10px 16px;
      background: hsl(235, 75%, 50%);
      color: white;
      border: none;
      border-radius: 20px;
      font-weight: 600;
      cursor: pointer;
    }
    .chat-input button:disabled { opacity: 0.5; cursor: not-allowed; }
    .chat-suggestions {
      display: flex;
      gap: 6px;
      padding: 8px 12px 0;
      flex-wrap: wrap;
      background: white;
    }
    .chat-suggestions button {
      padding: 6px 10px;
      background: hsl(35, 15%, 96%);
      border: 1px solid hsl(220, 18%, 90%);
      border-radius: 16px;
      font-size: 12px;
      cursor: pointer;
      color: hsl(220, 30%, 30%);
    }
    .chat-suggestions button:hover { background: hsl(220, 25%, 98%); }
  `;
  document.head.appendChild(style);

  // ─────────────── state ───────────────
  let isOpen = false;
  let isLoading = false;
  const messages = [];
  let messagesEl, inputEl, sendBtn;

  // Populated from _meta/index.json before buildWindow runs; deriveChatMeta(null)
  // is the safe default when the manifest is missing or unreadable.
  let chatMeta = deriveChatMeta(null);

  // ── minimal markdown → HTML (escape first, then inline + blocks) ──
  // The output goes to innerHTML, and the model reply it renders can be steered
  // by the visitor's prompt, so treat it as untrusted. escMd must escape BOTH
  // quote characters: the link rule copies matched text into href="…", and with
  // only & < > escaped a reply like https://x.co/"onmouseover="… closed the
  // attribute and added an event handler (fixed in 0.8.5). Bot messages render
  // markdown; user/system stay plain text (textContent). renderMd is exported
  // so the smoke can test it in Node; the declarations below are hoisted.
  function escMd(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function inlineMd(s) {
    return escMd(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      .replace(/(^|[^a-zA-Z0-9])_([^_\n]+)_(?![a-zA-Z0-9])/g, '$1<em>$2</em>')
      .replace(/(https?:\/\/[^\s)<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  }
  function renderMd(text) {
    const lines = String(text).replace(/\r/g, '').split('\n');
    let html = '', list = null, para = [];
    const flushPara = () => { if (para.length) { html += '<p>' + para.join('<br>') + '</p>'; para = []; } };
    const flushList = () => { if (list) { html += '</' + list + '>'; list = null; } };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      const ul = line.match(/^\s*[-•*]\s+(.+)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (ul || ol) {
        flushPara();
        const tag = ol ? 'ol' : 'ul';
        if (list !== tag) { flushList(); html += '<' + tag + '>'; list = tag; }
        html += '<li>' + inlineMd((ul || ol)[1]) + '</li>';
      } else if (line.trim() === '') { flushPara(); /* keep list open across blank lines */ }
      else { flushList(); para.push(inlineMd(line)); }
    }
    flushPara(); flushList();
    return html || '<p></p>';
  }

  // ─────────────── render ───────────────
  function renderMessage(role, text) {
    const cls = role === 'user' ? 'user' : role === 'system' ? 'system' : 'bot';
    const msg = el('div', { class: `chat-msg ${cls}` });
    if (cls === 'bot') msg.innerHTML = renderMd(text);   // escaped (incl. quotes) + markdown-rendered
    else msg.textContent = text;                          // user/system: plain, XSS-safe
    messagesEl.appendChild(msg);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function send(text) {
    if (!text.trim() || isLoading) return;
    renderMessage('user', text);
    messages.push({ role: 'user', content: text });
    inputEl.value = '';
    isLoading = true;
    sendBtn.disabled = true;

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          page: window.PROTO_PAGE?.id || 'index',
          pageTitle: window.PROTO_PAGE?.title || 'Portal'
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      renderMessage('bot', data.reply || '(empty response)');
      messages.push({ role: 'assistant', content: data.reply });
    } catch (err) {
      renderMessage('system', `Chat unavailable. ${err.message || ''} — when deployed on Vercel, the chat function will respond using the blueprint docs as context.`);
    } finally {
      isLoading = false;
      sendBtn.disabled = false;
    }
  }

  function buildWindow() {
    const fab = el('button', { class: 'chat-fab', onclick: toggle, 'aria-label': 'Open chat' }, '💬');

    const window_ = el('div', { class: 'chat-window' });

    const header = el('div', { class: 'chat-header' },
      el('div', {},
        el('strong', {}, 'Ask the blueprint'),
        el('small', {}, chatMeta.subtitle)
      ),
      el('button', { onclick: toggle, 'aria-label': 'Close chat' }, '×')
    );

    messagesEl = el('div', { class: 'chat-messages' });

    const suggestions = el('div', { class: 'chat-suggestions' });
    chatMeta.suggestions.forEach(s => {
      suggestions.appendChild(el('button', { onclick: () => send(s) }, s));
    });

    inputEl = el('input', { placeholder: 'Ask about the blueprint...', onkeydown: (e) => { if (e.key === 'Enter') send(inputEl.value); } });
    sendBtn = el('button', { onclick: () => send(inputEl.value) }, 'Send');
    const inputRow = el('div', { class: 'chat-input' }, inputEl, sendBtn);

    window_.appendChild(header);
    window_.appendChild(messagesEl);
    window_.appendChild(suggestions);
    window_.appendChild(inputRow);

    document.body.appendChild(fab);
    document.body.appendChild(window_);
    window.__chatWindow = window_;

    // Greeting — manifest-derived; never claims docs that aren't deployed.
    renderMessage('bot', chatMeta.greeting);
  }

  function toggle() {
    isOpen = !isOpen;
    window.__chatWindow.classList.toggle('open', isOpen);
    if (isOpen && inputEl) inputEl.focus();
  }

  document.addEventListener('DOMContentLoaded', async () => {
    let manifest = null;
    try {
      const res = await fetch('/_meta/index.json');
      if (res.ok) manifest = await res.json();
    } catch { /* file:// or missing manifest — defaults stand */ }
    // ADR-0010: no manifest opt-in (chat.access: open-capped) → no widget.
    // 'turnstile' declared but its widget half is d2 — don't mount a chat that
    // would 403 on every send.
    if (chatAccessMode(manifest) !== 'open-capped') return;
    chatMeta = deriveChatMeta(manifest);
    buildWindow();
  });
})();
