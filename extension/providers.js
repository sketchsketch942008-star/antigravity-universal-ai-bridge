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

  global.__AG_BRIDGE_PROVIDERS__ = {
    detectProvider: detectProvider,
    getResponseElements: getResponseElements,
    extractCleanResponse: extractCleanResponse,
    extractRichMedia: extractRichMedia,
    waitForMediaReady: waitForMediaReady,
    hydrateMediaItems: hydrateMediaItems,
    collectPageDom: collectPageDom,
    runWorkspaceAction: runWorkspaceAction
  };
})(typeof window !== "undefined" ? window : globalThis);
