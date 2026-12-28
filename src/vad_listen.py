# -*- coding: utf-8 -*-
"""文字切切 · 轻量 VAD 语音跟读采集（v6.0 P0-1 实验版）

不依赖 numpy / webrtcvad / sounddevice：只用标准库 ctypes 调 winmm waveIn 采 16kHz/16bit/单声道，
按 30ms 帧算 RMS 能量（dBFS），做自适应底噪 + 双门限状态机（说走就走、说停即停）：

  * 底噪 noise_db：不说话时慢速跟随环境（上升慢、下降快），开播前 0.45s 先校准一次；
  * 开口：能量 > noise_db + margin 连续 2 帧（约 60ms）→ speaking=True；
  * 停顿：能量 < noise_db + margin - 3dB 连续 hang_ms（默认 400ms）→ speaking=False；
  * 灵敏度 sens 1..5：margin = 22/18/14/11/8 dB（1 最迟钝、抗噪；5 最灵敏，小声也能触发）。

对外（app.py 桥接）：
  vad_start(sens=3, hang_ms=400) / vad_stop() / vad_status() / vad_release()
"""
import array
import ctypes
import ctypes.wintypes as wt
import math
import threading
import time

IS_WIN = (hasattr(ctypes, 'WinDLL'))

_SR = 16000
_FRAME_SEC = 0.03
_FRAME_BYTES = int(_SR * _FRAME_SEC) * 2      # 960 bytes
_NBUF = 8                                     # 8 帧环形 = 240ms 缓冲
_MARGINS = {1: 22.0, 2: 18.0, 3: 14.0, 4: 11.0, 5: 8.0}

if IS_WIN:
    _winmm = ctypes.WinDLL('winmm')
    _WAVE_FORMAT_PCM = 1
    _CALLBACK_NULL = 0
    _WHDR_DONE = 0x00000001
    _WAVE_MAPPER = 0xFFFFFFFF

    class _WAVEFORMATEX(ctypes.Structure):
        _fields_ = [
            ('wFormatTag', wt.WORD), ('nChannels', wt.WORD), ('nSamplesPerSec', wt.DWORD),
            ('nAvgBytesPerSec', wt.DWORD), ('nBlockAlign', wt.WORD), ('wBitsPerSample', wt.WORD),
            ('cbSize', wt.WORD),
        ]

    class _WAVEHDR(ctypes.Structure):
        _fields_ = [
            ('lpData', ctypes.c_void_p), ('dwBufferLength', wt.DWORD), ('dwBytesRecorded', wt.DWORD),
            ('dwUser', ctypes.c_void_p), ('dwFlags', wt.DWORD), ('dwLoops', wt.DWORD),
            ('lpNext', ctypes.c_void_p), ('reserved', ctypes.c_void_p),
        ]

    class _WAVEINCAPSW(ctypes.Structure):
        _fields_ = [('wMid', wt.WORD), ('wPid', wt.WORD), ('vDriverVersion', wt.DWORD),
                    ('szPname', wt.WCHAR * 32), ('dwFormats', wt.DWORD), ('wChannels', wt.WORD),
                    ('wReserved1', wt.WORD)]

    _winmm.waveInGetNumDevs.argtypes = []
    _winmm.waveInGetNumDevs.restype = wt.UINT
    _winmm.waveInGetDevCapsW.argtypes = [ctypes.c_uint, ctypes.POINTER(_WAVEINCAPSW), wt.UINT]
    _winmm.waveInGetDevCapsW.restype = wt.UINT
    _winmm.waveInOpen.argtypes = [ctypes.POINTER(ctypes.c_void_p), wt.UINT, ctypes.POINTER(_WAVEFORMATEX),
                                  ctypes.c_void_p, ctypes.c_void_p, wt.DWORD]
    _winmm.waveInOpen.restype = wt.UINT
    _winmm.waveInPrepareHeader.argtypes = [ctypes.c_void_p, ctypes.POINTER(_WAVEHDR), wt.UINT]
    _winmm.waveInPrepareHeader.restype = wt.UINT
    _winmm.waveInUnprepareHeader.argtypes = [ctypes.c_void_p, ctypes.POINTER(_WAVEHDR), wt.UINT]
    _winmm.waveInUnprepareHeader.restype = wt.UINT
    _winmm.waveInAddBuffer.argtypes = [ctypes.c_void_p, ctypes.POINTER(_WAVEHDR), wt.UINT]
    _winmm.waveInAddBuffer.restype = wt.UINT
    _winmm.waveInStart.argtypes = [ctypes.c_void_p]
    _winmm.waveInStart.restype = wt.UINT
    _winmm.waveInStop.argtypes = [ctypes.c_void_p]
    _winmm.waveInStop.restype = wt.UINT
    _winmm.waveInReset.argtypes = [ctypes.c_void_p]
    _winmm.waveInReset.restype = wt.UINT
    _winmm.waveInClose.argtypes = [ctypes.c_void_p]
    _winmm.waveInClose.restype = wt.UINT


def mic_count():
    if not IS_WIN:
        return 0
    try:
        return int(_winmm.waveInGetNumDevs())
    except Exception:
        return 0


def mic_name(dev=0):
    if not IS_WIN:
        return ''
    try:
        caps = _WAVEINCAPSW()
        if _winmm.waveInGetDevCapsW(dev, ctypes.byref(caps), ctypes.sizeof(caps)) == 0:
            return str(caps.szPname or '')
    except Exception:
        pass
    return ''


class VadListener(object):
    def __init__(self):
        self._lock = threading.RLock()
        self._running = False
        self._thread = None
        self._h = ctypes.c_void_p() if IS_WIN else None
        self._hdrs = None
        self._bufs = None
        self._stop = threading.Event()
        self._sens = 3
        self._hang_ms = 400.0
        self._noise_db = None
        self._thr_db = -40.0
        self._level_db = -90.0
        self._speaking = False
        self._last_voice_t = 0.0
        self._last_sound_t = 0.0
        self._speech_ms = 0
        self._silent_ms = 0
        self._calib = []
        self._error = ''
        self._device = ''
        self._restarts = 0
        self._calib_frames = 0
        self._t0 = 0.0

    # ------------------------------------------------------------ public
    def start(self, sens=3, hang_ms=400):
        with self._lock:
            try:
                self._sens = max(1, min(5, int(sens or 3)))
            except Exception:
                self._sens = 3
            try:
                self._hang_ms = max(120.0, min(1500.0, float(hang_ms or 400)))
            except Exception:
                self._hang_ms = 400.0
            if self._running:
                self._apply_cfg_locked()
                return {'ok': True, 'listening': True, 'device': self._device, 'already': True}
            if not IS_WIN:
                self._error = '仅支持 Windows 麦克风采集'
                return {'ok': False, 'error': self._error}
            n = mic_count()
            if n <= 0:
                self._error = '没有检测到麦克风设备'
                return {'ok': False, 'error': self._error, 'devices': 0}
            self._device = mic_name(0) or ('麦克风 #0')
            ok, err = self._open_locked()
            if not ok:
                self._error = err
                return {'ok': False, 'error': err}
            self._stop.clear()
            self._running = True
            self._t0 = time.time()
            # 注意：_open_locked() 内部已建好 self._hdrs/self._bufs 并交给驱动；
            # 这里千万不能再把它们重置成空列表（否则缓冲对象被回收 → 驱动写野指针崩溃）
            self._thread = threading.Thread(target=self._loop, name='wzq-vad', daemon=True)
            self._thread.start()
            return {'ok': True, 'listening': True, 'device': self._device}

    def stop(self):
        with self._lock:
            self._running = False
            self._stop.set()
            th = self._thread
            self._thread = None
        if th is not None and th is not threading.current_thread():
            try:
                th.join(timeout=1.5)
            except Exception:
                pass
        with self._lock:
            self._close_locked()
            self._speaking = False
            self._level_db = -90.0
            self._thr_db = -40.0
        return {'ok': True, 'listening': False}

    def status(self):
        with self._lock:
            now = time.time()
            if self._running and self._speaking:
                silent = 0
            else:
                silent = int(max(0.0, (now - self._last_voice_t) * 1000)) if self._last_voice_t else 0
            return {
                'ok': True, 'listening': bool(self._running), 'speaking': bool(self._speaking and self._running),
                'level_db': round(self._level_db, 1), 'noise_db': round(self._noise_db, 1) if self._noise_db is not None else None,
                'thr_db': round(self._thr_db, 1), 'sens': self._sens, 'hang_ms': int(self._hang_ms),
                'speech_ms': int(self._speech_ms), 'silent_ms': int(silent),
                'speech_total_ms': int(self._speech_ms), 'device': self._device, 'error': self._error,
                'restarts': self._restarts, 'calibrating': self._noise_db is None,
            }

    def apply_cfg(self, sens=None, hang_ms=None):
        with self._lock:
            if sens is not None:
                try:
                    self._sens = max(1, min(5, int(sens)))
                except Exception:
                    pass
            if hang_ms is not None:
                try:
                    self._hang_ms = max(120.0, min(1500.0, float(hang_ms)))
                except Exception:
                    pass
            self._apply_cfg_locked()
            return {'ok': True, 'sens': self._sens, 'hang_ms': int(self._hang_ms)}

    # ------------------------------------------------------------ internals
    def _apply_cfg_locked(self):
        base = self._noise_db if self._noise_db is not None else -55.0
        margin = _MARGINS.get(self._sens, 14.0)
        self._thr_db = max(-55.0, base + margin)

    def _open_locked(self):
        self._close_locked()
        self._hdrs = []
        self._bufs = []
        fmt = _WAVEFORMATEX()
        fmt.wFormatTag = _WAVE_FORMAT_PCM
        fmt.nChannels = 1
        fmt.nSamplesPerSec = _SR
        fmt.wBitsPerSample = 16
        fmt.nBlockAlign = 2
        fmt.nAvgBytesPerSec = _SR * 2
        fmt.cbSize = 0
        h = ctypes.c_void_p()
        rc = _winmm.waveInOpen(ctypes.byref(h), _WAVE_MAPPER, ctypes.byref(fmt), None, None, _CALLBACK_NULL)
        if rc != 0:
            return False, '打开麦克风失败（winmm 错误码 %d）' % rc
        self._h = h
        for _ in range(_NBUF):
            buf = ctypes.create_string_buffer(_FRAME_BYTES)
            hdr = _WAVEHDR()
            hdr.lpData = ctypes.cast(buf, ctypes.c_void_p)
            hdr.dwBufferLength = _FRAME_BYTES
            hdr.dwFlags = 0
            hdr.dwBytesRecorded = 0
            rc1 = _winmm.waveInPrepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
            rc2 = _winmm.waveInAddBuffer(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
            if rc1 != 0 or rc2 != 0:
                self._close_locked()
                return False, '准备录音缓冲失败（%d/%d）' % (rc1, rc2)
            self._bufs.append(buf)
            self._hdrs.append(hdr)
        rc = _winmm.waveInStart(h)
        if rc != 0:
            self._close_locked()
            return False, '启动录音失败（winmm 错误码 %d）' % rc
        return True, ''

    def _close_locked(self):
        h = self._h
        if h is not None and IS_WIN:
            try:
                if self._hdrs:
                    _winmm.waveInStop(h)
                    _winmm.waveInReset(h)
                    for hdr in self._hdrs:
                        try:
                            _winmm.waveInUnprepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
                        except Exception:
                            pass
                _winmm.waveInClose(h)
            except Exception:
                pass
        self._h = None if not IS_WIN else ctypes.c_void_p()
        self._hdrs = []
        self._bufs = []

    def _loop(self):
        last_done = time.time()
        while not self._stop.is_set():
            h = self._h
            if h is None or self._hdrs is None:
                break
            did = False
            for i in range(len(self._hdrs)):
                if self._stop.is_set():
                    break
                hdr = self._hdrs[i]
                if hdr.dwFlags & _WHDR_DONE:
                    did = True
                    last_done = time.time()
                    n = int(hdr.dwBytesRecorded)
                    try:
                        raw = ctypes.string_at(hdr.lpData, n) if n > 0 else b''
                    except Exception:
                        raw = b''
                    self._feed(raw)
                    # 重新挂缓冲
                    try:
                        _winmm.waveInUnprepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
                        hdr.dwFlags = 0
                        hdr.dwBytesRecorded = 0
                        hdr.dwBufferLength = _FRAME_BYTES
                        hdr.lpData = ctypes.cast(self._bufs[i], ctypes.c_void_p)
                        _winmm.waveInPrepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
                        _winmm.waveInAddBuffer(h, ctypes.byref(hdr), ctypes.sizeof(hdr))
                    except Exception:
                        pass
            if not did:
                # 采集卡死超过 2.5s：重开一次设备
                if time.time() - last_done > 2.5:
                    with self._lock:
                        if self._stop.is_set():
                            break
                        self._restarts += 1
                        ok, _ = self._open_locked()
                    if ok:
                        last_done = time.time()
                    else:
                        time.sleep(0.3)
                else:
                    time.sleep(0.006)

    def _feed(self, raw):
        if not raw:
            return
        if len(raw) & 1:
            raw = raw[:-1]
        samples = array.array('h')
        samples.frombytes(raw)
        n = len(samples)
        if n <= 0:
            return
        # 去掉直流分量后求 RMS（dBFS）
        mean = sum(samples) / float(n)
        acc = 0.0
        for x in samples:
            d = x - mean
            acc += d * d
        rms = math.sqrt(acc / float(n))
        db = 20.0 * math.log10(max(rms, 1.0) / 32768.0)
        now = time.time()
        with self._lock:
            if not self._running:
                return
            self._level_db = db if self._noise_db is not None else db
            if self._noise_db is None:
                self._calib.append(db)
                self._calib_frames += 1
                if len(self._calib) >= 15:
                    s = sorted(self._calib)
                    self._noise_db = s[len(s) // 2]
                    self._apply_cfg_locked()
                elif self._calib_frames == 1:
                    self._apply_cfg_locked()
                return
            margin = _MARGINS.get(self._sens, 14.0)
            thr = max(-55.0, self._noise_db + margin)
            self._thr_db = thr
            if not self._speaking:
                if db > thr:
                    self._calib.append(db)   # 复用一个滑动小窗判定「连续 2 帧」
                    self._calib = self._calib[-2:]
                    if len(self._calib) >= 2 and self._calib[-1] > thr and self._calib[-2] > thr:
                        self._speaking = True
                        self._speech_ms = 0
                        self._last_voice_t = now
                        self._last_sound_t = now
                else:
                    self._calib = []
                    # 不开口时自适应底噪：往下跟得快，往上跟得慢
                    if db < self._noise_db:
                        self._noise_db += (db - self._noise_db) * 0.12
                    else:
                        self._noise_db += (db - self._noise_db) * 0.02
                    self._silent_ms += int(_FRAME_SEC * 1000)
            else:
                self._speech_ms += int(_FRAME_SEC * 1000)
                if db > thr - 3.0:
                    self._last_sound_t = now
                    self._last_voice_t = now
                else:
                    if (now - self._last_sound_t) * 1000.0 >= self._hang_ms:
                        self._speaking = False
                        self._last_voice_t = now


_LISTENER = None
_LLOCK = threading.Lock()


def get_listener():
    global _LISTENER
    if _LISTENER is None:
        with _LLOCK:
            if _LISTENER is None:
                _LISTENER = VadListener()
    return _LISTENER


def vad_start(sens=3, hang_ms=400):
    try:
        return get_listener().start(sens, hang_ms)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def vad_cfg(sens=3, hang_ms=400):
    try:
        return get_listener().apply_cfg(sens, hang_ms)
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def vad_stop():
    global _LISTENER
    try:
        if _LISTENER is not None:
            return _LISTENER.stop()
        return {'ok': True, 'listening': False}
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}


def vad_status():
    try:
        if _LISTENER is None:
            return {'ok': True, 'listening': False, 'speaking': False, 'level_db': -90.0,
                    'noise_db': None, 'thr_db': -40.0, 'error': '', 'device': '', 'restarts': 0,
                    'speech_ms': 0, 'silent_ms': 0}
        return _LISTENER.status()
    except Exception as exc:
        return {'ok': False, 'error': str(exc), 'listening': False, 'speaking': False}


def vad_release():
    try:
        vad_stop()
    except Exception:
        pass


if __name__ == '__main__':
    import sys
    print('mic_count:', mic_count(), 'name:', mic_name(0))
    dur = float(sys.argv[1]) if len(sys.argv) > 1 else 6.0
    print('start:', vad_start(3, 400))
    t0 = time.time()
    while time.time() - t0 < dur:
        st = vad_status()
        print('%5.0fms level=%6.1f noise=%s thr=%.1f speaking=%s' % (
            (time.time() - t0) * 1000, st.get('level_db', 0),
            ('%.1f' % st['noise_db']) if st.get('noise_db') is not None else 'calib',
            st.get('thr_db', 0), st.get('speaking')))
        time.sleep(0.25)
    vad_stop()