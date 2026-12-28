# -*- coding: utf-8 -*-
"""文字切切 · 中文 Piper 男声（zh_CN-chaowen-medium，pinyin 音素模型）轻量合成器

设计要点（v6.0）：
  * 官方 chaowen 模型要求 Piper 1.5+ 的 pinyin 音素化（g2pW 约 113MB + transformers）。
    这里改为自带的轻量前端：pypinyin（MIT，多音字按词组消歧）+ 简单数字读法，
    直接把「声母/韵母/声调」映射成模型 phoneme_id_map 的 id，交给 onnxruntime 推理。
    不引入 piper1-gpl（GPL 代码）与 g2pW 巨型资源，整包只增加 ~5MB 纯 Python/pypinyin 数据。
  * 模型为 per-sentence 推理；逐句写 WAV，句间留 sentence_silence 秒静音；句间检查取消标志。
  * onnxruntime / numpy / pypinyin 都是惰性导入：缺失时 available() 返回 False，调用方退回系统男声。
"""
import io
import json
import os
import re
import sys
import threading
import time
import wave

_MODEL_NAME = 'zh_CN-chaowen-medium.onnx'
_LOCK = threading.Lock()
_INSTANCE = None

PINYIN_INITIALS = ["zh", "ch", "sh", "b", "p", "m", "f", "d", "t", "n", "l",
                   "g", "k", "h", "j", "q", "x", "r", "z", "c", "s", "y", "w"]
CN_DIGITS = "零一二三四五六七八九"
# 标点 → 模型音素表里的停顿符号
_PUNCT = {'。': '。', '.': '。', '？': '？', '?': '？', '！': '！', '!': '！',
          '—': '—', '…': '—', '、': '、', '，': '，', ',': '，', '：': '：', ':': '：',
          '；': '：', ';': '：', '～': '—', '~': '—', '"': '', '"': '', '“': '', '”': '',
          '‘': '', '’': '', '（': '', '）': '', '(': '', ')': '', '《': '', '》': '',
          '【': '', '】': '', '「': '', '」': '', '\u3000': ' '}
_GROUP_END = set("12345。？！—、，： ")


def _res_root():
    base = getattr(sys, '_MEIPASS', None)
    if base:
        return base
    return os.path.dirname(os.path.abspath(__file__))


def _assets_tts():
    here = _res_root()
    cand = os.path.join(here, 'assets', 'tts')
    if os.path.isdir(cand):
        return cand
    here2 = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(here2, 'assets', 'tts')


def _data_dir():
    base = os.environ.get('LOCALAPPDATA') or os.environ.get('APPDATA') or os.path.join(os.path.expanduser('~'), '.wzq')
    return os.path.join(base, 'WenZiQieQie', 'tts')


def model_path():
    """按优先级找模型：环境变量 → 随包 assets → 部署目录 → 下载目录。"""
    env = os.environ.get('WZQ_CHAOWEN_MODEL')
    if env and os.path.isfile(env):
        return env
    cands = [
        os.path.join(_assets_tts(), 'voices', _MODEL_NAME),
        os.path.join(_assets_tts(), 'piper', _MODEL_NAME),
        os.path.join(_data_dir(), 'piper', _MODEL_NAME),
        os.path.join(_data_dir(), 'voices_dl', _MODEL_NAME),
    ]
    for p in cands:
        if os.path.isfile(p) and os.path.isfile(p + '.json'):
            return p
    return ''


def deps_ready():
    try:
        import numpy  # noqa: F401
        import onnxruntime  # noqa: F401
        import pypinyin  # noqa: F401
        return True
    except Exception:
        return False


def _zh_int(s):
    s = str(s).lstrip('0') or '0'
    if len(s) > 12:
        return ''.join(CN_DIGITS[int(c)] for c in s if c.isdigit())
    units = ['', '十', '百', '千']
    big = ['', '万', '亿']
    groups = []
    while len(s) > 4:
        groups.append(s[-4:])
        s = s[:-4]
    groups.append(s)
    groups = groups[::-1]
    out = []
    zero_pending = False
    for gi, g in enumerate(groups):
        gv = int(g)
        if gv == 0:
            zero_pending = True
            continue
        if out and (zero_pending or gv < 1000):
            out.append('零')
        zero_pending = False
        part = []
        L = len(g)
        for j, ch in enumerate(g):
            d = int(ch)
            pos = L - 1 - j
            if d == 0:
                if part and any(int(c) for c in g[j + 1:]):
                    part.append('零')
            else:
                part.append(CN_DIGITS[d] + units[pos])
        seg = ''.join(part).rstrip('零')
        out.append(seg + big[len(groups) - 1 - gi])
    res = re.sub('零+', '零', ''.join(out)).rstrip('零')
    if res.startswith('一十'):
        res = res[1:]
    return res or '零'


def zh_number(num_str):
    num_str = str(num_str).strip()
    neg = num_str.startswith('-')
    if neg:
        num_str = num_str[1:]
    if '.' in num_str:
        a, b = num_str.split('.', 1)
        out = _zh_int(a) + '点' + ''.join(CN_DIGITS[int(c)] for c in b if c.isdigit())
    else:
        out = _zh_int(num_str)
    return ('负' if neg else '') + out


_NUM_RE = re.compile(r'-?\d+(?:\.\d+)?')


def digits_to_cn(text):
    text = re.sub(r'(?P<n>\d+(?:\.\d+)?)\s*(?:%|％)', lambda m: '百分之' + zh_number(m.group('n')), text)
    text = re.sub(r'(?<!\d)((?:19|20)\d{2})(?=\s*年)', lambda m: ''.join(CN_DIGITS[int(c)] for c in m.group(1)), text)
    return _NUM_RE.sub(lambda m: zh_number(m.group(0)), text)


def _normalize_syllable(base):
    return base.replace('u:', 'v').replace('ü', 'v')


def _split_syllable(syl):
    m = re.match(r'^([a-zv]+?)([1-5])$', syl)
    if not m:
        return '', '', None
    base, tone = m.group(1), m.group(2)
    ini = ''
    for cand in PINYIN_INITIALS:
        if base.startswith(cand):
            ini = cand
            break
    fin = base[len(ini):] if ini else base
    return ini, fin, tone


def _split_sentences(text):
    parts = re.split(r'(?<=[。！？!?；;\n])', text)
    out = []
    for p in parts:
        p = p.strip()
        if p:
            out.append(p)
    # 过长句子按逗号/顿号再切，避免单次推理序列过长
    res = []
    for p in out:
        if len(p) <= 90:
            res.append(p)
            continue
        buf = ''
        for piece in re.split(r'(?<=[，,、：:])', p):
            if buf and len(buf) + len(piece) > 90:
                res.append(buf)
                buf = piece
            else:
                buf += piece
        if buf:
            res.append(buf)
    return res


class ChaowenSynth(object):
    def __init__(self, mp, threads=2):
        import onnxruntime as ort
        with io.open(mp + '.json', 'r', encoding='utf-8') as fh:
            cfg = json.load(fh)
        self.id_map = cfg['phoneme_id_map']
        self.sr = int(cfg['audio']['sample_rate'])
        inf = cfg.get('inference') or {}
        self.noise_scale = float(inf.get('noise_scale', 0.5))
        self.noise_w = float(inf.get('noise_w', 0.333))
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, int(threads))
        so.inter_op_num_threads = 1
        try:
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        except Exception:
            pass
        self.sess = ort.InferenceSession(mp, sess_options=so, providers=['CPUExecutionProvider'])
        self.in_names = [i.name for i in self.sess.get_inputs()]

    def phonemes(self, text):
        """整句交给 pypinyin（保留词组级多音字消歧），逐字转音素。"""
        from pypinyin import pinyin, Style
        out = []
        rows = pinyin(text, style=Style.TONE3, neutral_tone_with_five=True, errors='default')
        for i, item in enumerate(rows):
            ch = text[i] if i < len(text) else ''
            py = ''
            if item:
                py = item[0]
                # errors='default' 时非汉字返回原字符
                if py == ch or not re.match(r'^[a-zü:]+[1-5]$', py, re.I):
                    py = ''
            if not py:
                if ch in _PUNCT:
                    sym = _PUNCT[ch]
                    if sym:
                        out.append(sym)
                    continue
                if ch.isspace():
                    out.append(' ')
                    continue
                continue
            syl = _normalize_syllable(py.lower())
            ini, fin, tone = _split_syllable(syl)
            if tone is None or not fin:
                continue
            out.append(ini or 'Ø')
            out.append(fin)
            out.append(tone)
        return out

    def ids_for(self, text):
        imap = self.id_map
        ids = list(imap['^'])
        pad = imap['_'][0]
        for ph in self.phonemes(text):
            mm = imap.get(ph)
            if mm is None and ph in ('ue', 've'):
                mm = imap.get('ve' if ph == 'ue' else 'ue')
            if mm is None:
                continue
            ids.extend(mm)
            if ph in _GROUP_END:
                ids.append(pad)
        ids.extend(imap['$'])
        return ids

    def synth(self, text, out_path, length_scale=1.0, noise_scale=None, noise_w=None,
              sentence_silence=0.2, cancel=None):
        """逐句推理写 WAV。返回 (ok, err)。"""
        import numpy as np
        ns = self.noise_scale if noise_scale is None else float(noise_scale)
        nw = self.noise_w if noise_w is None else float(noise_w)
        sents = _split_sentences(digits_to_cn(text))
        if not sents:
            return False, '没有可朗读的正文'
        gap_n = int(self.sr * max(0.0, float(sentence_silence)))
        total_n = 0
        tmp_path = out_path + '.part'
        try:
            with wave.open(tmp_path, 'wb') as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(self.sr)
                gap_bytes = (b'\x00\x00' * gap_n) if gap_n > 0 else b''
                wrote = 0
                for s in sents:
                    if cancel is not None and cancel.is_set():
                        wf.close()
                        try:
                            os.remove(tmp_path)
                        except Exception:
                            pass
                        return False, 'cancel'
                    ids = self.ids_for(s)
                    if len(ids) <= 3:
                        continue
                    a = np.array([ids], dtype=np.int64)
                    al = np.array([len(ids)], dtype=np.int64)
                    sc = np.array([ns, float(length_scale), nw], dtype=np.float32)
                    feed = {}
                    for nm in self.in_names:
                        if nm == 'input':
                            feed[nm] = a
                        elif nm == 'input_lengths':
                            feed[nm] = al
                        elif nm == 'scales':
                            feed[nm] = sc
                    audio = self.sess.run(None, feed)[0].reshape(-1)
                    pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype('<i2')
                    if wrote and gap_bytes:
                        wf.writeframes(gap_bytes)
                        total_n += gap_n
                    wf.writeframes(pcm.tobytes())
                    total_n += int(len(pcm))
                    wrote += 1
                if wrote == 0:
                    wf.close()
                    try:
                        os.remove(tmp_path)
                    except Exception:
                        pass
                    return False, '没有可朗读的正文'
            os.replace(tmp_path, out_path)
            return True, ''
        except Exception as exc:
            try:
                if os.path.isfile(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass
            return False, str(exc)


def available():
    return bool(model_path()) and deps_ready()


def get_instance():
    """惰性单例（首次加载约 0.8s；常驻内存约几十 MB）。"""
    global _INSTANCE
    if _INSTANCE is not None:
        return _INSTANCE
    with _LOCK:
        if _INSTANCE is not None:
            return _INSTANCE
        mp = model_path()
        if not mp:
            raise RuntimeError('未找到中文增强男声模型')
        _INSTANCE = ChaowenSynth(mp)
        return _INSTANCE


def synth_to_file(text, out_path, rate=1.0, length_scale=None, noise_scale=None, noise_w=None,
                  sentence_silence=0.2, cancel=None):
    try:
        inst = get_instance()
        if length_scale is None:
            length_scale = max(0.5, min(2.0, 1.0 / max(0.5, float(rate or 1.0))))
        return inst.synth(text, out_path, length_scale=length_scale, noise_scale=noise_scale,
                          noise_w=noise_w, sentence_silence=sentence_silence, cancel=cancel)
    except Exception as exc:
        return False, str(exc)


if __name__ == '__main__':
    t = sys.argv[1] if len(sys.argv) > 1 else '各位好，欢迎使用文字切切的增强男声。银行、重庆、音乐、角色、重新、长大了，都要读对。'
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(_data_dir(), 'male_selftest.wav')
    t0 = time.time()
    print('available:', available(), 'model:', model_path())
    ok, err = synth_to_file(t, out)
    print('ok:', ok, 'err:', err, 'ms:', int((time.time() - t0) * 1000))
    if ok:
        with wave.open(out, 'rb') as w:
            print('wav:', w.getframerate(), w.getnframes() / float(w.getframerate()), 's', os.path.getsize(out), 'bytes')
    print('polyphones:', ' | '.join(''.join(x[0] for x in __import__('pypinyin').pinyin(w, style=__import__('pypinyin').Style.TONE3)) for w in ['银行', '重庆', '音乐', '角色', '重新', '长大']))