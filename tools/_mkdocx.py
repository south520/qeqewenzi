# -*- coding: utf-8 -*-
"""把 Markdown 说明书 / 话本转成 Word（.docx）。
不用 python-docx（这台机器上它慢到不可用），直接拼 OOXML 再打包。"""
import io, os, re, zipfile
from xml.sax.saxutils import escape

NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')

def run(text, bold=False, size=None, color=None, font=None):
    rpr = []
    if font:
        rpr.append('<w:rFonts w:ascii="%s" w:hAnsi="%s" w:eastAsia="%s"/>' % (font, font, font))
    if bold:
        rpr.append('<w:b/><w:bCs/>')
    if color:
        rpr.append('<w:color w:val="%s"/>' % color)
    if size:
        rpr.append('<w:sz w:val="%d"/><w:szCs w:val="%d"/>' % (int(size * 2), int(size * 2)))
    rpr = '<w:rPr>%s</w:rPr>' % ''.join(rpr) if rpr else ''
    return '<w:r>%s<w:t xml:space="preserve">%s</w:t></w:r>' % (rpr, escape(text))

def para(runs, style=None, align=None, before=0, after=60, line=300, ind=None):
    ppr = []
    if style:
        ppr.append('<w:pStyle w:val="%s"/>' % style)
    if align:
        ppr.append('<w:jc w:val="%s"/>' % align)
    ppr.append('<w:spacing w:before="%d" w:after="%d" w:line="%d" w:lineRule="auto"/>' % (before, after, line))
    if ind:
        ppr.append('<w:ind w:firstLine="%d"/>' % ind)
    return '<w:p><w:pPr>%s</w:pPr>%s</w:p>' % (''.join(ppr), ''.join(runs))

BOLD = re.compile(r'\*\*(.+?)\*\*')

def rich(text, size=None, color=None, font=None):
    out, pos = [], 0
    for m in BOLD.finditer(text):
        if m.start() > pos:
            out.append(run(text[pos:m.start()], size=size, color=color, font=font))
        out.append(run(m.group(1), bold=True, size=size, color=color, font=font))
        pos = m.end()
    if pos < len(text):
        out.append(run(text[pos:], size=size, color=color, font=font))
    return out

def table(rows):
    n = max(len(r) for r in rows)
    width = int(9000 / n)
    xml = ['<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>'
           '<w:tblBorders>'
           + ''.join('<w:%s w:val="single" w:sz="4" w:color="BFBFBF"/>' % s
                     for s in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
           + '</w:tblBorders></w:tblPr><w:tblGrid>'
           + ''.join('<w:gridCol w:w="%d"/>' % width for _ in range(n))
           + '</w:tblGrid>']
    for ri, row in enumerate(rows):
        xml.append('<w:tr>')
        for ci in range(n):
            cell = row[ci] if ci < len(row) else ''
            body = ''.join(run(t, bold=(ri == 0), size=9) for t in re.split(r'\*\*', cell) if t)
            xml.append('<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/></w:tcPr>'
                       '<w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>%s</w:p></w:tc>'
                       % (width, body))
        xml.append('</w:tr>')
    xml.append('</w:tbl><w:p/>')
    return ''.join(xml)

def convert(src, dst):
    lines = io.open(src, encoding='utf-8').read().replace('\r\n', '\n').split('\n')
    body, i = [], 0
    while i < len(lines):
        ln = lines[i].rstrip()
        if not ln.strip():
            i += 1
            continue
        if ln.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                cells = [c.strip() for c in lines[i].strip().strip('|').split('|')]
                if not all(re.fullmatch(r':?-{2,}:?', c) for c in cells):
                    rows.append(cells)
                i += 1
            if rows:
                body.append(table(rows))
            continue
        m = re.match(r'^(#{1,3})\s+(.*)$', ln)
        if m:
            lvl, text = len(m.group(1)), m.group(2)
            body.append(para([run(text, bold=True, size={1: 20, 2: 14.5, 3: 12}[lvl],
                                  color='1A334D', font='Microsoft YaHei')],
                             align='center' if lvl == 1 else None,
                             before={1: 0, 2: 260, 3: 200}[lvl], after={1: 200, 2: 120, 3: 80}[lvl]))
            i += 1
            continue
        if ln.strip() == '---':
            i += 1
            continue
        if len(ln) < 40 and ln.startswith('（') and ln.endswith('）'):
            body.append(para([run(ln, size=9, color='666666')], align='center', after=80))
            i += 1
            continue
        if ln.startswith('- '):
            body.append(para([run('· ', size=10.5)] + rich(ln[2:], size=10.5), ind=0, after=40))
            i += 1
            continue
        m = re.match(r'^(\d+)\.\s+(.*)$', ln)
        if m:
            body.append(para([run(m.group(1) + '. ', size=10.5, bold=True)] + rich(m.group(2), size=10.5), after=40))
            i += 1
            continue
        m = re.match(r'^([\u4e00-\u9fa5]{2,8})：(.*)$', ln)
        if m:
            name = m.group(1)
            color = SPEAKER_COLORS.get(name, '1F4E79')
            body.append(para([run(name + '：', bold=True, size=10.5, color=color, font='Microsoft YaHei')]
                             + rich(m.group(2), size=10.5), after=60, line=320))
            i += 1
            continue
        m = re.match(r'^([A-Z][A-Za-z.]*(?:\s+[A-Z][A-Za-z.]*){0,2})\s*:\s*(.*)$', ln)
        if m:
            name = m.group(1)
            color = SPEAKER_COLORS_EN.get(name, '1F4E79')
            body.append(para([run(name + ': ', bold=True, size=10.5, color=color)]
                             + rich(m.group(2), size=10.5), after=60, line=320))
            i += 1
            continue
        body.append(para(rich(ln, size=10.5), ind=420, after=60, line=330))
        i += 1

    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document %s><w:body>%s'
           '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
           '<w:pgMar w:top="1440" w:right="1360" w:bottom="1440" w:left="1360" '
           'w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>' % (NS, ''.join(body)))

    styles = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
              '<w:styles %s><w:docDefaults><w:rPrDefault><w:rPr>'
              '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/>'
              '<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>'
              '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
              '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>'
              '<w:pPr><w:ind w:left="420"/></w:pPr></w:style></w:styles>' % NS)

    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/word/document.xml" '
          'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
          '<Override PartName="/word/styles.xml" '
          'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
          '</Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
            'Target="word/document.xml"/></Relationships>')
    drels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             '<Relationship Id="rId1" '
             'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
             'Target="styles.xml"/></Relationships>')

    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', ct)
        z.writestr('_rels/.rels', rels)
        z.writestr('word/_rels/document.xml.rels', drels)
        z.writestr('word/styles.xml', styles)
        z.writestr('word/document.xml', doc)
    print('saved', dst, os.path.getsize(dst), 'bytes')

SPEAKER_COLORS = {
    '说书人': '0F766E', '切切侠': 'B45309', '切一刀': '1F4E79', '白大人': '7B2D26',
    '筋斗云': '5B3F8F', '黏糊糊': '2F6B2F', '双修': '8B2D63', '搭伙': '3B5A7A',
    '捆仙索索': '0B6E4F', '莪相镜镜': '6B4E9B', '月光盒盒': '8A5A00', '万花瞳': 'A03B6B',
    '躺板板': '2B5F6B', '黑域域': '333333', '二向箔': '5A5A9A',
}

SPEAKER_COLORS_EN = {
    'Narrator': '0F766E', 'Rift': 'B45309', 'Master Seam': '1F4E79', 'Ledger': '7B2D26',
    'Cloud': '5B3F8F', 'Sticky': '2F6B2F', 'Twin': '8B2D63', 'Campfire': '3B5A7A',
    'Tie': '0B6E4F', 'Mirror': '6B4E9B', 'Lantern': '8A5A00', 'Prism': 'A03B6B',
    'Tally': '2B5F6B', 'Void': '333333', 'Flat': '5A5A9A',
}

convert('文字切切_v3.7_使用说明.md', '文字切切_v3.7_使用说明.docx')
convert('文字切切_话本_切切侠外传.md', '文字切切_话本_切切侠外传.docx')
convert('文字切切_v3.10_使用说明.md', '文字切切_v3.10_使用说明.docx')
convert('文字切切_v3.10_使用说明_EN.md', '文字切切_v3.10_使用说明_EN.docx')
convert('文字切切_话本_切切侠外传_EN.md', '文字切切_话本_切切侠外传_EN.docx')