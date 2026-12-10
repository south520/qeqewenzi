"""把话本 md 注入 文字切切.html 的 DEMO_TEXT（转成 JS 字符串字面量）"""
import io
import json
import re
import sys

HTML = r'文字切切.html'
MD = r'文字切切_话本_切切侠外传.md'

txt = io.open(MD, encoding='utf-8').read()
lines = []
for ln in txt.split('\n'):
    s = ln.rstrip()
    if s.startswith('#'):
        continue
    lines.append(s)
body = '\n'.join(lines).strip('\n')
# 压缩多余空行：最多一个空行
body = re.sub(r'\n{3,}', '\n\n', body)

lit = json.dumps(body, ensure_ascii=False)  # 双引号 + 转义，正好是 JS 字面量

html = io.open(HTML, encoding='utf-8').read()
m = re.search(r'const DEMO_TEXT = "(?:[^"\\]|\\.)*";', html, re.S)
if not m:
    print('DEMO_TEXT not found')
    sys.exit(1)
old = m.group(0)
new = 'const DEMO_TEXT = ' + lit + ';'
html = html[:m.start()] + new + html[m.end():]
io.open(HTML, 'w', encoding='utf-8', newline='').write(html)
print('old bytes', len(old.encode('utf-8')), 'new bytes', len(new.encode('utf-8')))
print('chars', len(body), 'lines', body.count('\n') + 1)