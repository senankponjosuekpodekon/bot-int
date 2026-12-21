export const EMBED_SCRIPT = `
(function() {
  var currentScript = document.currentScript || (function() {
    var scripts = document.getElementsByTagName('script');
    return scripts[scripts.length - 1];
  })();

  var agentId = currentScript.getAttribute('data-agent') || '';
  var position = currentScript.getAttribute('data-position') || 'bottom-right';
  var primaryColor = currentScript.getAttribute('data-color') || '#4f46e5';
  var title = currentScript.getAttribute('data-title') || 'Chat IA';
  var apiUrl = currentScript.getAttribute('data-api') || (currentScript.src ? currentScript.src.replace(/\\/widget\\/[^\\/?#]*([?#].*)?$/, '') : 'http://localhost:3001/api');

  if (!agentId) { console.error('Widget: data-agent attribute required'); return; }

  var isOpen = false;
  // Storage can throw (Safari private mode, blocked cookies, sandboxed iframes): never let it kill the widget.
  function store(kind, key, value) {
    try {
      var st = kind === 'session' ? window.sessionStorage : window.localStorage;
      if (value === undefined) return st.getItem(key);
      st.setItem(key, value);
    } catch (e) { return null; }
    return null;
  }
  function newVisitorId() {
    var c = window.crypto;
    if (c && c.randomUUID) return 'v_' + c.randomUUID();
    if (c && c.getRandomValues) {
      var a = new Uint32Array(4); c.getRandomValues(a);
      return 'v_' + Array.prototype.map.call(a, function(n) { return n.toString(36); }).join('');
    }
    return 'v_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
  }
  var visitorId = store('local', 'stiamond_visitor_id');
  if (!visitorId) {
    visitorId = newVisitorId();
    store('local', 'stiamond_visitor_id', visitorId);
  }

  var messages = [];
  var conversationId = null;

  // UTM and referrer tracking
  var utmParams = {};
  try {
    var urlParams = new URLSearchParams(window.location.search);
    ['source', 'medium', 'campaign', 'term', 'content'].forEach(function(k) {
      var v = urlParams.get('utm_' + k);
      if (v) utmParams[k] = v;
    });
  } catch(e) {}
  var referrerUrl = document.referrer || '';
  var landingPageUrl = window.location.href || '';

  // Turnstile bot-protection: site key comes from GET /widget/config; when absent
  // (feature disabled server-side) verification is skipped entirely.
  var tsSiteKey = null;
  var tsLoading = false;
  function loadTurnstile(cb) {
    if (!tsSiteKey) return cb(null);
    if (window.turnstile) return cb(window.turnstile);
    if (tsLoading) { var iv = setInterval(function(){ if (window.turnstile) { clearInterval(iv); cb(window.turnstile); } }, 100); return; }
    tsLoading = true;
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = function() { cb(window.turnstile); };
    s.onerror = function() { cb(null); };
    document.head.appendChild(s);
  }
  // Runs an invisible Turnstile challenge, then calls done(token|null).
  // Waits on the config fetch first: without it tsSiteKey may not be set yet.
  function runTurnstile(done) {
    configPromise.then(function() {
      loadTurnstile(function(ts) {
        if (!ts) return done(null);
        var holder = document.createElement('div');
        holder.style.display = 'none';
        document.body.appendChild(holder);
        var finished = false;
        function finish(t) { if (finished) return; finished = true; try { ts.remove(holder); } catch(e) {} done(t); }
        try {
          var wid = ts.render(holder, {
            sitekey: tsSiteKey,
            size: 'invisible',
            callback: function(t) { finish(t); },
            'error-callback': function() { finish(null); },
            'timeout-callback': function() { finish(null); }
          });
          ts.execute(wid);
        } catch(e) { finish(null); }
      });
    });
  }
  var configPromise = fetch(apiUrl + '/widget/config/' + agentId)
    .then(function(r) { return r.json(); })
    .then(function(cfg) { if (cfg && cfg.turnstileSiteKey) tsSiteKey = cfg.turnstileSiteKey; })
    .catch(function() {});

  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  function createBubble() {
    var bubble = document.createElement('div');
    bubble.id = 'stiamond-bubble';
    bubble.className = 'botint-widget';
    bubble.style.cssText = 'position:fixed;' + (position.indexOf('left') >= 0 ? 'left:20px;' : 'right:20px;') + 'bottom:20px;width:60px;height:60px;border-radius:50%;background:' + primaryColor + ';cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,0.2);display:flex;align-items:center;justify-content:center;z-index:999999;transition:transform 0.2s;';
    bubble.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
    bubble.onclick = toggleChat;
    bubble.setAttribute('role', 'button');
    bubble.setAttribute('tabindex', '0');
    bubble.setAttribute('aria-label', 'Ouvrir le chat');
    bubble.setAttribute('aria-expanded', 'false');
    bubble.setAttribute('aria-controls', 'stiamond-chat-window');
    bubble.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleChat(); }
    });
    return bubble;
  }

  function createChatWindow() {
    var win = document.createElement('div');
    win.id = 'stiamond-chat-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', title);
    win.style.cssText = 'position:fixed;' + (position.indexOf('left') >= 0 ? 'left:20px;' : 'right:20px;') + 'bottom:90px;width:380px;max-width:calc(100vw - 40px);height:560px;max-height:calc(100vh - 120px);background:white;border-radius:16px;box-shadow:0 8px 32px rgba(0,0,0,0.15);display:none;flex-direction:column;z-index:999998;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;';

    var header = document.createElement('div');
    header.style.cssText = 'background:' + primaryColor + ';padding:16px;color:white;display:flex;align-items:center;justify-content:space-between;';
    header.innerHTML = '<div style="display:flex;align-items:center;gap:10px;"><div style="width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,0.2);display:flex;align-items:center;justify-content:center;"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg></div><div><div style="font-weight:600;font-size:15px;">' + esc(title) + '</div><div style="font-size:11px;opacity:0.8;">En ligne</div></div></div>';
    var closeBtn = document.createElement('button');
    closeBtn.id = 'stiamond-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Fermer le chat');
    closeBtn.style.cssText = 'background:none;border:none;color:white;cursor:pointer;padding:4px;';
    closeBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    header.appendChild(closeBtn);
    win.appendChild(header);

    var msgsDiv = document.createElement('div');
    msgsDiv.id = 'stiamond-messages';
    msgsDiv.setAttribute('role', 'log');
    msgsDiv.setAttribute('aria-live', 'polite');
    msgsDiv.setAttribute('aria-label', 'Messages');
    msgsDiv.style.cssText = 'flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;background:#f9fafb;';
    win.appendChild(msgsDiv);

    var typingDiv = document.createElement('div');
    typingDiv.id = 'stiamond-typing';
    typingDiv.setAttribute('role', 'status');
    typingDiv.setAttribute('aria-live', 'polite');
    typingDiv.style.cssText = 'display:none;padding:8px 16px;font-size:12px;color:#999;';
    typingDiv.textContent = "L'agent ecrit...";
    win.appendChild(typingDiv);

    var inputBar = document.createElement('div');
    inputBar.style.cssText = 'padding:12px;border-top:1px solid #eee;display:flex;gap:8px;background:white;';

    var input = document.createElement('input');
    input.id = 'stiamond-input';
    input.type = 'text';
    input.setAttribute('aria-label', 'Votre message');
    input.placeholder = 'Ecrivez votre message...';
    input.style.cssText = 'flex:1;padding:10px 14px;border:1px solid #ddd;border-radius:24px;font-size:14px;outline:none;';

    var sendBtn = document.createElement('button');
    sendBtn.id = 'stiamond-send';
    sendBtn.type = 'button';
    sendBtn.setAttribute('aria-label', 'Envoyer');
    sendBtn.style.cssText = 'background:' + primaryColor + ';border:none;border-radius:50%;width:40px;height:40px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;';
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';

    inputBar.appendChild(input);
    inputBar.appendChild(sendBtn);
    win.appendChild(inputBar);

    return win;
  }

  function formatAgent(text) {
    function inline(s) {
      return s
        .replace(/\\*\\*\\*(.*?)\\*\\*\\*/g, '<b><i>$1</i></b>')
        .replace(/\\*\\*(.*?)\\*\\*/g, '<b>$1</b>')
        .replace(/__(.*?)__/g, '<b>$1</b>')
        .replace(/\\*(.*?)\\*/g, '<i>$1</i>')
        .replace(/_(.*?)_/g, '<i>$1</i>')
        .replace(/\\[(.*?)\\]\\((.*?)\\)/g, function(m, label, url) {
          // Model output is untrusted: only http(s)/mailto links, quoted attribute, no quote breakout.
          url = url.trim();
          if (!/^(https?:\\/\\/|mailto:)/i.test(url)) return label;
          return '<a href="' + url.replace(/["'<>\\s]/g, encodeURIComponent) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
        });
    }
    var lines = text.split('\\n').filter(function(l) { return l.trim() !== ''; });
    if (lines.length > 1) {
      var allTable = lines.every(function(l) {
        var tl = l.trim();
        return tl.charAt(0) === '|' && tl.charAt(tl.length - 1) === '|';
      });
      if (allTable) {
        var hasHeader = lines.length > 1 && lines[1].replace(/[|\\-:\\s]/g, '') === '';
        var start = hasHeader ? 2 : 1;
        var header = '<tr>' + lines[0].split('|').slice(1, -1).map(function(c) { return '<th>' + inline(esc(c.trim())) + '</th>'; }).join('') + '</tr>';
        var body = '';
        for (var i = start; i < lines.length; i++) {
          body += '<tr>' + lines[i].split('|').slice(1, -1).map(function(c) { return '<td>' + inline(esc(c.trim())) + '</td>'; }).join('') + '</tr>';
        }
        return '<table>' + (hasHeader ? '<thead>' + header + '</thead>' : '') + '<tbody>' + body + '</tbody></table>';
      }
    }
    return inline(esc(text)).replace(/\\n/g, '<br>');
  }

  function addMessage(role, text) {
    var container = document.getElementById('stiamond-messages');
    if (!container) return;
    var msg = document.createElement('div');
    var isUser = role === 'user';
    msg.style.cssText = 'max-width:80%;padding:10px 14px;border-radius:16px;font-size:14px;line-height:1.4;' + (isUser ? 'background:' + primaryColor + ';color:white;align-self:flex-end;border-bottom-right-radius:4px;' : 'background:white;color:#333;align-self:flex-start;border:1px solid #eee;border-bottom-left-radius:4px;');
    msg.innerHTML = isUser ? esc(text).replace(/\\n/g, '<br>') : formatAgent(text);
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
    messages.push({ role: role, text: text });
  }

  function addFlowToUI(flow) {
    var container = document.getElementById('stiamond-messages');
    if (!container || !flow) return;
    var flowDiv = document.createElement('div');
    flowDiv.style.cssText = 'background:white;border:1px solid #eee;border-radius:16px;padding:14px;align-self:flex-start;max-width:80%;';
    var flowTitle = document.createElement('div');
    flowTitle.style.cssText = 'font-weight:600;font-size:14px;margin-bottom:10px;color:#333;';
    flowTitle.textContent = flow.title;
    flowDiv.appendChild(flowTitle);

    if (flow.fields && flow.fields.length) {
      flow.fields.forEach(function(field) {
        var label = document.createElement('label');
        label.style.cssText = 'display:block;font-size:12px;color:#666;margin-bottom:4px;';
        label.textContent = field.label;
        flowDiv.appendChild(label);

        if (field.type === 'buttons' && field.options) {
          field.options.forEach(function(opt) {
            var btn = document.createElement('button');
            btn.style.cssText = 'display:inline-block;margin:2px;padding:6px 12px;background:#f0f0f0;border:1px solid #ddd;border-radius:16px;font-size:12px;cursor:pointer;';
            btn.textContent = opt;
            btn.onclick = function() { btn.style.background = primaryColor; btn.style.color = 'white'; };
            flowDiv.appendChild(btn);
          });
        } else if (field.type === 'dropdown' && field.options) {
          var select = document.createElement('select');
          select.style.cssText = 'width:100%;padding:6px;border:1px solid #ddd;border-radius:6px;font-size:13px;margin-bottom:8px;';
          field.options.forEach(function(opt) {
            var o = document.createElement('option');
            o.value = opt; o.textContent = opt;
            select.appendChild(o);
          });
          flowDiv.appendChild(select);
        } else {
          var inp = document.createElement('input');
          inp.type = field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text';
          inp.placeholder = field.placeholder || '';
          inp.style.cssText = 'width:100%;padding:6px 10px;border:1px solid #ddd;border-radius:6px;font-size:13px;margin-bottom:8px;box-sizing:border-box;';
          flowDiv.appendChild(inp);
        }
      });

      var submitBtn = document.createElement('button');
      submitBtn.textContent = 'Envoyer';
      submitBtn.style.cssText = 'width:100%;padding:8px;background:' + primaryColor + ';color:white;border:none;border-radius:8px;cursor:pointer;font-size:13px;margin-top:6px;';
      flowDiv.appendChild(submitBtn);
    }

    container.appendChild(flowDiv);
    container.scrollTop = container.scrollHeight;
  }

  function addProductsCarousel(products) {
    var container = document.getElementById('stiamond-messages');
    if (!container || !products || products.length === 0) return;

    var carouselDiv = document.createElement('div');
    carouselDiv.style.cssText = 'display:flex;gap:8px;overflow-x:auto;padding:4px 0 8px 0;align-self:flex-start;max-width:90%;';

    products.forEach(function(p) {
      var card = document.createElement('div');
      card.style.cssText = 'flex-shrink:0;width:140px;background:white;border:1px solid #eee;border-radius:12px;overflow:hidden;cursor:pointer;transition:box-shadow 0.2s;';

      card.onmouseenter = function() { card.style.boxShadow = '0 4px 12px rgba(0,0,0,0.1)'; };
      card.onmouseleave = function() { card.style.boxShadow = 'none'; };

      var imgContainer = document.createElement('div');
      imgContainer.style.cssText = 'width:140px;height:100px;background:#f5f5f5;display:flex;align-items:center;justify-content:center;';
      if (p.image) {
        var img = document.createElement('img');
        img.src = p.image;
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
        img.onerror = function() { imgContainer.innerHTML = '<span style="font-size:24px;color:#ccc;">\\uD83D\\uDCD6</span>'; };
        imgContainer.appendChild(img);
      } else {
        imgContainer.innerHTML = '<span style="font-size:24px;color:#ccc;">\\uD83D\\uDCD6</span>';
      }
      card.appendChild(imgContainer);

      var info = document.createElement('div');
      info.style.cssText = 'padding:8px;';

      var name = document.createElement('div');
      name.style.cssText = 'font-size:12px;font-weight:600;color:#333;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      name.textContent = p.name;
      info.appendChild(name);

      var price = document.createElement('div');
      price.style.cssText = 'font-size:13px;font-weight:700;color:' + primaryColor + ';margin-top:2px;';
      price.textContent = p.price + (p.currency === 'EUR' ? ' EUR' : ' ' + (p.currency || ''));
      info.appendChild(price);

      if (p.stock !== undefined && p.stock !== null) {
        var stock = document.createElement('div');
        stock.style.cssText = 'font-size:10px;margin-top:2px;';
        if (p.stock > 0) {
          stock.style.color = '#22c55e';
          stock.textContent = 'En stock';
        } else {
          stock.style.color = '#ef4444';
          stock.textContent = 'Rupture';
        }
        info.appendChild(stock);
      }

      card.appendChild(info);

      if (p.url && /^https?:\\/\\//i.test(p.url)) {
        card.onclick = function() { window.open(p.url, '_blank', 'noopener,noreferrer'); };
        card.setAttribute('role', 'link');
        card.setAttribute('tabindex', '0');
        card.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') window.open(p.url, '_blank', 'noopener,noreferrer');
        });
      }

      carouselDiv.appendChild(card);
    });

    container.appendChild(carouselDiv);
    container.scrollTop = container.scrollHeight;
  }

  function toggleChat() {
    isOpen = !isOpen;
    var win = document.getElementById('stiamond-chat-window');
    if (win) win.style.display = isOpen ? 'flex' : 'none';
    var bub = document.getElementById('stiamond-bubble');
    if (bub) {
      bub.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      bub.setAttribute('aria-label', isOpen ? 'Fermer le chat' : 'Ouvrir le chat');
    }
    if (isOpen) {
      var inp = document.getElementById('stiamond-input');
      if (inp) inp.focus();
    } else if (bub) {
      bub.focus();
    }
    if (isOpen && messages.length === 0) loadHistory();
  }

  function loadHistory() {
    fetch(apiUrl + '/widget/history/' + agentId + '?visitorId=' + visitorId)
      .then(function(r) { return r.json(); })
      .then(function(history) {
        if (history && history.length > 0) {
          history.forEach(function(msg) {
            addMessage(msg.role === 'assistant' ? 'agent' : 'user', msg.content);
          });
        } else {
          addMessage('agent', 'Bonjour ! Comment puis-je vous aider aujourd\\'hui ?');
        }
      })
      .catch(function() {
        addMessage('agent', 'Bonjour ! Comment puis-je vous aider aujourd\\'hui ?');
      });
  }

  function sendMessage() {
    var input = document.getElementById('stiamond-input');
    var text = input.value.trim();
    if (!text) return;
    addMessage('user', text);
    input.value = '';

    var typing = document.getElementById('stiamond-typing');
    if (typing) typing.style.display = 'block';

    runTurnstile(function(tsToken) {
    fetch(apiUrl + '/widget/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: agentId, message: text, visitorId: visitorId, conversationId: conversationId, utmParams: utmParams, referrerUrl: referrerUrl, landingPageUrl: landingPageUrl, turnstileToken: tsToken || undefined })
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (typing) typing.style.display = 'none';
      if (data.conversationId) conversationId = data.conversationId;
      addMessage('agent', data.reply);
      if (data.products && data.products.length > 0) addProductsCarousel(data.products);
      if (data.flow) addFlowToUI(data.flow);
      checkAndShowSurvey();
    })
    .catch(function() {
      if (typing) typing.style.display = 'none';
      addMessage('agent', 'Desole, une erreur est survenue. Reessayez dans un instant.');
    });
    });
  }

  var surveyShown = false;
  var messageCount = 0;

  function checkAndShowSurvey() {
    if (surveyShown) return;
    messageCount++;
    var threshold = 3;
    if (messageCount < threshold) return;

    fetch(apiUrl + '/widget/survey/' + agentId)
      .then(function(r) { return r.json(); })
      .then(function(survey) {
        if (!survey || !survey.id || !survey.isActive) return;
        if (store('session', 'stiamond_survey_' + survey.id)) return;
        
        // Page-based targeting
        if (survey.triggerConfig && survey.triggerConfig.showOnPages && survey.triggerConfig.showOnPages.length > 0) {
          var currentPath = window.location.pathname;
          var matched = survey.triggerConfig.showOnPages.some(function(pattern) {
            if (pattern === '*') return true;
            if (pattern.endsWith('*')) return currentPath.startsWith(pattern.slice(0, -1));
            return currentPath === pattern;
          });
          if (!matched) return;
        }
        
        // Custom threshold from config
        if (survey.triggerConfig && survey.triggerConfig.showAfterMessages) {
          if (messageCount < survey.triggerConfig.showAfterMessages) return;
        }
        
        showSurveyInWidget(survey);
      })
      .catch(function() {});
  }

  function showSurveyInWidget(survey) {
    var container = document.getElementById('stiamond-messages');
    if (!container) return;

    var surveyDiv = document.createElement('div');
    surveyDiv.style.cssText = 'align-self:flex-start;max-width:90%;background:#f8f9ff;border:1px solid #dce4ff;border-radius:12px;padding:12px;margin-top:8px;';

    var title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:600;color:' + primaryColor + ';margin-bottom:4px;';
    title.textContent = survey.title || 'Sondage rapide';
    surveyDiv.appendChild(title);

    if (survey.description) {
      var desc = document.createElement('div');
      desc.style.cssText = 'font-size:11px;color:#666;margin-bottom:8px;';
      desc.textContent = survey.description;
      surveyDiv.appendChild(desc);
    }

    var answers = {};
    var questionDivs = {};

    function shouldShowQuestion(q) {
      if (!q.skipLogic) return true;
      var dep = answers[q.skipLogic.dependsOn];
      if (dep === undefined) return false;
      var val = Array.isArray(dep) ? dep.join(',') : String(dep);
      if (q.skipLogic.operator === 'equals') return val === q.skipLogic.value;
      if (q.skipLogic.operator === 'contains') return val.indexOf(q.skipLogic.value) !== -1;
      if (q.skipLogic.operator === 'not_equals') return val !== q.skipLogic.value;
      return true;
    }

    function refreshVisibility() {
      survey.questions.forEach(function(q) {
        if (questionDivs[q.id]) {
          questionDivs[q.id].style.display = shouldShowQuestion(q) ? '' : 'none';
        }
      });
    }

    survey.questions.forEach(function(q) {
      var qDiv = document.createElement('div');
      qDiv.style.cssText = 'margin-bottom:10px;';
      questionDivs[q.id] = qDiv;

      var label = document.createElement('div');
      label.style.cssText = 'font-size:12px;color:#333;margin-bottom:4px;';
      label.textContent = q.label + (q.required ? ' *' : '');
      qDiv.appendChild(label);

      if (q.type === 'scale_1_5' || q.type === 'nps_1_10') {
        var max = q.type === 'scale_1_5' ? 5 : 10;
        var btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';
        for (var i = 1; i <= max; i++) {
          (function(val) {
            var btn = document.createElement('button');
            btn.textContent = val;
            btn.style.cssText = 'width:28px;height:28px;border:1px solid #ddd;border-radius:6px;background:white;cursor:pointer;font-size:11px;';
            btn.onclick = function() {
              btnRow.querySelectorAll('button').forEach(function(b) { b.style.background = 'white'; b.style.color = '#333'; });
              btn.style.background = primaryColor;
              btn.style.color = 'white';
              answers[q.id] = val;
              refreshVisibility();
            };
            btnRow.appendChild(btn);
          })(i);
        }
        qDiv.appendChild(btnRow);
      } else if (q.type === 'single_choice' || q.type === 'demographic_age' || q.type === 'demographic_location') {
        q.options.forEach(function(opt) {
          var lbl = document.createElement('label');
          lbl.style.cssText = 'display:block;font-size:12px;color:#333;cursor:pointer;margin:2px 0;';
          var radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = 'survey_' + q.id;
          radio.style.cssText = 'margin-right:6px;';
          radio.onchange = function() { answers[q.id] = opt; refreshVisibility(); };
          lbl.appendChild(radio);
          lbl.appendChild(document.createTextNode(opt));
          qDiv.appendChild(lbl);
        });
      } else if (q.type === 'multiple_choice') {
        q.options.forEach(function(opt) {
          var lbl = document.createElement('label');
          lbl.style.cssText = 'display:block;font-size:12px;color:#333;cursor:pointer;margin:2px 0;';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.value = opt;
          cb.style.cssText = 'margin-right:6px;';
          cb.onchange = function() {
            if (!answers[q.id]) answers[q.id] = [];
            if (cb.checked) {
              answers[q.id].push(opt);
            } else {
              answers[q.id] = answers[q.id].filter(function(v) { return v !== opt; });
            }
            refreshVisibility();
          };
          lbl.appendChild(cb);
          lbl.appendChild(document.createTextNode(opt));
          qDiv.appendChild(lbl);
        });
      } else {
        var input = document.createElement(q.type === 'textarea' ? 'textarea' : 'input');
        input.placeholder = q.placeholder || '';
        input.style.cssText = 'width:100%;padding:6px 8px;border:1px solid #ddd;border-radius:6px;font-size:12px;box-sizing:border-box;';
        input.oninput = function() { answers[q.id] = input.value; refreshVisibility(); };
        qDiv.appendChild(input);
      }

      surveyDiv.appendChild(qDiv);
    });

    refreshVisibility();

    var submitBtn = document.createElement('button');
    submitBtn.textContent = 'Envoyer';
    submitBtn.style.cssText = 'width:100%;padding:8px;background:' + primaryColor + ';color:white;border:none;border-radius:8px;cursor:pointer;font-size:13px;margin-top:6px;';
    submitBtn.onclick = function() {
      var answerArray = [];
      survey.questions.forEach(function(q) {
        if (answers[q.id] !== undefined) {
          answerArray.push({ questionId: q.id, value: answers[q.id] });
        }
      });
      if (answerArray.length === 0) return;

      submitBtn.textContent = 'Envoi...';
      submitBtn.disabled = true;

      runTurnstile(function(tsToken) {
      fetch(apiUrl + '/widget/survey/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          surveyId: survey.id,
          agentId: agentId,
          visitorId: visitorId,
          conversationId: conversationId,
          answers: answerArray,
          turnstileToken: tsToken || undefined,
        })
      })
      .then(function(r) { return r.json(); })
      .then(function() {
        store('session', 'stiamond_survey_' + survey.id, '1');
        surveyDiv.innerHTML = '<div style="text-align:center;padding:12px;color:' + primaryColor + ';font-size:13px;">Merci pour vos reponses !</div>';
        surveyShown = true;
      })
      .catch(function() {
        submitBtn.textContent = 'Reessayer';
        submitBtn.disabled = false;
      });
      });
    };
    surveyDiv.appendChild(submitBtn);

    container.appendChild(surveyDiv);
    container.scrollTop = container.scrollHeight;
  }

  function init() {
    if (document.getElementById('stiamond-bubble') || document.getElementById('stiamond-chat-window')) {
      return;
    }
    var bubble = createBubble();
    var win = createChatWindow();
    document.body.appendChild(bubble);
    document.body.appendChild(win);

    document.getElementById('stiamond-close').onclick = toggleChat;
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && isOpen) toggleChat();
    });
    document.getElementById('stiamond-send').onclick = sendMessage;
    document.getElementById('stiamond-input').addEventListener('keydown', function(e) {
      if (e.isComposing || e.keyCode === 229) return; // IME composition: Enter confirms the text, not a send
      if (e.key === 'Enter') sendMessage();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
`;
