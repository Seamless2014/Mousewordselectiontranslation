#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
构建离线词库语言对：EN→EN（英文释义）。

数据来源：ECDICT (https://github.com/skywind3000/ECDICT)，MIT License。
  stardict 表字段：word / phonetic / definition（英文释义）/ pos / bnc / frq / collins / oxford

为什么先做 EN→EN：
  仓库里只有 ECDICT 的中文释义（EN→ZH），没有可再分发的 EN→JA / EN→ES 双语数据。
  而 ECDICT 自带英文 `definition`，可以合法地生成「英文 → 英文」离线段：
  英文界面用户（default_locale=en）装完即离线可用，不必联网。

用法：
  python build-dict-en-en.py stardict.db [--target 20000] [--max-len 140] [--out dict-en-en.json]

为什么输出 JSON 而不是 .js：
  MV3 的 service worker 只允许在「首次求值时」调用 importScripts，延迟加载会被
  Chrome 直接拒绝（实测报 "The script ... failed to load"）。而 fetch + JSON.parse
  不受该限制，所以语言对数据用 JSON，由 dict-pairs.js 在首次用到时 fetch。

输出结构（供 dict-lookup.js 的 lookupInPair 直接查）：
  { "_meta": { license / source / count }, "efficiency": { "t": "英文释义", "p": "n", "k": "音标" }, ... }
  _meta 仅用于溯源，加载后会被删除，不计入词条。
"""

import argparse
import json
import re
import sqlite3
import sys

WORD_RE = re.compile(r"^[a-z][a-z'\-]{0,29}$")
POS_RE = re.compile(r"^([a-z]{1,6})\.\s+")
# 形如 "n. " / "v. " 的行视为新义项起点；其余行多是上一行被硬换行截断的续行
SENSE_RE = re.compile(r"^(?:[a-z]{1,6}\.\s+)+")


def clean_defs(definition, max_len, max_senses):
    """把 ECDICT 的多行英文释义压成一行：续行合并、去重、限条数、限长度。"""
    merged = []
    for line in str(definition or "").splitlines():
        s = " ".join(line.split()).strip()
        if not s:
            continue
        # 去掉 "[网络]" 之类的领域标记
        s = re.sub(r"^\[[^\]]{1,12}\]\s*", "", s)
        if not s:
            continue
        # 丢掉纯交叉引用（"v. i. See Thee." / "Cf. xxx"），没有释义价值
        if re.match(r"^(?:[a-z]{1,6}\.\s+)*(?:see|cf\.)\s", s, re.I):
            continue
        is_new_sense = bool(SENSE_RE.match(s))
        prev_done = not merged or merged[-1].rstrip().endswith((".", ";", "。"))
        if merged and not is_new_sense and not prev_done:
            # 上一行被换行截断，这里补成同一句
            merged[-1] = merged[-1] + " " + s
        else:
            merged.append(s)

    out, seen = [], set()
    for s in merged:
        key = s.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(s)
        if len(out) >= max_senses:
            break
    text = "；".join(out)
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip("；，, ") + "…"
    return text


def first_pos(pos_field, defs_text):
    """pos 字段形如 n:100/v:50；取第一个词性。缺失时从释义前缀猜。"""
    for part in str(pos_field or "").split("/"):
        token = part.split(":")[0].strip().lower()
        if token:
            return token
    m = POS_RE.match(defs_text or "")
    return m.group(1) if m else ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("db", help="stardict.db 路径（ECDICT SQLite）")
    ap.add_argument("--target", type=int, default=20000, help="目标词条数，默认 20000")
    ap.add_argument("--max-len", type=int, default=140, help="单条释义最大字符数")
    ap.add_argument("--max-senses", type=int, default=3, help="单条最多义项数")
    ap.add_argument("--out", default="dict-en-en.json", help="输出文件")
    args = ap.parse_args()

    conn = sqlite3.connect(args.db)
    conn.text_factory = str
    # 排序策略：词频排名（BNC/COCA 取较优者）打底，牛津/柯林斯星级加权前移。
    # 单纯按「星级优先」会把 algorithm（无柯林斯星级、BNC 6819）挤出榜单，
    # 而它恰恰是技术阅读高频词；混合排序兼顾通用高频与考试/学术词。
    sql = """
        SELECT word, phonetic, definition, pos, bnc, frq, collins, oxford
        FROM stardict
        WHERE definition IS NOT NULL AND TRIM(definition) <> ''
          AND word IS NOT NULL
        ORDER BY
          MIN(COALESCE(NULLIF(bnc, 0), 999999), COALESCE(NULLIF(frq, 0), 999999))
          - CASE WHEN oxford = 1 THEN 200000
                 WHEN collins >= 3 THEN 150000
                 WHEN collins >= 2 THEN 100000
                 WHEN collins >= 1 THEN 50000
                 ELSE 0 END,
          COALESCE(NULLIF(bnc, 0), 999999)
    """
    rows = conn.execute(sql)
    entries = {}
    for word, phonetic, definition, pos, bnc, frq, collins, oxford in rows:
        w = str(word or "").strip().lower()
        if not WORD_RE.match(w) or w in entries:
            continue
        # 过滤纯前缀/词尾说明条目（a-、-able 这类不是可悬停查阅的词）
        if w.startswith("-") or w.endswith("-"):
            continue
        defs = clean_defs(definition, args.max_len, args.max_senses)
        if not defs:
            continue
        p = first_pos(pos, defs)
        k = " ".join(str(phonetic or "").split())
        item = {"t": defs}
        if p:
            item["p"] = p
        if k:
            item["k"] = k
        entries[w] = item
        if len(entries) >= args.target:
            break

    if not entries:
        print("没有取到任何词条，检查数据库路径与 definition 字段", file=sys.stderr)
        return 1

    meta = {
        "_meta": {
            "pair": "en_en",
            "source": "ECDICT",
            "source_url": "https://github.com/skywind3000/ECDICT",
            "license": "MIT License",
            "generator": "build-dict-en-en.py --target %d" % args.target,
            "count": len(entries)
        }
    }
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        # 词条按字母序输出，便于二进制定位与 diff 审阅
        payload = dict(meta)
        for w in sorted(entries):
            payload[w] = entries[w]
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    size = sum(len(k) + len(json.dumps(v, ensure_ascii=False)) for k, v in entries.items())
    print("已生成 %s：%d 条，约 %.1f MB" % (args.out, len(entries), size / 1048576))
    return 0


if __name__ == "__main__":
    sys.exit(main())
