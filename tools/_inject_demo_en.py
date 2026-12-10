# -*- coding: utf-8 -*-
"""把英文话本 md 注入 文字切切.html 的 DEMO_TEXT_EN（与中文话本同一套流程）。

用法：python _inject_demo_en.py
规则：去掉 markdown 标题行（# 开头的章节名），去掉强调星号，空行压成一个，
     然后 json.dumps 成一行 JS 字符串塞进 const DEMO_TEXT_EN = "...";
"""
import io
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
MD = os.path.join(HERE, '文字切切_话本_切切侠外传_EN.md')
HTML = os.path.join(HERE, '文字切切.html')


def build_text():
    with io.open(MD, 'r', encoding='utf-8') as fh:
        raw = fh.read()
    lines = []
    for ln in raw.replace('\r\n', '\n').split('\n'):
        s = ln.rstrip()
        if s.startswith('#'):          # 章节标题不进正文（正文里用 "Narrator: —" 分隔）
            continue
        s = s.replace('*', '').replace('`', '')
        lines.append(s)
    text = '\n'.join(lines)
    text = re.sub(r'\n{3,}', '\n\n', text).strip('\n')
    return text


def main():
    text = build_text()
    payload = json.dumps(text, ensure_ascii=False)
    with io.open(HTML, 'r', encoding='utf-8') as fh:
        html = fh.read()
    m = re.search(r'const DEMO_TEXT_EN = "(?:[^"\\]|\\.)*";', html)
    if not m:
        raise SystemExit('DEMO_TEXT_EN placeholder not found')
    html = html[:m.start()] + 'const DEMO_TEXT_EN = ' + payload + ';' + html[m.end():]
    with io.open(HTML, 'w', encoding='utf-8', newline='') as fh:
        fh.write(html)
    print('old %d B -> new %d B' % (len(m.group(0)), len(payload)))
    print('chars %d / lines %d' % (len(text), text.count('\n') + 1))


if __name__ == '__main__':
    main()