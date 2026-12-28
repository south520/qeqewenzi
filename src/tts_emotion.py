# -*- coding: utf-8 -*-
"""文字切切 · 规则情绪韵律（离线）

根据文字里的关键词与标点，为 Piper 中文女声选择语速、随机度、停顿、变调与增益，
让朗读不只是一条平直语调。规则来自用户提供的 piper_emotion_tts 脚本，整理为无第三方
依赖的纯 Python 模块，供 tts_engine.py 直接 import。

注意：这是“规则情绪”，不是语义理解；遇到反讽或长难句可能判错。可在界面关闭情绪韵律。
"""
from __future__ import annotations

import re
from typing import Iterable

# 情绪名 -> 预设参数：
# length_scale(<1 更快), noise_scale(音高/音色随机性), noise_w(节奏波动),
# pitch_st(变调半音), gain_db(增益 dB), pause_after_ms(句后停顿)
PRESETS = {
    'neutral':   (1.00, 0.667, 0.80,  0.0,  0.0, 180),
    'happy':     (0.90, 0.750, 0.90,  1.5,  1.0, 150),
    'excited':   (0.83, 0.800, 0.95,  2.5,  1.5, 140),
    'sad':       (1.24, 0.560, 0.68, -2.0, -2.0, 330),
    'angry':     (0.93, 0.760, 0.86,  1.2,  2.5, 210),
    'surprised': (0.95, 0.780, 0.90,  2.0,  1.0, 240),
    'question':  (1.00, 0.700, 0.86,  1.0,  0.0, 220),
    'gentle':    (1.08, 0.600, 0.78, -0.6, -1.5, 250),
    'serious':   (1.10, 0.580, 0.72, -0.5,  0.5, 270),
}

LABELS = {
    'neutral': '平静', 'happy': '开心', 'excited': '激动', 'sad': '悲伤',
    'angry': '生气', 'surprised': '惊讶', 'question': '疑问', 'gentle': '温柔',
    'serious': '严肃',
}

KEYWORDS = {
    'happy': [
        '哈哈', '嘿嘿', '嘻嘻', '开心', '高兴', '快乐', '太好了', '好耶', '真棒', '棒极了',
        '喜欢', '爱你', '恭喜', '谢谢', '幸福', '美滋滋', '好玩', '有趣', '不错', '满意', '耶',
        '乐死', '笑死', '终于', '成功', '胜利', '愉快', '甜蜜', '温暖', '惊喜',
        'haha', 'happy', 'glad', 'great', 'wonderful', 'awesome', 'love', 'yay',
        'congrats', 'congratulations', 'thanks', 'thank you', 'nice', 'excellent',
        'fantastic', 'joy', 'fun', 'delightful', 'cheerful', 'sweet',
    ],
    'excited': [
        '太棒了', '哇', '冲啊', '冲呀', '赶紧', '赶快', '快点', '迫不及待', '兴奋', '激动',
        '燃', '炸裂', '绝了', '太牛', '厉害', '赢', '冠军', '上线', '出发', '搞起', '走起',
        '干杯', '太爽', '爽', '终于等到',
        'wow', 'amazing', 'incredible', "let's go", 'lets go', 'hurry', "can't wait",
        'cant wait', 'excited', 'thrilled', 'pumped', 'unbelievable', 'woohoo', 'epic',
    ],
    'sad': [
        '难过', '伤心', '哭', '遗憾', '可惜', '失望', '孤独', '好累', '很累', '太累', '累了',
        '疲惫', '委屈', '心碎', '舍不得', '对不起', '抱歉', '唉', '呜', '心疼', '糟糕', '失败',
        '失去', '想念', '泪', '难受', '沮丧', '低落', '寂寞', '无助', '绝望', '崩溃',
        'sad', 'sorry', 'unfortunately', 'unhappy', 'lonely', 'tired', 'exhausted',
        'crying', 'cry', 'tears', 'miss you', 'heartbroken', 'depressed', 'hopeless',
        'regret', 'sigh', 'oh no', 'too bad', 'pity',
    ],
    'angry': [
        '生气', '气死', '愤怒', '讨厌', '过分', '凭什么', '烦死', '好烦', '真烦', '可恶',
        '闭嘴', '滚', '忍不了', '荒唐', '离谱', '混蛋', '投诉', '警告', '不行', '不准',
        '别动', '搞什么', '有病', '够了', '受够', '欺负', '无耻',
        'angry', 'mad', 'furious', 'hate', 'annoying', 'ridiculous', 'unacceptable',
        'shut up', 'how dare', 'nonsense', 'terrible', 'awful', 'frustrating', 'damn',
    ],
    'surprised': [
        '竟然', '居然', '没想到', '天哪', '天啊', '不会吧', '真的吗', '吓', '惊', '突然',
        '哇塞', '怎么可能', '不可思议', '震惊', '意外', '奇了怪',
        'really', 'no way', 'unbelievable', 'whoa', 'omg', 'surprised', 'shocked',
        "can't believe", 'cant believe', 'seriously', 'suddenly', 'unexpected',
    ],
    'question': [
        '吗', '呢', '什么', '怎么', '为什么', '哪', '谁', '几', '多少', '是不是', '能不能',
        '要不要', '好不好', '行不行', '可不可以', '有没有', '对不对', '如何', '多久', '多远', '多大',
        'what', 'why', 'how', 'when', 'where', 'who', 'which', 'is it', 'do you',
        'can you', 'could you', 'would you', 'are you', 'shall we', 'right',
    ],
    'gentle': [
        '亲爱的', '宝贝', '慢慢', '别怕', '没关系', '抱抱', '辛苦', '晚安', '早安', '乖',
        '好好', '轻轻', '温柔', '别急', '慢慢来', '放心', '乖啦', '别难过', '我在', '陪着你',
        'dear', 'sweetie', 'honey', 'take your time', "don't worry", 'dont worry',
        "it's okay", 'its okay', 'relax', 'good night', 'good morning', 'take care',
        'gently', 'softly', "i'm here", 'im here', 'calm down', 'rest',
    ],
    'serious': [
        '注意', '警告', '重要', '必须', '禁止', '严肃', '认真', '紧急', '提醒', '务必',
        '规则', '安全', '结论', '通知', '宣布', '要求', '严格', '责任', '纪律', '请记住', '明确规定',
        'attention', 'warning', 'important', 'must', 'forbidden', 'serious', 'urgent',
        'remember', 'notice', 'required', 'strictly', 'rule', 'safety', 'conclusion',
        'announce', 'responsibility', 'do not',
    ],
}

_KEYWORD_SORTED = {emo: sorted(kws, key=len, reverse=True) for emo, kws in KEYWORDS.items()}
_TIE_PRIORITY = ['angry', 'serious', 'sad', 'surprised', 'excited', 'question', 'happy', 'gentle']
_ASCII_RE = {
    kw: re.compile(r'(?<![A-Za-z])' + re.escape(kw) + r'(?![A-Za-z])', re.IGNORECASE)
    for kws in KEYWORDS.values() for kw in kws if kw.isascii()
}


def _hits(text: str, emotion: str):
    hits = []
    rest = text
    for kw in _KEYWORD_SORTED[emotion]:
        if kw.isascii():
            if _ASCII_RE[kw].search(rest):
                hits.append(kw)
                rest = _ASCII_RE[kw].sub('\x00', rest)
        elif kw in rest:
            hits.append(kw)
            rest = rest.replace(kw, '\x00')
    return len(hits), hits


def detect_emotion(text: str, default: str = 'neutral'):
    """返回 (情绪, 得分, 命中词)。关键词 1.2 分/个，标点补充；<1 分回落 neutral。"""
    text = str(text or '')
    scores = {emo: 0.0 for emo in PRESETS}
    all_hits = []
    hit_emotions = set()
    for emo in KEYWORDS:
        n, hits = _hits(text, emo)
        if n:
            scores[emo] += 1.2 * n
            hit_emotions.add(emo)
            all_hits.extend(hits)

    ex = text.count('！') + text.count('!')
    q = text.count('？') + text.count('?')
    if ex:
        scores['excited'] += min(1.2, 0.8 * ex)
        scores['angry'] += 0.6
        scores['happy'] += 0.3
        if ex >= 3:
            scores['excited'] += 0.4
    if q:
        scores['question'] += 1.5
        if 'surprised' in hit_emotions:
            scores['surprised'] += 0.8
    if any(p in text for p in ('？！', '！？', '?!', '!?')):
        scores['surprised'] += 0.6
    if '…' in text or '...' in text:
        scores['sad'] += 1.0
        scores['gentle'] += 0.2
    if '～' in text or '~' in text:
        scores['gentle'] += 0.8
        scores['happy'] += 0.3

    best, best_score = default, 0.0
    for emo in _TIE_PRIORITY:
        if scores[emo] > best_score + 1e-9:
            best, best_score = emo, scores[emo]
    if best_score < 1.0:
        return default, round(best_score, 2), []
    return best, round(best_score, 2), all_hits


def preset_params(emotion: str, intensity: float = 0.9) -> dict:
    """把预设按强度缩放并限幅（与 piper_emotion_tts.effective 同一套边界）。"""
    ls, ns, nw, pitch, gain, pause = PRESETS.get(emotion, PRESETS['neutral'])
    i = max(0.0, min(1.8, float(intensity)))
    return {
        'length_scale': round(min(max(1.0 + (ls - 1.0) * i, 0.55), 1.8), 3),
        'noise_scale': round(min(max(0.667 + (ns - 0.667) * i, 0.35), 0.85), 3),
        'noise_w': round(min(max(0.80 + (nw - 0.80) * i, 0.50), 1.05), 3),
        'pitch_st': round(min(max(pitch * i, -6.0), 6.0), 2),
        'gain_db': round(min(max(gain * i, -6.0), 6.0), 2),
        'pause_ms': int(pause),
    }


def group_runs(sentences: Iterable[str], max_chars: int = 1200) -> list:
    """把句子按“相邻同情绪”合并为朗读片段，返回 [{text, emotion, score, hits}]。

    - 过短句（<7 字）先跟后句合并，避免“好。”“嗯。”被单独合成造成停顿/碎片缓存；
    - 连续同情绪合并到 max_chars，保持一次 Piper 合成的效率；
    - 情绪变化处自然分段，逐段换语气。
    """
    raw = [str(s or '').strip() for s in sentences if str(s or '').strip()]
    merged = []
    i = 0
    while i < len(raw):
        s = raw[i]
        while i + 1 < len(raw) and len(s) < 7 and detect_emotion(s)[0] == 'neutral' and len(s) + len(raw[i + 1]) <= 60:
            nxt = raw[i + 1]
            sep = ' ' if (s and nxt and re.match(r'^[A-Za-z0-9]', nxt)) else ''
            s = s + sep + nxt
            i += 1
        merged.append(s)
        i += 1

    runs = []
    for sent in merged:
        emo, score, hits = detect_emotion(sent)
        if runs and runs[-1]['emotion'] == emo and len(runs[-1]['text']) + 1 + len(sent) <= max_chars:
            tail = runs[-1]['text']
            sep = ' ' if re.match(r'^[A-Za-z0-9]', sent) else ''
            runs[-1]['text'] = tail + sep + sent
            runs[-1]['score'] = max(runs[-1]['score'], score)
            if hits:
                runs[-1]['hits'].extend(hits)
        else:
            runs.append({'text': sent, 'emotion': emo, 'score': score, 'hits': list(hits)})
    return runs