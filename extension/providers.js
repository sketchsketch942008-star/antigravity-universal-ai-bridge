(function (global) {
  "use strict";

  var DOWNLOAD_EXT_RE = /\.(pdf|docx?|xlsx?|csv|pptx?|zip|tar|gz|png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|ogg|m4a|json|txt|md)(\?|#|$)/i;
  var IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)(\?|#|$)/i;
  var VIDEO_EXT_RE = /\.(mp4|webm|mov)(\?|#|$)/i;
  var AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a)(\?|#|$)/i;

  var STRIP_RESPONSE_SELECTORS = [
    "script", "style", "noscript", "svg", "button", "[role='button']",
    "[aria-hidden='true']", "model-thoughts", ".thought-process", ".thinking-block",
    "details.thinking", "[data-testid*='thought' i]", "[data-testid*='copy' i]",
    "[aria-label*='Copy' i]", ".copy-button", ".code-header", ".code-block-decoration",
    "[class*='thought' i]", "[class*='thinking' i]", "[class*='reasoning' i]",
    "[class*='code-header' i]", "[class*='copy-btn' i]"
  ].join(",");

  function detectProvider(loc) {
    var locationObj = loc || (typeof window !== "undefined" ? window.location : {});
    var host = String(locationObj.hostname || "").toLowerCase();
    var path = String(locationObj.pathname || "");

    if (host === "gemini.google.com") {
      if (path.indexOf("/scheduled") === 0) {
        return {
          id: "gemini_scheduled",
          name: "Gemini Scheduled",
          kind: "workspace",
          shouldAutoMount: true,
          selectors: { listRoot: "main, [role='main']" },
          capabilities: { workspace: true, readOnly: true }
        };
      }
      if (/^\/(usage|settings|extensions|updates|faq|saved-info)(\/|$)/i.test(path)) {
        return {
          id: "gemini_page",
          name: "Gemini Page",
          kind: "collector",
          shouldAutoMount: true,
          selectors: {},
          capabilities: { collector: true }
        };
      }
      return {
        id: "gemini",
        name: "Gemini",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: 'div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"]',
          sendBtn: 'button.send-button, button[aria-label*="Send" i], button[aria-label*="发送" i], button[mattooltip*="Send" i]',
          stopBtn: 'button.stop-button, button[aria-label*="Stop" i], button[aria-label*="停止" i], button[mattooltip*="Stop" i]',
          response: "message-content, .model-response-text"
        },
        capabilities: { media: true, extensions: ["drive", "gmail", "workspace"] }
      };
    }

    if (host === "grok.com" || host === "www.grok.com" || (host === "x.com" && path.indexOf("/i/grok") === 0)) {
      return {
        id: "grok",
        name: "Grok",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: 'textarea, div[contenteditable="true"][role="textbox"], div.ProseMirror[contenteditable="true"]',
          sendBtn: 'form button[type="submit"], button[type="submit"], button[aria-label*="Submit" i], button[aria-label*="Send" i], button[aria-label*="提交" i], button[aria-label*="发送" i]',
          stopBtn: 'button[aria-label*="Stop" i], button[aria-label*="停止" i], button[aria-label*="Cancel" i], button[aria-label*="取消" i]',
          response: 'div[id^="response-"], .response-content-markdown, [data-message-author="assistant"], [data-testid="message-text"], .message-bubble, .markdown, article'
        },
        capabilities: { media: true }
      };
    }

    if (host === "x.com" || host === "www.x.com") {
      return {
        id: "x",
        name: "X",
        kind: "collector",
        shouldAutoMount: false,
        selectors: {},
        capabilities: { collector: true }
      };
    }

    if (host === "chatgpt.com" || host === "chat.openai.com") {
      return {
        id: "chatgpt",
        name: "ChatGPT",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: "#prompt-textarea",
          sendBtn: 'button[data-testid="send-button"], button[aria-label*="Send" i], button[aria-label*="发送" i]',
          stopBtn: 'button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]',
          response: 'div[data-message-author-role="assistant"]'
        },
        capabilities: { media: true }
      };
    }

    if (host === "aistudio.google.com") {
      return {
        id: "aistudio",
        name: "Google AI Studio",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: 'ms-autosize-textarea textarea, textarea, div[contenteditable="true"][role="textbox"]',
          sendBtn: 'button[aria-label*="Run" i], button[aria-label*="运行" i], button.run-button, button[type="submit"]',
          stopBtn: 'button[aria-label*="Stop" i], button[aria-label*="停止" i]',
          response: "ms-chat-turn .model-prompt-container, .chat-turn-container.model, .turn-content"
        },
        capabilities: { media: true }
      };
    }

    if (host === "claude.ai") {
      return {
        id: "claude",
        name: "Claude",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: 'div.ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"]',
          sendBtn: 'button[aria-label*="Send" i], button[aria-label*="发送" i], button[type="submit"]',
          stopBtn: 'button[aria-label*="Stop" i], button[aria-label*="停止" i]',
          response: '.font-claude-message, [data-testid="assistant-message"], .standard-markdown'
        },
        capabilities: { media: true }
      };
    }

    if (host === "chat.deepseek.com") {
      return {
        id: "deepseek",
        name: "DeepSeek",
        kind: "ai",
        shouldAutoMount: true,
        selectors: {
          composer: "textarea#chat-input, textarea",
          sendBtn: 'button[aria-label*="Send" i], button[aria-label*="发送" i], div[role="button"][aria-disabled="false"]',
          stopBtn: 'button[aria-label*="Stop" i], button[aria-label*="停止" i]',
          response: ".ds-markdown, .markdown-body"
        },
        capabilities: { media: false }
      };
    }

    if (host === "drive.google.com") {
      return {
        id: "drive",
        name: "Google Drive",
        kind: "workspace",
        shouldAutoMount: true,
        selectors: { listRoot: '[role="grid"], [role="main"], main' },
        capabilities: { workspace: true, readOnly: true }
      };
    }

    if (host === "mail.google.com") {
      return {
        id: "gmail",
        name: "Gmail",
        kind: "workspace",
        shouldAutoMount: true,
        selectors: { listRoot: '[role="main"], main' },
        capabilities: { workspace: true, readOnly: true }
      };
    }

    return {
      id: "collector",
      name: host || "Page",
      kind: "collector",
      shouldAutoMount: false,
      selectors: {
        composer: 'div[contenteditable="true"], textarea',
        sendBtn: 'button[type="submit"], button[aria-label*="Send" i]',
        stopBtn: 'button[aria-label*="Stop" i]',
        response: ".markdown, message-content"
      },
      capabilities: { collector: true }
    };
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var style = typeof window !== "undefined" && window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return false;
    }
    if (typeof el.getBoundingClientRect === "function") {
      var rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }
    return true;
  }

  function normalizeText(str) {
    return String(str || "").replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function getResponseElements(provider) {
    var sel = provider && provider.selectors && provider.selectors.response;
    if (!sel) return [];
    var raw = Array.prototype.slice.call(document.querySelectorAll(sel));
    var isGrok = provider && provider.id === "grok";
    var filtered = [];
    for (var i = 0; i < raw.length; i++) {
      var node = raw[i];
      if (!node || node.nodeType !== 1) continue;
      if (node.closest && node.closest('form, [contenteditable="true"], [data-message-author-role="user"]')) continue;
      if (isGrok) {
        if (node.classList && (node.classList.contains("items-end") || node.classList.contains("justify-end"))) continue;
        if (node.closest && node.closest(".items-end, .justify-end")) continue;
        if (node.querySelector && node.querySelector('button[aria-label*="Edit" i], button[aria-label*="编辑" i]')) continue;
        var head = String(node.innerText || node.textContent || "").replace(/^\s+/, "");
        if (/^(你|You)(\r?\n|$)/.test(head)) continue;
      }
      filtered.push(node);
    }
    return filtered.filter(function (node, idx) {
      for (var j = 0; j < filtered.length; j++) {
        if (j !== idx && filtered[j].contains && filtered[j].contains(node)) return false;
      }
      return true;
    });
  }

  function extractCleanResponse(el) {
    if (!el || typeof el.cloneNode !== "function") return "";
    var clone = el.cloneNode(true);
    var toRemove = clone.querySelectorAll(STRIP_RESPONSE_SELECTORS);
    for (var i = 0; i < toRemove.length; i++) {
      if (toRemove[i].parentNode) toRemove[i].parentNode.removeChild(toRemove[i]);
    }
    var raw = typeof clone.innerText === "string" && clone.innerText.trim()
      ? clone.innerText
      : (clone.textContent || "");
    var out = normalizeText(raw);
    if (el.id && el.id.indexOf("response-") === 0) {
      out = out.replace(/^Grok\s*\n+/i, "").trim();
    }
    return out;
  }

  function resolveUrl(rawUrl) {
    var trimmed = String(rawUrl || "").trim();
    if (!trimmed || trimmed.indexOf("javascript:") === 0) return "";
    try {
      return new URL(trimmed, window.location.href).href;
    } catch (_) {
      return trimmed;
    }
  }

  function classifyLinkType(url) {
    if (IMAGE_EXT_RE.test(url)) return "image";
    if (VIDEO_EXT_RE.test(url)) return "video";
    if (AUDIO_EXT_RE.test(url)) return "audio";
    return "document";
  }

  function extractRichMedia(el) {
    if (!el || typeof el.querySelectorAll !== "function") return [];
    var seen = Object.create(null);
    var results = [];

    function pushItem(type, rawUrl, alt, title, extra) {
      var url = resolveUrl(rawUrl);
      if (!url || seen[url]) return;
      seen[url] = true;
      var item = {
        type: type,
        url: url,
        alt: String(alt || "").trim(),
        title: String(title || "").trim()
      };
      if (extra && typeof extra === "object") {
        Object.keys(extra).forEach(function (k) {
          if (extra[k] !== undefined) item[k] = extra[k];
        });
      }
      results.push(item);
    }

    var imgs = el.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var src = img.currentSrc || img.src || img.getAttribute("src") || "";
      if (!src || src.indexOf("data:image/svg+xml") === 0) continue;
      var rect = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : { width: 0, height: 0 };
      var w = Math.max(img.naturalWidth || 0, Math.round(rect.width || 0), Number(img.getAttribute("width")) || 0);
      var h = Math.max(img.naturalHeight || 0, Math.round(rect.height || 0), Number(img.getAttribute("height")) || 0);
      if ((w > 0 || h > 0) && Math.max(w, h) < 128) continue;
      pushItem("image", src, img.alt || "", img.title || img.getAttribute("aria-label") || "", { width: w, height: h });
    }

    var videos = el.querySelectorAll("video");
    for (var v = 0; v < videos.length; v++) {
      var vid = videos[v];
      var vTitle = vid.title || vid.getAttribute("aria-label") || "";
      var vSrc = vid.currentSrc || vid.src || vid.getAttribute("src") || "";
      if (vSrc) pushItem("video", vSrc, "", vTitle);
      var vSources = vid.querySelectorAll("source[src]");
      for (var vs = 0; vs < vSources.length; vs++) {
        pushItem("video", vSources[vs].src || vSources[vs].getAttribute("src"), "", vTitle);
      }
    }

    var audios = el.querySelectorAll("audio");
    for (var a = 0; a < audios.length; a++) {
      var aud = audios[a];
      var aTitle = aud.title || aud.getAttribute("aria-label") || "";
      var aSrc = aud.currentSrc || aud.src || aud.getAttribute("src") || "";
      if (aSrc) pushItem("audio", aSrc, "", aTitle);
      var aSources = aud.querySelectorAll("source[src]");
      for (var as = 0; as < aSources.length; as++) {
        pushItem("audio", aSources[as].src || aSources[as].getAttribute("src"), "", aTitle);
      }
    }

    var links = el.querySelectorAll("a[href]");
    for (var l = 0; l < links.length; l++) {
      var anchor = links[l];
      var href = anchor.href || anchor.getAttribute("href") || "";
      var isDownload = anchor.hasAttribute("download") ||
        href.indexOf("blob:") === 0 ||
        DOWNLOAD_EXT_RE.test(href) ||
        /[?&](export=download|download=1)/i.test(href);
      if (!isDownload) continue;
      var label = anchor.title || anchor.getAttribute("download") || anchor.textContent || "";
      pushItem(classifyLinkType(href), href, "", label);
    }

    return results;
  }

  function collectPageDom(options) {
    var opts = options || {};
    var maxChars = Math.max(200, Number(opts.maxChars) || 12000);
    var root = opts.selector
      ? document.querySelector(opts.selector)
      : (document.querySelector("#grok-content-area, main, article, [role='main']") || document.body);

    var content = "";
    var links = [];
    var media = [];

    if (root) {
      content = normalizeText(root.innerText || root.textContent || "").slice(0, maxChars);
      var seenLinks = Object.create(null);
      var anchors = root.querySelectorAll("a[href]");
      for (var i = 0; i < anchors.length && links.length < 100; i++) {
        if (!isVisible(anchors[i])) continue;
        var href = resolveUrl(anchors[i].href || anchors[i].getAttribute("href"));
        if (!href || !/^https?:\/\//i.test(href) || seenLinks[href]) continue;
        seenLinks[href] = true;
        links.push({
          url: href,
          text: normalizeText(anchors[i].innerText || anchors[i].textContent || anchors[i].title || "").slice(0, 160)
        });
      }
      media = extractRichMedia(root);
    }

    return {
      url: window.location.href,
      title: document.title || "",
      content: content,
      links: links,
      media: media
    };
  }

  function collectWorkspaceOpenContent(providerId) {
    if (providerId === "gmail") {
      var subject = document.querySelector("h2.hP, [data-thread-perm-id] h2");
      var bodies = document.querySelectorAll("div.a3s, [role='listitem'] .ii.gt");
      var messages = [];
      for (var i = 0; i < bodies.length; i++) {
        if (!isVisible(bodies[i])) continue;
        var txt = normalizeText(bodies[i].innerText || bodies[i].textContent || "");
        if (txt) messages.push({ index: i + 1, body: txt.slice(0, 8000) });
      }
      return {
        subject: normalizeText(subject ? (subject.innerText || subject.textContent) : document.title),
        messages: messages,
        url: window.location.href
      };
    }
    if (providerId === "drive") {
      var viewer = document.querySelector('[role="dialog"], [role="main"], main');
      return {
        title: document.title || "",
        previewText: normalizeText(viewer ? (viewer.innerText || viewer.textContent || "") : "").slice(0, 12000),
        url: window.location.href
      };
    }
    if (providerId === "gemini_scheduled") {
      var main = document.querySelector("main, [role='main']") || document.body;
      return {
        title: document.title || "Gemini Scheduled",
        content: normalizeText(main ? (main.innerText || main.textContent || "") : "").slice(0, 12000),
        url: window.location.href
      };
    }
    return null;
  }

  function collectWorkspaceItems(providerId) {
    var items = [];
    var nodes, i, el, text, link;

    if (providerId === "drive") {
      nodes = document.querySelectorAll('[data-id][role="row"], [data-id][role="gridcell"], [data-target="doc"], tr[data-id]');
      if (!nodes.length) nodes = document.querySelectorAll('[role="grid"] [role="row"]');
      for (i = 0; i < nodes.length; i++) {
        el = nodes[i];
        if (!isVisible(el)) continue;
        var id = el.getAttribute("data-id") || "";
        var titleEl = el.querySelector("[data-tooltip], [aria-label]") || el;
        var title = normalizeText(titleEl.getAttribute("data-tooltip") || titleEl.getAttribute("aria-label") || el.innerText || "");
        if (!title) continue;
        link = el.querySelector("a[href]");
        items.push({
          id: id,
          title: title.split("\n")[0].slice(0, 200),
          meta: normalizeText(el.innerText || "").slice(0, 300),
          url: link ? resolveUrl(link.href) : (id ? "https://drive.google.com/file/d/" + encodeURIComponent(id) + "/view" : window.location.href)
        });
      }
      return items;
    }

    if (providerId === "gmail") {
      nodes = document.querySelectorAll("tr.zA, div[role='row'].zA");
      for (i = 0; i < nodes.length; i++) {
        el = nodes[i];
        if (!isVisible(el)) continue;
        var senderEl = el.querySelector(".yX .yW span[email], .yX .yW, .zF, .yP");
        var subjectEl = el.querySelector(".bog, .y6 span");
        var snippetEl = el.querySelector(".y2");
        var dateEl = el.querySelector(".xW span[title], .xW");
        items.push({
          sender: normalizeText(senderEl ? (senderEl.getAttribute("name") || senderEl.innerText || senderEl.getAttribute("email")) : ""),
          subject: normalizeText(subjectEl ? subjectEl.innerText : ""),
          snippet: normalizeText(snippetEl ? snippetEl.innerText : "").replace(/^[\s\-\u2013]+/, ""),
          date: normalizeText(dateEl ? (dateEl.getAttribute("title") || dateEl.innerText) : ""),
          unread: el.classList.contains("zE"),
          url: window.location.href
        });
      }
      return items;
    }

    if (providerId === "gemini_scheduled") {
      nodes = document.querySelectorAll('main [role="listitem"], main mat-card, main article, [data-test-id*="scheduled" i]');
      for (i = 0; i < nodes.length; i++) {
        el = nodes[i];
        if (!isVisible(el)) continue;
        text = normalizeText(el.innerText || "");
        if (!text) continue;
        var lines = text.split("\n");
        link = el.querySelector("a[href]");
        items.push({
          title: (lines[0] || "").slice(0, 200),
          details: lines.slice(1).join(" | ").slice(0, 400),
          url: link ? resolveUrl(link.href) : window.location.href
        });
      }
      return items;
    }

    return null;
  }

  function runWorkspaceAction(providerId, options) {
    var opts = options || {};
    var action = String(opts.action || "list").toLowerCase();
    var query = String(opts.query || "").trim();
    var limit = Math.max(1, Math.min(Number(opts.limit) || 25, 100));
    var allowed = ["list", "search", "search_visible", "read", "read_open"];

    if (allowed.indexOf(action) === -1) {
      return { ok: false, provider: providerId, action: action, error: "Only read-only actions (list, read_open, search_visible) are supported." };
    }

    if (action === "read" || action === "read_open") {
      var openData = collectWorkspaceOpenContent(providerId);
      if (openData) return { ok: true, provider: providerId, action: action, openContent: openData };
    }

    var rawItems = collectWorkspaceItems(providerId);
    if (rawItems === null) {
      return { ok: false, provider: providerId, action: action, error: "Unsupported workspace provider: " + String(providerId) };
    }

    var q = query.toLowerCase();
    var matched = q
      ? rawItems.filter(function (item) {
          return JSON.stringify(item).toLowerCase().indexOf(q) !== -1;
        })
      : rawItems;

    return {
      ok: true,
      provider: providerId,
      action: action,
      query: query,
      totalMatched: matched.length,
      count: Math.min(matched.length, limit),
      items: matched.slice(0, limit)
    };
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onloadend = function () {
        resolve(typeof reader.result === "string" ? reader.result : "");
      };
      reader.onerror = function () {
        reject(new Error("FileReader failed reading image blob."));
      };
      reader.readAsDataURL(blob);
    });
  }

  function imgElementToDataUrl(url, scope) {
    try {
      var imgs = (scope || document).querySelectorAll("img");
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var src = resolveUrl(img.currentSrc || img.src || img.getAttribute("src") || "");
        if (src !== url) continue;
        if (!img.complete || Math.max(img.naturalWidth || 0, img.naturalHeight || 0) < 128) continue;
        var w = img.naturalWidth || 0;
        var h = img.naturalHeight || 0;
        if (w <= 0 || h <= 0) continue;
        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext("2d");
        if (!ctx) continue;
        ctx.drawImage(img, 0, 0, w, h);
        return canvas.toDataURL("image/png");
      }
    } catch (_) {}
    return "";
  }

  function fetchViaBackground(url, maxBytes) {
    return new Promise(function (resolve) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
          chrome.runtime.sendMessage({ type: "AG_FETCH_MEDIA_BASE64", url: url, maxBytes: maxBytes }, function (res) {
            if (chrome.runtime.lastError || !res || !res.ok || !res.dataUrl) return resolve("");
            resolve(String(res.dataUrl));
          });
          return;
        }
      } catch (_) {}
      resolve("");
    });
  }

  async function waitForMediaReady(el, maxWaitMs) {
    if (!el || typeof el.querySelectorAll !== "function") return;
    var deadline = Date.now() + (Number(maxWaitMs) || 8000);
    while (Date.now() < deadline) {
      var imgs = el.querySelectorAll("img");
      var pendingImg = false;
      var hasLargeLoaded = false;
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var src = img.currentSrc || img.src || img.getAttribute("src") || "";
        if (!src || src.indexOf("data:image/svg+xml") === 0) continue;
        if (!img.complete || img.naturalWidth === 0) {
          pendingImg = true;
        } else if (Math.max(img.naturalWidth || 0, img.naturalHeight || 0) >= 128) {
          hasLargeLoaded = true;
        }
      }
      var pendingContainer = !hasLargeLoaded && Boolean(el.querySelector("generated-image, single-image, .image-loader, mat-progress-spinner"));
      if (!pendingImg && !pendingContainer) break;
      await new Promise(function (r) { setTimeout(r, 400); });
    }
  }

  async function hydrateMediaItems(items, rootEl, opts) {
    if (!Array.isArray(items) || !items.length) return items || [];
    var maxImages = Number(opts && opts.maxImages) || 4;
    var maxBytes = Number(opts && opts.maxBytes) || (15 * 1024 * 1024);
    var processed = 0;

    for (var i = 0; i < items.length && processed < maxImages; i++) {
      var item = items[i];
      if (!item || item.type !== "image" || !item.url) continue;
      processed += 1;
      var dataUrl = "";

      try {
        if (item.url.indexOf("data:image/") === 0) {
          dataUrl = item.url;
        } else {
          try {
            var resp = await fetch(item.url);
            if (resp && resp.ok) {
              var blob = await resp.blob();
              if (blob && blob.size > 0 && blob.size <= maxBytes) {
                var cand = await blobToDataUrl(blob);
                if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(cand)) dataUrl = cand;
              }
            }
          } catch (_) {}

          if (!dataUrl) {
            var canvasUrl = imgElementToDataUrl(item.url, rootEl);
            if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(canvasUrl)) dataUrl = canvasUrl;
          }

          if (!dataUrl && /^https?:\/\//i.test(item.url)) {
            var bgUrl = await fetchViaBackground(item.url, maxBytes);
            if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(bgUrl)) dataUrl = bgUrl;
          }
        }

        var match = typeof dataUrl === "string" && dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
        if (match && dataUrl.length <= 22 * 1024 * 1024) {
          item.dataUrl = dataUrl;
          item.mimeType = match[1].toLowerCase();
        }
      } catch (_) {}
    }

    return items;
  }

  function safeQueryAll(selector, root) {
    if (!selector || typeof document === "undefined") return [];
    try {
      return Array.prototype.slice.call((root || document).querySelectorAll(selector));
    } catch (_) {
      return [];
    }
  }

  function isElementDisabled(el) {
    return Boolean(!el || el.disabled === true || el.getAttribute("aria-disabled") === "true");
  }

  function queryTarget(selector, allowHiddenFallback) {
    var nodes = safeQueryAll(selector);
    var i, el, st;
    for (i = 0; i < nodes.length; i++) {
      el = nodes[i];
      if (isVisible(el) && !isElementDisabled(el)) return el;
    }
    if (allowHiddenFallback || (typeof document !== "undefined" && document.hidden)) {
      for (i = 0; i < nodes.length; i++) {
        el = nodes[i];
        if (!el || el.isConnected === false || isElementDisabled(el)) continue;
        st = typeof window !== "undefined" && window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (!st || (st.display !== "none" && st.visibility !== "hidden")) return el;
      }
      for (i = 0; i < nodes.length; i++) {
        el = nodes[i];
        if (!el || el.isConnected === false) continue;
        st = typeof window !== "undefined" && window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (!st || st.display !== "none") return el;
      }
    }
    return null;
  }

  function inspectAccountQuota(provider) {
    var result = {
      account: "",
      tier: "",
      remainingText: "",
      resetText: "",
      rateLimited: false,
      rateLimitReason: "",
      updatedAt: Date.now()
    };
    if (typeof document === "undefined") return result;

    var respNodes = typeof getResponseElements === "function" ? (getResponseElements(provider) || []) : [];
    var EXCLUDE_SEL = [
      "#ag-bridge-v3-host",
      "#ag-bridge-hud",
      "[data-ag-bridge]",
      "user-query",
      "model-response",
      "message-content",
      "[data-message-author-role]",
      "[data-testid='user-message']",
      "[data-testid*='conversation-turn' i]",
      ".user-message",
      ".markdown",
      ".prose",
      "[class*='markdown' i]",
      "textarea",
      "input",
      "[contenteditable='true']",
      "script",
      "style",
      "svg"
    ].join(", ");

    function isExcluded(el) {
      if (!el || el.isConnected === false || el.hidden) return true;
      if (el.closest && el.closest(EXCLUDE_SEL)) return true;
      for (var r = 0; r < respNodes.length; r++) {
        if (respNodes[r] && respNodes[r].contains && respNodes[r].contains(el)) return true;
      }
      if (isVisible(el)) return false;
      if (!document.hidden) return true;
      var st = window.getComputedStyle ? window.getComputedStyle(el) : null;
      return Boolean(st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0"));
    }

    function cleanSafeText(el) {
      if (!el) return "";
      var clone = el.cloneNode(true);
      var bad = safeQueryAll(EXCLUDE_SEL, clone);
      for (var k = 0; k < bad.length; k++) {
        if (bad[k].parentNode) bad[k].parentNode.removeChild(bad[k]);
      }
      return String(clone.textContent || "").replace(/[ \t\u00a0]+/g, " ");
    }

    function clipText(str, maxLen) {
      var s = typeof normalizeText === "function" ? normalizeText(str) : String(str || "");
      s = String(s || "").replace(/\s+/g, " ").trim();
      return s.length > maxLen ? s.slice(0, maxLen).trim() : s;
    }

    var acctNodes = safeQueryAll(
      'a[aria-label*="Google Account" i], button[aria-label*="Google Account" i], ' +
      'a[aria-label*="Google 账号"], button[aria-label*="Google 账号"], ' +
      'button[aria-label*="Account" i], a[aria-label*="Account" i], ' +
      '[data-testid*="profile" i], button[aria-label*="Profile" i]'
    );
    var emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
    var i, n, rawAcct, emMatch, cleanedAcct;
    for (i = 0; i < acctNodes.length; i++) {
      n = acctNodes[i];
      if (isExcluded(n)) continue;
      rawAcct = [n.getAttribute("aria-label") || "", n.getAttribute("title") || "", cleanSafeText(n)].join("\n");
      emMatch = rawAcct.match(emailRe);
      if (emMatch) {
        result.account = clipText(emMatch[0], 64);
        break;
      }
      cleanedAcct = rawAcct
        .split(/[\r\n]+/)[0]
        .replace(/^(?:Google\s*Account|Google\s*账号|Google\s*帳戶|Account|Profile)\s*[:：\-–—]?\s*/i, "")
        .trim();
      if (cleanedAcct && !/^(?:account|profile|settings|sign\s*in|log\s*in|upgrade|登录|设置)$/i.test(cleanedAcct)) {
        result.account = clipText(cleanedAcct, 64);
      }
    }

    var tierCanon = {
      supergrok: "SuperGrok",
      enterprise: "Enterprise",
      ultra: "Ultra",
      advanced: "Advanced",
      team: "Team",
      plus: "Plus",
      pro: "Pro",
      free: "Free"
    };
    var tierRe = /\b(SuperGrok|Enterprise|Ultra|Advanced|Team|Plus|Pro|Free)\b/i;
    var upsellRe = /(?:upgrade|try|get|subscribe|switch\s+to|升级|开通|试用)[^\n]{0,20}\b(SuperGrok|Enterprise|Ultra|Advanced|Team|Plus|Pro)\b/i;
    var tierNodes = safeQueryAll(
      'header, nav, aside, [role="banner"], [role="navigation"], ' +
      '[data-testid*="plan" i], [class*="badge" i], [class*="tier" i], [class*="plan" i]'
    );
    var fallbackTier = "";
    for (i = 0; i < tierNodes.length; i++) {
      n = tierNodes[i];
      if (isExcluded(n)) continue;
      var tLines = cleanSafeText(n).split(/[\r\n]+/);
      for (var tl = 0; tl < tLines.length; tl++) {
        var line = tLines[tl].trim();
        if (!line || line.length > 96) continue;
        var tm = line.match(tierRe);
        if (!tm) continue;
        var canon = tierCanon[tm[1].toLowerCase()] || tm[1];
        if (!upsellRe.test(line)) {
          result.tier = canon;
          break;
        } else if (!fallbackTier) {
          fallbackTier = canon;
        }
      }
      if (result.tier) break;
    }
    if (!result.tier && fallbackTier) result.tier = fallbackTier;

    var remPatterns = [
      /\b\d[\d,]*\s*(?:AI\s*)?(?:credits?|points?|msgs?|messages?|prompts?|requests?)\b/i,
      /\d+\s*\/\s*\d+\s*(?:credits?|msgs?|messages?|次|条)?/i,
      /(?:剩余|可用|额度|积分)[^\n]{0,16}\d[\d,]*/
    ];
    var resetPatterns = [
      /(?:resets?|renews?|available again)\s+(?:at|in|on)\s+[^\n.]{2,32}/i,
      /(?:将于|将在)[^\n。]{2,24}(?:重置|恢复)/
    ];
    var usageNodes = safeQueryAll(
      'header, nav, aside, footer, form, [role="banner"], [role="status"], [role="alert"], [aria-live], ' +
      '[class*="usage" i], [class*="quota" i], [class*="credit" i], [class*="limit" i], [class*="banner" i]'
    );
    for (i = 0; i < usageNodes.length; i++) {
      n = usageNodes[i];
      if (isExcluded(n)) continue;
      var uText = cleanSafeText(n);
      if (!uText) continue;
      if (!result.remainingText) {
        for (var rp = 0; rp < remPatterns.length; rp++) {
          var rm = uText.match(remPatterns[rp]);
          if (rm) {
            result.remainingText = clipText(rm[0], 64);
            break;
          }
        }
      }
      if (!result.resetText) {
        for (var xp = 0; xp < resetPatterns.length; xp++) {
          var xm = uText.match(resetPatterns[xp]);
          if (xm) {
            result.resetText = clipText(xm[0], 48);
            break;
          }
        }
      }
      if (result.remainingText && result.resetText) break;
    }

    var rlRe = /(?:rate\s*limit|too\s+many\s+requests|message\s+limit|usage\s+limit|quota\s+exceeded|reached\s+your\s+limit|limit\s+reached|out\s+of\s+credits|try\s+again\s+later|额度已用完|已达上限|达到上限|请求过于频繁|超出配额|稍后再试)/i;
    var alertNodes = safeQueryAll(
      '[role="alert"], [role="status"], [aria-live], .toast, ' +
      '[class*="banner" i], [class*="limit" i], [class*="error" i], form, footer'
    );
    for (i = 0; i < alertNodes.length; i++) {
      n = alertNodes[i];
      if (isExcluded(n)) continue;
      var aLines = cleanSafeText(n).split(/[\r\n]+/);
      for (var al = 0; al < aLines.length; al++) {
        var aLine = aLines[al].trim();
        if (aLine && rlRe.test(aLine)) {
          result.rateLimited = true;
          result.rateLimitReason = clipText(aLine, 80);
          break;
        }
      }
      if (result.rateLimited) break;
    }

    return result;
  }

  function hasPromptFingerprint(provider, fingerprint) {
    var normFp = typeof normalizeText === "function" ? normalizeText(fingerprint) : String(fingerprint || "");
    normFp = String(normFp || "").replace(/\s+/g, " ").trim().toLowerCase();
    var compactFp = normFp.replace(/\s+/g, "");
    if (compactFp.length < 12) return false;

    var rawNodes = safeQueryAll(
      'user-query, .query-text, [data-message-author-role="user"], [data-testid="user-message"], .items-end, .user-message'
    );
    var distinct = [];
    for (var i = 0; i < rawNodes.length; i++) {
      var cand = rawNodes[i];
      if (!cand) continue;
      var nested = false;
      for (var j = 0; j < distinct.length; j++) {
        if (distinct[j].contains && distinct[j].contains(cand)) {
          nested = true;
          break;
        }
      }
      if (!nested) distinct.push(cand);
    }

    var start = Math.max(0, distinct.length - 3);
    for (var k = distinct.length - 1; k >= start; k--) {
      var rawTxt = distinct[k].innerText || distinct[k].textContent || "";
      var normMsg = String(typeof normalizeText === "function" ? normalizeText(rawTxt) : rawTxt)
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (!normMsg) continue;
      if (normMsg.indexOf(normFp) !== -1 || normMsg.replace(/\s+/g, "").indexOf(compactFp) !== -1) {
        return true;
      }
    }
    return false;
  }

  global.__AG_BRIDGE_PROVIDERS__ = {
    detectProvider: detectProvider,
    getResponseElements: getResponseElements,
    extractCleanResponse: extractCleanResponse,
    extractRichMedia: extractRichMedia,
    waitForMediaReady: waitForMediaReady,
    hydrateMediaItems: hydrateMediaItems,
    collectPageDom: collectPageDom,
    runWorkspaceAction: runWorkspaceAction,
    queryTarget: queryTarget,
    inspectAccountQuota: inspectAccountQuota,
    hasPromptFingerprint: hasPromptFingerprint
  };
})(typeof window !== "undefined" ? window : globalThis);
