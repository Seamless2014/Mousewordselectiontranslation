/**
 * 设置面板逻辑。
 * 所有配置写入 chrome.storage.sync，内容脚本通过 storage.onChanged 实时生效。
 */
(function () {
  "use strict";

  // ---- 国际化 ----
  // 文案主体在 _locales/<lang>/messages.json；这里的第二个参数是兜底值，
  // 保证在极端情况下（如语言包缺失）仍能显示中文而不是空白。
  //
  // chrome.i18n 只能跟随浏览器界面语言、不能运行时切换，而出海要求用户可手动
  // 选择界面语言，所以这里额外维护一份运行时语言包：popup 作为扩展页面可直接
  // fetch 打包内的 _locales/<lang>/messages.json，加载后优先于 chrome.i18n。
  const UI_LANGS = ["en", "zh_CN", "zh_TW", "fr", "es", "ru", "ja", "ko", "pt", "el"];
  // 释义目标语言（与 background.js 白名单一致）
  const TARGET_LANGS = ["zh-CN", "zh-TW", "en", "fr", "es", "ru", "ja", "ko", "pt", "el"];
  let uiPack = null;

  /** 浏览器界面语言 → 语言包目录名（zh-TW/zh-HK → zh_TW，其余按主语言匹配） */
  function resolveUiLang(raw) {
    const s = String(raw || "").trim().replace(/_/g, "-").toLowerCase();
    if (!s) return "en";
    if (s.indexOf("zh") === 0) return /(tw|hk|mo|hant)/.test(s) ? "zh_TW" : "zh_CN";
    const base = s.split("-")[0];
    return UI_LANGS.indexOf(base) >= 0 ? base : "en";
  }

  /** 占位符替换：兼容 $1..$9 与 $NAME$（本项目的占位符都指向 $1） */
  function fillPlaceholders(text, subs) {
    let out = String(text == null ? "" : text);
    if (!subs || !subs.length) return out;
    out = out.replace(/\$(\d)/g, (m, i) => {
      const v = subs[Number(i) - 1];
      return v == null ? "" : String(v);
    });
    return out.replace(/\$[A-Z_]+\$/g, () => String(subs[0] == null ? "" : subs[0]));
  }

  /** 加载语言包；失败时 resolve(false)，后续一律回落到 chrome.i18n */
  function loadUiPack(lang) {
    // 目录名必须在白名单内：非法值（旧版本写入/手工改 storage）会 404，
    // 既污染控制台又让 t() 在所有语言下都掉到中文兜底。
    if (UI_LANGS.indexOf(lang) < 0) return Promise.resolve(false);
    return fetch(chrome.runtime.getURL("_locales/" + lang + "/messages.json"))
      .then(r => (r && r.ok ? r.json() : null))
      .then(pack => { uiPack = pack || null; return !!pack; })
      .catch(() => { uiPack = null; return false; });
  }

  function t(key, fallback, subs) {
    if (uiPack && uiPack[key] && typeof uiPack[key].message === "string") {
      return fillPlaceholders(uiPack[key].message, subs);
    }
    try {
      const msg = chrome.i18n && chrome.i18n.getMessage(key, subs);
      return msg || fillPlaceholders(fallback, subs);
    } catch (_) {
      return fillPlaceholders(fallback, subs);
    }
  }

  // 语言名称用各自语言书写，切换语言后仍能认出自己的选项
  const LANG_LABEL_KEYS = {
    "zh-CN": "langZhCn", "zh-TW": "langZhTw", en: "langEn", fr: "langFr",
    es: "langEs", ru: "langRu", ja: "langJa", ko: "langKo", pt: "langPt", el: "langEl"
  };
  const LANG_FALLBACK = {
    "zh-CN": "简体中文", "zh-TW": "繁體中文", en: "English", fr: "Français",
    es: "Español", ru: "Русский", ja: "日本語", ko: "한국어", pt: "Português", el: "Ελληνικά"
  };

  const DEFAULTS = {
    enabled: true,
    onlineFallback: true,
    showPhonetic: true,
    showTts: true,
    enableSelection: true,
    showBall: true,
    hoverDelay: 320,
    disabledSites: [],
    targetLang: "zh-CN",   // 释义目标语言
    uiLang: "auto"         // 界面语言：auto 跟随浏览器
  };

  const els = {
    master: document.getElementById("master"),
    uiLang: document.getElementById("uiLang"),
    targetLang: document.getElementById("targetLang"),
    online: document.getElementById("online"),
    phonetic: document.getElementById("phonetic"),
    tts: document.getElementById("tts"),
    selection: document.getElementById("selection"),
    ball: document.getElementById("ball"),
    delay: document.getElementById("delay"),
    delayVal: document.getElementById("delayVal"),
    dictCount: document.getElementById("dictCount"),
    status: document.getElementById("status"),
    disableSiteBtn: document.getElementById("disableSiteBtn"),
    disableSiteHint: document.getElementById("disableSiteHint"),
    siteList: document.getElementById("siteList"),
    // 生词本（v1.5.0）
    wordsCount: document.getElementById("wordsCount"),
    refreshWordsBtn: document.getElementById("refreshWordsBtn"),
    exportWordsBtn: document.getElementById("exportWordsBtn"),
    clearWordsBtn: document.getElementById("clearWordsBtn"),
    wordsHint: document.getElementById("wordsHint"),
    wordList: document.getElementById("wordList"),
    footer: document.getElementById("footer"),
    footerLinks: document.getElementById("footerLinks")
  };

  // 当前标签页域名（异步获取，获取后触发 render）
  let currentHost = "";

  let cfg = Object.assign({}, DEFAULTS);

  // 生词本当前列表缓存（供 exportCsv 使用，renderWords 时刷新）
  let wordsCache = [];

  /**
   * 判断 host 是否被黑名单中的某条规则命中。
   * 与 content.js isSiteDisabled 保持一致的匹配语义：
   *   精确匹配 或 后缀匹配（example.com 匹配 www.example.com）。
   */
  function isSiteInList(host, list) {
    if (!host || !list || !list.length) return false;
    return list.some(function (site) {
      if (!site || typeof site !== "string") return false;
      if (host === site) return true;
      return host.length > site.length + 1 &&
             host.charAt(host.length - site.length - 1) === "." &&
             host.endsWith(site);
    });
  }

  function normalizeTargetLang(raw) {
    const canon = String(raw || "").trim().replace(/_/g, "-").toLowerCase();
    for (const lang of TARGET_LANGS) {
      if (lang.toLowerCase() === canon) return lang;
    }
    return "zh-CN";
  }

  /** 构建两个语言下拉框；切换界面语言后要重建（选项文案本身也要跟着变） */
  function buildLangSelects() {
    let html = '<option value="auto">' + t("langAuto", "自动（跟随浏览器）") + '</option>';
    UI_LANGS.forEach(code => {
      const code2 = code.indexOf("zh_") === 0 ? code.replace("_", "-") : code;
      html += '<option value="' + code + '">' +
        t(LANG_LABEL_KEYS[code2], LANG_FALLBACK[code2]) + '</option>';
    });
    els.uiLang.innerHTML = html;

    let targetHtml = "";
    TARGET_LANGS.forEach(code => {
      targetHtml += '<option value="' + code + '">' +
        t(LANG_LABEL_KEYS[code], LANG_FALLBACK[code]) + '</option>';
    });
    els.targetLang.innerHTML = targetHtml;
  }

  /** 界面文案（静态标记 + 页脚 + 合规入口）统一在此注入，切换语言后重跑 */
  function applyStaticTexts() {
    document.querySelectorAll("[data-i18n]").forEach(el => {
      el.textContent = t(el.getAttribute("data-i18n"), el.textContent);
    });
    document.querySelectorAll("[data-i18n-title]").forEach(el => {
      el.title = t(el.getAttribute("data-i18n-title"), "");
    });

    // 页脚由 JS 注入（含 <kbd> 标记，不能用纯 textContent）
    els.footer.innerHTML = t("footerHint",
      "快捷键 <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> 开关取词 · 右键菜单也可切换 · 按 <kbd>Esc</kbd> 关闭当前气泡");

    // 合规入口：隐私政策 / 使用条款 / 词典许可。商店审核会检查隐私政策是否可达。
    els.footerLinks.innerHTML =
      '<a href="https://translate.hnyingyou.cn/privacy.html" target="_blank" rel="noopener">' +
        t("privacyLink", "隐私政策") + '</a> · ' +
      '<a href="https://translate.hnyingyou.cn/terms.html" target="_blank" rel="noopener">' +
        t("termsLink", "使用条款") + '</a>' +
      '<span class="ft-license">' +
        t("aboutLicenses", "词典数据来源：ECDICT（MIT 许可）") + '</span>';

    // 语言下拉选项也跟着重建
    buildLangSelects();
  }

  function render() {
    els.master.classList.toggle("on", cfg.enabled);
    els.online.classList.toggle("on", cfg.onlineFallback);
    els.phonetic.classList.toggle("on", cfg.showPhonetic);
    els.tts.classList.toggle("on", cfg.showTts);
    els.selection.classList.toggle("on", cfg.enableSelection);
    els.ball.classList.toggle("on", cfg.showBall);
    els.delay.value = cfg.hoverDelay;
    els.delayVal.textContent = cfg.hoverDelay + "ms";
    els.uiLang.value = cfg.uiLang && UI_LANGS.indexOf(cfg.uiLang) >= 0 ? cfg.uiLang : "auto";
    els.targetLang.value = normalizeTargetLang(cfg.targetLang);
    // 总开关关闭时，弱化次级选项
    els.online.style.opacity = cfg.enabled ? "1" : ".45";
    els.phonetic.style.opacity = cfg.enabled ? "1" : ".45";
    els.tts.style.opacity = cfg.enabled ? "1" : ".45";
    els.selection.style.opacity = cfg.enabled ? "1" : ".45";
    els.ball.style.opacity = cfg.enabled ? "1" : ".45";
    els.delay.disabled = !cfg.enabled;
    els.delay.style.opacity = cfg.enabled ? "1" : ".45";

    // 黑名单按钮状态
    const inList = isSiteInList(currentHost, cfg.disabledSites);
    if (currentHost && inList) {
      els.disableSiteBtn.textContent = t("siteBtnDisabled", "已停用");
      els.disableSiteBtn.classList.add("disabled");
      els.disableSiteHint.textContent =
        t("siteHintDisabled", "当前站点已停用（$1）", [currentHost]);
    } else if (currentHost) {
      els.disableSiteBtn.textContent = t("siteBtnDisable", "停用");
      els.disableSiteBtn.classList.remove("disabled");
      els.disableSiteHint.textContent = t("siteHintIdle", "当前站点不再自动弹释义。");
    } else {
      els.disableSiteBtn.textContent = t("siteBtnDisable", "停用");
      els.disableSiteBtn.classList.add("disabled");
      els.disableSiteHint.textContent = t("siteHintNoHost", "无法读取当前标签页域名。");
    }
    renderSites();
  }

  /** 渲染黑名单列表（排除空字符串、去重） */
  function renderSites() {
    const list = (cfg.disabledSites || []).filter(s => s && typeof s === "string");
    if (!list.length) {
      els.siteList.innerHTML = "";
      els.siteList.style.display = "none";
      return;
    }
    els.siteList.style.display = "block";
    let html = '<div class="sites-hd">' +
      t("sitesHeader", "已停用站点（$1）", [String(list.length)]) + '</div>';
    list.forEach(site => {
      html += '<div class="site-item"><span class="name" title="' +
              site + '">' + site + '</span>' +
              '<span class="del" data-site="' + site + '">' +
              t("siteRemove", "移除") + '</span></div>';
    });
    els.siteList.innerHTML = html;
  }

  /** 把当前站点加入或移出黑名单 */
  function toggleCurrentSite() {
    if (!currentHost) return;
    const list = (cfg.disabledSites || []).filter(s => s && typeof s === "string");
    if (isSiteInList(currentHost, list)) {
      // 已在黑名单 → 移除（精确匹配 + 后缀匹配的条目都清掉）
      const next = list.filter(s => currentHost !== s && !currentHost.endsWith("." + s));
      save({ disabledSites: next });
    } else {
      // 不在黑名单 → 加入
      save({ disabledSites: list.concat(currentHost) });
    }
  }

  /** 从黑名单移除指定域名 */
  function removeSite(site) {
    const list = (cfg.disabledSites || []).filter(s => s !== site);
    save({ disabledSites: list });
  }

  function save(patch) {
    Object.assign(cfg, patch);
    chrome.storage.sync.set(patch, () => {
      if (chrome.runtime.lastError) {
        showStatus(t("statusSaveFailed", "保存失败：") + chrome.runtime.lastError.message, "warn");
      }
    });
    render();
  }

  function showStatus(msg, kind) {
    els.status.textContent = msg;
    els.status.className = "status show " + (kind || "info");
    setTimeout(() => { els.status.className = "status " + (kind || "info"); }, 2600);
  }

  // ---- 事件 ----
  els.master.addEventListener("click", () => save({ enabled: !cfg.enabled }));

  // 界面语言：先落盘（内容脚本通过 storage.onChanged 同步切换气泡文案），
  // 再重新加载语言包并把 popup 自身文案刷新一遍。
  els.uiLang.addEventListener("change", () => {
    const val = els.uiLang.value;
    save({ uiLang: val });
    let ui = "";
    try {
      ui = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || "";
    } catch (_) {}
    const lang = val === "auto" ? resolveUiLang(ui) : val;
    loadUiPack(lang).then(() => {
      try {
        document.documentElement.lang = lang.replace("_", "-");
      } catch (_) {}
      applyStaticTexts();
      render();
    });
  });
  els.targetLang.addEventListener("change", () => {
    save({ targetLang: normalizeTargetLang(els.targetLang.value) });
  });

  els.online.addEventListener("click", () => save({ onlineFallback: !cfg.onlineFallback }));
  els.phonetic.addEventListener("click", () => save({ showPhonetic: !cfg.showPhonetic }));
  els.tts.addEventListener("click", () => save({ showTts: !cfg.showTts }));
  els.selection.addEventListener("click", () => save({ enableSelection: !cfg.enableSelection }));
  els.ball.addEventListener("click", () => save({ showBall: !cfg.showBall }));

  els.delay.addEventListener("input", () => {
    els.delayVal.textContent = els.delay.value + "ms";
  });
  els.delay.addEventListener("change", () => {
    save({ hoverDelay: Number(els.delay.value) });
  });

  // 站点黑名单
  els.disableSiteBtn.addEventListener("click", toggleCurrentSite);
  // 事件委托：处理黑名单列表中的"移除"点击
  els.siteList.addEventListener("click", e => {
    const del = e.target.closest && e.target.closest(".del");
    if (del) removeSite(del.getAttribute("data-site"));
  });

  // ---- 初始化 ----
  function initSettings() {
    chrome.storage.sync.get(DEFAULTS, stored => {
      if (chrome.runtime.lastError) {
        showStatus(t("statusReadFailed", "读取配置失败：") + chrome.runtime.lastError.message, "warn");
        render();
      } else {
        cfg = Object.assign({}, DEFAULTS, stored);
        render();
      }
      // 获取当前标签页域名（异步，完成后重新渲染按钮状态）
      queryCurrentHost();
    });
  }

  /** 读取当前标签页域名，存入 currentHost 后触发 render */
  function queryCurrentHost() {
    if (!chrome.tabs || !chrome.tabs.query) {
      render();
      return;
    }
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        const t = tabs && tabs[0];
        if (t && t.url) {
          try { currentHost = new URL(t.url).hostname; }
          catch (_) { currentHost = ""; }
        }
        render();
      });
    } catch (_) {
      render();
    }
  }

  // 显示本地词库条目数（精选单词 + ECDICT 扩展单词 + 词组词库合计）。
  //
  // v1.2.0 起 popup 不再自己加载 2.1 MB 词库（那样开一次 popup 就多一份堆占用），
  // 改为向 service worker 查询。后台未就绪时降级显示"—"，不影响其他设置项。
  function renderDictCount() {
    try {
      chrome.runtime.sendMessage({ type: "HT_DICT_INFO" }, resp => {
        if (chrome.runtime.lastError || !resp || !resp.ok || !resp.total) {
          els.dictCount.textContent = t("dictNotLoaded", "未加载");
          els.dictCount.title = t("dictCountFallbackTitle", "后台词库尚未就绪，扩展重载后重试");
          return;
        }
        els.dictCount.textContent = t("dictCountValue", "$1 条", [resp.total.toLocaleString()]);
        var parts = [
          t("dictPartCore", "精选单词 $1 条", [String(resp.core)]),
          t("dictPartExtra", "扩展单词 $1 条", [String(resp.extra)])
        ];
        if (resp.phrase) parts.push(t("dictPartPhrase", "词组 $1 条", [String(resp.phrase)]));
        els.dictCount.title =
          parts.join(" + ") + "（" + t("dictCountNote", "由后台统一持有，内存不随标签页增长") + "）";
      });
    } catch (_) {
      els.dictCount.textContent = t("dictNotLoaded", "未加载");
    }
  }
  // ---------- 生词本（v1.5.0）----------
  //
  // 查词命中后由后台落到 storage.local.ht_history，popup 通过 HT_GET_WORDS 拉取。
  // 三个动作：刷新（HT_GET_WORDS）、删除单条（HT_DEL_WORD）、清空（HT_CLEAR_WORDS）。
  // 导出 CSV 直接从 wordsCache 生成，不再发额外消息。

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/"/g, "&quot;");
  }

  /** 拉取生词本并渲染列表 */
  function renderWords() {
    try {
      chrome.runtime.sendMessage({ type: "HT_GET_WORDS" }, resp => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          els.wordsCount.textContent = "—";
          els.wordList.innerHTML = '<div class="words-empty">' +
            escapeHtml(t("wordsFailed", "读取失败")) + '</div>';
          wordsCache = [];
          return;
        }
        const words = Array.isArray(resp.words) ? resp.words : [];
        wordsCache = words;
        els.wordsCount.textContent = String(words.length);
        if (!words.length) {
          els.wordList.innerHTML = '<div class="words-empty">' +
            escapeHtml(t("wordsEmpty", "暂无查词记录")) + '</div>';
          return;
        }
        let html = "";
        for (const it of words) {
          const w = it && it.word ? it.word : "";
          const phon = it && it.phonetic ? it.phonetic : "";
          const plain = it && it.plain ? it.plain : "";
          html += '<div class="word-item">' +
            '<div class="w-row1">' +
              '<span class="w-word" title="' + escapeAttr(w) + '">' + escapeHtml(w) + '</span>' +
              (phon ? '<span class="w-phon">/' + escapeHtml(phon) + '/</span>' : '') +
              '<span class="w-del" data-word="' + escapeAttr(w) + '">' +
                escapeHtml(t("wordsDelete", "删除")) + '</span>' +
            '</div>' +
            (plain ? '<div class="w-plain">' + escapeHtml(plain) + '</div>' : '') +
          '</div>';
        }
        els.wordList.innerHTML = html;
      });
    } catch (e) {
      els.wordsCount.textContent = "—";
      els.wordList.innerHTML = '<div class="words-empty">' +
        escapeHtml(t("wordsFailed", "读取失败")) + '</div>';
      wordsCache = [];
    }
  }

  /** CSV 字段转义：含逗号/引号/换行则用双引号包裹，内部双引号双写 */
  function csvField(s) {
    s = String(s == null ? "" : s);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** 导出当前生词本为 CSV 文件（带 UTF-8 BOM，Excel 可正确识别中文）*/
  function exportCsv() {
    if (!wordsCache.length) {
      showStatus(t("statusExportEmpty", "生词本为空，无内容可导出"), "warn");
      return;
    }
    const rows = [t("csvHeader", "单词,音标,释义,来源,时间")];
    for (const it of wordsCache) {
      const date = it && it.ts ? new Date(it.ts).toLocaleString(navigator.language || undefined) : "";
      rows.push([
        csvField(it && it.word),
        csvField(it && it.phonetic),
        csvField(it && it.plain),
        csvField(it && it.source),
        csvField(date)
      ].join(","));
    }
    try {
      const blob = new Blob(["\uFEFF" + rows.join("\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = t("csvFileName", "生词本.csv");
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showStatus(t("statusExported", "已导出 $1 条生词", [String(wordsCache.length)]), "info");
    } catch (e) {
      showStatus(t("statusExportFailed", "导出失败：") + (e && e.message ? e.message : e), "warn");
    }
  }

  /** 清空生词本（二次确认）*/
  function clearWords() {
    if (!wordsCache.length) {
      showStatus(t("statusClearEmpty", "生词本已为空"), "info");
      return;
    }
    if (!window.confirm(t("confirmClear", "确定清空全部 $1 条生词？此操作不可撤销。",
      [String(wordsCache.length)]))) return;
    try {
      chrome.runtime.sendMessage({ type: "HT_CLEAR_WORDS" }, resp => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          showStatus(t("statusClearFailed", "清空失败"), "warn");
          return;
        }
        showStatus(t("statusClearDone", "已清空生词本"), "info");
        renderWords();
      });
    } catch (e) {
      showStatus(t("statusClearFailed", "清空失败") + "：" +
        (e && e.message ? e.message : e), "warn");
    }
  }

  /** 删除单条生词 */
  function delWord(word) {
    if (!word) return;
    try {
      chrome.runtime.sendMessage({ type: "HT_DEL_WORD", word: word }, resp => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          showStatus(t("statusDeleteFailed", "删除失败"), "warn");
          return;
        }
        renderWords();
      });
    } catch (e) {
      showStatus(t("statusDeleteFailed", "删除失败") + "：" +
        (e && e.message ? e.message : e), "warn");
    }
  }

  // 生词本事件绑定
  els.refreshWordsBtn.addEventListener("click", renderWords);
  els.exportWordsBtn.addEventListener("click", exportCsv);
  els.clearWordsBtn.addEventListener("click", clearWords);
  // 事件委托：处理列表中的"删除"点击
  els.wordList.addEventListener("click", e => {
    const del = e.target.closest && e.target.closest(".w-del");
    if (del) delWord(del.getAttribute("data-word"));
  });

  // ---- 启动 ----
  // 顺序很重要：t() 依赖运行时语言包 uiPack，必须先确定界面语言并加载完成，
  // 再注入静态文案，否则首屏会先闪一下浏览器语言、之后才变成用户选定语言。
  function boot() {
    chrome.storage.sync.get({ uiLang: "auto" }, stored => {
      if (chrome.runtime.lastError) void chrome.runtime.lastError;
      const val = (stored && stored.uiLang) || "auto";
      // 非法值（旧版本/手工改 storage）按 auto 处理：既不请求不存在的语言包，
      // 也避免把 "xx-YY" 直接写进 <html lang>。
      const uiLangValue = val === "auto" || UI_LANGS.indexOf(val) >= 0 ? val : "auto";
      let ui = "";
      try {
        ui = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || "";
      } catch (_) {}
      const lang = uiLangValue === "auto" ? resolveUiLang(ui) : uiLangValue;
      try {
        document.documentElement.lang = lang.replace("_", "-");
      } catch (_) {}
      loadUiPack(lang).then(() => {
        applyStaticTexts();
        initSettings();
        renderWords();
        renderDictCount();
      });
    });
  }

  boot();
})();
