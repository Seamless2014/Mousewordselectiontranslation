# Chrome Web Store 提交材料（可直接粘贴）

> 用途：开发者后台需要填写的字段与理由，已按当前代码事实写好评测。**表单需你本人登录后台提交，我无法代填。**
> 上传包：`node pack-extension.js` 生成 `dist/hover-translate-<version>.zip`（只含运行时文件，当前 1.7.0 / 4.0 MB）。
> 商店截图：`node make-store-shots.js` 生成 `demo-shots/store/*.png`（1280×800 × 5 张）。
> 隐私政策：https://translate.hnyingyou.cn/privacy.html
> 使用条款：https://translate.hnyingyou.cn/terms.html
> 支持邮箱：383352644@qq.com

---

## 1. 商品信息

| 字段 | 内容 |
|---|---|
| 名称（英文） | XuanYi — Hover Dictionary |
| 名称（中文） | 悬译 XuanYi |
| 简短说明（≤132 字符） | Hover any word for an instant definition. 134k Chinese + 22k English entries work offline, in 10 interface languages. |
| 分类 | Productivity（生产力工具） |
| 语言 | English, 中文（简体） |
| 官网 | https://translate.hnyingyou.cn/ |

### 详细说明（英文）

```
XuanYi shows a definition the moment you hover a word — no clicking, no copy-paste, no new tab.

• Instant hover lookup — word, phrase or compound, the bubble disappears when you move away
• Works offline — 134,000 English→Chinese entries plus 22,000 English definitions, no account needed
• Phrase-aware — recognizes collocations and hyphenated compounds instead of translating word by word
• Selection translation with context — drag to select, or double-click the first and last word of a paragraph
• 10 interface languages — Simplified/Traditional Chinese, English, French, Spanish, Russian, Japanese, Korean, Portuguese, Greek; definitions can target any of them
• Word book — words you look up are saved locally; export to CSV
• Privacy first — no ads, no tracking, no account; turn off online fallback to run fully offline

Online fallback (optional) sends only the text you are looking up to translation services. Nothing is stored on our servers.
```

### 详细说明（中文）

```
鼠标悬停在英文单词上，即时显示释义——不用点击、不用复制、不跳新标签页。

• 悬停即译：单词、词组、连字复合词，移开自动消失
• 离线可用：13.4 万条英汉词条 + 2.2 万条英文释义，无需账号
• 词组识别：按搭配整体查询，而不是逐词硬译
• 选段翻译：拖选，或双击段首与段尾即可整段翻译，并结合上下文
• 10 种界面语言：简繁中文、英、法、西、俄、日、韩、葡、希腊；释义语言可独立选择
• 生词本：查过的词自动收录，可导出 CSV
• 隐私优先：无广告、无追踪、无需注册；关闭在线兜底后完全离线

在线兜底为可选项，只发送你正在查询的文本，服务器不保存任何内容。
```

---

## 2. 单一用途说明（Single purpose）

```
Instantly show the meaning or translation of English words and text the user hovers over or selects on a web page.
```

中文备注（不用于提交，仅供理解）：悬停查词、划词/选段翻译、生词本都围绕「读网页时即时理解英文」这一件事。

---

## 3. 权限理由（Permission justification）

| 权限 | 填写内容 |
|---|---|
| `storage` | Saves user preferences (hover delay, toggles, disabled sites) and the local word book. Word book never leaves the device. |
| `contextMenus` | Adds a right-click menu item so users can toggle the extension or translate the current selection without using the toolbar. |
| `tts` | Pronounces the hovered word using the browser's built-in speech engine when the user clicks the speaker icon. |
| `https://translate.googleapis.com/*` | Optional online fallback: sends the text being looked up to obtain a translation when it is not in the offline dictionary. |
| `https://api.mymemory.translated.net/*` | Optional secondary fallback used only when the primary online service fails (rate limit or timeout). |
| 内容脚本 `<all_urls>` | The extension must read the word under the pointer on any page the user chooses to read. It does not collect page content; only the hovered/selected text is processed, and only the latter is sent online when fallback is enabled. |

---

## 4. 数据使用表单（Privacy practices）

**Does the extension collect user data?** → 建议选择 **Yes**，仅勾选 **Website content**。

| 类别 | 是否勾选 | 理由 |
|---|---|---|
| Website content | ✅ | 仅在用户开启「在线兜底」且本地词库未命中时，把用户正在查询的文本发送给翻译服务商；不采集整页内容、不落库。 |
| Personally identifiable information | ❌ | 无账号、无姓名/邮箱收集。 |
| Health / Financial / Authentication | ❌ | 不涉及。 |
| Personal communications | ❌ | 不读取邮件/聊天内容。 |
| Location | ❌ | 扩展不读取定位；官网统计的 IP 归属地不属于扩展行为，已在隐私政策披露。 |
| Web history | ❌ | 不记录浏览历史。 |
| User activity | ❌ | 不采集点击/滚动等行为数据。 |

三项承诺勾选（按实际情况均为「是」）：

- [x] 不出售或转让用户数据给第三方（超出批准用途）
- [x] 不将用户数据用于与单一用途无关的目的
- [x] 不将用户数据用于判定信用度或放贷

**隐私政策 URL**：`https://translate.hnyingyou.cn/privacy.html`

> 提示：若审核认为「发送给第三方」不算收集，可改为 No；但保守申报更容易一次过审。

---

## 5. 截图与素材（5 张，1280×800）

运行 `node make-store-shots.js` 重新生成（真机 Chromium + 当前代码 + 自建英文文章页，不依赖第三方版权内容）：

| # | 文件 | 场景 |
|---|---|---|
| 1 | `demo-shots/store/01-hover-definition.png` | 英文页面悬停 `efficiency`，英文释义 + 音标 + Offline 角标（EN→EN 离线词库） |
| 2 | `demo-shots/store/02-hover-chinese.png` | 悬停 `manuscript`，中文释义 + 音标 + 本地词库角标 |
| 3 | `demo-shots/store/03-hover-phrase.png` | 悬停词组 `piece of cake`，整体命中「小菜一碟」+ 词组角标 |
| 4 | `demo-shots/store/04-popup-en.png` | 设置面板（英文）+ 文案排版 |
| 5 | `demo-shots/store/05-popup-languages.png` | 设置面板（日语界面、日语释义）+ 10 种语言展示 |

> 5 张均为自建页面/扩展真实界面，无第三方版权内容；无需标注来源。
> 视频非必填，若补充录制可复用同一脚本的取景页。

---

## 6. 提交前检查清单

- [x] `manifest.json` 含 `default_locale: en`，`_locales` 完整（10 种语言，`test-i18n.js` 45 项）
- [x] 隐私政策、使用条款可访问（`test-compliance.js` 29 项）
- [x] 第三方许可署名（`THIRD-PARTY-NOTICES.md`，含 EN→EN 词库的 ECDICT 来源）
- [x] 无远程代码：`popup.html` 不加载外链脚本，`content.js` 无 `eval`
- [x] 5 张 1280×800 截图已生成（`node make-store-shots.js`）
- [x] 上传包已生成（`node pack-extension.js` → `dist/hover-translate-1.7.0.zip`，12 个运行时文件 + icons/_locales）
- [ ] 后台填写「单一用途 / 权限理由 / 数据使用」三项（本文件第 2–4 节）
- [ ] 上传 `dist/hover-translate-1.7.0.zip` 并提交审核

---

## 7. 可能的审核问询与答复

| 审核问题 | 建议答复 |
|---|---|
| 为什么需要 `<all_urls>`？ | 取词依赖用户当前阅读的任意页面；扩展不采集页面内容，只在指针悬停时读取光标下的单词。 |
| 在线翻译使用的是官方 API 吗？ | 当前为可选的免费兜底通道（Google 公共端点、MyMemory），用户可关闭；后续将支持用户自带官方 API Key。 |
| 是否会把数据用于训练？ | 不会。我们不保存查询文本，也不向第三方提供用于训练的数据。 |
| 为什么声明 Website content？ | 因为开启在线兜底时，用户查询的文本会发送给翻译服务商，属于对用户数据的处理，故保守申报并披露。 |
