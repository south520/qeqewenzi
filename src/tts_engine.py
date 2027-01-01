# -*- coding: utf-8 -*-
"""文字切切 · 离线语音朗读引擎（PC 标准版主界面 + 内置提词器共用）

两条离线路线：
  * 系统语音（Windows SAPI，默认男声 Microsoft Kangkang / 默认女声 Microsoft Huihui）
  * 增强语音（Piper 系列，随包附带，首次使用时部署到
    %LOCALAPPDATA%\\WenZiQieQie\\tts\\piper 这个纯 ASCII 路径，piper.exe 在中文路径会崩）
      - 女声 zh_CN-huayan-medium（espeak 音素，piper.exe 子进程）
      - 男声 zh_CN-chaowen-medium（pinyin 音素，v6.0 新增：tts_male.py 轻量前端 + onnxruntime 进程内推理；
        模型直接从随包 assets 读取，不再复制一份到 LOCALAPPDATA，省 60MB 磁盘）

v5.2 起（给提词器滚动/跟读联动用）：
  * 按发言人整段切成 ≤CHUNK_MAX_CHARS 的大块合成，每块一个 WAV，不再按句碎成一堆文件；
  * 支持预合成（prepare）、暂停/继续（pause/resume）、50ms 级播放进度（progress/pos_ms/total_ms）；
  * 缓存按容量 + 文件数 + TTL 三重裁剪，启动清掉旧版按句碎片和残留临时文件，支持一键清理。

对外暴露的方法（给 pywebview 桥调用）：
  tts_speak(text, voice='female', engine='system', rate=1.0, emotion=True)
  tts_stop()
  tts_status()
  tts_prewarm(voice='female', engine='system')
  tts_prepare(text, voice='female', engine='system', rate=1.0, emotion=True)
  tts_pause()
  tts_resume()
  tts_cache_info()
  tts_cache_clear()
所有网络访问为零。
"""
import atexit
import base64
import ctypes
import hashlib
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid
import wave

import tts_emotion

IS_WIN = (os.name == 'nt')

# ------------------------------------------------------------------ 路径

def _res_root():
    base = getattr(sys, '_MEIPASS', None)
    if base:
        return base
    return os.path.dirname(os.path.abspath(__file__))


def _assets_dir():
    """随包资源目录：打包后在 _MEIPASS/assets，源码运行时在脚本目录/assets。"""
    here = _res_root()
    cand = os.path.join(here, 'assets', 'tts')
    if os.path.isdir(cand):
        return cand
    # 兼容直接从项目根运行时 app.py/tts_engine.py 所在目录
    here2 = os.path.dirname(os.path.abspath(__file__))
    cand2 = os.path.join(here2, 'assets', 'tts')
    if os.path.isdir(cand2):
        return cand2
    return cand


def _data_dir():
    base = os.environ.get('LOCALAPPDATA') or os.environ.get('APPDATA') or tempfile.gettempdir()
    p = os.path.join(base, 'WenZiQieQie', 'tts')
    try:
        os.makedirs(p, exist_ok=True)
    except Exception:
        pass
    return p


# ------------------------------------------------------------------ 缓存预算
CACHE_PREFIX = 'c5_'                       # v5.8 快速起读分块；旧前缀缓存启动时清掉（避免口径不一致）
CACHE_LIMIT_BYTES = 96 * 1024 * 1024       # 音频缓存上限（比旧版 50MB 更能容纳整位发言人，同时限制文件数）
CACHE_MAX_FILES = 64                       # 缓存文件数上限，防止碎文件堆盘
CACHE_TTL_SEC = 14 * 24 * 3600             # 14 天未使用的缓存自动清理
CHUNK_MAX_CHARS = 1200                     # 一个缓存块最多字数（约 4~5 分钟音频，1 个 WAV）
MAX_SENTENCE_CHARS = 120
PREPARE_MAX_CHUNKS = 2                     # v5.8：首块小、第二块也不大，预合成两块让「到点就出声」更稳
CHUNK_RAMP = (140, 400, 800)               # v5.8 快速起读：前几块由小到大（约 3s/9s 合成），首声等待从几十秒降到几秒
PIPER_MARKER = '.deployed-v2'
# v6.0 P2-8：精简版（免下载完整包之外的轻量包）首次使用时下载音色模型。
# hf-mirror 为已实测可用的镜像，huggingface 官方源作为兜底（超时即换下一个）。
_VOICE_URLS = {
    'huayan': [
        'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx',
        'https://huggingface.co/rhasspy/piper-voices/resolve/main/zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx',
    ],
    'chaowen': [
        'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/zh/zh_CN/chaowen/medium/zh_CN-chaowen-medium.onnx',
        'https://huggingface.co/rhasspy/piper-voices/resolve/main/zh/zh_CN/chaowen/medium/zh_CN-chaowen-medium.onnx',
    ],
}
_DL_LOCK = threading.Lock()
_DL_STATE = {'active': False, 'which': '', 'done': 0, 'total': 0, 'msg': ''}
PIPER_TIMEOUT = 180.0
SAPI_TIMEOUT = 120.0
EMOTION_INTENSITY = 0.9                    # 情绪韵律强度：0=全按平静，1=脚本默认；0.9 有起伏又不浮夸

# ------------------------------------------------------------------ 文本切句

_RE_MD_HEAD = re.compile(r'^\s{0,3}#{1,6}\s+', re.M)
_RE_QUOTE = re.compile(r'^\s{0,3}>\s?', re.M)
_RE_LIST = re.compile(r'^\s{0,3}(?:[-*+]|\d+[.)])\s+', re.M)
_RE_IMG = re.compile(r'!\[[^\]]*\]\([^)]*\)')
_RE_LINK = re.compile(r'\[([^\]]+)\]\([^)]*\)')
_RE_HTML = re.compile(r'<[^>]{1,80}>')
_RE_REMARK = re.compile(r'\[备注[^\]]*\]')
_RE_PAUSE = re.compile(r'\[暂停(?:\s*[^\]]*)?\]', re.I)
_RE_CODE_FENCE = re.compile(r'```[\s\S]*?```')
_RE_INLINE_CODE = re.compile(r'`([^`]*)`')
_SENT_END = re.compile(r'[。！？!?；;…]+')
_EN_DOT_END = re.compile(r'\.(?=\s|$)')
_SOFT_BREAK = re.compile(r'[，,、：:]')


def clean_for_tts(text):
    """去掉 Markdown 标记、代码块、图片、[备注]/[暂停] 等不朗读的内容。"""
    s = '' if text is None else str(text)
    if not s:
        return ''
    s = s.replace('\r\n', '\n').replace('\r', '\n')
    s = _RE_CODE_FENCE.sub(' ', s)
    s = _RE_REMARK.sub(' ', s)
    s = _RE_PAUSE.sub(' ', s)
    s = _RE_MD_HEAD.sub('', s)
    s = _RE_QUOTE.sub('', s)
    s = _RE_LIST.sub('', s)
    s = _RE_IMG.sub(' ', s)
    s = _RE_LINK.sub(r'\1', s)
    s = _RE_HTML.sub(' ', s)
    s = _RE_INLINE_CODE.sub(r'\1', s)
    s = s.replace('**', '').replace('__', '').replace('*', '').replace('#', '')
    s = re.sub(r'[ \t\u00a0\u3000]+', ' ', s)
    s = re.sub(r'\n\s*\n+', '\n', s)
    return s.strip()


def _split_long(piece, max_chars=MAX_SENTENCE_CHARS):
    """超长句优先在逗号/顿号/冒号处退让，实在没有标点才硬切。"""
    out = []
    rest = piece.strip()
    while len(rest) > max_chars:
        cut = -1
        for m in _SOFT_BREAK.finditer(rest[:max_chars]):
            cut = m.end()
        if cut < max_chars * 0.35:
            cut = max_chars
        seg = rest[:cut].strip()
        if seg:
            out.append(seg)
        rest = rest[cut:].strip()
    if rest:
        out.append(rest)
    return out


def split_sentences(text):
    """把正文切成小句（清洗/断句规则与 v5.1 一致）；不读出标点以外的东西。"""
    s = clean_for_tts(text)
    if not s:
        return []
    pieces = []
    for line in s.split('\n'):
        line = line.strip()
        if not line:
            continue
        start = 0
        for m in _SENT_END.finditer(line):
            pieces.append(line[start:m.end()])
            start = m.end()
        tail = line[start:]
        if tail:
            st = 0
            for m in _EN_DOT_END.finditer(tail):
                pieces.append(tail[st:m.end()])
                st = m.end()
            if tail[st:]:
                pieces.append(tail[st:])
    out = []
    for p in pieces:
        p = p.strip()
        if not p:
            continue
        if not re.search(r'[\w\u4e00-\u9fff]', p):
            continue
        out.extend(_split_long(p))
    return out


def _chunk_caps(max_chars, ramp=None):
    """分块上限序列：前几块按 ramp 收紧，之后用 max_chars（v5.8 快速起读）。"""
    caps = []
    for v in (ramp or ()):
        try:
            v = int(v)
        except Exception:
            continue
        if v > 0:
            caps.append(max(MAX_SENTENCE_CHARS, min(int(max_chars), v)))
    return caps


def split_chunks(text, max_chars=CHUNK_MAX_CHARS, ramp=None):
    """把整段正文按句合并成不超过 max_chars 的大块：一块一个 WAV，避免碎片缓存。

    v5.8：ramp 给出前几块的上限（如 140/400/800），让首块尽快合成出声，
    后面再放大到 max_chars —— 分块结果只由「文本+参数」决定，续读定位依旧确定性。
    """
    sents = split_sentences(text)
    if not sents:
        return []
    if max_chars < MAX_SENTENCE_CHARS:
        max_chars = MAX_SENTENCE_CHARS
    caps = _chunk_caps(max_chars, ramp)
    out = []
    cur = ''

    def cap_now():
        return caps[len(out)] if len(out) < len(caps) else max_chars

    for s in sents:
        while s:
            cap = cap_now()
            if not cur:
                room = cap
            else:
                gap = 1 if re.match(r'^[A-Za-z0-9]', s) else 0
                room = cap - len(cur) - gap
            if len(s) <= room:
                sep = ' ' if (cur and re.match(r'^[A-Za-z0-9]', s)) else ''
                cur = cur + sep + s
                break
            if cur:
                out.append(cur)
                cur = ''
                continue
            # 单句本身超过本块上限：按逗号就近硬切
            cut = s.rfind('，', 0, cap)
            if cut < cap * 0.45:
                cut = cap
            else:
                cut += 1
            piece = s[:cut].strip()
            if piece:
                out.append(piece)
            s = s[cut:].strip()
    if cur:
        out.append(cur)
    return out


def _ramp_runs(runs, max_chars=CHUNK_MAX_CHARS):
    """v5.8：情绪片段也套用快速起读上限——把过长的前几个片段按上限再切，
    词气（emotion/flavor）保持不变。"""
    if not runs:
        return runs
    caps = _chunk_caps(max_chars, CHUNK_RAMP)
    if not caps:
        return runs
    out = []
    for idx, r in enumerate(runs):
        cap = caps[idx] if idx < len(caps) else None
        txt = str(r.get('text') or '')
        if cap and len(txt) > cap:
            for piece in split_chunks(txt, cap, ramp=(cap,)):
                nr = dict(r)
                nr['text'] = piece
                out.append(nr)
        else:
            out.append(r)
    return out


def emotion_runs(text, max_chars=CHUNK_MAX_CHARS, intensity=EMOTION_INTENSITY):
    """（v5.4）按句判情绪并把相邻同情绪句合并成朗读片段，供 Piper 逐段换语气/停顿。"""
    sents = split_sentences(text)
    if not sents:
        return []
    out = []
    for r in tts_emotion.group_runs(sents, max_chars=max_chars):
        out.append({
            'text': r['text'],
            'emotion': r['emotion'],
            'params': tts_emotion.preset_params(r['emotion'], intensity),
            'flavor': 'emo:%s:%.2f' % (r['emotion'], intensity),
        })
    return out


# ------------------------------------------------------------------ MCI 播放

_MCI_ALIAS = 'wzqtts'
_winmm = None
if IS_WIN:
    try:
        _winmm = ctypes.WinDLL('winmm')
        _winmm.mciSendStringW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_void_p]
        _winmm.mciSendStringW.restype = ctypes.c_uint
    except Exception:
        _winmm = None


def _mci(cmd, want_buf=False):
    if not _winmm:
        return -1, ''
    buf = ctypes.create_unicode_buffer(256) if want_buf else None
    try:
        rc = _winmm.mciSendStringW(cmd, buf, 256 if buf else 0, None)
    except Exception:
        return -2, ''
    return rc, (buf.value if buf else '')


# ------------------------------------------------------------------ SAPI 常驻助手

_SAPI_PS = r'''
$ErrorActionPreference = 'Stop'
# v5.3：System.Speech(.NET Framework) 只能看到 Desktop 旧声库，Win10/11 的 Microsoft Kangkang 属于
# OneCore 声库，会被漏掉并悄悄退回女声 Huihui —— 这就是 v5.2 男声“不可用”的根因。
# 这里在同一个常驻助手内加载 WinRT SpeechSynthesizer 来处理 OneCore 声音；Win7 没有 WinRT 时自动跳过。
$winReady = $false
$awaitMethod = $null
$synth = $null
$voices = @()
try {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  foreach($v in $synth.GetInstalledVoices()){
    if($v.Enabled){
      $vi = $v.VoiceInfo
      $voices += @{ name=$vi.Name; culture=$vi.Culture.Name; gender=$vi.Gender.ToString() }
    }
  }
} catch {
  [Console]::Out.WriteLine('FATAL ' + ($_.Exception.Message -replace "`r|`n", ' '))
  [Console]::Out.Flush()
  exit 1
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $awaitMethod = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  foreach($wv in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices){
    if($wv){ $winReady = $true; break }
  }
} catch { $winReady = $false }

function Invoke-WinAwait($op, [Type]$type) {
  $m = $awaitMethod.MakeGenericMethod($type)
  $t = $m.Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  return $t.Result
}
function Invoke-WinSynth([string]$txt, [double]$rate, [string]$out, [string]$want) {
  $pick = $null
  foreach($wv in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices){
    if($wv.Language -like 'zh-*' -and $wv.Gender.ToString() -eq $want){
      if($want -eq 'Male' -and $wv.DisplayName -like '*Kangkang*'){ $pick = $wv; break }
      if(-not $pick){ $pick = $wv }
    }
  }
  if(-not $pick){ return @{ ok=$false; name=''; err=('WinRT 未找到中文' + $(if($want -eq 'Male'){'男声'}else{'女声'})) } }
  $ws = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $ws.Voice = $pick
  try {
    $sp = $rate
    if($sp -lt 0.5){ $sp = 0.5 }
    if($sp -gt 2.0){ $sp = 2.0 }
    $ws.Options.SpeakingRate = $sp
  } catch {}
  $stream = Invoke-WinAwait ($ws.SynthesizeTextToStreamAsync($txt)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $size = [uint32]$stream.Size
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = Invoke-WinAwait ($reader.LoadAsync($size)) ([uint32])
  $bytes = New-Object byte[] $size
  $reader.ReadBytes($bytes)
  [IO.File]::WriteAllBytes($out, $bytes)
  return @{ ok=$true; name=$pick.DisplayName; err='' }
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while($true){
  $line = [Console]::In.ReadLine()
  if($line -eq $null -or $line -eq 'QUIT'){ break }
  $p = $line.Split([char]9)
  if($p.Length -lt 5){ continue }
  $id = $p[0]; $gender = $p[1]; $rate = [double]$p[2]
  $txt = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[3]))
  $out = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[4]))
  try {
    $want = if($gender -eq 'male'){ 'Male' } else { 'Female' }
    $done = $false
    $winErr = ''
    if($gender -eq 'male' -and $winReady){
      try {
        $res = Invoke-WinSynth $txt $rate $out 'Male'
        if($res.ok){
          [Console]::Out.WriteLine('OK' + [char]9 + $id + [char]9 + ('WinRT:' + $res.name))
          [Console]::Out.Flush()
          $done = $true
        } else { $winErr = [string]$res.err }
      } catch { $winErr = [string]$_.Exception.Message }
    }
    if(-not $done){
      $pick = ''
      foreach($vv in $voices){
        if($vv.culture -like 'zh-*' -and $vv.gender -eq $want){
          $prefName = if($want -eq 'Male'){ 'Kangkang' } else { 'Huihui' }
          if($vv.name -like ('*' + $prefName + '*')){ $pick = $vv.name; break }
          if(-not $pick -and $vv.name -notlike '*Desktop*'){ $pick = $vv.name }
        }
      }
      if(-not $pick){
        foreach($vv in $voices){
          if($vv.culture -like 'zh-*' -and $vv.gender -eq $want){ $pick = $vv.name; break }
        }
      }
      if($want -eq 'Male' -and -not $pick){
        if($winErr){ throw ('系统中文男声不可用：' + $winErr) }
        throw '未找到可用的中文男声（请安装 Microsoft Kangkang 语音）'
      }
      if(-not $pick){
        foreach($vv in $voices){
          if($vv.culture -like 'zh-*'){ $pick = $vv.name; break }
        }
      }
      if($pick){ try { $synth.SelectVoice($pick) } catch {} }
      $r = [int][Math]::Round(($rate - 1.0) * 10.0)
      if($r -lt -10){ $r = -10 }
      if($r -gt 10){ $r = 10 }
      $synth.Rate = $r
      try {
        $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
        $synth.SetOutputToWaveFile($out, $fmt)
      } catch {
        $synth.SetOutputToWaveFile($out)
      }
      $synth.Speak($txt)
      $synth.SetOutputToNull()
      [Console]::Out.WriteLine('OK' + [char]9 + $id + [char]9 + $pick)
    }
  } catch {
    try { $synth.SetOutputToNull() } catch {}
    [Console]::Out.WriteLine('ERR' + [char]9 + $id + [char]9 + ($_.Exception.Message -replace "`r|`n", ' '))
  }
  [Console]::Out.Flush()
}
try { $synth.Dispose() } catch {}
'''


class _SapiWorker:
    """常驻一个 PowerShell 进程加载 System.Speech，避免每块都付 1s 启动开销。"""

    def __init__(self, work_dir):
        self._dir = work_dir
        self._script = os.path.join(work_dir, 'sapi_helper.ps1')
        self._proc = None
        self._q = None
        self._reader = None
        self._req = 0
        self._lock = threading.Lock()
        try:
            with open(self._script, 'w', encoding='utf-8-sig') as fh:
                fh.write(_SAPI_PS)
        except Exception:
            pass

    def _alive(self):
        return self._proc is not None and self._proc.poll() is None

    def _reader_loop(self, proc, q):
        try:
            for line in iter(proc.stdout.readline, ''):
                line = line.strip()
                if line:
                    q.put(line)
        except Exception:
            pass
        finally:
            try:
                q.put(None)
            except Exception:
                pass

    def start(self):
        with self._lock:
            if self._alive():
                return True
            self._kill_locked()
            flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if IS_WIN else 0
            self._proc = subprocess.Popen(
                ['powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', self._script],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding='ascii', errors='replace', bufsize=1,
                creationflags=flags)
            q = queue.Queue()
            self._q = q
            th = threading.Thread(target=self._reader_loop, args=(self._proc, q), daemon=True)
            th.start()
            self._reader = th
            try:
                first = q.get(timeout=10)
            except queue.Empty:
                first = None
            if first != 'READY':
                self._kill_locked()
                return False
            return True

    def _kill_locked(self):
        p = self._proc
        self._proc = None
        self._q = None
        if p is not None:
            try:
                if p.poll() is None:
                    p.kill()
            except Exception:
                pass
            try:
                p.wait(timeout=1.5)
            except Exception:
                pass

    def kill(self):
        with self._lock:
            self._kill_locked()

    def synth(self, text, gender, rate, out_path, cancel=None):
        """返回 (ok, detail, voice_name)。异常/取消返回 ok=False, detail='cancel'/'...'。"""
        if not IS_WIN:
            return False, '当前不是 Windows 环境', ''
        if not self.start():
            return False, '系统语音组件不可用', ''
        with self._lock:
            proc = self._proc
            q = self._q
            if proc is None or q is None:
                return False, '系统语音进程未启动', ''
            self._req += 1
            rid = str(self._req)
            b64t = base64.b64encode(text.encode('utf-8')).decode('ascii')
            b64o = base64.b64encode(out_path.encode('utf-8')).decode('ascii')
            line = '\t'.join([rid, gender, '%.3f' % rate, b64t, b64o]) + '\n'
            try:
                proc.stdin.write(line)
                proc.stdin.flush()
            except Exception as exc:
                self._kill_locked()
                return False, '系统语音通道断开：%s' % exc, ''
            deadline = time.time() + SAPI_TIMEOUT
            while True:
                if cancel is not None and cancel.is_set():
                    self._kill_locked()
                    return False, 'cancel', ''
                left = deadline - time.time()
                if left <= 0:
                    self._kill_locked()
                    return False, '系统语音合成超时', ''
                try:
                    resp = q.get(timeout=min(0.12, left))
                except queue.Empty:
                    continue
                if resp is None:
                    self._kill_locked()
                    if cancel is not None and cancel.is_set():
                        return False, 'cancel', ''
                    return False, '系统语音进程已退出', ''
                parts = resp.split('\t')
                if len(parts) >= 2 and parts[1] == rid:
                    if parts[0] == 'OK':
                        return True, '', (parts[2] if len(parts) > 2 else '')
                    return False, (parts[2] if len(parts) > 2 else '系统语音合成失败'), ''
                # 不是本次请求的回执（极少数残留），继续等


# ------------------------------------------------------------------ 主引擎

class TTSEngine:
    def __init__(self):
        self._dir = _data_dir()
        self._cache_dir = os.path.join(self._dir, 'cache')
        self._tmp_dir = os.path.join(self._dir, 'tmp')
        for d in (self._cache_dir, self._tmp_dir):
            try:
                os.makedirs(d, exist_ok=True)
            except Exception:
                pass
        self._sapi = _SapiWorker(self._dir)
        self._lock = threading.RLock()
        self._plan_lock = threading.RLock()
        self._audio_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        self._piper_synth_lock = threading.Lock()
        self._male_lock = threading.Lock()       # v6.0：增强男声（chaowen）进程内推理串行锁
        self._synth_gate = threading.Lock()       # 串行化系统语音的「查缓存+合成」，避免重复合成
        self._gen = 0
        self._cancel = threading.Event()
        self._paused = threading.Event()
        self._thread = None
        self._piper_proc = None
        self._piper_owner = ''
        self._plan = None
        self._play_paths = set()
        self._prep_paths = set()
        self._prep_token = 0
        self._prep_busy = False
        self._prep_cancel = threading.Event()   # 新预合成到来时取消旧的 Piper 预合成，避免占着串行锁拖慢下一位
        self._prep_thread = None
        self._dur_cache = {}
        self._note = ''
        self._state = self._empty_state()
        self._piper_dir = os.path.join(self._dir, 'piper')
        self._deploy_lock = threading.Lock()
        self._cleanup_start()
        atexit.register(self.shutdown)

    def _empty_state(self):
        return {
            'playing': False, 'paused': False, 'busy': False, 'finished': False,
            'voice': '', 'engine': '', 'rate': 1.0, 'index': 0, 'total': 0,
            'pos_ms': 0, 'dur_ms': 0, 'total_ms': 0, 'progress': 0.0,
            'text': '', 'error': '', 'last_engine': '', 'note': '',
        }

    # ---------------- 对外：预热 / 预合成 ----------------
    def prewarm(self, voice='female', engine='system'):
        try:
            v, e = self._norm_voice_engine(voice, engine)
            return self.prepare('语音朗读准备就绪。', v, e, 1.0)
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def prepare(self, text='', voice='female', engine='system', rate=1.0, emotion=True):
        """后台把首位发言人语音预合成进缓存（只做第一块，避免长期占用与挤爆缓存）。"""
        try:
            text = str(text or '').strip()
            if not text:
                return {'ok': False, 'error': '没有可朗读的文字'}
            voice, engine, rate = self._norm_voice_engine_rate(voice, engine, rate)
            if engine == 'piper' and not self._voice_ready(voice, True):
                engine = 'system'
            chunks, flavors, emotions = self._plan_inputs(text, engine, emotion)
            if not chunks:
                return {'ok': False, 'error': '没有可朗读的正文'}
            plan = self._make_plan(chunks, voice, engine, rate, flavors, emotions)
            self._set_prep_paths(set(plan['paths']))
            with self._lock:
                self._prep_token += 1
                token = self._prep_token
                old_cancel = self._prep_cancel
                ev = threading.Event()
                self._prep_cancel = ev
                self._prep_busy = True
            try:
                if old_cancel is not None:
                    old_cancel.set()
            except Exception:
                pass
            n = min(PREPARE_MAX_CHUNKS, len(chunks))
            cached = all(os.path.isfile(p) and os.path.getsize(p) > 44 for p in plan['paths'][:n])
            if not cached:
                th = threading.Thread(target=self._prepare_worker, args=(plan, token, n, ev), daemon=True)
                with self._lock:
                    self._prep_thread = th
                th.start()
            else:
                with self._lock:
                    self._prep_busy = False
                    self._prep_thread = None
                self._set_prep_paths(set())
            return {'ok': True, 'queued': (not cached), 'chunks': len(chunks),
                    'cached': cached, 'engine': engine}
        except Exception as exc:
            with self._lock:
                self._prep_busy = False
            return {'ok': False, 'error': str(exc)}

    def _prepare_worker(self, plan, token, n, cancel=None):
        try:
            # 系统语音预合成很快（常驻助手热态 <1.5s），不强杀以免丢掉热进程；Piper 支持随时取消
            use_cancel = cancel if plan.get('engine') == 'piper' else None
            for i in range(n):
                with self._lock:
                    if token != self._prep_token or (cancel is not None and cancel.is_set()):
                        return
                ok, err = self._ensure_chunk(plan, i, use_cancel, None, owner='prep')
                with self._lock:
                    if token != self._prep_token or (cancel is not None and cancel.is_set()):
                        return
                if not ok:
                    return
        except Exception:
            pass
        finally:
            with self._lock:
                if token == self._prep_token:
                    self._prep_busy = False
                    self._prep_paths = set()
                    if self._prep_thread is threading.current_thread():
                        self._prep_thread = None

    # ---------------- 对外：播放/停止/暂停/继续/状态 ----------------
    def speak(self, text='', voice='female', engine='system', rate=1.0, emotion=True, start_ms=0):
        """start_ms>0：从这段文字的第 start_ms 毫秒处接着播（v5.5「从断点续读」）。

        同一段文字、同一音色/语速/情绪得到的切块与时长是确定性的，所以按毫秒定位到
        第几块、块内偏移即可，既不重念也不要重新算时长；正在缓存的文件直接 seek。
        """
        try:
            text = str(text or '').strip()
            if not text:
                return {'ok': False, 'error': '没有可朗读的文字'}
            voice, engine, rate = self._norm_voice_engine_rate(voice, engine, rate)
            if engine == 'piper' and not self._voice_ready(voice, True):
                engine = 'system'
            chunks, flavors, emotions = self._plan_inputs(text, engine, emotion)
            if not chunks:
                return {'ok': False, 'error': '没有可朗读的正文'}
            try:
                start_ms = max(0, int(start_ms or 0))
            except Exception:
                start_ms = 0
            self.stop()
            ev = threading.Event()
            plan = self._make_plan(chunks, voice, engine, rate, flavors, emotions)
            total_ms = self._plan_total_ms(plan)
            if start_ms >= total_ms > 0:
                start_ms = max(0, total_ms - 300)   # 末尾 300ms 内就当作已念完
            with self._lock:
                self._gen += 1
                gen = self._gen
                self._cancel = ev
                self._paused.clear()
                self._plan = plan
                self._state = self._empty_state()
                self._state.update({
                    'playing': True, 'busy': True, 'voice': voice, 'engine': engine,
                    'rate': rate, 'total': len(chunks), 'last_engine': engine,
                    'total_ms': total_ms, 'pos_ms': int(start_ms),
                    'progress': (start_ms / float(total_ms)) if total_ms > 0 else 0.0,
                })
            self._set_play_paths(set(plan['paths']))
            ok, err = self._ensure_chunk(plan, 0, ev, gen)
            if self._is_cancelled(ev, gen):
                return {'ok': False, 'error': 'cancel'}
            if not ok:
                with self._lock:
                    if gen == self._gen:
                        self._state['playing'] = False
                        self._state['busy'] = False
                        self._state['error'] = err or '语音合成失败'
                return {'ok': False, 'error': err or '语音合成失败'}
            with self._lock:
                if gen != self._gen:
                    return {'ok': False, 'error': 'cancel'}
                self._state['busy'] = False
                self._state['total_ms'] = self._plan_total_ms(plan)
                th = threading.Thread(target=self._play_worker, args=(plan, ev, gen, start_ms), daemon=True)
                self._thread = th
                th.start()
            return {'ok': True, 'playing': True, 'voice': voice, 'engine': engine,
                    'total': len(chunks), 'chunks': len(chunks), 'rate': rate,
                    'total_ms': self._plan_total_ms(plan), 'start_ms': int(start_ms)}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def stop(self):
        try:
            with self._lock:
                self._gen += 1
                ev = self._cancel
                th = self._thread
                self._thread = None
                self._paused.clear()
                self._state['playing'] = False
                self._state['paused'] = False
                self._state['busy'] = False
                self._state['finished'] = False
                self._state['index'] = 0
                self._state['text'] = ''
                self._play_paths = set()
            if ev is not None:
                ev.set()
            self._kill_piper('play')
            self._mci_stop()
            if th is not None and th is not threading.current_thread():
                try:
                    th.join(timeout=2.0)
                except Exception:
                    pass
            self._mci_stop()
            self._prune_cache()
            return {'ok': True, 'playing': False}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def pause(self):
        try:
            with self._lock:
                if not self._state.get('playing') or self._state.get('paused'):
                    return {'ok': True, 'paused': bool(self._state.get('paused'))}
                self._state['paused'] = True
                self._paused.set()
            return {'ok': True, 'paused': True}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def resume(self):
        try:
            with self._lock:
                if not self._state.get('playing'):
                    return {'ok': True, 'paused': False, 'playing': False}
                self._state['paused'] = False
                self._paused.clear()
            return {'ok': True, 'paused': False, 'playing': True}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def status(self):
        with self._lock:
            st = dict(self._state)
            st['preparing'] = bool(self._prep_busy)
        st['ok'] = True
        st['piper'] = os.path.isdir(self._piper_dir) and os.path.isfile(os.path.join(self._piper_dir, 'piper.exe'))
        try:
            st['male_piper'] = self._male_ready()
        except Exception:
            st['male_piper'] = False
        st['note'] = self._note
        return st

    def cache_info(self):
        c_files = 0
        c_bytes = 0
        t_files = 0
        t_bytes = 0
        try:
            for fn in os.listdir(self._cache_dir):
                if not fn.endswith('.wav'):
                    continue
                try:
                    c_bytes += os.path.getsize(os.path.join(self._cache_dir, fn))
                    c_files += 1
                except Exception:
                    pass
        except Exception:
            pass
        try:
            for fn in os.listdir(self._tmp_dir):
                try:
                    t_bytes += os.path.getsize(os.path.join(self._tmp_dir, fn))
                    t_files += 1
                except Exception:
                    pass
        except Exception:
            pass
        return {
            'dir': self._dir, 'cache_dir': self._cache_dir, 'tmp_dir': self._tmp_dir,
            'files': c_files, 'bytes': c_bytes, 'tmp_files': t_files, 'tmp_bytes': t_bytes,
            'limit_bytes': CACHE_LIMIT_BYTES, 'max_files': CACHE_MAX_FILES,
            'ttl_days': CACHE_TTL_SEC // 86400, 'chunk_max_chars': CHUNK_MAX_CHARS,
        }

    def clear_cache(self):
        """清空语音播放缓存与临时文件（不动随包部署的 Piper 模型）。"""
        try:
            self.stop()
            with self._lock:
                self._prep_token += 1
                old_cancel = self._prep_cancel
                self._prep_busy = False
                self._prep_paths = set()
                th = self._prep_thread
                self._prep_thread = None
            try:
                if old_cancel is not None:
                    old_cancel.set()
            except Exception:
                pass
            if th is not None and th is not threading.current_thread():
                try:
                    th.join(timeout=2.5)
                except Exception:
                    pass
            with self._lock:
                self._play_paths = set()
            info = self.cache_info()
            freed_b = 0
            freed_n = 0
            for d in (self._cache_dir, self._tmp_dir):
                try:
                    names = os.listdir(d)
                except Exception:
                    names = []
                for fn in names:
                    p = os.path.join(d, fn)
                    try:
                        if not os.path.isfile(p):
                            continue
                        sz = os.path.getsize(p)
                        os.remove(p)
                        freed_b += sz
                        freed_n += 1
                    except Exception:
                        pass
            with self._plan_lock:
                self._dur_cache.clear()
            self._note = ''
            return {'ok': True, 'freed_bytes': freed_b, 'freed_files': freed_n,
                    'before': info, 'cache': self.cache_info()}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def shutdown(self):
        try:
            with self._lock:
                self._prep_token += 1
                ev = self._prep_cancel
            try:
                if ev is not None:
                    ev.set()
            except Exception:
                pass
            self.stop()
            self._kill_piper('')
            self._sapi.kill()
        except Exception:
            pass

    # ---------------- 内部：参数 / 计划 ----------------
    def _norm_voice_engine(self, voice, engine):
        voice = 'male' if str(voice).strip().lower() in ('male', 'm', '男', '男声', 'kangkang') else 'female'
        engine = str(engine or 'system').strip().lower()
        if engine not in ('system', 'piper'):
            engine = 'system'
        # v6.0：男声也支持 piper（中文增强男声 chaowen），由调用方选 'piper' 或 'system'
        return voice, engine

    def _norm_voice_engine_rate(self, voice, engine, rate):
        voice, engine = self._norm_voice_engine(voice, engine)
        try:
            rate = float(rate)
        except Exception:
            rate = 1.0
        rate = max(0.5, min(2.0, rate))
        return voice, engine, round(rate, 2)

    def _plan_inputs(self, text, engine, emotion):
        """返回 (chunks, flavors, emotions)。Piper + 情绪开启：按情绪片段逐段合成；
        其他情况（系统男声/关闭情绪）：保持原来的整段大块。"""
        if engine == 'piper' and emotion:
            runs = _ramp_runs(emotion_runs(text))
            if runs:
                return ([r['text'] for r in runs], [r['flavor'] for r in runs],
                        [r['emotion'] for r in runs])
        chunks = split_chunks(text, CHUNK_MAX_CHARS, ramp=CHUNK_RAMP)
        return chunks, [''] * len(chunks), [''] * len(chunks)

    def _make_plan(self, chunks, voice, engine, rate, flavors=None, emotions=None):
        flavors = list(flavors) if flavors else [''] * len(chunks)
        emotions = list(emotions) if emotions else [''] * len(chunks)
        while len(flavors) < len(chunks):
            flavors.append('')
        while len(emotions) < len(chunks):
            emotions.append('')
        paths = [os.path.join(self._cache_dir,
                              self._cache_key(engine, voice, rate, c, flavors[i]) + '.wav')
                 for i, c in enumerate(chunks)]
        dur = [0] * len(chunks)
        for i, p in enumerate(paths):
            if os.path.isfile(p) and os.path.getsize(p) > 44:
                dur[i] = self._wav_duration_ms(p)
        plan = {
            'chunks': chunks, 'chars': [len(c) for c in chunks],
            'paths': paths, 'durations': dur,
            'voice': voice, 'engine': engine, 'rate': rate,
            'flavors': flavors, 'emotions': emotions,
        }
        return plan

    def _plan_total_ms(self, plan):
        with self._plan_lock:
            known = 0
            kchars = 0
            for i, d in enumerate(plan['durations']):
                if d > 0:
                    known += d
                    kchars += plan['chars'][i]
            total_chars = sum(plan['chars']) or 1
            if kchars > 0 and total_chars > kchars:
                known += int(round((total_chars - kchars) * (known / float(kchars))))
            return max(0, int(known))

    # ---------------- 内部：播放线程 ----------------
    def _is_cancelled(self, ev, gen):
        return ev.is_set() or gen != self._gen

    def _wait_unpaused(self, ev, gen):
        while not self._is_cancelled(ev, gen) and self._paused.is_set():
            ev.wait(0.05)

    def _play_worker(self, plan, ev, gen, start_ms=0):
        total = len(plan['chunks'])
        skip = max(0, int(start_ms or 0))
        try:
            for i in range(total):
                if self._is_cancelled(ev, gen):
                    break
                self._wait_unpaused(ev, gen)
                if self._is_cancelled(ev, gen):
                    break
                # 先处理「续读要跳过前面的块」：块时长未知时按字数估，不为了跳过而白合成
                seek_ms = 0
                if skip > 0:
                    with self._plan_lock:
                        chunk_known = int(plan['durations'][i] or 0)
                    if chunk_known <= 0:
                        chunk_known = self._estimate_chunk_ms(plan, i)
                        with self._plan_lock:
                            plan['durations'][i] = chunk_known
                    if skip >= chunk_known:
                        skip -= chunk_known
                        continue          # 这一块已经念过了，直接跳过，不重播
                    seek_ms = skip
                    skip = 0
                ok, err = self._ensure_chunk(plan, i, ev, gen)
                if self._is_cancelled(ev, gen):
                    break
                if not ok:
                    with self._lock:
                        if gen == self._gen:
                            self._state['error'] = err or '语音合成失败'
                    break
                # 播放这一块时后台预合成后面两块（v5.8：Piper 长文本也不断气，首块小→第二块提前备好）
                for k in (i + 1, i + 2):
                    if k < total:
                        self._prefetch_chunk(plan, k, ev, gen)
                with self._plan_lock:
                    if int(plan['durations'][i] or 0) > 0:
                        chunk_ms = int(plan['durations'][i])
                    else:
                        chunk_ms = self._estimate_chunk_ms(plan, i)
                        plan['durations'][i] = chunk_ms
                if seek_ms >= chunk_ms:
                    seek_ms = 0                       # 估算有偏差时别越界
                before = self._elapsed_before(plan, i)
                with self._lock:
                    if gen == self._gen:
                        total_ms = self._plan_total_ms(plan)
                        self._state['index'] = i + 1
                        self._state['total'] = total
                        self._state['text'] = plan['chunks'][i][:40]
                        self._state['pos_ms'] = int(before + seek_ms)
                        self._state['dur_ms'] = int(plan['durations'][i])
                        self._state['total_ms'] = total_ms
                        self._state['progress'] = ((before + seek_ms) / total_ms) if total_ms > 0 else 0.0
                res = self._mci_play(plan, i, before, ev, gen, seek_ms)
                if res == 'cancel' or self._is_cancelled(ev, gen):
                    break
                if res == 'error':
                    with self._lock:
                        if gen == self._gen:
                            self._state['error'] = self._state.get('error') or '音频播放设备不可用'
                    break
            finished = not self._is_cancelled(ev, gen) and not self._has_error(gen)
            if not self._is_cancelled(ev, gen) and plan.get('engine') == 'piper':
                self._kill_piper('play')
            with self._lock:
                if gen == self._gen:
                    self._state['playing'] = False
                    self._state['paused'] = False
                    self._state['busy'] = False
                    self._state['index'] = 0
                    self._state['text'] = ''
                    if finished:
                        tm = max(self._state.get('total_ms') or 0, self._plan_total_ms(plan))
                        self._state['finished'] = True
                        self._state['total_ms'] = tm
                        self._state['pos_ms'] = tm
                        self._state['progress'] = 1.0
        except Exception as exc:
            with self._lock:
                if gen == self._gen:
                    self._state['error'] = str(exc)
                    self._state['playing'] = False
                    self._state['finished'] = False
        finally:
            self._mci_stop()
            with self._lock:
                if gen == self._gen:
                    self._state['playing'] = False
                    self._state['paused'] = False
                    self._state['busy'] = False
                    self._state['index'] = 0
                    self._state['text'] = ''
                    self._play_paths = set()
            self._prune_cache()

    def _has_error(self, gen):
        with self._lock:
            return bool(gen == self._gen and self._state.get('error'))

    def _elapsed_before(self, plan, i):
        with self._plan_lock:
            return sum(d for d in plan['durations'][:i] if d > 0)

    def _estimate_chunk_ms(self, plan, i, default_ms=0):
        """v5.6：续读时要跳过前面的块，但这些块可能还没合成过（缓存里没文件、时长未知）。
        为了不「为了跳过而先把它们合一遍」，按已知块的字数/时长比例估一个值。"""
        with self._plan_lock:
            dur = list(plan['durations'])
            chars = list(plan['chars'])
        known_ms = sum(d for d in dur if d > 0)
        known_chars = sum(chars[j] for j, d in enumerate(dur) if d > 0)
        c = chars[i] if i < len(chars) else 0
        if known_chars > 0 and known_ms > 0:
            ms = int(round(c * known_ms / float(known_chars)))
        else:
            ms = int(round(c * 250.0))          # 兜底：4 字/秒（系统男声实测量级）
        if default_ms > 0:
            ms = max(ms, int(default_ms))
        return max(200, ms)

    def _prefetch_chunk(self, plan, i, ev, gen):
        with self._plan_lock:
            seen = plan.get('_pref')
            if seen is None:
                seen = set()
                plan['_pref'] = seen
            if i in seen:
                return
            seen.add(i)

        def run():
            try:
                if self._is_cancelled(ev, gen):
                    return
                self._ensure_chunk(plan, i, ev, gen)
            except Exception:
                pass
        try:
            threading.Thread(target=run, daemon=True).start()
        except Exception:
            pass

    def _ensure_chunk(self, plan, i, ev=None, gen=None, owner='play'):
        """确保第 i 块已在缓存里；同一块并发请求只合成一次。"""
        path = plan['paths'][i]
        if os.path.isfile(path) and os.path.getsize(path) > 44:
            self._touch(path)
            self._set_duration(plan, i, path)
            return True, ''
        flavor = (plan.get('flavors') or [''] * len(plan['chunks']))[i]
        key = self._cache_key(plan['engine'], plan['voice'], plan['rate'], plan['chunks'][i], flavor)
        if plan['engine'] == 'piper' and plan['voice'] == 'female':
            # _synth_to_cache 内部会用 Piper 串行锁并二次查缓存
            ok, err, final = self._synth_to_cache(plan['chunks'][i], plan['voice'], plan['engine'],
                                                  plan['rate'], key, ev, owner=owner, flavor=flavor)
            if ok:
                self._set_duration(plan, i, final or path)
            return ok, err
        with self._synth_gate:
            if os.path.isfile(path) and os.path.getsize(path) > 44:
                self._touch(path)
                self._set_duration(plan, i, path)
                return True, ''
            ok, err, final = self._synth_to_cache(plan['chunks'][i], plan['voice'], plan['engine'],
                                                  plan['rate'], key, ev, owner=owner, flavor=flavor)
            if ok:
                self._set_duration(plan, i, final or path)
            return ok, err

    def _set_duration(self, plan, i, path):
        ms = self._wav_duration_ms(path)
        if ms <= 0:
            return
        with self._plan_lock:
            if 0 <= i < len(plan['durations']):
                if plan['durations'][i] <= 0:
                    plan['durations'][i] = ms
            self._dur_cache[path] = ms

    # ---------------- 内部：MCI ----------------
    def _mci_stop(self):
        if not IS_WIN:
            return
        try:
            with self._audio_lock:
                _mci('stop ' + _MCI_ALIAS)
                _mci('close ' + _MCI_ALIAS)
        except Exception:
            pass

    def _mci_play(self, plan, i, before_ms, ev, gen, seek_ms=0):
        if not IS_WIN:
            return 'end'
        wav = plan['paths'][i]
        path = os.path.abspath(wav).replace('"', '')
        seek_ms = max(0, int(seek_ms or 0))
        with self._audio_lock:
            _mci('stop ' + _MCI_ALIAS)
            _mci('close ' + _MCI_ALIAS)
            rc, _ = _mci('open "%s" type waveaudio alias %s' % (path, _MCI_ALIAS))
            if rc != 0:
                return 'error'
            if seek_ms > 0:
                _mci('seek %s to %d' % (_MCI_ALIAS, seek_ms))
            rc2, _ = _mci('play ' + _MCI_ALIAS)
            if rc2 != 0:
                _mci('close ' + _MCI_ALIAS)
                return 'error'
        paused_local = False
        try:
            while not self._is_cancelled(ev, gen):
                want_pause = self._paused.is_set()
                if want_pause and not paused_local:
                    with self._audio_lock:
                        _mci('pause ' + _MCI_ALIAS)
                    paused_local = True
                    with self._lock:
                        if gen == self._gen:
                            self._state['paused'] = True
                elif (not want_pause) and paused_local:
                    with self._audio_lock:
                        _mci('resume ' + _MCI_ALIAS)
                    paused_local = False
                    with self._lock:
                        if gen == self._gen:
                            self._state['paused'] = False
                with self._audio_lock:
                    rc3, mode = _mci('status %s mode' % _MCI_ALIAS, True)
                    _rcp, pos_s = _mci('status %s position' % _MCI_ALIAS, True)
                md = (mode or '').strip().lower()
                if rc3 != 0 or md not in ('playing', 'paused'):
                    break
                try:
                    pos = int(float(pos_s))
                except Exception:
                    pos = -1
                if pos >= 0:
                    with self._lock:
                        if gen == self._gen:
                            with self._plan_lock:
                                chunk_ms = plan['durations'][i]
                                tot_chars = sum(plan['chars']) or 1
                                known_ms = sum(d for d in plan['durations'] if d > 0)
                                known_chars = sum(plan['chars'][j] for j, d in enumerate(plan['durations']) if d > 0)
                                total_ms = known_ms
                                if known_chars > 0 and tot_chars > known_chars:
                                    total_ms += int(round((tot_chars - known_chars) * (known_ms / float(known_chars))))
                            total_ms = max(total_ms, before_ms + chunk_ms, 1)
                            cur_pos = before_ms + max(0, min(pos, chunk_ms if chunk_ms > 0 else pos))
                            self._state['pos_ms'] = int(cur_pos)
                            self._state['total_ms'] = int(total_ms)
                            self._state['dur_ms'] = int(chunk_ms)
                            self._state['progress'] = max(0.0, min(1.0, cur_pos / float(total_ms)))
                try:
                    ev.wait(0.05)
                except Exception:
                    time.sleep(0.05)
        finally:
            with self._audio_lock:
                _mci('stop ' + _MCI_ALIAS)
                _mci('close ' + _MCI_ALIAS)
        return 'cancel' if self._is_cancelled(ev, gen) else 'end'

    # ---------------- 内部：缓存 ----------------
    def _cache_key(self, engine, voice, rate, text, flavor=''):
        raw = '|'.join(['v5', engine, voice, '%.2f' % rate, flavor or '-', text])
        return CACHE_PREFIX + hashlib.sha1(raw.encode('utf-8')).hexdigest()[:24]

    def _touch(self, path):
        try:
            os.utime(path, None)
        except Exception:
            pass

    def _wav_duration_ms(self, path):
        try:
            with self._plan_lock:
                hit = self._dur_cache.get(path)
            if hit:
                return hit
            with wave.open(path, 'rb') as w:
                frames = w.getnframes()
                rate = w.getframerate() or 1
                ms = int(round(frames * 1000.0 / rate))
            with self._plan_lock:
                self._dur_cache[path] = ms
            return ms
        except Exception:
            return 0

    def _set_play_paths(self, paths):
        with self._lock:
            self._play_paths = set(os.path.abspath(p) for p in paths)

    def _set_prep_paths(self, paths):
        with self._lock:
            self._prep_paths = set(os.path.abspath(p) for p in paths)

    def _prune_cache(self):
        try:
            now = time.time()
            with self._lock:
                active = set(self._play_paths) | set(self._prep_paths)
            files = []
            for fn in os.listdir(self._cache_dir):
                p = os.path.join(self._cache_dir, fn)
                try:
                    if not os.path.isfile(p):
                        continue
                    if not fn.endswith('.wav') or not fn.startswith(CACHE_PREFIX):
                        # 旧版按句碎片 / 无关残留：清掉
                        if fn.endswith('.wav'):
                            os.remove(p)
                            with self._plan_lock:
                                self._dur_cache.pop(p, None)
                        continue
                    st = os.stat(p)
                    if now - st.st_mtime > CACHE_TTL_SEC:
                        os.remove(p)
                        with self._plan_lock:
                            self._dur_cache.pop(p, None)
                        continue
                    files.append([st.st_mtime, st.st_size, os.path.abspath(p)])
                except Exception:
                    pass
            total = sum(x[1] for x in files)
            files.sort(key=lambda x: x[0])
            i = 0
            while i < len(files):
                if total <= CACHE_LIMIT_BYTES and len(files) <= CACHE_MAX_FILES:
                    break
                p = files[i][2]
                if p in active:
                    i += 1
                    continue
                try:
                    os.remove(p)
                    total -= files[i][1]
                    with self._plan_lock:
                        self._dur_cache.pop(p, None)
                    files.pop(i)
                except Exception:
                    i += 1
        except Exception:
            pass

    def _maybe_prune(self):
        """v5.9：缓存清理节流。
        以前每合成一块成功就调一次 _prune_cache()（整个缓存目录 listdir + 逐文件 stat）；
        长稿几十块就是几十轮白扫。现在累计新合成 6 块、或距上次清理超过 20 秒才扫一次，
        单块上限（CACHE_MAX_FILES / CACHE_LIMIT_BYTES）最多只会被短暂超出 6 个文件，清理仍及时。"""
        try:
            now = time.time()
            with self._lock:
                cnt = int(getattr(self, '_synth_since_prune', 0)) + 1
                last = float(getattr(self, '_prune_at', 0.0) or 0.0)
                if cnt < 6 and (now - last) < 20.0:
                    self._synth_since_prune = cnt
                    return
                self._synth_since_prune = 0
                self._prune_at = now
            self._prune_cache()
        except Exception:
            pass

    def _cleanup_start(self):
        """启动时清掉残留临时文件、旧版按句碎片和过期缓存。"""
        try:
            for fn in os.listdir(self._tmp_dir):
                p = os.path.join(self._tmp_dir, fn)
                try:
                    if os.path.isfile(p):
                        os.remove(p)
                except Exception:
                    pass
        except Exception:
            pass
        self._prune_cache()

    def _synth_to_cache(self, text, voice, engine, rate, key, cancel, owner='play', flavor=''):
        """返回 (ok, err, final_path)。先写临时文件，成功后再原子换入缓存。"""
        final = os.path.join(self._cache_dir, key + '.wav')
        if os.path.isfile(final) and os.path.getsize(final) > 44:
            self._touch(final)
            return True, '', final
        tmp = os.path.join(self._tmp_dir, key + '.%d.%d.tmp.wav' % (
            os.getpid() % 100000, int(time.time() * 1000) % 1000000))
        try:
            if cancel is not None and cancel.is_set():
                return False, 'cancel', ''
            ok = False
            err = ''
            if engine == 'piper' and voice == 'female':
                with self._piper_synth_lock:
                    if os.path.isfile(final) and os.path.getsize(final) > 44:
                        self._touch(final)
                        return True, '', final
                    ok, err = self._synth_piper(text, rate, tmp, cancel, owner=owner, flavor=flavor)
                    if not ok and (cancel is None or not cancel.is_set()):
                        # Piper 运行失败时退回系统女声，保证不哑火
                        self._note = '增强女声不可用，已退回系统女声'
                        ok, err, _v = self._sapi.synth(text, 'female', rate, tmp, cancel)
            elif engine == 'piper' and voice == 'male':
                with self._male_lock:
                    if os.path.isfile(final) and os.path.getsize(final) > 44:
                        self._touch(final)
                        return True, '', final
                    ok, err = self._synth_male(text, rate, tmp, cancel, flavor=flavor)
                    if not ok and (cancel is None or not cancel.is_set()):
                        # v6.0：增强男声失败（资源缺失/推理异常）退回系统男声，保证不哑火
                        self._note = '增强男声不可用，已退回系统男声'
                        ok, err, _v = self._sapi.synth(text, 'male', rate, tmp, cancel)
            else:
                ok, err, _v = self._sapi.synth(text, voice, rate, tmp, cancel)
            if not ok:
                try:
                    if os.path.isfile(tmp):
                        os.remove(tmp)
                except Exception:
                    pass
                return False, err, ''
            if cancel is not None and cancel.is_set():
                try:
                    if os.path.isfile(tmp):
                        os.remove(tmp)
                except Exception:
                    pass
                return False, 'cancel', ''
            if (not os.path.isfile(tmp)) or os.path.getsize(tmp) <= 44:
                try:
                    if os.path.isfile(tmp):
                        os.remove(tmp)
                except Exception:
                    pass
                return False, '合成结果为空', ''
            with self._cache_lock:
                try:
                    os.replace(tmp, final)
                except Exception:
                    if not os.path.isfile(final):
                        raise
            self._maybe_prune()   # v5.9：节流后的缓存清理（见 _maybe_prune）
            return True, '', final
        except Exception as exc:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass
            return False, str(exc), ''

    # ---------------- 内部：Piper ----------------
    def _piper_assets(self):
        base = _assets_dir()
        return {
            'piper': os.path.join(base, 'piper'),
            'voices': os.path.join(base, 'voices'),
        }

    def _piper_ready(self):
        a = self._piper_assets()
        if os.path.isfile(os.path.join(a['piper'], 'piper.exe')) and \
           os.path.isfile(os.path.join(a['voices'], 'zh_CN-huayan-medium.onnx')):
            return True
        dst = self._piper_dir
        return (os.path.isfile(os.path.join(dst, 'piper.exe')) and
                os.path.isfile(os.path.join(dst, 'zh_CN-huayan-medium.onnx')) and
                os.path.isfile(os.path.join(dst, 'zh_CN-huayan-medium.onnx.json')))

    def _ensure_piper_deployed(self):
        dst = self._piper_dir
        marker = os.path.join(dst, PIPER_MARKER)
        model = os.path.join(dst, 'zh_CN-huayan-medium.onnx')
        cfg = os.path.join(dst, 'zh_CN-huayan-medium.onnx.json')
        exe = os.path.join(dst, 'piper.exe')
        if os.path.isfile(marker) and os.path.isfile(model) and os.path.isfile(cfg) and os.path.isfile(exe):
            return True
        a = self._piper_assets()
        if not os.path.isdir(a['piper']):
            return False
        with self._deploy_lock:
            if os.path.isfile(marker) and os.path.isfile(model) and os.path.isfile(cfg) and os.path.isfile(exe):
                return True
            try:
                os.makedirs(dst, exist_ok=True)
                # v6.0 P2-8：精简版不带 voices 目录（音色首次使用时下载）；有就顺手复制，没有不算失败
                roots = [a['piper']]
                if os.path.isdir(a['voices']):
                    roots.append(a['voices'])
                for src_root in roots:
                    for root, dirs, files in os.walk(src_root):
                        rel = os.path.relpath(root, src_root)
                        target_dir = dst if rel == '.' else os.path.join(dst, rel)
                        os.makedirs(target_dir, exist_ok=True)
                        for fn in files:
                            sp = os.path.join(root, fn)
                            dp = os.path.join(target_dir, fn)
                            try:
                                if os.path.isfile(dp) and os.path.getsize(dp) == os.path.getsize(sp):
                                    continue
                            except Exception:
                                pass
                            shutil.copy2(sp, dp)
            except Exception as exc:
                self._note = '部署增强女声失败：%s' % exc
                return False
            if not (os.path.isfile(exe) and os.path.isfile(model) and os.path.isfile(cfg)):
                # 精简版：首次使用时下载 huayan 音色（约 60MB，带 .part 断点/原子替换）
                ok, msg = _fetch_voice_file('huayan', dst)
                if not ok:
                    self._note = '下载增强女声失败：%s' % msg
                    return False
            try:
                with open(marker, 'w', encoding='utf-8') as fh:
                    fh.write('ok\n')
            except Exception:
                pass
            return os.path.isfile(exe) and os.path.isfile(model) and os.path.isfile(cfg)

    def _voice_ready(self, voice, auto=False):
        """v6.0 P2-8：统一就绪判断；auto=True 时精简版首次使用自动下载对应音色模型。"""
        if voice == 'female':
            if self._piper_ready():
                return True
            if not auto:
                return False
            return bool(self._ensure_piper_deployed())
        if self._male_ready():
            return True
        if not auto:
            return False
        try:
            import tts_male
            if not tts_male.deps_ready():
                return False
        except Exception:
            return False
        dst = os.path.join(_data_dir(), 'voices_dl')
        ok, _msg = _fetch_voice_file('male', dst)
        return bool(ok and self._male_ready())

    def _male_ready(self):
        """v6.0：中文增强男声（chaowen）是否可用：模型文件 + onnxruntime/numpy/pypinyin。"""
        try:
            import tts_male
            return bool(tts_male.available())
        except Exception:
            return False

    def _synth_male(self, text, rate, out_path, cancel, flavor=''):
        """v6.0：中文增强男声合成。情绪韵律复用女声同一套规则（tts_emotion 预设：
        length_scale / noise_scale / noise_w / pause_ms，有 ffmpeg 时再做变调增益）。"""
        try:
            import tts_male
        except Exception as exc:
            return False, '增强男声模块缺失：%s' % exc
        if not tts_male.available():
            return False, '增强男声资源缺失'
        emo = ''
        intensity = EMOTION_INTENSITY
        if flavor and flavor.startswith('emo:'):
            parts = flavor.split(':')
            if len(parts) >= 2 and parts[1] in tts_emotion.PRESETS:
                emo = parts[1]
                try:
                    intensity = float(parts[2]) if len(parts) >= 3 else EMOTION_INTENSITY
                except Exception:
                    intensity = EMOTION_INTENSITY
        fx = tts_emotion.preset_params(emo, intensity) if emo else None
        try:
            if cancel is not None and cancel.is_set():
                return False, 'cancel'
            if fx:
                length_scale = max(0.5, min(2.0, fx['length_scale'] / max(0.5, rate)))
                ok, err = tts_male.synth_to_file(
                    text, out_path, rate=rate, length_scale=length_scale,
                    noise_scale=fx['noise_scale'], noise_w=fx['noise_w'],
                    sentence_silence=max(0.05, fx['pause_ms'] / 1000.0), cancel=cancel)
            else:
                ok, err = tts_male.synth_to_file(text, out_path, rate=rate, cancel=cancel)
            if not ok:
                return False, ('增强男声合成失败' + (('：' + str(err)[:120]) if err else ''))
            if not os.path.isfile(out_path) or os.path.getsize(out_path) <= 44:
                return False, '增强男声输出为空'
            if fx and (abs(fx['pitch_st']) >= 0.05 or abs(fx['gain_db']) >= 0.05):
                self._apply_piper_fx(out_path, fx['pitch_st'], fx['gain_db'], cancel)
            return True, ''
        except Exception as exc:
            return False, str(exc)

    def _kill_piper(self, owner='play'):
        with self._lock:
            p = self._piper_proc
            cur_owner = self._piper_owner
            if p is None:
                return
            if owner and cur_owner and cur_owner != owner:
                return
            self._piper_proc = None
            self._piper_owner = ''
        if p is not None:
            try:
                if p.poll() is None:
                    p.kill()
            except Exception:
                pass
            try:
                p.wait(timeout=1.0)
            except Exception:
                pass

    def _apply_piper_fx(self, path, pitch_st, gain_db, cancel=None):
        """（v5.4）用 ffmpeg 做情绪变调/增益（与用户提供的 piper_emotion_tts 同一算法）。
        找不到 ffmpeg 或处理失败就保持 Piper 原声，不影响播放；不引入硬依赖。"""
        ff = shutil.which('ffmpeg')
        if not ff:
            return False
        try:
            with wave.open(path, 'rb') as wf:
                sr = wf.getframerate()
        except Exception:
            return False
        if sr <= 0:
            return False
        tmp = os.path.join(self._tmp_dir, 'fx_%s.wav' % uuid.uuid4().hex)
        proc = None
        flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if IS_WIN else 0
        try:
            factor = 2.0 ** (float(pitch_st) / 12.0)
            applied = sr * factor
            tempo = sr / applied
            if tempo < 0.5 or tempo > 2.0:
                return False
            chain = 'asetrate=%.3f,aresample=%d,atempo=%.6f' % (applied, sr, tempo)
            if abs(gain_db) >= 0.05:
                chain += ',volume=%.2fdB' % gain_db
            chain += ',alimiter=limit=0.89'
            proc = subprocess.Popen(
                [ff, '-y', '-hide_banner', '-loglevel', 'error', '-i', path,
                 '-af', chain, '-ar', str(sr), '-ac', '1', '-c:a', 'pcm_s16le', tmp],
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=flags)
            deadline = time.time() + 12.0
            while proc.poll() is None:
                if cancel is not None and cancel.is_set():
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    return False
                if time.time() > deadline:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    return False
                time.sleep(0.04)
            if proc.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 44:
                try:
                    os.replace(tmp, path)
                    return True
                except Exception:
                    return False
            return False
        except Exception:
            return False
        finally:
            try:
                if os.path.isfile(tmp):
                    os.remove(tmp)
            except Exception:
                pass
            if proc is not None:
                try:
                    if proc.stderr:
                        proc.stderr.close()
                except Exception:
                    pass

    def _synth_piper(self, text, rate, out_path, cancel, owner='play', flavor=''):
        if not self._ensure_piper_deployed():
            return False, '增强女声资源缺失'
        dst = self._piper_dir
        exe = os.path.join(dst, 'piper.exe')
        model = os.path.join(dst, 'zh_CN-huayan-medium.onnx')
        cfg = os.path.join(dst, 'zh_CN-huayan-medium.onnx.json')
        if not (os.path.isfile(exe) and os.path.isfile(model) and os.path.isfile(cfg)):
            return False, '增强女声资源不完整'
        flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if IS_WIN else 0
        emo = ''
        intensity = EMOTION_INTENSITY
        if flavor and flavor.startswith('emo:'):
            parts = flavor.split(':')
            if len(parts) >= 2 and parts[1] in tts_emotion.PRESETS:
                emo = parts[1]
                try:
                    intensity = float(parts[2]) if len(parts) >= 3 else EMOTION_INTENSITY
                except Exception:
                    intensity = EMOTION_INTENSITY
        fx = tts_emotion.preset_params(emo, intensity) if emo else None
        if fx:
            length_scale = max(0.5, min(2.0, fx['length_scale'] / max(0.5, rate)))
            args = [exe, '--model', model, '--config', cfg, '--output_file', out_path,
                    '--length_scale', '%.3f' % length_scale,
                    '--noise_scale', '%.3f' % fx['noise_scale'],
                    '--noise_w', '%.3f' % fx['noise_w'],
                    '--sentence_silence', '%.3f' % (fx['pause_ms'] / 1000.0)]
        else:
            length_scale = max(0.5, min(2.0, 1.0 / max(0.5, rate)))
            args = [exe, '--model', model, '--config', cfg, '--output_file', out_path,
                    '--length_scale', '%.3f' % length_scale]
        proc = None
        try:
            if cancel is not None and cancel.is_set():
                return False, 'cancel'
            proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.PIPE, creationflags=flags)
            with self._lock:
                self._piper_proc = proc
                self._piper_owner = owner
            try:
                if cancel is not None and cancel.is_set():
                    return False, 'cancel'
                try:
                    proc.stdin.write(text.encode('utf-8'))
                    proc.stdin.close()
                except Exception:
                    pass
                deadline = time.time() + PIPER_TIMEOUT
                err_b = b''
                while True:
                    try:
                        _out, err_b = proc.communicate(timeout=0.15)
                        break
                    except subprocess.TimeoutExpired:
                        if cancel is not None and cancel.is_set():
                            try:
                                proc.kill()
                            except Exception:
                                pass
                            try:
                                proc.communicate(timeout=1.0)
                            except Exception:
                                pass
                            return False, 'cancel'
                        if time.time() > deadline:
                            try:
                                proc.kill()
                            except Exception:
                                pass
                            try:
                                proc.communicate(timeout=1.0)
                            except Exception:
                                pass
                            return False, '增强女声合成超时'
                err = err_b
            except Exception as exc:
                try:
                    if proc is not None and proc.poll() is None:
                        proc.kill()
                except Exception:
                    pass
                return False, str(exc)
            if cancel is not None and cancel.is_set():
                return False, 'cancel'
            if proc.returncode != 0:
                msg = (err or b'').decode('utf-8', 'replace').strip().splitlines()
                return False, '增强女声合成失败' + (('：' + msg[-1][:120]) if msg else '')
            if not os.path.isfile(out_path) or os.path.getsize(out_path) <= 44:
                return False, '增强女声输出为空'
            if fx and (abs(fx['pitch_st']) >= 0.05 or abs(fx['gain_db']) >= 0.05):
                self._apply_piper_fx(out_path, fx['pitch_st'], fx['gain_db'], cancel)
            return True, ''
        except Exception as exc:
            try:
                if proc is not None and proc.poll() is None:
                    proc.kill()
            except Exception:
                pass
            return False, str(exc)
        finally:
            with self._lock:
                if self._piper_proc is proc:
                    self._piper_proc = None
                    self._piper_owner = ''


# ------------------------------------------------------------------ 单例

_ENGINE = None
_ENGINE_LOCK = threading.Lock()


def get_engine():
    global _ENGINE
    if _ENGINE is None:
        with _ENGINE_LOCK:
            if _ENGINE is None:
                _ENGINE = TTSEngine()
    return _ENGINE


# ------------------------------------------------------------------ v6.0 P2-8：音色包状态 / 首次下载

def _voice_names(kind):
    if kind == 'female':
        return 'huayan', 'zh_CN-huayan-medium.onnx'
    return 'chaowen', 'zh_CN-chaowen-medium.onnx'


def _dl_one(urls, dst, label=''):
    """按候选 URL 依次尝试下载到 dst（.part 临时文件 + 原子替换，已存在且足够大则跳过）。"""
    if os.path.isfile(dst) and os.path.getsize(dst) > 4096:
        return True, 'exists'
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + '.part'
    last = ''
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'WenZiQieQie/6.0'})
            with urllib.request.urlopen(req, timeout=25) as resp:
                total = int(resp.headers.get('Content-Length') or 0)
                with _DL_LOCK:
                    _DL_STATE['total'] = _DL_STATE.get('total', 0) + total if total else _DL_STATE.get('total', 0)
                    _DL_STATE['msg'] = '下载 ' + (label or os.path.basename(dst))
                with open(tmp, 'wb') as fh:
                    while True:
                        buf = resp.read(65536)
                        if not buf:
                            break
                        fh.write(buf)
                        with _DL_LOCK:
                            _DL_STATE['done'] = _DL_STATE.get('done', 0) + len(buf)
            if os.path.getsize(tmp) < 1024:
                raise RuntimeError('下载内容为空')
            os.replace(tmp, dst)
            return True, ''
        except Exception as exc:
            last = '%s: %s' % (url.split('/')[2] if '://' in url else url, exc)
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass
    return False, last or '下载失败'


def _fetch_voice_file(kind, dst_dir):
    """下载一种音色的 onnx 与 .onnx.json 到 dst_dir；已有完整文件时直接通过。"""
    key, fname = _voice_names(kind)
    urls = _VOICE_URLS.get(key) or []
    if not urls:
        return False, '未知音色'
    model = os.path.join(dst_dir, fname)
    cfg = os.path.join(dst_dir, fname + '.json')
    ok1, e1 = _dl_one(urls, model, fname)
    if not ok1:
        return False, e1
    ok2, e2 = _dl_one([u + '.json' for u in urls], cfg, fname + '.json')
    if not ok2:
        return False, e2
    return True, ''


def voices_status():
    """精简版/完整版共用的音色资产状态。"""
    eng = get_engine()
    a = eng._piper_assets()
    bundled = {
        'female': os.path.isfile(os.path.join(a['voices'], 'zh_CN-huayan-medium.onnx')),
        'male': os.path.isfile(os.path.join(a['voices'], 'zh_CN-chaowen-medium.onnx')),
    }
    deps = False
    deps_err = ''
    try:
        import tts_male
        deps = bool(tts_male.deps_ready())
        if not deps:
            # v6.36：把缺失的模块名记下来（打包漏依赖时自检/设置页能一眼看出原因，不用猜）
            for _m in ('numpy', 'onnxruntime', 'pypinyin'):
                try:
                    __import__(_m)
                except Exception as _e:
                    deps_err = '%s: %s' % (_m, _e)
                    break
    except Exception as _e:
        deps = False
        deps_err = 'tts_male: %s' % _e
    ready = {
        'female': bool(eng._piper_ready() or os.path.isfile(os.path.join(a['piper'], 'zh_CN-huayan-medium.onnx'))),
        'male': bool(deps and (eng._male_ready() or os.path.isfile(os.path.join(_data_dir(), 'voices_dl', 'zh_CN-chaowen-medium.onnx')))),
    }
    try:
        with _DL_LOCK:
            dl = dict(_DL_STATE)
    except Exception:
        dl = {}
    return {'ok': True, 'bundled': bundled, 'ready': ready, 'deps': deps,
            'depsErr': deps_err, 'downloading': dl}


def download_voices(which='all'):
    """显式下载缺失音色（'female' | 'male' | 'all'）。返回 ok/已就绪/错误信息。"""
    want = []
    if which in ('all', 'both', ''):
        want = ['female', 'male']
    elif which in ('female', 'male'):
        want = [which]
    else:
        return {'ok': False, 'error': '未知音色选项'}
    eng = get_engine()
    res = {}
    with _DL_LOCK:
        if _DL_STATE.get('active'):
            return {'ok': False, 'error': '正在下载中，请稍候', 'downloading': dict(_DL_STATE)}
        _DL_STATE.update({'active': True, 'which': which, 'done': 0, 'total': 0, 'msg': '准备下载'})
    try:
        for kind in want:
            dst = os.path.join(_data_dir(), 'piper') if kind == 'female' else os.path.join(_data_dir(), 'voices_dl')
            ok, err = _fetch_voice_file(kind, dst)
            if ok and kind == 'female':
                try:
                    ok = bool(eng._ensure_piper_deployed())
                    if not ok:
                        err = eng._note or '部署增强女声失败'
                except Exception as exc:
                    ok, err = False, str(exc)
            res[kind] = {'ok': bool(ok), 'error': '' if ok else str(err)}
        all_ok = all(v.get('ok') for v in res.values())
        return {'ok': all_ok, 'result': res, 'status': voices_status()}
    finally:
        with _DL_LOCK:
            _DL_STATE.update({'active': False, 'msg': '完成'})


# 便于 app.py 直接挂到两个窗口桥上的公开函数
def tts_speak(text='', voice='female', engine='system', rate=1.0, emotion=True, start_ms=0):
    try:
        return get_engine().speak(text, voice, engine, rate, emotion, start_ms)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_stop():
    try:
        return get_engine().stop()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_status():
    try:
        return get_engine().status()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_prewarm(voice='female', engine='system'):
    try:
        return get_engine().prewarm(voice, engine)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_prepare(text='', voice='female', engine='system', rate=1.0, emotion=True):
    try:
        return get_engine().prepare(text, voice, engine, rate, emotion)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_pause():
    try:
        return get_engine().pause()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_resume():
    try:
        return get_engine().resume()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_cache_info():
    try:
        info = get_engine().cache_info()
        info['ok'] = True
        return info
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_cache_clear():
    try:
        return get_engine().clear_cache()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_voices_status():
    try:
        return voices_status()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def tts_download_voices(which='all'):
    try:
        return download_voices(which)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


if __name__ == '__main__':
    # 简单命令行自测：python tts_engine.py "[voice] [engine] [text]"
    v = sys.argv[1] if len(sys.argv) > 1 else 'female'
    e = sys.argv[2] if len(sys.argv) > 2 else 'system'
    t = sys.argv[3] if len(sys.argv) > 3 else '你好，这里是文字切切离线语音朗读测试。'
    print('chunks:', split_chunks(t))
    print('speak:', tts_speak(t, v, e))
    while True:
        st = tts_status()
        print('status:', st)
        if not st.get('playing'):
            break
        time.sleep(0.4)
    tts_stop()
    print('cache:', tts_cache_info())