# 第三方组件与数据许可声明

本仓库包含或依赖以下第三方作品。分发本扩展（含商店包）时应随附本文件。

---

## ECDICT（英汉词典数据集）

- 来源：https://github.com/skywind3000/ECDICT
- 用途：作为 `dict.js` 的基础数据，经裁剪、去重与格式转换后内置于扩展，用于离线查词。
- 本项目对其所做的修改：
  - 仅保留常用词条与必要字段（单词、音标、词性、释义），压缩为扩展内置的 JS 数据文件；
  - 在 ECDICT 词条基础上，另行生成 `dict-extra.js`（扩展词库）与 `dict-phrase.js`（词组词库）；
  - 取 ECDICT 的英文 `definition` 字段生成 `dict-en-en.json`（英→英离线释义，约 2.2 万条），
    生成逻辑见 `build-dict-en-en.py`；该文件首次使用时才加载，不随扩展启动常驻内存。
- 许可：MIT License，全文如下。

```
MIT License

Copyright (c) 2025 Linwei

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 在线翻译服务

扩展的「在线兜底」会在用户开启时调用以下第三方服务，其数据处理方式受各自条款约束，不随本仓库分发：

| 服务 | 用途 | 说明 |
|---|---|---|
| `translate.googleapis.com`（Google 翻译免费端点） | 在线译文 | 非官方公开接口，无 SLA；可在设置中关闭 |
| `api.mymemory.translated.net`（MyMemory） | 在线兜底 | 公共免费接口，有匿名配额限制 |

## 其他依赖

- 运行时代码为本项目自研，未打包任何第三方 JS 库。
- 图标、站点素材为项目自有资源。
