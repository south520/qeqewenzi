# -*- coding: utf-8 -*-
"""
文字切切 · 桌面版外壳
----
把单文件原型（文字切切.html）装进一个原生窗口里，并补上网页拿不到的能力：
  1. 系统原生"打开／另存为"对话框（不再走浏览器下载）
  2. 直接读写 Windows 剪贴板（监听不再需要浏览器授权、不受"页面必须在前台"限制）
  3. 本地持久化（localStorage 在私有模式下也保留，自动保存不会丢）

打包：pyinstaller --noconsole --onefile ...  （见 build.ps1）
"""
import time as _btime
_BOOT_SCRIPT0 = _btime.time()   # v6.36：脚本体开始执行（= PyInstaller 解包已完成）
import base64
import atexit
import ctypes
import ctypes.wintypes as wt
import ipaddress
import json
import os
import queue
import re
import select
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

_T0 = time.time()

import webview

try:
    import tts_engine
except Exception:  # noqa: BLE001
    tts_engine = None
try:
    import vad_listen   # v6.0 P0-1：轻量 VAD 语音跟读（实验）
except Exception:  # noqa: BLE001
    vad_listen = None
try:
    import ai_service   # v6.8：AI 接入（OpenAI 兼容渠道 / 校对 / 规则分析）
except Exception:  # noqa: BLE001
    ai_service = None

APP_VERSION = '6.44 测试版'
APP_DATE = '2027-01-02'
APP_VER_FULL = 'v%s · %s' % (APP_VERSION, APP_DATE)   # 版本口径：版本号 + 日期
APP_TITLE = '文字切切 %s' % APP_VER_FULL

# ---------------------------------------------------------------- 启动画面
# exe/onedir 双击后，WebView2 初始化要 ~2.5 秒才有窗口；这段时间用一张原生小窗
# 顶上（宣纸底＋水墨标），窗口一出来就收掉。独立线程跑消息循环，主线程被占住也不影响它重绘。
_splash_hwnd = 0


def _start_splash():
    try:
        threading.Thread(target=_splash_thread, daemon=True).start()
    except Exception:  # noqa: BLE001
        pass


def _splash_thread():
    global _splash_hwnd
    try:
        from ctypes import wintypes as wt

        u = ctypes.windll.user32
        g = ctypes.windll.gdi32

        bmp_path = res_path(os.path.join('assets', 'splash.bmp'))
        if not os.path.exists(bmp_path):
            return

        u.LoadImageW.restype = wt.HANDLE
        u.LoadImageW.argtypes = [wt.HINSTANCE, wt.LPCWSTR, ctypes.c_uint,
                                 ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        hbmp = u.LoadImageW(None, bmp_path, 0, 0, 0, 0x0010 | 0x2000)
        if not hbmp:
            return

        class BITMAP(ctypes.Structure):
            _fields_ = [('bmType', wt.LONG), ('bmWidth', wt.LONG), ('bmHeight', wt.LONG),
                        ('bmWidthBytes', wt.LONG), ('bmPlanes', wt.WORD),
                        ('bmBitsPixel', wt.WORD), ('bmBits', ctypes.c_void_p)]

        bm = BITMAP()
        g.GetObjectW.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_void_p]
        g.GetObjectW.restype = ctypes.c_int
        g.GetObjectW(hbmp, ctypes.sizeof(BITMAP), ctypes.byref(bm))
        w, h = int(bm.bmWidth), int(bm.bmHeight)
        if w <= 0 or h <= 0:
            return

        WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wt.HWND, ctypes.c_uint,
                                     ctypes.c_size_t, ctypes.c_ssize_t)

        class WNDCLASSW(ctypes.Structure):
            _fields_ = [('style', ctypes.c_uint), ('lpfnWndProc', WNDPROC),
                        ('cbClsExtra', ctypes.c_int), ('cbWndExtra', ctypes.c_int),
                        ('hInstance', wt.HINSTANCE), ('hIcon', wt.HICON),
                        ('hCursor', wt.HANDLE), ('hbrBackground', wt.HBRUSH),
                        ('lpszMenuName', wt.LPCWSTR), ('lpszClassName', wt.LPCWSTR)]

        class PAINTSTRUCT(ctypes.Structure):
            _fields_ = [('hdc', wt.HDC), ('fErase', wt.BOOL), ('rcPaint', wt.RECT),
                        ('fRestore', wt.BOOL), ('fIncUpdate', wt.BOOL),
                        ('rgbReserved', ctypes.c_byte * 32)]

        def wndproc(hwnd, msg, wp, lp):
            try:
                return _splash_wndproc(hwnd, msg, wp, lp)
            except Exception:  # noqa: BLE001
                return 0

        def _splash_wndproc(hwnd, msg, wp, lp):
            if msg == 0x000F:            # WM_PAINT
                ps = PAINTSTRUCT()
                hdc = u.BeginPaint(hwnd, ctypes.byref(ps))
                if hdc:
                    mdc = 0
                    try:
                        mdc = g.CreateCompatibleDC(hdc)
                        if mdc:
                            g.SelectObject(mdc, ctypes.c_void_p(hbmp))
                            g.BitBlt(hdc, 0, 0, w, h, mdc, 0, 0, 0x00CC0020)
                    finally:
                        # 必须把 EndPaint 走完，否则更新区一直无效 → 会无限重绘把 CPU 打满
                        u.EndPaint(hwnd, ctypes.byref(ps))
                        if mdc:
                            try:
                                g.DeleteDC(mdc)
                            except Exception:  # noqa: BLE001
                                pass
                return 0
            if msg == 0x0014:            # WM_ERASEBKGND：底图自己铺满，不必再擦
                return 1
            if msg == 0x0002:            # WM_DESTROY
                u.PostQuitMessage(0)
                return 0
            return u.DefWindowProcW(hwnd, msg, wp, lp)

        proc = WNDPROC(wndproc)
        hinst = ctypes.windll.kernel32.GetModuleHandleW(None)
        cls_name = 'WWWSplashWnd'
        wc = WNDCLASSW()
        wc.lpfnWndProc = proc
        wc.hInstance = hinst
        wc.hbrBackground = None
        wc.lpszClassName = cls_name
        u.RegisterClassW(ctypes.byref(wc))

        # 64 位：句柄返回值和参数必须显式声明，否则指针被截断，窗口建不出来
        u.CreateWindowExW.restype = wt.HWND
        u.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                                      ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                      wt.HWND, wt.HMENU, wt.HINSTANCE, ctypes.c_void_p]
        u.BeginPaint.restype = wt.HDC
        u.BeginPaint.argtypes = [wt.HWND, ctypes.c_void_p]
        u.EndPaint.argtypes = [wt.HWND, ctypes.c_void_p]
        u.DefWindowProcW.restype = ctypes.c_ssize_t
        u.DefWindowProcW.argtypes = [wt.HWND, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
        u.GetMessageW.restype = ctypes.c_int
        u.PostMessageW.argtypes = [wt.HWND, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
        u.UpdateWindow.argtypes = [wt.HWND]
        g.GetObjectW.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_void_p]
        g.GetObjectW.restype = ctypes.c_int
        g.CreateCompatibleDC.restype = wt.HDC
        g.CreateCompatibleDC.argtypes = [wt.HDC]
        g.SelectObject.restype = wt.HGDIOBJ
        g.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
        g.BitBlt.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                             wt.HDC, ctypes.c_int, ctypes.c_int, wt.DWORD]
        g.DeleteDC.restype = wt.BOOL
        g.DeleteDC.argtypes = [wt.HDC]
        u.DispatchMessageW.argtypes = [ctypes.c_void_p]

        # 启动窗尺寸＝底图尺寸（就是主窗口客户区），居中；交接时两边完全对齐
        sw = u.GetSystemMetrics(0)
        sh = u.GetSystemMetrics(1)
        ww = min(w, sw - 40)
        wh = min(h, sh - 80)
        hwnd = u.CreateWindowExW(0x00000008 | 0x00000080, cls_name, '文字切切',
                                 0x80000000, (sw - ww) // 2, (sh - wh) // 2, ww, wh,
                                 None, None, hinst, None)
        if not hwnd:
            return
        # 圆角卡片：用系统区域直接裁掉四角，比画一张带透明通道的图划算
        g.CreateRoundRectRgn.restype = wt.HANDLE
        g.CreateRoundRectRgn.argtypes = [ctypes.c_int] * 6
        u.SetWindowRgn.argtypes = [wt.HWND, wt.HANDLE, wt.BOOL]
        rgn = g.CreateRoundRectRgn(0, 0, ww + 1, wh + 1, 18, 18)
        if rgn:
            u.SetWindowRgn(hwnd, rgn, True)   # 成功后区域归系统所有，不要再删
        _splash_hwnd = hwnd
        u.ShowWindow(hwnd, 5)
        u.UpdateWindow(hwnd)
        # 不做"总在最前"，但开局把它提到前台，别被资源管理器挡着；
        # 主窗口一出现自然会盖在它上面，绝不会出现"界面出来了启动页还压着"
        try:
            u.SetForegroundWindow.argtypes = [wt.HWND]
            u.SetForegroundWindow(hwnd)
        except Exception:  # noqa: BLE001
            pass

        msg = wt.MSG()
        while u.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            u.TranslateMessage(ctypes.byref(msg))
            u.DispatchMessageW(ctypes.byref(msg))
    except Exception:  # noqa: BLE001
        pass


def _slog(msg):
    try:
        with open(os.path.join(os.environ.get('TEMP', '.'), 'ww_splash.log'), 'a',
                  encoding='utf-8') as f:
            f.write('%.2f %s\n' % (time.time() - _T0, msg))
    except Exception:  # noqa: BLE001
        pass


def _splash_close():
    global _splash_hwnd
    hwnd, _splash_hwnd = _splash_hwnd, 0
    _slog('close hwnd=%s' % hwnd)
    if hwnd:
        try:
            ctypes.windll.user32.PostMessageW(hwnd, 0x0010, 0, 0)   # WM_CLOSE
        except Exception:  # noqa: BLE001
            pass
        # 兜底：万一消息没被派发（老机器上线程被卡），0.7 秒后直接把窗藏掉，
        # 不能再让"正在启动…"压在能用的界面上
        def _force():
            try:
                u = ctypes.windll.user32
                u.IsWindow.argtypes = [ctypes.c_void_p]
                u.IsWindow.restype = wt.BOOL
                u.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
                if u.IsWindow(ctypes.c_void_p(hwnd)):
                    _slog('force hide splash')
                    u.ShowWindow(ctypes.c_void_p(hwnd), 0)          # SW_HIDE
                    u.PostMessageW(hwnd, 0x0010, 0, 0)
            except Exception:  # noqa: BLE001
                pass
        threading.Timer(0.7, _force).start()


def _splash_untop():
    """启动窗不再压在最上面：主界面出来后用户点到主窗口就能盖过它"""
    hwnd = _splash_hwnd
    if not hwnd:
        return
    try:
        u = ctypes.windll.user32
        u.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        u.SetWindowPos(ctypes.c_void_p(hwnd), ctypes.c_void_p(-2), 0, 0, 0, 0,
                       0x0001 | 0x0002 | 0x0010)   # HWND_NOTOPMOST, NOSIZE|NOMOVE|NOACTIVATE
    except Exception:  # noqa: BLE001
        pass


def _main_painted(hwnd):
    """主窗口是不是已经画出内容了：抽点采样客户区像素。
    WebView2 还没初始化完时整块是纯黑（RGB 全 0），页面一画出来就会有点亮的像素
    （宣纸启动页、白卡片、文字都会亮）。比 loaded 事件可靠，也不依赖 JS 桥接。"""
    try:
        u = ctypes.windll.user32
        g = ctypes.windll.gdi32
        rc = wt.RECT()
        u.GetClientRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(wt.RECT)]
        if not u.GetClientRect(ctypes.c_void_p(hwnd), ctypes.byref(rc)):
            return False
        cw, ch = int(rc.right - rc.left), int(rc.bottom - rc.top)
        if cw < 40 or ch < 40:
            return False
        u.GetDC.restype = wt.HDC
        u.GetDC.argtypes = [ctypes.c_void_p]
        u.ReleaseDC.argtypes = [ctypes.c_void_p, wt.HDC]
        g.GetPixel.restype = wt.DWORD
        g.GetPixel.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int]
        hdc = u.GetDC(ctypes.c_void_p(hwnd))
        if not hdc:
            return False
        hits = 0
        try:
            sx = max(24, cw // 26)
            sy = max(24, ch // 16)
            y = sy // 2
            while y < ch and hits < 6:
                x = sx // 2
                while x < cw and hits < 6:
                    c = g.GetPixel(hdc, x, y)
                    r, gg, b = c & 0xFF, (c >> 8) & 0xFF, (c >> 16) & 0xFF
                    if r + gg + b > 90:       # 纯黑是 0；#0b0f14 才 46，不算
                        hits += 1
                    x += sx
                y += sy
        finally:
            u.ReleaseDC(ctypes.c_void_p(hwnd), hdc)
        return hits >= 3
    except Exception:  # noqa: BLE001
        return False


def _splash_watchdog():
    """主窗口一出来就在旁边盯着：页面真画出东西了才收启动窗。
    - 启动窗只待到自己被画面取代为止，不会盖在能用的界面上；
    - 判断"画出来了"靠采样主窗口像素，不依赖 JS 桥接或 loaded 事件（这俩在老机器上会迟到）；
    - 从线程启动算起的墙钟时间超了就直接收窗：以前按循环次数算，实际拖到 22 秒，
      现在改成 deadline，最迟 9 秒一定收。"""
    try:
        u = ctypes.windll.user32
        u.FindWindowW.restype = ctypes.c_void_p
        u.FindWindowW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        u.IsWindowVisible.restype = wt.BOOL
        u.IsWindowVisible.argtypes = [ctypes.c_void_p]
        t0 = time.time()
        deadline = t0 + 9.0
        found = 0
        while time.time() < deadline:
            if not _splash_hwnd:
                time.sleep(0.08)
                continue
            hwnd = u.FindWindowW(None, APP_TITLE)
            if hwnd and u.IsWindowVisible(hwnd):
                found += 1
                if _main_painted(hwnd):
                    _slog('watchdog: page painted at %.1fs, closing splash' % (time.time() - t0))
                    _splash_untop()
                    _splash_close()
                    return
                if found in (1, 25, 60):
                    _slog('watchdog: window visible, page not painted yet (%.1fs)' % (time.time() - t0))
            else:
                found = 0
            time.sleep(0.08)
        _slog('watchdog: %.1fs deadline, closing splash' % (time.time() - t0))
        _splash_untop()
        _splash_close()
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------- 单实例
# 关窗口只是收进托盘，进程还活着；用户再双击图标就会叠出第二个实例，
# 而所有实例共用同一个 WebView2 数据目录（%APPDATA%\pywebview\EBWebView），
# 互相抢锁 → 启动窗干等 20 秒、界面一卡一卡。这里用命名互斥量兜住：
# 已经有实例就把它唤到前台，自己立刻退出。
_MUTEX = None


def _find_app_window_titles():
    """v6.25：枚举顶层窗口，返回所有标题以「文字切切」开头的 (hwnd, title)。
    旧版本的标题带旧版本号，只按当前完整 APP_TITLE 找会漏掉旧版窗口。"""
    out = []
    try:
        u = ctypes.windll.user32
        WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
        u.GetWindowTextLengthW.argtypes = [wt.HWND]
        u.GetWindowTextLengthW.restype = ctypes.c_int
        u.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.EnumWindows.argtypes = [WNDENUMPROC, wt.LPARAM]
        u.EnumWindows.restype = wt.BOOL

        def _cb(hwnd, _lp):
            try:
                n = u.GetWindowTextLengthW(hwnd)
                if n > 0:
                    buf = ctypes.create_unicode_buffer(n + 1)
                    u.GetWindowTextW(hwnd, buf, n + 1)
                    t = buf.value or ''
                    if t.startswith('文字切切'):
                        out.append((int(hwnd or 0), t))
            except Exception:  # noqa: BLE001
                pass
            return True

        u.EnumWindows(WNDENUMPROC(_cb), 0)
    except Exception:  # noqa: BLE001
        pass
    return out


def _show_foreground(hwnd):
    try:
        u = ctypes.windll.user32
        u.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
        u.SetForegroundWindow.argtypes = [ctypes.c_void_p]
        u.ShowWindow(ctypes.c_void_p(hwnd), 5)      # SW_SHOW（从托盘藏起来的状态恢复）
        u.ShowWindow(ctypes.c_void_p(hwnd), 9)      # SW_RESTORE
        u.SetForegroundWindow(ctypes.c_void_p(hwnd))
    except Exception:  # noqa: BLE001
        pass


def _activate_existing(wait_s=4.0):
    """把已经在跑的那个实例叫到前台（它可能收在托盘里）。
    v6.25：返回被叫出的窗口标题；优先当前版本标题，找不到则兼容旧版本窗口标题。"""
    try:
        u = ctypes.windll.user32
        u.FindWindowW.restype = ctypes.c_void_p
        u.FindWindowW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        t0 = time.time()
        while time.time() - t0 < wait_s:
            hwnd = u.FindWindowW(None, APP_TITLE)
            if hwnd:
                _show_foreground(hwnd)
                return APP_TITLE
            for h, title in _find_app_window_titles():
                # 旧版主窗口标题形如「文字切切 v6.24 测试版 · 2026-12-30」；跳过启动小窗/提示框
                if h and title.startswith('文字切切') and ' v' in title:
                    _show_foreground(h)
                    return title
            time.sleep(0.12)
    except Exception:  # noqa: BLE001
        pass
    return ''


def _single_instance():
    """True＝可以继续启动；False＝已有实例，本进程该退出了。"""
    global _MUTEX
    try:
        k32 = ctypes.windll.kernel32
        k32.CreateMutexW.restype = wt.HANDLE
        k32.CreateMutexW.argtypes = [ctypes.c_void_p, wt.BOOL, wt.LPCWSTR]
        _MUTEX = k32.CreateMutexW(None, False, 'Local\\WenZiQieQie_2F1A')
        if k32.GetLastError() == 183:          # ERROR_ALREADY_EXISTS
            existing = _activate_existing()
            try:
                if existing and existing != APP_TITLE:
                    # v6.25：旧版本还在运行（含收在托盘）：把旧窗口叫出来后明确说明，
                    # 避免用户以为打开的是新版，却看到旧版界面。
                    ctypes.windll.user32.MessageBoxW(
                        None,
                        '检测到旧版本仍在运行：\n%s\n\n新旧版本共用运行环境，旧版未退出时容易看到旧版界面。\n'
                        '请先在右下角托盘图标上右键退出旧版，再重新打开本新版。\n\n当前新版：%s' % (existing, APP_TITLE),
                        '文字切切', 0x00000040)
                elif not existing:
                    ctypes.windll.user32.MessageBoxW(
                        None,
                        '文字切切已经在运行了（可能收在托盘里）。\n'
                        '按 Ctrl+Alt+W 可以把它叫出来。',
                        '文字切切', 0x00000040)
            except Exception:  # noqa: BLE001
                pass
            return False
        return True
    except Exception:  # noqa: BLE001
        return True


CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002


# ---------------------------------------------------------------- 退出清理（v3.1）
# WebView2 是独立进程：主进程被强杀（或关窗走了非正常路径）时它们会留成孤儿，
# 占着 EBWebView 配置目录。下次启动就会卡在「正在启动…」——所以退出时顺手带走。
class _PE32(ctypes.Structure):
    _fields_ = [('dwSize', wt.DWORD), ('cntUsage', wt.DWORD), ('th32ProcessID', wt.DWORD),
                ('th32DefaultHeapID', ctypes.c_void_p), ('th32ModuleID', wt.DWORD),
                ('cntThreads', wt.DWORD), ('th32ParentProcessID', wt.DWORD),
                ('pcPriClassBase', ctypes.c_long), ('dwFlags', wt.DWORD),
                ('szExeFile', ctypes.c_wchar * 260)]


def _snapshot():
    """一次 Toolhelp 快照：[(pid, ppid, exe)]。整表只要一次，别反复开快照。"""
    out = []
    try:
        k32 = ctypes.windll.kernel32
        k32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
        k32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
        k32.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
        k32.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        snap = k32.CreateToolhelp32Snapshot(0x00000002, 0)     # TH32CS_SNAPPROCESS
        if not snap or int(snap) == -1:
            return out
        ent = _PE32()
        ent.dwSize = ctypes.sizeof(_PE32)
        ok = k32.Process32FirstW(ctypes.c_void_p(snap), ctypes.byref(ent))
        while ok:
            out.append((int(ent.th32ProcessID), int(ent.th32ParentProcessID), str(ent.szExeFile)))
            ok = k32.Process32NextW(ctypes.c_void_p(snap), ctypes.byref(ent))
        k32.CloseHandle(ctypes.c_void_p(snap))
    except Exception:  # noqa: BLE001
        pass
    return out


def _child_procs(ppid):
    """父进程是 ppid 的进程列表 [(pid, exe)]。"""
    return [(pid, exe) for pid, pp, exe in _snapshot() if pp == int(ppid)]


def _term(pid):
    try:
        h = ctypes.windll.kernel32.OpenProcess(0x0001, False, pid)     # PROCESS_TERMINATE
        if h:
            ctypes.windll.kernel32.TerminateProcess(ctypes.c_void_p(h), 1)
            ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(h))
            return True
    except Exception:  # noqa: BLE001
        pass
    return False


def _self_ancestor_pids(ents=None):
    """自身及祖先 PID 集合。PyInstaller --onefile 会先起一个同名的引导父进程再拉起
    Python 子进程；清理旧进程时必须放过这个父进程，否则会把自己的引导器杀掉。"""
    protect = {os.getpid()}
    try:
        ents = ents if ents is not None else _snapshot()
        parent = {pid: pp for pid, pp, _exe in ents}
        cur = os.getpid()
        for _ in range(12):
            pp = parent.get(cur, 0)
            if not pp or pp in protect:
                break
            protect.add(pp)
            cur = pp
    except Exception:  # noqa: BLE001
        pass
    return protect


def _reap_stale_hosts():
    """启动前清掉同一应用遗留的其他宿主/子进程（v6.25：跨版本也清）。
    场景：旧版主程序被强杀后，旧版提词/时间码浮窗进程可能还活着并占着内置网页服务
    42001 端口，导致新版启动时读到旧版 _MEIPASS 里的旧页面。只在拿到单实例锁后调用，
    此时不存在正常运行的旧版主实例；开发态（python.exe）不碰，免得误杀别的 python。"""
    if not getattr(sys, 'frozen', False):
        return 0
    ents = _snapshot()
    protect = _self_ancestor_pids(ents)
    killed = 0
    for pid, _pp, exe in ents:
        name = exe.lower()
        if pid not in protect and name.startswith('文字切切') and name.endswith('.exe') and _term(pid):
            killed += 1
    if killed:
        _slog('start: reaped %d stale app process(es)' % killed)
    return killed


def _port_listening(port):
    """127.0.0.1:port 是否有服务在监听或占用。
    Windows 下对未监听端口做 connect_ex 会超时（返回 10035）而不是立即 refused，
    不能只靠连接测试区分；这里优先看 netstat LISTENING，再用试绑定兜底。"""
    try:
        if _tcp_listener_pids(port):
            return True
    except Exception:  # noqa: BLE001
        pass
    s = None
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(('127.0.0.1', int(port)))
        return False
    except OSError:
        return True
    except Exception:  # noqa: BLE001
        return False
    finally:
        try:
            if s is not None:
                s.close()
        except Exception:  # noqa: BLE001
            pass


def _wait_port_free(port=42001, timeout=4.0):
    """等内置网页服务端口空出来（旧进程退出需要一点时间）。"""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if not _port_listening(port):
            return True
        time.sleep(0.15)
    return not _port_listening(port)


def _tcp_listener_pids_netstat(port):
    out = set()
    try:
        raw = subprocess.check_output(
            ['netstat', '-ano'], stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        txt = raw.decode('mbcs' if sys.platform == 'win32' else 'utf-8', 'ignore')
        for line in txt.splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[0].upper().startswith('TCP') and parts[3].upper() == 'LISTENING':
                if parts[1].endswith(':%d' % int(port)) and parts[4].isdigit():
                    out.add(int(parts[4]))
    except Exception:  # noqa: BLE001
        pass
    return out


def _tcp_listener_pids_api(port):
    """v6.36：直接读系统 TCP 监听表（iphlpapi!GetExtendedTcpTable），不拉起 netstat 子进程。
    返回 set[int]；当前平台/接口不可用时返回 None（调用方退回 netstat）。"""
    if sys.platform != 'win32':
        return None
    import ctypes
    from ctypes import wintypes
    try:
        iphlpapi = ctypes.WinDLL('iphlpapi')
    except Exception:  # noqa: BLE001
        return None
    AF_INET, AF_INET6 = 2, 23
    TCP_TABLE_OWNER_PID_LISTENER = 3

    class _ROW4(ctypes.Structure):
        _fields_ = [('dwState', wintypes.DWORD), ('dwLocalAddr', wintypes.DWORD),
                    ('dwLocalPort', wintypes.DWORD), ('dwRemoteAddr', wintypes.DWORD),
                    ('dwRemotePort', wintypes.DWORD), ('dwOwningPid', wintypes.DWORD)]

    class _ROW6(ctypes.Structure):
        _fields_ = [('ucLocalAddr', ctypes.c_ubyte * 16), ('dwLocalScopeId', wintypes.DWORD),
                    ('dwLocalPort', wintypes.DWORD), ('ucRemoteAddr', ctypes.c_ubyte * 16),
                    ('dwRemoteScopeId', wintypes.DWORD), ('dwRemotePort', wintypes.DWORD),
                    ('dwState', wintypes.DWORD), ('dwOwningPid', wintypes.DWORD)]

    out = set()
    for af, rowcls in ((AF_INET, _ROW4), (AF_INET6, _ROW6)):
        size = wintypes.DWORD(0)
        buf = None
        rc = -1
        for _ in range(4):
            rc = iphlpapi.GetExtendedTcpTable(buf, ctypes.byref(size), False, af,
                                              TCP_TABLE_OWNER_PID_LISTENER, 0)
            if rc == 0:
                break
            if rc == 122:  # ERROR_INSUFFICIENT_BUFFER
                if not size.value:
                    buf = None
                    break
                buf = ctypes.create_string_buffer(size.value)
                continue
            buf = None
            break
        if rc != 0 or not buf:
            if af == AF_INET and rc not in (0, 122):
                return None
            continue
        n = ctypes.cast(buf, ctypes.POINTER(wintypes.DWORD))[0]
        off = ctypes.sizeof(wintypes.DWORD)
        stride = ctypes.sizeof(rowcls)
        raw = buf.raw
        for i in range(int(n)):
            s = off + i * stride
            if s + stride > len(raw):
                break
            row = rowcls.from_buffer_copy(raw[s:s + stride])
            lp = int(row.dwLocalPort) & 0xFFFF
            p = ((lp & 0xFF) << 8) | ((lp >> 8) & 0xFF)   # 端口在结构里是网络字节序
            if p == int(port):
                out.add(int(row.dwOwningPid))
    return out


def _tcp_listener_pids(port):
    """找监听指定端口的 PID；优先走系统 API（快），失败退回 netstat（仅用于诊断/兜底）。"""
    try:
        pids = _tcp_listener_pids_api(int(port))
        if pids is not None:
            return pids
    except Exception:  # noqa: BLE001
        pass
    return _tcp_listener_pids_netstat(port)


def _clear_legacy_port(port=42001, timeout=4.0):
    """v6.25：启动前确保主窗口要用的 42001 端口真的属于本进程。
    若仍被占着，再兜底结束占端口的同应用进程（含改了名的旧版 exe），然后等端口释放。"""
    if not _port_listening(port):
        return True
    try:
        ents = _snapshot()
        snaps = {pid: (exe or '') for pid, _pp, exe in ents}
        protect = _self_ancestor_pids(ents)
        for pid in _tcp_listener_pids(port):
            exe = (snaps.get(pid) or '').lower()
            if pid not in protect and exe.startswith('文字切切'):
                if _term(pid):
                    _slog('port %d: killed legacy listener pid=%d exe=%s' % (port, pid, exe))
    except Exception:  # noqa: BLE001
        pass
    return _wait_port_free(port, timeout)


def _reap_orphan_webviews(names=('msedgewebview2.exe',)):
    """启动前的兜底清扫：上一次被强杀留下的 WebView2 孤儿（父进程已经不在了）。
    只动"整条父链都死了"的进程，别人家还在跑的 WebView2 一根寒毛都不碰。"""
    ents = _snapshot()
    if not ents:
        return 0
    alive = set(pid for pid, _pp, _exe in ents)
    parent = {pid: pp for pid, pp, _exe in ents}
    names = tuple(n.lower() for n in names)
    killed = 0
    for pid, ppid, exe in ents:
        if exe.lower() not in names or pid == os.getpid():
            continue
        # 往上追父链：只要有一个祖先还活着，就说明是别人家正常跑的，别碰
        cur, hops, linked = ppid, 0, False
        while cur and hops < 6:
            if cur in alive and cur != pid:
                linked = True
                break
            cur = parent.get(cur, 0)
            hops += 1
        if not linked and _term(pid):
            killed += 1
    if killed:
        _slog('start: reaped %d orphan webview process(es)' % killed)
    return killed


def _kill_children(names=('msedgewebview2.exe',), depth=3):
    """按进程树往下杀指定名字的子进程（WebView2 是三层：browser → gpu/renderer）。"""
    names = tuple(n.lower() for n in names)
    killed, frontier = 0, [os.getpid()]
    for _ in range(depth):
        nxt = []
        for pp in frontier:
            for pid, exe in _child_procs(pp):
                if exe.lower() in names and _term(pid):
                    killed += 1
                nxt.append(pid)
        frontier = nxt
    if killed:
        _slog('exit: killed %d webview child process(es)' % killed)
    return killed


def _data_dir() -> str:
    """%APPDATA%\\文字切切\\：配置、提词状态、标签稿子都在这一个目录下。"""
    base = os.environ.get('APPDATA') or os.path.expanduser('~')
    d = os.path.join(base, '文字切切')
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:  # noqa: BLE001
        pass
    return d


def _main_profile_dir() -> str:
    """v6.25：主窗口专用的 WebView2 数据目录（不再和 pywebview 其他程序共用 EBWebView）。"""
    return os.path.join(_data_dir(), 'main_profile')


def _prepare_main_profile() -> str:
    """v6.25：为主窗口准备独立 WebView2 配置目录，并一次性迁移旧版 localStorage。
    页面仍固定在 127.0.0.1:42001（origin 不变），所以只把旧目录的 Local Storage 搬过来，
    快捷键、规则库、发言人白名单、新手引导标记等本地设置都能接着用；不搬缓存/锁/日志。"""
    dst = _main_profile_dir()
    try:
        os.makedirs(dst, exist_ok=True)
    except Exception:  # noqa: BLE001
        pass
    legacy = os.path.join(os.environ.get('APPDATA') or os.path.expanduser('~'),
                          'pywebview', 'EBWebView')
    # WebView2 在 UserDataFolder(即 storage_path) 下再建一层 EBWebView 子目录，
    # 所以真实数据目录是 main_profile\EBWebView\Default\Local Storage。
    dst_eb = os.path.join(dst, 'EBWebView')
    src_ls = os.path.join(legacy, 'Default', 'Local Storage')
    dst_ls = os.path.join(dst_eb, 'Default', 'Local Storage')
    if not os.path.isdir(dst_ls) and os.path.isdir(src_ls):
        tmp_ls = dst_ls + '.migrating'
        try:
            os.makedirs(os.path.dirname(dst_ls), exist_ok=True)
            shutil.rmtree(tmp_ls, ignore_errors=True)
            shutil.copytree(src_ls, tmp_ls,
                            ignore=shutil.ignore_patterns('LOCK', 'LOCK-*', 'LOG', 'LOG.old'))
            if os.path.isdir(dst_ls):
                shutil.rmtree(dst_ls, ignore_errors=True)
            os.replace(tmp_ls, dst_ls)
            src_state = os.path.join(legacy, 'Local State')
            dst_state = os.path.join(dst_eb, 'Local State')
            if os.path.isfile(src_state) and not os.path.exists(dst_state):
                shutil.copy2(src_state, dst_state)
            _slog('main_profile: migrated legacy localStorage -> %s' % dst_ls)
        except Exception as exc:  # noqa: BLE001
            _slog('main_profile migrate !! %r' % (exc,))
            try:
                shutil.rmtree(tmp_ls, ignore_errors=True)
            except Exception:  # noqa: BLE001
                pass
    return dst


DOC_HIST_KEEP = 5          # 结束记录只留最近 5 次，更早的自动清掉


def _archive_docs() -> int:
    """退出时把标签记录整体挪进 docs\\_hist\\<时间戳>\\，下次启动就是干净的。

    不是删掉：真要看旧稿，去那个文件夹拿回来就行（默认留最近 5 次）。
    返回挪走的文件数。
    """
    try:
        d = os.path.join(_data_dir(), 'docs')
        if not os.path.isdir(d):
            return 0
        files = [f for f in os.listdir(d) if f.lower().endswith('.json') and not f.startswith('_')]
        if not files:
            return 0
        hist = os.path.join(d, '_hist')
        os.makedirs(hist, exist_ok=True)
        stamp = time.strftime('%Y%m%d-%H%M%S')
        box = os.path.join(hist, stamp)
        n = 1
        while os.path.exists(box):
            n += 1
            box = os.path.join(hist, '%s_%d' % (stamp, n))
        os.makedirs(box, exist_ok=True)
        moved = 0
        for f in files:
            try:
                os.replace(os.path.join(d, f), os.path.join(box, f))
                moved += 1
            except Exception:  # noqa: BLE001
                pass
        # 只留最近几次，防止 _hist 越攒越大
        try:
            subs = sorted([x for x in os.listdir(hist) if os.path.isdir(os.path.join(hist, x))])
            while len(subs) > DOC_HIST_KEEP:
                old = os.path.join(hist, subs.pop(0))
                shutil.rmtree(old, ignore_errors=True)
        except Exception:  # noqa: BLE001
            pass
        _slog('exit: archived %d doc file(s) -> %s' % (moved, box))
        return moved
    except Exception as exc:  # noqa: BLE001
        _slog('archive_docs !! %r' % (exc,))
        return 0


def _cleanup_stale_mei(max_age_s=1800):
    """清理历次被强杀/异常退出后残留在 %TEMP% 的 PyInstaller _MEIxxxxx 解压目录。

    只处理超过 max_age_s（默认 30 分钟）的目录；当前进程自己的 sys._MEIPASS 一定跳过。
    先 os.rename 改名为 .ww_del_<pid>，改不动就说明正被运行中的程序占用，直接跳过；
    改名成功后再删，既能清掉「早期解压失败只解出一半 DLL」的残目录，也不会误伤运行中的实例。
    """
    try:
        tmp = os.environ.get('TEMP') or os.environ.get('TMP') or ''
        if not tmp or not os.path.isdir(tmp):
            return 0
        cur = ''
        try:
            cur = os.path.abspath(getattr(sys, '_MEIPASS', '') or '').lower()
        except Exception:  # noqa: BLE001
            cur = ''
        now = time.time()
        freed = 0
        removed = 0
        for name in os.listdir(tmp):
            if not re.match(r'^_MEI[0-9a-fA-F]{5,16}$', name):
                continue
            p = os.path.join(tmp, name)
            try:
                if cur and os.path.abspath(p).lower() == cur:
                    continue
                if not os.path.isdir(p):
                    continue
                if now - os.path.getmtime(p) < max_age_s:
                    continue
                for root, _dirs, files in os.walk(p):
                    for fn in files:
                        try:
                            freed += os.path.getsize(os.path.join(root, fn))
                        except OSError:
                            pass
                tomb = p + '.ww_del_' + str(os.getpid())
                try:
                    os.rename(p, tomb)
                except OSError:
                    continue          # 仍被占用：留着，下次启动再试
                shutil.rmtree(tomb, ignore_errors=True)
                if not os.path.exists(tomb):
                    removed += 1
            except Exception:  # noqa: BLE001
                continue
        if removed:
            _slog('cleaned %d stale _MEI dir(s), freed %.1f MB' % (removed, freed / 1048576.0))
        return removed
    except Exception:  # noqa: BLE001
        return 0


def _safe_exit(code=0):
    """正常/异常退出都走这里：先把标签记录归档，再带走子进程，最后硬退。"""
    try:
        if not os.environ.get('WWW_KEEPDOCS'):
            _archive_docs()
    except Exception:  # noqa: BLE001
        pass
    try:
        _te = globals().get('tts_engine')
        if _te is not None:
            _te.tts_stop()
    except Exception:  # noqa: BLE001
        pass
    try:
        _kill_children()
    except Exception:  # noqa: BLE001
        pass
    os._exit(code)

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

# 64 位下必须显式声明句柄类型，否则指针会被截成 32 位
kernel32.GlobalAlloc.restype = ctypes.c_void_p
kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
user32.OpenClipboard.argtypes = [ctypes.c_void_p]
user32.GetClipboardData.restype = ctypes.c_void_p
user32.GetClipboardData.argtypes = [ctypes.c_uint]
user32.SetClipboardData.restype = ctypes.c_void_p
user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]


def res_path(name: str) -> str:
    """打包后资源在 _MEIPASS 里，开发时就在脚本同目录。"""
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, name)


_CFG_PATH_CACHE = {}

def _prompt_cfg_path() -> str:
    """提词页的排版/键位设置放在 %APPDATA%\\文字切切\\，不跟 exe 放一起（便携版换目录也还在）。"""
    base = os.environ.get('APPDATA') or os.path.expanduser('~')
    hit = _CFG_PATH_CACHE.get(base)   # v5.9：轮询热路径上每次都 makedirs 太浪费，建过一次就记住
    if hit:
        return hit
    d = os.path.join(base, '文字切切')
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:  # noqa: BLE001
        pass
    p = os.path.join(d, 'prompt_cfg.json')
    _CFG_PATH_CACHE[base] = p
    return p


def _prompt_state_path() -> str:
    """提词稿 + 改动序号（主程序 ⇄ 提词窗口 两个进程共用的那一个 JSON）。"""
    return os.path.join(os.path.dirname(_prompt_cfg_path()), 'prompt_state.json')


def _prompt_edit_path() -> str:
    """提词窗口改的稿子按行追加在这里，主程序那边按行读走。"""
    return os.path.join(os.path.dirname(_prompt_cfg_path()), 'prompt_edits.jsonl')


# ---------------------------------------------------------------- 时间码浮窗（v3.6）
# 参照桌面秒表 FloatTimer：无边框、永远置顶、鼠标拖得动、鼠标移上去浮出控制条、
# 底纹透明度／文字大小／文字颜色可调。区别是它的秒数不是自己走的——读数来自提词器
# 的正计时，浮窗只负责"把那个数放大摆到屏幕最上层"。
CLOCK_TITLE = '时间码浮窗'
CLOCK_KEY = 0x00010101          # 色键：页面里画成这个色的像素会被整块抠掉（真透明）
CLOCK_DEF = {'w': 320, 'h': 104, 'op': 0.55, 'fs': 56, 'fg': '#ffffff'}


def _clock_root() -> str:
    return os.path.dirname(_prompt_cfg_path())


def _clock_cfg_path() -> str:
    return os.path.join(_clock_root(), 'clock_cfg.json')


def _clock_state_path() -> str:
    return os.path.join(_clock_root(), 'clock_state.json')


def _clock_cmd_path() -> str:
    return os.path.join(_clock_root(), 'clock_cmd.json')


# ---------------------------------------------------------------- 界面语言（v3.8）
# 三扇窗（主界面 / 提词 / 时间码）共用一个 ui_cfg.json：主界面点了语言键就写一次，
# 另外两扇窗每次轮询顺手把 lang 带回来，所以切语言不用重开窗。
def _ui_cfg_path() -> str:
    return os.path.join(_clock_root(), 'ui_cfg.json')


_UI_LANG_CACHE = {'stamp': None, 'lang': 'zh'}

def _ui_lang() -> str:
    # v5.9：提词窗口每 450ms 轮询一次 poll_prompt，每次都要带 lang；ui_cfg.json 没变就别重读
    path = _ui_cfg_path()
    try:
        st = os.stat(path)
        stamp = (st.st_mtime_ns, st.st_size)
    except Exception:  # noqa: BLE001
        stamp = None
    if stamp == _UI_LANG_CACHE['stamp']:
        return _UI_LANG_CACHE['lang']
    cfg = _jread(path, {}) or {}
    lang = 'en' if str(cfg.get('lang') or '') == 'en' else 'zh'
    _UI_LANG_CACHE['stamp'] = stamp
    _UI_LANG_CACHE['lang'] = lang
    return lang


def _ui_setlang(lang: str) -> str:
    cur = _ui_lang()
    want = 'en' if str(lang or '').lower().startswith('en') else 'zh'
    if want != cur:
        _jwrite(_ui_cfg_path(), {'lang': want})
    return want


def _jread(path, default=None):
    try:
        with open(path, 'r', encoding='utf-8') as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return {} if default is None else default


def _jwrite(path, obj) -> bool:
    """先写 .tmp 再 replace：浮窗 0.4 秒读一次，绝不能让它读到写了一半的 json。"""
    try:
        tmp = path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as fh:
            json.dump(obj, fh, ensure_ascii=False)
        os.replace(tmp, path)
        return True
    except Exception:  # noqa: BLE001
        return False


def _clock_hwnd(timeout: float = 0.0) -> int:
    u = ctypes.windll.user32
    u.FindWindowW.restype = ctypes.c_void_p
    end = time.time() + max(0.0, float(timeout))
    while True:
        h = u.FindWindowW(None, CLOCK_TITLE)
        if h:
            return int(h)
        if time.time() >= end:
            return 0
        time.sleep(0.15)


def _clock_decorate(hwnd: int) -> bool:
    """置顶 + 圆角，不拦截别的窗口。

    踩过的坑：本来想用"分层窗口 + 色键"做真透明（背后画面透出来），WebView2 的内容是
    交给 GPU 合成的，那层合成面在分层窗口里对鼠标等于不存在——整块窗点不穿也点不着，
    按钮和拖动全废（实测：鼠标下的窗口是底下那个）。所以这里放弃真透明，改成
    **实心圆角小窗**：能拖、能点、能置顶，代价是背后不透。
    """
    if not hwnd:
        return False
    try:
        u = ctypes.windll.user32
        GWL_EXSTYLE = -20
        ex = u.GetWindowLongW(ctypes.c_void_p(hwnd), GWL_EXSTYLE)
        # +TOOLWINDOW(不进 Alt+Tab) +TOPMOST，−APPWINDOW(不占任务栏) −LAYERED
        ex = (int(ex) | 0x00000080 | 0x00000008) & ~0x00040000 & ~0x00080000
        u.SetWindowLongW(ctypes.c_void_p(hwnd), GWL_EXSTYLE, ex)
        # hWndInsertAfter 必须是 HWND_TOPMOST(-1)：传 0 会把窗口从置顶层踢下来
        u.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        u.SetWindowPos(ctypes.c_void_p(hwnd), ctypes.c_void_p(-1), 0, 0, 0, 0,
                       0x0001 | 0x0002 | 0x0010)
        _slog('clock decorated hwnd=%s' % hwnd)
        return True
    except Exception as exc:  # noqa: BLE001
        _slog('clock decorate !! %r' % (exc,))
        return False


def _clock_round(hwnd: int, w: int, h: int, r: int = 14):
    """圆角：用窗口区域剪，四角直接剪掉（不靠透明，鼠标照样点得到）。"""
    try:
        g = ctypes.windll.gdi32
        g.CreateRoundRectRgn.restype = ctypes.c_void_p
        rgn = g.CreateRoundRectRgn(0, 0, int(w) + 1, int(h) + 1, r * 2, r * 2)
        ctypes.windll.user32.SetWindowRgn(ctypes.c_void_p(hwnd), ctypes.c_void_p(rgn), True)
        return True
    except Exception:  # noqa: BLE001
        return False


_clock_lock = threading.Lock()


def _spawn_clock():
    """拉起浮窗进程；已经在跑就只把它提到最前（不叠第二个）。"""
    with _clock_lock:
        old = _clock_hwnd(0.0)
        if old:
            try:
                ctypes.windll.user32.SetForegroundWindow(ctypes.c_void_p(old))
            except Exception:  # noqa: BLE001
                pass
            return {'ok': True, 'reused': True}
        try:
            if getattr(sys, 'frozen', False):
                cmd = [sys.executable, '--clock']
            else:
                cmd = [sys.executable, os.path.abspath(__file__), '--clock']
            flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
            env = dict(os.environ)
            env['WW_PARENT_PID'] = str(os.getpid())
            subprocess.Popen(cmd, cwd=os.path.dirname(os.path.abspath(__file__)),
                             creationflags=flags, env=env)
            _slog('clock process spawned')
            return {'ok': True, 'reused': False}
        except Exception as exc:  # noqa: BLE001
            _slog('clock spawn !! %r' % (exc,))
            return {'ok': False, 'msg': '时间码浮窗启动失败：%s' % exc}


def _clock_close():
    try:
        h = _clock_hwnd(0.0)
        if not h:
            return True
        ctypes.windll.user32.PostMessageW(ctypes.c_void_p(h), 0x0010, 0, 0)   # WM_CLOSE
        return True
    except Exception:  # noqa: BLE001
        return False


class _ClockApi:
    """浮窗页面自己的桥：读配置、读秒数、发指令、拖窗口、改大小。"""

    def __init__(self):
        self.win = None
        self._dragging = None
        self.cfg = dict(CLOCK_DEF)
        self.cfg.update(_jread(_clock_cfg_path(), {}) or {})

    def __dir__(self):
        names = []
        for name in dir(type(self)):
            if name.startswith('_'):
                continue
            try:
                if callable(getattr(type(self), name, None)):
                    names.append(name)
            except Exception:  # noqa: BLE001
                continue
        return names

    # -- 配置 ------------------------------------------------------------
    def cfg_get(self):
        return json.dumps(self.cfg, ensure_ascii=False)

    def cfg_save(self, payload: str = ''):
        try:
            new = json.loads(payload) if payload else {}
            if isinstance(new, dict):
                self.cfg.update(new)
            _jwrite(_clock_cfg_path(), self.cfg)
            return json.dumps(self.cfg, ensure_ascii=False)
        except Exception:  # noqa: BLE001
            return json.dumps(self.cfg, ensure_ascii=False)

    # -- 大小 / 拖动 ------------------------------------------------------
    def size_set(self, w: int = 0, h: int = 0):
        try:
            hwnd = _clock_hwnd(1.0)
            w = max(160, min(1200, int(w or self.cfg.get('w') or 320)))
            h = max(60, min(400, int(h or self.cfg.get('h') or 104)))
            if hwnd:
                _set_pos(hwnd, 0, 0, w, h, 0x0002 | 0x0004 | 0x0010)   # NOMOVE|NOZORDER|NOACTIVATE
                _clock_round(hwnd, w, h)
            self.cfg['w'], self.cfg['h'] = w, h
            _jwrite(_clock_cfg_path(), self.cfg)
            return True
        except Exception:  # noqa: BLE001
            return False

    def drag_start(self):
        """JS 只负责"按住"这一下，真正的跟手由后台线程刷 SetWindowPos（比走 JS 顺）。"""
        if self._dragging is not None and self._dragging.is_alive():
            return True
        self._dragging = threading.Thread(target=self._drag_loop, daemon=True)
        self._dragging.start()
        return True

    def _drag_loop(self):
        try:
            u = ctypes.windll.user32
            hwnd = _clock_hwnd(1.5)
            if not hwnd:
                return
            pt = wt.POINT()
            rect = wt.RECT()
            u.GetCursorPos(ctypes.byref(pt))
            u.GetWindowRect(ctypes.c_void_p(hwnd), ctypes.byref(rect))
            ox, oy = pt.x - rect.left, pt.y - rect.top
            while u.GetAsyncKeyState(0x01) & 0x8000:
                u.GetCursorPos(ctypes.byref(pt))
                _set_pos(hwnd, pt.x - ox, pt.y - oy, 0, 0, 0x0001 | 0x0004 | 0x0010)
                time.sleep(0.012)
            u.GetWindowRect(ctypes.c_void_p(hwnd), ctypes.byref(rect))
            self.cfg['x'], self.cfg['y'] = int(rect.left), int(rect.top)
            _jwrite(_clock_cfg_path(), self.cfg)
        except Exception as exc:  # noqa: BLE001
            _slog('clock drag !! %r' % (exc,))

    # -- 秒数 ------------------------------------------------------------
    def state_get(self):
        """提词器 0.4 秒写一次 {run, acc, total, trun, at}；超 2.5 秒没写＝提词器没开，浮窗转本地秒表。"""
        st = _jread(_clock_state_path(), {}) or {}
        now = time.time()
        try:
            at = float(st.get('at') or 0)
        except Exception:  # noqa: BLE001
            at = 0.0
        live = 1 if (at and (now * 1000 - at) < 2500) else 0
        def _num(k):
            try:
                return float(st.get(k) or 0)
            except Exception:  # noqa: BLE001
                return 0.0
        return json.dumps({
            'live': live,
            'run': int(_num('run')) if live else 0,
            'acc': _num('acc') if live else 0.0,
            'total': _num('total') if live else 0.0,
            'trun': int(_num('trun')) if live else 0,
            'pos': st.get('pos') or '',
            'lang': _ui_lang(),
        }, ensure_ascii=False)

    def send(self, act: str = '', mode: str = 'scroll'):
        """浮窗上的按键：写一条指令，提词器下一轮（0.4 秒内）自己取走执行。
        mode：scroll=正计时（跟滚动），total=全计时（全局秒表）。"""
        act = str(act or '')
        mode = 'total' if str(mode or '') == 'total' else 'scroll'
        if act not in ('toggle', 'reset', 'p10', 'm10'):
            return False
        return _jwrite(_clock_cmd_path(), {'seq': int(time.time() * 1000), 'act': act, 'mode': mode})

    def close_self(self):
        try:
            if self.win is not None:
                self.win.destroy()
            return True
        except Exception:  # noqa: BLE001
            return False


def _clock_place():
    """摆位置：pywebview 的 x/y 在无边框窗口上不生效，这里直接用 SetWindowPos 定点。"""
    try:
        h = _clock_hwnd(3.0)
        if not h:
            return False
        cfg = _jread(_clock_cfg_path(), {}) or {}
        w = max(160, min(1200, int(cfg.get('w') or 320)))
        hh = max(60, min(400, int(cfg.get('h') or 104)))
        x, y = cfg.get('x'), cfg.get('y')
        if not isinstance(x, int) or not isinstance(y, int):
            wa = wt.RECT()
            ok = ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(wa), 0)
            right = wa.right if ok else 1920
            x, y = right - w - 60, 40            # 默认摆右上角，不挡桌面图标
        _set_pos(h, x, y, w, hh, 0x0004 | 0x0010)   # NOZORDER（保住置顶）| NOACTIVATE
        _clock_round(h, w, hh)
        _slog('clock placed %sx%s @%s,%s' % (w, hh, x, y))
        return True
    except Exception as exc:  # noqa: BLE001
        _slog('clock place !! %r' % (exc,))
        return False


def _run_clock_process():
    """浮窗进程（app.py --clock）：一个进程一个窗口，关掉就整窗销毁。"""
    _slog('clock process start')
    _dbg_args = ' '.join(a for a in (os.environ.get('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS') or '').split()
                         if a.startswith('--remote-debugging'))
    pid = os.environ.get('WW_PARENT_PID')
    if pid:
        threading.Thread(target=_watch_parent, args=(pid,), daemon=True).start()
    capi = _ClockApi()
    cfg = capi.cfg
    kw = dict(title=CLOCK_TITLE, url=res_path('时间码.html'), js_api=capi,
              width=int(cfg.get('w') or 320), height=int(cfg.get('h') or 104),
              frameless=True, easy_drag=False, on_top=True,
              background_color='#010101', text_select=False, confirm_close=False)
    try:
        if isinstance(cfg.get('x'), int) and isinstance(cfg.get('y'), int):
            # 别让浮窗落在屏幕外：上次拔了副屏、或者拖过头，下次就再也找不回来了
            wa = wt.RECT()
            ok = ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(wa), 0)
            l, t = (wa.left, wa.top) if ok else (0, 0)
            r, b = (wa.right, wa.bottom) if ok else (1920, 1080)
            kw['x'] = max(l, min(int(cfg['x']), r - 120))
            kw['y'] = max(t, min(int(cfg['y']), b - 60))
    except Exception:  # noqa: BLE001
        pass
    win = webview.create_window(**kw)
    capi.win = win
    try:
        win._serializable = False
    except Exception:  # noqa: BLE001
        pass
    threading.Timer(1.0, lambda: _clock_decorate(_clock_hwnd(8.0))).start()
    threading.Timer(1.5, _clock_place).start()
    # pywebview 自己会在窗口显示后再摆一次位置（默认 0,0），所以前后多压两次，压完才不被抢
    for _d in (3.0, 4.6):
        threading.Timer(_d, _clock_place).start()
    profile = os.path.join(_clock_root(), 'clock_profile')
    # 关键：浮窗要靠"色键透明"才能只留一层数字在最上面，而 WebView2 默认走 GPU 合成，
    # 合成面在分层窗口里对鼠标是"没有东西"——整块窗都会变成点不穿的空气。
    # 关掉 GPU 合成后内容走普通绘制，分层窗口才既能透明又能点得到。
    os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = (
        '--disable-gpu --disable-gpu-compositing ' + _dbg_args).strip()
    webview.start(gui='edgechromium', debug=False, private_mode=False, storage_path=profile)
    try:
        _clock_geom_save()
    except Exception:  # noqa: BLE001
        pass
    os._exit(0)


def _clock_geom_save():
    h = _clock_hwnd(0.0)
    if not h:
        return
    rect = wt.RECT()
    ctypes.windll.user32.GetWindowRect(ctypes.c_void_p(h), ctypes.byref(rect))
    cfg = _jread(_clock_cfg_path(), {}) or {}
    cfg.update({'x': int(rect.left), 'y': int(rect.top)})
    _jwrite(_clock_cfg_path(), cfg)


def _prompt_hwnd(timeout: float = 8.0) -> int:
    """按标题找提词窗口的 HWND（刚建出来的窗口标题还没挂上，隔一会儿再找）。"""
    u = ctypes.windll.user32
    u.FindWindowW.restype = ctypes.c_void_p
    end = time.time() + max(0.0, float(timeout))
    while True:
        h = u.FindWindowW(None, '提词 · ' + APP_VER_FULL)
        if h:
            return int(h)
        if time.time() >= end:
            return 0
        time.sleep(0.2)


def _prompt_rect(want_w: int = 1360, want_h: int = 860, margin: int = 40):
    """算一提词窗口该占的矩形：屏幕可用区域正中，按可用高度收一收。"""
    u = ctypes.windll.user32
    wa = wt.RECT()
    if not u.SystemParametersInfoW(0x0030, 0, ctypes.byref(wa), 0):   # SPI_GETWORKAREA
        wa.left, wa.top, wa.right, wa.bottom = 0, 0, 1920, 1040
    aw, ah = wa.right - wa.left, wa.bottom - wa.top
    w = max(520, min(int(want_w), aw - margin * 2))
    h = max(320, min(int(want_h), ah - margin * 2))
    return (wa.left + (aw - w) // 2, wa.top + max(0, (ah - h) // 2), w, h, aw, ah)


def _set_pos(hwnd: int, x: int, y: int, w: int, h: int, flags: int):
    uu = ctypes.WinDLL('user32', use_last_error=True)
    uu.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
    return uu.SetWindowPos(ctypes.c_void_p(int(hwnd)), None, x, y, w, h, flags)


def _dark_title_bar(hwnd: int):
    """v3.35：把提词窗口的系统标题栏刷成暗色（Win10 2004+ / Win11）。
    浅色系统主题下标题栏是白的，正好压在黑色提词遮罩上面，就是用户看到的那条「白边」。
    能设的都设：DWMWA_USE_IMMERSIVE_DARK_MODE（20，老 19 回退）＋ Win11 的标题栏/边框/文字色。"""
    if not hwnd:
        return False
    try:
        dwm = ctypes.WinDLL('dwmapi', use_last_error=True)
        h = ctypes.c_void_p(int(hwnd))
        val = ctypes.c_int(1)
        hr = dwm.DwmSetWindowAttribute(h, 20, ctypes.byref(val), ctypes.sizeof(val))
        if hr != 0:
            dwm.DwmSetWindowAttribute(h, 19, ctypes.byref(val), ctypes.sizeof(val))
        # COLORREF = 0x00BBGGRR：底色 #07080b → 0x000B0807；文字 #eef4f8 → 0x00F8F4EE
        for attr, color in ((35, 0x000B0807), (34, 0x000B0807), (36, 0x00F8F4EE)):
            c = ctypes.c_uint(color)
            dwm.DwmSetWindowAttribute(h, attr, ctypes.byref(c), ctypes.sizeof(c))
        return True
    except Exception as exc:  # noqa: BLE001
        _slog('dark title bar skipped: %r' % (exc,))
        return False


def _fit_prompt_window(want_w: int = 1360, want_h: int = 860, margin: int = 40):
    """把提词窗口摆到屏幕正中并提到前面（提词窗口进程自己调，原生 API 不会卡）。"""
    try:
        hwnd = _prompt_hwnd(6.0)
        if not hwnd:
            _slog('prompt placement: hwnd not found')
            return False
        x, y, w, h, aw, ah = _prompt_rect(want_w, want_h, margin)
        _set_pos(hwnd, x, y, w, h, 0x0004 | 0x0010)
        _dark_title_bar(hwnd)   # v3.35：暗色标题栏，去掉窗口顶部那条白边
        u = ctypes.windll.user32
        u.ShowWindow(ctypes.c_void_p(hwnd), 9)                 # SW_RESTORE
        u.BringWindowToTop(ctypes.c_void_p(hwnd))
        u.SetForegroundWindow(ctypes.c_void_p(hwnd))
        _slog('prompt placed %sx%s @%s,%s (work %sx%s)' % (w, h, x, y, aw, ah))
        return True
    except Exception as exc:  # noqa: BLE001
        _slog('prompt placement !! %r' % (exc,))
        return False


# ---------------------------------------------------------------- 文本解码 / 格式转换
def decode_bytes(raw: bytes) -> str:
    """BOM → UTF-8 → GB18030 → Big5 → 宽松 UTF-8。国内会议纪要常是 GBK。"""
    if raw.startswith(b'\xef\xbb\xbf'):
        return raw[3:].decode('utf-8', 'replace')
    if raw.startswith(b'\xff\xfe'):
        return raw[2:].decode('utf-16-le', 'replace')
    if raw.startswith(b'\xfe\xff'):
        return raw[2:].decode('utf-16-be', 'replace')
    for enc in ('utf-8', 'gb18030', 'big5'):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode('utf-8', 'replace')


_DOCX_W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def _docx_h_local(tag) -> str:
    return tag.rsplit('}', 1)[-1] if '}' in tag else tag


def _docx_h_child(el, name: str):
    for c in list(el):
        if _docx_h_local(c.tag) == name:
            return c
    return None


def _docx_rpr_size_bold(rpr):
    size, bold = 0.0, False
    if rpr is None:
        return size, bold
    for c in list(rpr):
        ln = _docx_h_local(c.tag)
        val = (c.get(_DOCX_W + 'val') or '').strip().lower()
        if ln == 'sz' and size <= 0:
            try:
                size = float(val) / 2.0
            except ValueError:
                pass
        elif ln == 'b' and not bold and val not in ('0', 'false', 'off'):
            bold = True
    return size, bold


def _docx_style_map(root) -> dict:
    styles = {}
    for st in root.iter(_DOCX_W + 'style'):
        sid = st.get(_DOCX_W + 'styleId') or ''
        if not sid:
            continue
        nm = _docx_h_child(st, 'name')
        bo = _docx_h_child(st, 'basedOn')
        size, bold = _docx_rpr_size_bold(_docx_h_child(st, 'rPr'))
        styles[sid] = {
            'name': (nm.get(_DOCX_W + 'val') or '') if nm is not None else '',
            'basedOn': (bo.get(_DOCX_W + 'val') or '') if bo is not None else '',
            'size': size,
            'bold': bold,
        }
    return styles


_DOCX_TITLE_NAMES = ('title', 'doctitle', 'documenttitle', '标题', '主标题',
                     '文档标题', '文章标题', '大标题')
_DOCX_SUB_NAMES = ('subtitle', 'docsubtitle', '副标题', '子标题', '文档副标题')


def _docx_style_kind(sid: str, styles: dict):
    raw = (sid or '').strip()
    low = raw.lower()
    if low in _DOCX_TITLE_NAMES:
        return 'title', 0.0, False
    if low in _DOCX_SUB_NAMES:
        return 'subtitle', 0.0, False
    seen = set()
    cur, size, bold, first = raw, 0.0, False, True
    while cur and cur not in seen and cur in styles:
        seen.add(cur)
        st = styles[cur]
        if not size and st['size']:
            size = st['size']
        if first and st['bold']:
            bold = True
        nm = (st['name'] or '').strip().lower()
        if nm in _DOCX_SUB_NAMES:
            return 'subtitle', size, bold
        if nm in _DOCX_TITLE_NAMES:
            return 'title', size, bold
        first = False
        cur = st['basedOn']
    return '', size, bold


def _docx_run_text(r) -> str:
    buf = []
    for node in r.iter():
        ln = _docx_h_local(node.tag)
        if ln == 't':
            buf.append(node.text or '')
        elif ln == 'tab':
            buf.append('\t')
        elif ln in ('br', 'cr'):
            buf.append('\n')
    return ''.join(buf)


def _docx_para_info(para, styles: dict) -> dict:
    txt = ''.join(_docx_run_text(r) for r in para.iter(_DOCX_W + 'r'))
    ppr = _docx_h_child(para, 'pPr')
    sid, center, size, bold = '', False, 0.0, False
    if ppr is not None:
        ps = _docx_h_child(ppr, 'pStyle')
        sid = (ps.get(_DOCX_W + 'val') or '') if ps is not None else ''
        jc = _docx_h_child(ppr, 'jc')
        center = ((jc.get(_DOCX_W + 'val') or '').lower() in ('center', 'centre')) if jc is not None else False
        size, bold = _docx_rpr_size_bold(_docx_h_child(ppr, 'rPr'))
    kind, ssz, sbd = _docx_style_kind(sid, styles)
    if not size or not bold:
        for r in para.iter(_DOCX_W + 'r'):
            rt = _docx_run_text(r)
            if not rt.strip():
                continue
            rs, rb = _docx_rpr_size_bold(_docx_h_child(r, 'rPr'))
            if not size and rs:
                size = rs
            if not bold and rb:
                bold = True
            if size and bold:
                break
    if not size:
        size = ssz or 0.0
    if not bold:
        bold = sbd
    return {'text': txt, 'kind': kind, 'size': size, 'bold': bold, 'center': center}


def _docx_looks_title(p: dict, t: str, body_size: float, lone: bool) -> bool:
    if len(t) > 80:
        return False
    if (t.endswith('：') or t.endswith(':')) and len(t) <= 16:
        return False
    big = body_size > 0 and p['size'] > 0 and p['size'] >= body_size * 1.15
    if not p['center']:
        if len(t) > 60:
            return False
        huge = body_size > 0 and p['size'] > 0 and p['size'] >= body_size * 1.35
        return huge or (p['bold'] and body_size > 0 and p['size'] > 0
                        and p['size'] >= body_size * 1.2 and len(t) <= 40)
    if lone:
        return True
    return big or (p['bold'] and (not body_size or not p['size'] or p['size'] >= body_size))


def _docx_looks_sub(p: dict, t: str, body_size: float, title_size: float) -> bool:
    if len(t) > 100:
        return False
    if (t.endswith('：') or t.endswith(':')) and len(t) <= 16:
        return False
    if p['center']:
        return True
    return bool(p['size'] > 0 and body_size > 0 and p['size'] > body_size * 1.05
                and (not title_size or p['size'] <= title_size + 0.5))


def _docx_heads(paras: list) -> list:
    nonempty = [p for p in paras if p['text'].strip()]
    if not nonempty:
        return []
    sizes = sorted(p['size'] for p in paras
                   if p['text'].strip() and p['size'] > 0 and not p['kind'])
    body_size = sizes[(len(sizes) - 1) // 2] if sizes else 0.0
    out = []
    i = 0
    while i < len(paras) and not paras[i]['text'].strip():
        i += 1
    have_title, title_size = False, 0.0
    while i < len(paras):
        p = paras[i]
        t = p['text'].strip()
        i += 1
        if not t:
            continue
        if p['kind'] == 'subtitle':
            out.append({'kind': 'subtitle', 'text': t})
            break
        if p['kind'] == 'title':
            out.append({'kind': 'title', 'text': t})
            have_title = True
            if p['size']:
                title_size = p['size']
            continue
        if not out:
            if _docx_looks_title(p, t, body_size, len(nonempty) == 1):
                out.append({'kind': 'title', 'text': t})
                have_title = True
                title_size = p['size'] or 0.0
                continue
            break
        if have_title and _docx_looks_sub(p, t, body_size, title_size):
            out.append({'kind': 'subtitle', 'text': t})
        break
    return out


def docx_structured(path: str) -> dict:
    """v3.45：读 .docx → {text, heads}。heads 识别文档开头的 Title/Subtitle 样式
    或“居中＋大字号／加粗”的手排标题、副标题；正文提取口径与旧版保持一致。"""
    import zipfile
    from xml.etree import ElementTree as ET

    with zipfile.ZipFile(path) as zf:
        xml = zf.read('word/document.xml')
        try:
            sty = zf.read('word/styles.xml')
        except KeyError:
            sty = b''
    root = ET.fromstring(xml)
    styles = {}
    if sty:
        try:
            styles = _docx_style_map(ET.fromstring(sty))
        except Exception:  # noqa: BLE001
            styles = {}
    paras = [_docx_para_info(para, styles) for para in root.iter(_DOCX_W + 'p')]
    text = '\n'.join(p['text'] for p in paras).strip()
    try:
        heads = _docx_heads(paras)
    except Exception:  # noqa: BLE001
        heads = []
    return {'text': text, 'heads': heads}


def docx_text(path: str) -> str:
    """从 .docx 里抽纯文字：段落换行、制表与软回车保留。"""
    return docx_structured(path)['text']


def word_import(path: str, raw: bytes):
    """Word 导入（带标题）：返回 (纯文字, 标题列表)；非 docx 退回 word_text。"""
    if raw[:4] == b'PK\x03\x04':
        try:
            info = docx_structured(path)
            return info['text'], info['heads']
        except Exception:  # noqa: BLE001
            pass
    return word_text(path, raw), []


def word_text(path: str, raw: bytes) -> str:
    """Word 导入的统一入口：按文件头判断真实格式，不只信后缀。

    WPS / 网页 / 系统导出的 ".doc" 里，很大一部分其实是：
      · .docx（zip，PK\\x03\\x04 开头）—— 老代码当成 Word 97-2003 去读，直接报错；
      · RTF（{\\rtf 开头）；
      · HTML / Word 2003 XML（<html、<meta、<w:wordDocument）；
      · 真正的 Word 97-2003 二进制（OLE，D0 CF 11 E0）。
    这里逐一认出来，走各自的解析器；都认不出才当纯文字按编码解。
    """
    head = raw[:8]
    if head[:4] == b'PK\x03\x04':
        return docx_text(path)
    if raw.lstrip()[:5] == b'{\\rtf':
        return rtf_text(raw)
    low = raw[:8192].lower()
    if (b'<html' in low or b'<!doctype html' in low or b'<meta ' in low
            or b'<w:worddocument' in low or b'microsoft word' in low):
        return html_text(raw)
    if head[:8] == b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1':
        return doc_text(path)
    # 头都不像：先按文本解；解不出东西再让 doc_text 报它自己的错
    txt = decode_bytes(raw)
    if sum(1 for ch in txt[:4000] if ch.isprintable() or ch in '\r\n\t') > 200:
        return txt
    return doc_text(path)


def doc_text(path: str) -> str:
    """老版 Word（.doc，Word 97-2003 的 OLE 复合文档）抽纯文字。

    不依赖本机装没装 Office：直接读 WordDocument 流的 FIB，拿片段表（piece table），
    按每段的编码（UTF-16LE / 单字节 ANSI）拼出正文，再把 \r 段落、\x07 单元格这些
    控制字符还原成换行与制表。装不了 Word 的机器也能打开老 .doc。
    """
    import struct

    import olefile

    if not olefile.isOleFile(path):
        raise ValueError('不是 Word 97-2003 的 .doc（可能其实是 docx 或网页改了后缀）')
    ole = olefile.OleFileIO(path)
    try:
        if not ole.exists('WordDocument'):
            raise ValueError('这个文件里没有 Word 正文流')
        wd = ole.openstream('WordDocument').read()
        if len(wd) < 0x01AA:
            raise ValueError('Word 正文流太短，读不出结构')
        flags = struct.unpack_from('<H', wd, 0x000A)[0]
        table_name = '1Table' if (flags & 0x0200) else '0Table'
        if not ole.exists(table_name):
            table_name = '1Table' if ole.exists('1Table') else '0Table'
        tbl = ole.openstream(table_name).read()

        fc_clx, lcb_clx = struct.unpack_from('<LL', wd, 0x01A2)
        if lcb_clx <= 0 or fc_clx + lcb_clx > len(tbl):
            raise ValueError('片段表位置不合法')
        clx = tbl[fc_clx:fc_clx + lcb_clx]

        # CLX = [Prc…]* + Pcdt(0x02, lcb, PlcPcd)
        pos = 0
        while pos < len(clx) and clx[pos] == 0x01:
            cb = struct.unpack_from('<H', clx, pos + 1)[0]
            pos += 3 + cb
        if pos >= len(clx) or clx[pos] != 0x02:
            raise ValueError('片段表损坏')
        lcb = struct.unpack_from('<L', clx, pos + 1)[0]
        plc = clx[pos + 5:pos + 5 + lcb]
        n = (len(plc) - 4) // 12
        if n <= 0:
            raise ValueError('片段表是空的')
        cps = list(struct.unpack_from('<%dL' % (n + 1), plc, 0))
        out = []
        for i in range(n):
            off = 4 * (n + 1) + 8 * i
            fc_raw = struct.unpack_from('<L', plc, off + 2)[0]
            compressed = bool(fc_raw & 0x40000000)
            fc = (fc_raw & 0x3FFFFFFF) // 2 if compressed else fc_raw
            cch = cps[i + 1] - cps[i]
            if cch <= 0:
                continue
            if compressed:
                chunk = wd[fc:fc + cch]
                try:
                    out.append(chunk.decode('cp936'))
                except UnicodeDecodeError:
                    out.append(chunk.decode('cp1252', 'replace'))
            else:
                chunk = wd[fc:fc + cch * 2]
                out.append(chunk.decode('utf-16-le', 'replace'))
        text = ''.join(out)
    finally:
        try:
            ole.close()
        except Exception:  # noqa: BLE001
            pass

    # 域代码（\x13 指令 \x14 结果 \x15）只留结果
    cleaned = []
    depth = 0
    skip = False
    for ch in text:
        if ch == '\x13':
            depth += 1
            skip = True
            continue
        if ch == '\x14':
            skip = False
            continue
        if ch == '\x15':
            depth = max(0, depth - 1)
            skip = False
            continue
        if skip:
            continue
        if ch in '\r\x0b\x0c':
            cleaned.append('\n')
        elif ch == '\x07':
            cleaned.append('\t')
        elif ch in '\x01\x02\x03\x04\x05\x08':
            continue
        else:
            cleaned.append(ch)
    txt = ''.join(cleaned).replace('\xa0', ' ')
    return re.sub(r'\n{3,}', '\n\n', txt).strip()


def html_text(raw: bytes) -> str:
    import html as html_mod
    import re

    txt = decode_bytes(raw)
    txt = re.sub(r'(?is)<(script|style).*?</\1>', ' ', txt)
    txt = re.sub(r'(?i)<br\s*/?>', '\n', txt)
    txt = re.sub(r'(?i)</(p|div|h[1-6]|li|tr|table)>', '\n', txt)
    txt = re.sub(r'<[^>]+>', '', txt)
    return html_mod.unescape(txt)


def rtf_text(raw: bytes) -> str:
    """RTF 只做够用的清理：去掉控制字与转义，保留段落。"""
    import re

    txt = decode_bytes(raw)
    txt = txt.replace('\\par', '\n').replace('\\tab', '\t').replace('\\line', '\n')
    txt = re.sub(r"\\'[0-9a-fA-F]{2}", '', txt)
    txt = re.sub(r'\{\\\*[^{}]*\}', ' ', txt)
    txt = re.sub(r'\\[a-zA-Z]+-?\d* ?', ' ', txt)
    txt = txt.replace('{', '').replace('}', '')
    return re.sub(r'\n{3,}', '\n\n', txt).strip()


# ---------------------------------------------------------------- 剪贴板
def read_clipboard() -> str:
    if not user32.OpenClipboard(None):
        return ''
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return ''
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return ''
        try:
            return ctypes.wstring_at(ptr) or ''
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


def clip_kind() -> str:
    """剪贴板里现在装的是什么类型（只判断，不改内容）。

    v6.34：监听时"序号变了但读不出文字"以前是静默跳过，用户以为监听坏了。
    页面拿这个结果区分：空的 / 文字 / 图片 / 文件，好给一句准确提示。
    """
    cf_dib, cf_hdrop = 8, 15
    if not user32.OpenClipboard(None):
        return 'unknown'
    try:
        if user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
            return 'text'
        if user32.IsClipboardFormatAvailable(cf_hdrop):
            return 'files'
        if user32.IsClipboardFormatAvailable(cf_dib):
            return 'image'
        return 'empty'
    finally:
        user32.CloseClipboard()


def write_clipboard(text: str, tries: int = 4) -> bool:
    """写系统剪贴板（纯文本 CF_UNICODETEXT）。

    v6.34：OpenClipboard 是独占锁，别的程序（输入法候选窗、截图工具、下载器）正开着
    剪贴板时会失败。以前只试一次，失败返回 False 页面也不看，结果弹了"已复制"、
    到别处粘贴却是空的。现在按 20/40/60ms 退避重试几轮，仍失败才如实报失败。
    """
    data = str(text)
    buf = (len(data) + 1) * ctypes.sizeof(ctypes.c_wchar)
    for i in range(max(1, int(tries))):
        if _clip_write_once(data, buf):
            return True
        try:
            time.sleep(0.02 * (i + 1))
        except Exception:  # noqa: BLE001
            pass
    return False


def _clip_write_once(data: str, buf: int) -> bool:
    if not user32.OpenClipboard(None):
        return False
    try:
        user32.EmptyClipboard()
        handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, buf)
        if not handle:
            return False
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            kernel32.GlobalFree(handle)
            return False
        try:
            ctypes.memmove(ptr, ctypes.create_unicode_buffer(data), buf)
        finally:
            kernel32.GlobalUnlock(handle)
        if not user32.SetClipboardData(CF_UNICODETEXT, handle):
            kernel32.GlobalFree(handle)
            return False
        return True
    finally:
        user32.CloseClipboard()


# ---------------------------------------------------------------- 提词窗口
class _SharedStore:
    """跨进程共享的小状态（提词稿 + 改动序号），落在 %APPDATA%\\文字切切\\prompt_state.json。

    v3.3.2 起提词窗口改成**独立进程**：同一个进程里开第二个 WebView2 窗口会稳定卡死
    GUI 线程（窗口出来是黑的、标题挂「(未响应)」）。两个进程就靠这个 JSON 文件互通，
    读的时候重新取盘上的内容，写的时候先写临时文件再原子替换。
    """

    def __init__(self, path):
        self._path = path
        self._lock = threading.RLock()
        self._data = {}
        # v5.9：记下上次读盘时文件的 (mtime_ns, size)。盘上内容没变就不再整文件重读+json 解析——
        # 提词窗口每 450ms 轮询一次 poll_prompt，几百 KB 的大稿以前每轮都要白解析一遍。
        self._stamp = None
        self._load()

    def _stamp_of(self):
        try:
            st = os.stat(self._path)
            return (st.st_mtime_ns, st.st_size)
        except Exception:  # noqa: BLE001
            return None

    def _load(self, force=False):
        stamp = self._stamp_of()
        if not force and stamp is not None and stamp == self._stamp:
            return
        try:
            with open(self._path, 'r', encoding='utf-8') as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                self._data = data
                self._stamp = stamp
        except Exception:  # noqa: BLE001
            pass

    def _save(self):
        try:
            tmp = self._path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as fh:
                json.dump(self._data, fh, ensure_ascii=False)
            os.replace(tmp, self._path)
            self._stamp = self._stamp_of()
        except Exception:  # noqa: BLE001
            pass

    def get(self, key, default=None):
        with self._lock:
            self._load()
            return self._data.get(key, default)

    def __getitem__(self, key):
        with self._lock:
            self._load()
            return self._data[key]

    def __setitem__(self, key, value):
        with self._lock:
            self._load()
            self._data[key] = value
            self._save()

    def bump_rev(self):
        """稿子变了：序号 +1 并落盘，提词窗口下一轮轮询就能看出来。"""
        with self._lock:
            self._load()
            rev = int(self._data.get('rev') or 0) + 1
            self._data['rev'] = rev
            self._save()
            return rev

    def set_and_bump(self, key, value):
        """v5.9：一次加锁里写 key + rev+1，只整写一次盘。
        以前 open_prompt / prompt_push 先 self._pstore[key]=…（整写一次）再 bump_rev()（又整写一次），
        几百 KB 的稿子每推一次就要 dump + replace 两遍。"""
        with self._lock:
            self._load()
            self._data[key] = value
            rev = int(self._data.get('rev') or 0) + 1
            self._data['rev'] = rev
            self._save()
            return rev


class _EditLog:
    """提词窗口改了稿子 → 按行追加到 edits.jsonl；主程序按行读走，等价于原来的队列。"""

    def __init__(self, path):
        self._path = path
        self._lock = threading.RLock()
        try:
            self._pos = os.path.getsize(path)     # 只读本次启动之后新写进来的
        except Exception:  # noqa: BLE001
            self._pos = 0

    def put(self, item):
        with self._lock:
            try:
                with open(self._path, 'a', encoding='utf-8') as fh:
                    fh.write(json.dumps(str(item), ensure_ascii=False) + '\n')
            except Exception:  # noqa: BLE001
                pass

    def _next_line(self):
        with self._lock:
            try:
                if os.path.getsize(self._path) <= self._pos:
                    return None
            except Exception:  # noqa: BLE001
                return None
            try:
                with open(self._path, 'r', encoding='utf-8') as fh:
                    fh.seek(self._pos)
                    line = fh.readline()
                    self._pos = fh.tell()
            except Exception:  # noqa: BLE001
                return None
            if not line or not line.strip():
                return None
            try:
                return json.loads(line)
            except Exception:  # noqa: BLE001
                return None

    def get(self, timeout: float = 0.5):
        end = time.time() + max(0.0, float(timeout))
        while True:
            item = self._next_line()
            if item is not None:
                return item
            if time.time() >= end:
                raise queue.Empty
            time.sleep(0.05)

    def get_nowait(self):
        item = self._next_line()
        if item is None:
            raise queue.Empty
        return item


# ---------------------------------------------------------------- 联机同步传输层（v3.59）
class _SyncPeer:
    """主机侧的一台从机连接：实时队列优先、稿件分片队列（bulk）靠后。"""
    __slots__ = ('id', 'sock', 'ip', 'name', 'doc_hash', 'caps', 'out', 'bulk', 'closed',
                 'last_seen', 'rtt', 'wlock')

    def __init__(self, pid, sock, ip):
        self.id = pid
        self.sock = sock
        self.ip = ip or ''
        self.name = '设备'
        self.doc_hash = ''
        self.caps = ''
        self.out = queue.Queue(maxsize=2000)
        self.bulk = queue.Queue(maxsize=800)
        self.closed = False
        self.last_seen = time.time() * 1000.0
        self.rtt = -1
        self.wlock = threading.Lock()


_SYNC_AWAKE_LOCK = threading.Lock()
_SYNC_AWAKE_STOP = None
_SYNC_AWAKE_THREAD = None


def _lan_local_v4_ifaces():
    """v6.6：枚举本机全部 IPv4 网卡（地址 + 掩码 + 定向广播地址）。
    解决 PC 装有 Clash/VPN/VMware/Hyper-V 等虚拟网卡时，UDP 搜索只走默认路由那一张网卡、
    真实 Wi-Fi 网段上的主机搜不到的问题。Windows 下解析 `ipconfig`，其它平台由 fallback 补 /24。"""
    out = []
    seen = set()

    def _add(ip, mask):
        try:
            net = ipaddress.IPv4Network(str(ip) + '/' + str(mask), strict=False)
        except Exception:  # noqa: BLE001
            return
        if net.prefixlen >= 31:
            return
        # 用原始 ip 而不是网络首地址，保留实际网卡地址
        ip = str(ip)
        if ip in seen or ip.startswith('127.') or ip.startswith('169.254.') or ip.startswith('0.'):
            return
        seen.add(ip)
        out.append({'ip': ip, 'mask': str(mask), 'bcast': str(net.broadcast_address)})

    if os.name == 'nt':
        try:
            flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
            raw = subprocess.check_output(['ipconfig'], stderr=subprocess.DEVNULL,
                                          creationflags=flags, timeout=2.5)
            txt = ''
            for enc in ('mbcs', 'gbk', 'utf-8'):
                try:
                    txt = raw.decode(enc)
                    break
                except Exception:  # noqa: BLE001
                    continue
            ipre = re.compile(r'(\d{1,3}(?:\.\d{1,3}){3})')
            lines = txt.splitlines()
            for i, line in enumerate(lines):
                low = line.lower()
                if ('子网掩码' not in line) and ('subnet mask' not in low):
                    continue
                mm = ipre.search(line)
                if not mm or i <= 0:
                    continue
                prev = lines[i - 1]
                if ('子网掩码' in prev) or ('subnet mask' in prev.lower()):
                    continue
                im = ipre.search(prev)
                if im:
                    _add(im.group(1), mm.group(1))
        except Exception:  # noqa: BLE001
            pass
    return out


def _sync_keepawake_start():
    """v6.4：联机同步期间阻止 Windows 系统空闲睡眠（不强制亮屏）。
    使用独立线程调用 SetThreadExecutionState，停止时由同一线程恢复 ES_CONTINUOUS。"""
    global _SYNC_AWAKE_STOP, _SYNC_AWAKE_THREAD
    if os.name != 'nt':
        return
    with _SYNC_AWAKE_LOCK:
        if _SYNC_AWAKE_THREAD is not None and _SYNC_AWAKE_THREAD.is_alive():
            return
        stop = threading.Event()
        _SYNC_AWAKE_STOP = stop

        def _run():
            try:
                k32 = ctypes.windll.kernel32
                k32.SetThreadExecutionState.argtypes = [ctypes.c_uint]
                k32.SetThreadExecutionState.restype = ctypes.c_uint
                k32.SetThreadExecutionState(0x80000000 | 0x00000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
                stop.wait()
                k32.SetThreadExecutionState(0x80000000)
            except Exception:  # noqa: BLE001
                pass
        t = threading.Thread(target=_run, daemon=True, name='wzq-keepawake')
        _SYNC_AWAKE_THREAD = t
        t.start()


def _sync_keepawake_stop():
    global _SYNC_AWAKE_STOP, _SYNC_AWAKE_THREAD
    with _SYNC_AWAKE_LOCK:
        stop = _SYNC_AWAKE_STOP
        _SYNC_AWAKE_STOP = None
        _SYNC_AWAKE_THREAD = None
    if stop is not None:
        try:
            stop.set()
        except Exception:  # noqa: BLE001
            pass


class _LanSync:
    """PC 端局域网联机同步：与安卓 LanSync.java 同一套线协议（v1.3.8）。

    - TCP 8790：一行一条 UTF-8 JSON；握手 hello/ok/deny，心跳 ping/pong，正常消息原样转发。
    - UDP 8791：主机应答 WZQ_PROBE_V1 探测包；从机广播发现主机。
    - 从机断线最多自动重连 5 次（0.6s / 1.2s / 2s），到上限发 stopped(retry_limit)。
    - 传输层只搬事件，不碰页面状态：事件进队列，页面用 sync_poll(cursor) 主动拉，
      避免从别的线程往 WebView 注入 JS（会两边卡死）。
    """

    PROTO = 1
    TCP_PORT = 8790
    UDP_PORT = 8791
    MAX_PEERS = 20   # v6.7：普通 Wi-Fi 推荐 15–20 台；旧版安卓从机不受上限影响，可直连超过 5 台
    SLAVE_MAX_RETRY = 5
    HB_MS = 800
    TIMEOUT_MS = 8000
    SLAVE_TIMEOUT_MS = 3500
    HELLO_TIMEOUT_MS = 5000
    PROBE = 'WZQ_PROBE_V1'

    def __init__(self, tcp_port=None, udp_port=None):
        try:
            env_port = int(os.environ.get('WZQ_SYNC_PORT') or 0)
        except Exception:  # noqa: BLE001
            env_port = 0
        try:
            env_udp = int(os.environ.get('WZQ_SYNC_UDP') or 0)
        except Exception:  # noqa: BLE001
            env_udp = 0
        self.tcp_port = int(tcp_port or env_port or self.TCP_PORT)
        self.udp_port = int(udp_port or env_udp or (self.UDP_PORT if self.tcp_port == self.TCP_PORT else self.tcp_port + 1))
        self._lock = threading.RLock()
        self._evlock = threading.Lock()
        self._events = []
        self._evseq = 0
        self._gen = 0
        self._role = ''
        self._running = False
        self._stopping = False
        self._server = None
        self._udp = None
        self._peers = {}
        self._peer_seq = 0
        self._host_name = ''
        self._token = ''
        self._device_name = ''
        self._slave_ip = ''
        self._slave_port = self.tcp_port
        self._slave_sock = None
        self._slave_wlock = threading.Lock()
        self._slave_connected = False
        self._slave_state = ''
        self._slave_host = ''
        self._slave_host_ip = ''
        self._slave_rtt = -1
        self._slave_attempt = 0
        self._slave_last_seen = 0.0
        self._last_error = ''
        self._discovering = False
        self._addrs = []
        self._addrs_at = 0.0

    # ---- 事件队列 ----
    def _emit(self, ev):
        with self._evlock:
            self._evseq += 1
            self._events.append((self._evseq, ev))
            if len(self._events) > 2400:
                del self._events[:len(self._events) - 2400]

    def poll(self, cursor=0):
        try:
            cur = int(cursor or 0)
        except Exception:  # noqa: BLE001
            cur = 0
        with self._evlock:
            seq = self._evseq
            evs = [dict(o) for (s, o) in self._events if s > cur]
        return {'cursor': seq, 'events': evs}

    # ---- 工具 ----
    def _line(self, obj):
        try:
            txt = json.dumps(obj, ensure_ascii=False, separators=(',', ':'))
        except Exception:  # noqa: BLE001
            return None
        return (txt + '\n').encode('utf-8')

    def _raw_send(self, sock, obj):
        if sock is None:
            return False
        data = self._line(obj)
        if not data:
            return False
        try:
            sock.sendall(data)
            return True
        except Exception:  # noqa: BLE001
            return False

    @staticmethod
    def _close_sock(s):
        if s is None:
            return
        try:
            s.shutdown(socket.SHUT_RDWR)
        except Exception:  # noqa: BLE001
            pass
        try:
            s.close()
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _clean_name(name, dft):
        s = re.sub(r'\s+', ' ', str(name or '')).strip()
        return s[:24] if s else dft

    def _local_addrs(self, fresh=False):
        now = time.time()
        if not fresh and self._addrs and now - self._addrs_at < 15:
            return list(self._addrs)
        ips = []
        try:
            u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                u.connect(('8.8.8.8', 80))
                ip = u.getsockname()[0]
                if ip:
                    ips.append(ip)
            finally:
                u.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
                if ip:
                    ips.append(ip)
        except Exception:  # noqa: BLE001
            pass
        out = []
        for ip in ips:
            if not ip or ip.startswith('127.') or ip.startswith('169.254.') or ip == '0.0.0.0':
                continue
            if ip not in out:
                out.append(ip)
        if not out:
            out = ['127.0.0.1']
        self._addrs = out
        self._addrs_at = now
        return list(out)

    # ---- 启停 ----
    def start_host(self, name='', token=''):
        try:
            tok = str(token or '').strip()
            if len(tok) < 4:
                return {'ok': False, 'error': '配对码无效（至少 4 位）'}
            self._stop_internal()
            with self._lock:
                self._gen += 1
                my_gen = self._gen
                self._host_name = self._clean_name(name, 'PC主机')
                self._token = tok
                self._role = 'host'
                self._running = True
                self._last_error = ''
                ss = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                try:
                    ss.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                except Exception:  # noqa: BLE001
                    pass
                ss.bind(('0.0.0.0', self.tcp_port))
                ss.listen(64)
                self._server = ss
            addrs = self._local_addrs(True)
            threading.Thread(target=self._accept_loop, args=(my_gen, ss), daemon=True, name='wzq-accept').start()
            threading.Thread(target=self._sched_loop, args=(my_gen,), daemon=True, name='wzq-sched').start()
            threading.Thread(target=self._udp_responder, args=(my_gen,), daemon=True, name='wzq-udp').start()
            _sync_keepawake_start()
            ev = {'e': 'listening', 'port': self.tcp_port, 'addrs': addrs, 'max': self.MAX_PEERS}
            self._emit(ev)
            return {'ok': True, 'port': self.tcp_port, 'max': self.MAX_PEERS, 'addrs': addrs}
        except Exception as t:  # noqa: BLE001
            err = str(t) or t.__class__.__name__
            try:
                self._stop_internal()
            except Exception:  # noqa: BLE001
                pass
            return {'ok': False, 'error': err}

    def start_slave(self, ip='', port=0, token='', name='', doc_hash=''):
        try:
            fip = str(ip or '').strip()
            tok = str(token or '').strip()
            if not fip:
                return {'ok': False, 'error': '主机地址为空'}
            if len(tok) < 4:
                return {'ok': False, 'error': '配对码无效（至少 4 位）'}
            try:
                fport = int(port or 0)
            except Exception:  # noqa: BLE001
                fport = 0
            if fport <= 0 or fport > 65535:
                fport = self.tcp_port
            self._stop_internal()
            with self._lock:
                self._gen += 1
                my_gen = self._gen
                self._role = 'slave'
                self._running = True
                self._last_error = ''
                self._device_name = self._clean_name(name, 'PC从机')
                self._token = tok
                self._slave_ip = fip
                self._slave_port = fport
                self._slave_state = 'connecting'
                self._slave_host = ''
                self._slave_host_ip = fip
                self._slave_connected = False
                self._slave_rtt = -1
                self._slave_attempt = 0
            threading.Thread(target=self._sched_loop, args=(my_gen,), daemon=True, name='wzq-sched').start()
            threading.Thread(target=self._slave_loop,
                             args=(my_gen, fip, fport, tok, self._device_name, str(doc_hash or '')),
                             daemon=True, name='wzq-slave').start()
            _sync_keepawake_start()
            return {'ok': True}
        except Exception as t:  # noqa: BLE001
            err = str(t) or t.__class__.__name__
            try:
                self._stop_internal()
            except Exception:  # noqa: BLE001
                pass
            return {'ok': False, 'error': err}

    def stop(self):
        with self._lock:
            was = self._running or bool(self._role)
        self._stop_internal()
        if was:
            self._emit({'e': 'stopped'})

    def _stop_internal(self):
        with self._lock:
            self._stopping = True
            self._gen += 1
            self._running = False
            ss = self._server
            self._server = None
            ud = self._udp
            self._udp = None
            peers = list(self._peers.values())
            self._peers = {}
            sl = self._slave_sock
            self._slave_sock = None
        for s in (ss, ud, sl):
            self._close_sock(s)
        for p in peers:
            p.closed = True
            self._close_sock(p.sock)
        with self._lock:
            self._slave_connected = False
            self._slave_state = ''
            self._slave_attempt = 0
            self._role = ''
            self._last_error = ''
            self._stopping = False
        _sync_keepawake_stop()

    def _emit_slave_status(self, my_gen, state, extra=None):
        with self._lock:
            if self._gen != my_gen or self._role != 'slave':
                return
            self._slave_state = state
        ev = {'e': 'status', 'state': state}
        if extra:
            ev.update(extra)
        self._emit(ev)

    # ---- 主机：接入 / 读写 ----
    def _accept_loop(self, my_gen, ss):
        while True:
            with self._lock:
                if self._gen != my_gen or not self._running or self._role != 'host':
                    break
            try:
                ss.settimeout(0.5)
                s, addr = ss.accept()
            except socket.timeout:
                continue
            except Exception:  # noqa: BLE001
                break
            threading.Thread(target=self._handle_incoming, args=(s, addr, my_gen), daemon=True, name='wzq-hello').start()

    def _deny(self, s, reason):
        try:
            self._raw_send(s, {'t': 'deny', 'reason': reason})
        except Exception:  # noqa: BLE001
            pass
        self._close_sock(s)

    def _handle_incoming(self, s, addr, my_gen):
        try:
            s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            s.settimeout(self.HELLO_TIMEOUT_MS / 1000.0)
            rf = s.makefile('rb')
            line = rf.readline(1024 * 1024)
            if not line:
                self._close_sock(s)
                return
            try:
                hello = json.loads(line.decode('utf-8'))
            except Exception:  # noqa: BLE001
                hello = None
            if not isinstance(hello, dict) or hello.get('t') != 'hello':
                self._deny(s, 'bad')
                return
            if int(hello.get('proto') or 0) != self.PROTO:
                self._deny(s, 'proto')
                return
            with self._lock:
                token_ok = (str(hello.get('token') or '') == self._token)
            if not token_ok:
                self._deny(s, 'token')
                return
            with self._lock:
                if self._gen != my_gen or not self._running or self._role != 'host':
                    self._close_sock(s)
                    return
                if len(self._peers) >= self.MAX_PEERS:
                    self._deny(s, 'full')
                    return
                self._peer_seq += 1
                ip = addr[0] if addr else ''
                p = _SyncPeer('p%d' % self._peer_seq, s, ip)
                p.name = self._clean_name(hello.get('name'), '设备')
                p.doc_hash = str(hello.get('docHash') or '')
                ok = {'t': 'ok', 'proto': self.PROTO, 'host': self._host_name, 'peers': len(self._peers) + 1}
                if not self._raw_send(s, ok):
                    self._close_sock(s)
                    return
                try:
                    s.settimeout(None)
                except Exception:  # noqa: BLE001
                    pass
                p.last_seen = time.time() * 1000.0
                self._peers[p.id] = p
                count = len(self._peers)
            # 先告诉页面有新从机，再启动读线程：避免从机极快地发来 pull 时，
            # 页面还没把 peer 记进 SY.peers，导致 caps 丢失、大稿不能走分片
            self._emit({'e': 'peer', 'act': 'up', 'id': p.id, 'name': p.name, 'ip': p.ip,
                        'docHash': p.doc_hash, 'count': count})
            threading.Thread(target=self._peer_reader, args=(p, rf, my_gen), daemon=True, name='wzq-prd').start()
            threading.Thread(target=self._peer_writer, args=(p, my_gen), daemon=True, name='wzq-pwr').start()
        except Exception:  # noqa: BLE001
            self._close_sock(s)

    def _peer_reader(self, p, rf, my_gen):
        try:
            while not p.closed:
                with self._lock:
                    if self._gen != my_gen or not self._running:
                        break
                line = rf.readline(2 * 1024 * 1024)
                if not line:
                    break
                p.last_seen = time.time() * 1000.0
                try:
                    o = json.loads(line.decode('utf-8'))
                except Exception:  # noqa: BLE001
                    continue
                if not isinstance(o, dict):
                    continue
                t = o.get('t')
                if t == 'hb':
                    continue
                if t == 'ping':
                    self._peer_enqueue(p, {'t': 'pong', 'ts': o.get('ts')}, bulk=False)
                    continue
                if t == 'pong':
                    try:
                        rtt = time.time() * 1000.0 - float(o.get('ts') or 0)
                        if 0 <= rtt < 60000:
                            p.rtt = int(rtt)
                    except Exception:  # noqa: BLE001
                        pass
                    continue
                if t == 'bye':
                    break
                self._emit({'e': 'msg', 'from': p.id, 'data': o})
        except Exception:  # noqa: BLE001
            pass
        self._drop_peer(p, 'lost')

    def _peer_enqueue(self, p, obj, bulk=False):
        data = self._line(obj)
        if not data or p.closed:
            return False
        q = p.bulk if bulk else p.out
        try:
            q.put_nowait(data)
            return True
        except queue.Full:
            try:
                q.get_nowait()
                q.put_nowait(data)
            except Exception:  # noqa: BLE001
                pass
            return False

    def _peer_writer(self, p, my_gen):
        try:
            while not p.closed:
                data = None
                # 实时包优先；没有再看 bulk
                try:
                    data = p.out.get_nowait()
                except queue.Empty:
                    try:
                        data = p.bulk.get_nowait()
                    except queue.Empty:
                        pass
                if data is None:
                    try:
                        data = p.out.get(timeout=0.2)
                    except queue.Empty:
                        with self._lock:
                            if p.closed or not self._running or self._gen != my_gen:
                                break
                        continue
                with p.wlock:
                    if p.closed:
                        break
                    p.sock.sendall(data)
        except Exception:  # noqa: BLE001
            pass
        self._drop_peer(p, 'write')

    def _drop_peer(self, p, why):
        if p is None:
            return
        with self._lock:
            if p.closed:
                return
            p.closed = True
            removed = self._peers.pop(p.id, None) is not None
            stopping = self._stopping
            count = len(self._peers)
        self._close_sock(p.sock)
        if not removed or stopping:
            return
        self._emit({'e': 'peer', 'act': 'down', 'id': p.id, 'name': p.name, 'reason': why or '', 'count': count})

    def kick(self, peer_id):
        pid = str(peer_id or '')
        with self._lock:
            p = self._peers.get(pid)
        if p is None:
            return False
        try:
            with p.wlock:
                self._raw_send(p.sock, {'t': 'bye'})
        except Exception:  # noqa: BLE001
            pass
        self._drop_peer(p, 'kick')
        return True

    # ---- 发送 ----
    def send_to(self, peer_id, payload, bulk=False):
        if payload is None:
            return False
        if isinstance(payload, str):
            txt = payload.strip()
            if not txt:
                return False
            try:
                obj = json.loads(txt)
            except Exception:  # noqa: BLE001
                return False
        else:
            obj = payload
        if not isinstance(obj, dict):
            return False
        pid = str(peer_id or '')
        if self._role == 'host':
            any_ok = False
            with self._lock:
                peers = list(self._peers.values())
            for p in peers:
                if p.closed:
                    continue
                if pid and p.id != pid:
                    continue
                if self._peer_enqueue(p, obj, bulk=bulk):
                    any_ok = True
            return any_ok
        if self._role == 'slave':
            return self._slave_write(obj)
        return False

    def _slave_write(self, obj):
        data = self._line(obj)
        if not data:
            return False
        with self._slave_wlock:
            s = self._slave_sock
            if s is None:
                return False
            try:
                s.sendall(data)
                return True
            except Exception:  # noqa: BLE001
                self._close_sock(s)
                return False

    # ---- 从机：连接 / 重连 / 读取 ----
    def _slave_loop(self, my_gen, host, port, tok, name, doc_hash):
        attempt = 0
        while True:
            with self._lock:
                if self._gen != my_gen or not self._running or self._role != 'slave':
                    return
                self._slave_attempt = attempt
            extra = {'attempt': attempt, 'max': self.SLAVE_MAX_RETRY} if attempt > 0 else None
            self._emit_slave_status(my_gen, 'connecting' if attempt == 0 else 'reconnecting', extra)
            s = None
            try:
                s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                s.settimeout(4.0)
                s.connect((host, port))
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                s.settimeout(self.HELLO_TIMEOUT_MS / 1000.0)
                with self._slave_wlock:
                    self._slave_sock = s
                hello = {'t': 'hello', 'proto': self.PROTO, 'token': tok, 'name': name, 'docHash': doc_hash}
                if not self._raw_send(s, hello):
                    raise IOError('发送握手失败')
                rf = s.makefile('rb')
                first = rf.readline(1024 * 1024)
                if not first:
                    raise IOError('连接被关闭')
                r = json.loads(first.decode('utf-8'))
                rt = r.get('t') if isinstance(r, dict) else ''
                if rt == 'deny':
                    reason = str(r.get('reason') or '')
                    self._emit_slave_status(my_gen, 'denied', {'reason': reason})
                    self._close_slave_sock(s)
                    with self._lock:
                        if self._gen == my_gen:
                            self._running = False
                    return
                if rt != 'ok':
                    raise IOError('握手失败')
                with self._lock:
                    if self._gen != my_gen or not self._running or self._role != 'slave':
                        self._close_slave_sock(s)
                        return
                try:
                    s.settimeout(None)
                except Exception:  # noqa: BLE001
                    pass
                with self._lock:
                    self._slave_last_seen = time.time() * 1000.0
                    self._slave_rtt = -1
                    self._slave_connected = True
                    self._slave_attempt = 0
                    self._slave_host = str(r.get('host') or '')
                    self._slave_host_ip = host
                attempt = 0
                self._emit_slave_status(my_gen, 'online', {
                    'host': self._slave_host, 'ip': host, 'port': port,
                    'peers': int(r.get('peers') or 1)})
                while True:
                    with self._lock:
                        if self._gen != my_gen or not self._running or self._role != 'slave':
                            break
                    line = rf.readline(2 * 1024 * 1024)
                    if not line:
                        break
                    with self._lock:
                        self._slave_last_seen = time.time() * 1000.0
                    try:
                        o = json.loads(line.decode('utf-8'))
                    except Exception:  # noqa: BLE001
                        continue
                    if not isinstance(o, dict):
                        continue
                    t = o.get('t')
                    if t == 'hb':
                        continue
                    if t == 'ping':
                        with self._slave_wlock:
                            if self._slave_sock is s:
                                self._raw_send(s, {'t': 'pong', 'ts': o.get('ts')})
                        continue
                    if t == 'pong':
                        try:
                            rtt = time.time() * 1000.0 - float(o.get('ts') or 0)
                            if 0 <= rtt < 60000:
                                with self._lock:
                                    self._slave_rtt = int(rtt)
                        except Exception:  # noqa: BLE001
                            pass
                        continue
                    if t == 'bye':
                        break
                    self._emit({'e': 'msg', 'from': 'host', 'data': o})
            except Exception:  # noqa: BLE001
                pass
            self._close_slave_sock(s)
            with self._lock:
                if self._gen != my_gen or not self._running or self._role != 'slave':
                    return
                self._slave_connected = False
            self._emit_slave_status(my_gen, 'offline')
            attempt += 1
            if attempt > self.SLAVE_MAX_RETRY:
                with self._lock:
                    if self._gen != my_gen:
                        return
                self._stop_internal()
                self._emit({'e': 'stopped', 'reason': 'retry_limit', 'attempts': self.SLAVE_MAX_RETRY})
                return
            try:
                if attempt <= 1:
                    time.sleep(0.6)
                elif attempt == 2:
                    time.sleep(1.2)
                else:
                    time.sleep(2.0)
            except Exception:  # noqa: BLE001
                return

    def _close_slave_sock(self, s):
        if s is None:
            return
        with self._slave_wlock:
            if self._slave_sock is s:
                self._slave_sock = None
        self._close_sock(s)

    # ---- 心跳 / 超时 ----
    def _sched_loop(self, my_gen):
        while True:
            with self._lock:
                if self._gen != my_gen or not self._running:
                    return
                role = self._role
                if role == 'host':
                    nap = self.HB_MS if self._peers else 1500
                else:
                    nap = self.HB_MS if self._slave_connected else 1200
            time.sleep(nap / 1000.0)
            with self._lock:
                if self._gen != my_gen or not self._running:
                    return
                role = self._role
                now = time.time() * 1000.0
                if role == 'host':
                    peers = list(self._peers.values())
                    for p in peers:
                        if p.closed:
                            continue
                        if now - p.last_seen > self.TIMEOUT_MS:
                            self._drop_peer(p, 'timeout')
                            continue
                        self._peer_enqueue(p, {'t': 'ping', 'ts': int(now)}, bulk=False)
                elif role == 'slave':
                    if not self._slave_connected:
                        continue
                    if now - self._slave_last_seen > self.SLAVE_TIMEOUT_MS:
                        sl = self._slave_sock
                        if sl is not None:
                            self._close_slave_sock(sl)
                    else:
                        self._slave_write({'t': 'ping', 'ts': int(now)})

    # ---- 局域网发现 ----
    def _udp_responder(self, my_gen):
        ds = None
        try:
            ds = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            ds.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            ds.bind(('0.0.0.0', self.udp_port))
            ds.settimeout(1.0)
            with self._lock:
                self._udp = ds
            while True:
                with self._lock:
                    if self._gen != my_gen or not self._running or self._role != 'host':
                        break
                try:
                    data, addr = ds.recvfrom(512)
                except socket.timeout:
                    continue
                except Exception:  # noqa: BLE001
                    break
                try:
                    txt = data.decode('utf-8', 'ignore').strip()
                except Exception:  # noqa: BLE001
                    continue
                if txt != self.PROBE:
                    continue
                try:
                    resp = self._line({'t': 'host', 'name': self._host_name, 'port': self.tcp_port})
                    ds.sendto(resp, addr)
                except Exception:  # noqa: BLE001
                    pass
        except Exception as t:  # noqa: BLE001
            # UDP 端口占用不影响 TCP 联机，只记错误
            self._last_error = 'UDP发现端口不可用：' + str(t)
        finally:
            with self._lock:
                if self._udp is ds:
                    self._udp = None
            self._close_sock(ds)

    def discover(self):
        with self._lock:
            if self._discovering:
                return False
            self._discovering = True
        threading.Thread(target=self._do_discover, daemon=True, name='wzq-discover').start()
        return True

    def _discover_ifaces(self):
        """v6.6：合并 ipconfig 枚举结果与 socket 反查地址；每个网卡都有定向广播目标。"""
        out = []
        seen = set()
        try:
            ifaces = _lan_local_v4_ifaces()
        except Exception:  # noqa: BLE001
            ifaces = []
        for it in ifaces:
            ip = str(it.get('ip') or '')
            bc = str(it.get('bcast') or '')
            if ip and bc and ip not in seen:
                seen.add(ip)
                out.append({'ip': ip, 'bcast': bc})
        for ip in self._local_addrs(True):
            ip = str(ip or '')
            if not ip or ip in seen or ip.startswith('127.') or ip.startswith('169.254.'):
                continue
            parts = ip.split('.')
            if len(parts) == 4:
                seen.add(ip)
                out.append({'ip': ip, 'bcast': '.'.join(parts[:3] + ['255'])})
        if not out:
            out.append({'ip': '', 'bcast': '255.255.255.255'})
        return out

    def _do_discover(self):
        hosts = []
        seen = set()
        entries = []          # [(sock, [targets...])]
        try:
            probe = self.PROBE.encode('utf-8')
            ifaces = self._discover_ifaces()
            # 每张真实网卡单独建一个 socket 并 bind 到该网卡地址：多网卡时强制从对应网卡发出，回复也从该网卡收回
            for it in ifaces:
                s = None
                try:
                    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                    try:
                        s.bind((it['ip'], 0))
                    except Exception:  # noqa: BLE001
                        s.bind(('', 0))
                    s.setblocking(False)
                    tgts = []
                    if it.get('bcast'):
                        tgts.append(it['bcast'])
                    entries.append((s, tgts))
                except Exception:  # noqa: BLE001
                    self._close_sock(s)
            # 兜底：未绑定 socket + 受限广播，也兼容只有回环/异常网卡的精简环境
            s2 = None
            try:
                s2 = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s2.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                s2.bind(('', 0))
                s2.setblocking(False)
                tgts2 = ['255.255.255.255']
                for it in ifaces:
                    if it.get('bcast') and it['bcast'] not in tgts2:
                        tgts2.append(it['bcast'])
                entries.append((s2, tgts2))
            except Exception:  # noqa: BLE001
                self._close_sock(s2)

            end = time.time() + 2.6
            next_send = 0.0
            last_host_at = 0.0
            buf = 1024
            while entries and time.time() < end:
                if last_host_at and time.time() - last_host_at >= 0.35:
                    break
                now = time.time()
                if now >= next_send:
                    next_send = now + 0.42
                    for s, tgts in entries:
                        for tgt in tgts:
                            try:
                                s.sendto(probe, (tgt, self.udp_port))
                            except Exception:  # noqa: BLE001
                                pass
                try:
                    ready, _, _ = select.select([s for s, _ in entries], [], [], 0.16)
                except Exception:  # noqa: BLE001
                    break
                for s in ready:
                    for _ in range(8):
                        try:
                            data, addr = s.recvfrom(buf)
                        except BlockingIOError:
                            break
                        except Exception:  # noqa: BLE001
                            break
                        try:
                            o = json.loads(bytes(data).decode('utf-8', 'ignore'))
                            if not isinstance(o, dict) or o.get('t') != 'host':
                                continue
                            ip = addr[0] if addr else ''
                            if not ip:
                                continue
                            try:
                                port = int(o.get('port') or self.TCP_PORT)
                            except Exception:  # noqa: BLE001
                                port = self.TCP_PORT
                            if port < 1 or port > 65535:
                                port = self.TCP_PORT
                            key = ip + ':' + str(port)
                            if key in seen:
                                continue
                            seen.add(key)
                            hosts.append({'ip': ip, 'name': str(o.get('name') or '主机')[:24], 'port': port})
                            last_host_at = time.time()
                        except Exception:  # noqa: BLE001
                            continue
        except Exception:  # noqa: BLE001
            pass
        finally:
            for s, _t in entries:
                self._close_sock(s)
            with self._lock:
                self._discovering = False
        hosts.sort(key=lambda h: (h['ip'], h['port']))
        self._emit({'e': 'discovered', 'hosts': hosts})

    # ---- 状态 ----
    def status(self):
        with self._lock:
            o = {'role': self._role, 'running': self._running, 'port': self.tcp_port, 'max': self.MAX_PEERS,
                 'addrs': self._local_addrs(), 'error': self._last_error or ''}
            if self._role == 'host':
                arr = []
                for p in self._peers.values():
                    if p.closed:
                        continue
                    arr.append({'id': p.id, 'name': p.name, 'ip': p.ip, 'rtt': p.rtt, 'docHash': p.doc_hash})
                o['peers'] = arr
            if self._role == 'slave':
                o['state'] = self._slave_state
                o['online'] = self._slave_connected
                o['retry'] = self._slave_attempt
                o['retryMax'] = self.SLAVE_MAX_RETRY
                o['rtt'] = self._slave_rtt
                o['host'] = self._slave_host
                o['hostIp'] = self._slave_host_ip
            return o


class _PromptApi:
    """独立提词窗口自己的桥：一次性拿稿子、自己全屏、自己关掉、改完稿子递回去。

    提词页只认这一个对象，主窗口那套文件／剪贴板／快照全都不挂过去——
    念稿的时候用不上，也不想让第二个窗口有机会碰数据。
    """

    def __init__(self, store, edits=None, cfg_path=None):
        self._store = store          # {'data': '<json>'}, 由主窗口写进来
        self._edits = edits          # queue.Queue：提词窗口改的稿子，回主窗口去落地
        self._cfg_path = cfg_path    # 提词页自己的偏好（宽度、方向、键位）
        self._full = False
        self.win = None
        self.ready = threading.Event()   # v3.3.1：页面第一次要稿子＝桥真的通了
        self.reusable = False            # v3.3.1：启动时就建好＝关窗只隐藏，不销毁
        self._lan = None                 # v3.59：联机同步传输层（用到才建）

    def __dir__(self):
        """同 Api.__dir__：只报公开方法，别让 pywebview 递归钻进 self.win / Event。"""
        cls = type(self)
        names = []
        for name in dir(cls):
            if name.startswith('_'):
                continue
            try:
                if callable(getattr(cls, name, None)):
                    names.append(name)
            except Exception:  # noqa: BLE001
                continue
        return names

    # -- v6.30 字体 -------------------------------------------------------
    def font_read(self, font_id: str = ''):
        """提词窗口读取主窗口按需下载的口播字体（返回 base64，由页面注册 FontFace）。"""
        return _font_read_one(font_id)

    def font_list(self):
        return {'ok': True, 'fonts': _font_list_ready()}

    # -- 稿子 ------------------------------------------------------------
    def get_prompt(self):
        self.ready.set()                 # 桥通了：窗口看门狗据此判断要不要重开
        raw = self._store.get('data') or ''
        try:
            data = json.loads(raw) if raw else {}
            data['cfg'] = self._read_cfg()
            data['rev'] = int(self._store.get('rev') or 0)   # 主界面改动序号：提词页据此轮询增量
            data['lang'] = _ui_lang()
            return json.dumps(data, ensure_ascii=False)
        except Exception:  # noqa: BLE001
            return raw

    # -- 主界面改动（v3.1）-----------------------------------------------
    def poll_prompt(self, rev: int = 0):
        """提词页每 1.2s 问一次：稿子变了没有？

        刻意做成"提词页主动拉"，而不是主进程往这个窗口 evaluate_js 推——
        跨窗口从别的线程注入 JS 会把两边一起卡死（v3.0 联调时踩过），拉取没有这个风险。
        """
        try:
            cur = int(self._store.get('rev') or 0)
            if int(rev or 0) == cur:
                return {'rev': cur, 'lang': _ui_lang()}
            return {'rev': cur, 'data': self._store.get('data') or '', 'lang': _ui_lang()}
        except Exception:  # noqa: BLE001
            return {'rev': 0, 'lang': _ui_lang()}

    def _read_cfg(self):
        try:
            with open(self._cfg_path, 'r', encoding='utf-8') as fh:
                return json.load(fh)
        except Exception:  # noqa: BLE001
            return {}

    def save_cfg(self, cfg: str = ''):
        """提词页的排版/键位设置存到 %APPDATA%：下次开窗、换窗口都还在。

        v3.24 两处改动：
        - **并入**而不是整份覆盖：只改这次带上来的字段，其余保留。以前旧版页面少传一个字段
          就把整份配置抹掉，键位、"上次改到哪儿"一起没。
        - **原子写**：先写 .tmp 再 os.replace，写到一半被打断也不会留下半份 JSON。
        """
        try:
            data = json.loads(cfg) if cfg else {}
            if not isinstance(data, dict):
                data = {}
            cur = {}
            try:
                with open(self._cfg_path, 'r', encoding='utf-8') as fh:
                    cur = json.load(fh)
                if not isinstance(cur, dict):
                    cur = {}
            except Exception:  # noqa: BLE001
                cur = {}
            cur.update(data)
            tmp = self._cfg_path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as fh:
                json.dump(cur, fh, ensure_ascii=False)
            os.replace(tmp, self._cfg_path)
            return True
        except Exception:  # noqa: BLE001
            return False

    # -- 离线语音朗读（v5.2，PC 标准版提词器窗口）-------------------------
    def tts_speak(self, text: str = '', voice: str = 'female', engine: str = 'system', rate: float = 1.0, emotion: bool = True, start_ms: int = 0):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_speak(text, voice, engine, rate, emotion, start_ms)

    def tts_stop(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_stop()

    def tts_status(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用', 'playing': False}
        return tts_engine.tts_status()

    def tts_prewarm(self, voice: str = 'female', engine: str = 'system'):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_prewarm(voice, engine)

    def tts_prepare(self, text: str = '', voice: str = 'female', engine: str = 'system', rate: float = 1.0, emotion: bool = True):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_prepare(text, voice, engine, rate, emotion)

    def tts_pause(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_pause()

    def tts_resume(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_resume()

    def tts_cache_info(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_cache_info()

    def tts_cache_clear(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_cache_clear()

    def tts_voices_status(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_voices_status()

    def tts_download_voices(self, which: str = 'all'):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_download_voices(which)

    # -- v6.0 P0-1：轻量 VAD 语音跟读（实验）--------------------------------
    def vad_start(self, sens: int = 3, hang_ms: int = 400):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_start(sens, hang_ms)

    def vad_cfg(self, sens: int = 3, hang_ms: int = 400):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_cfg(sens, hang_ms)

    def vad_stop(self):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_stop()

    def vad_status(self):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）', 'listening': False, 'speaking': False}
        return vad_listen.vad_status()

    def edit(self, payload: str = ''):
        """暂停时在提词窗口里改的稿子：丢进队列，主窗口那边落地并打「改」标。"""
        try:
            if self._edits is None or not payload:
                return False
            self._edits.put(str(payload))
            return True
        except Exception:  # noqa: BLE001
            return False

    def set_fullscreen(self, on: int = 1):
        try:
            want = bool(on)
            if self.win is None or want == self._full:
                return self._full
            self.win.toggle_fullscreen()
            self._full = want
            return self._full
        except Exception:  # noqa: BLE001
            return False

    def close_self(self):
        """Esc 关窗：提词窗口是独立进程，关掉就整窗销毁（进程随之退出）。

        v3.24：destroy() 之后再挂一个 0.6 秒的硬退出兜底。destroy 走的是 Windows 消息循环，
        极少数情况下会被 WebView2 卡住，表现成"窗口关不掉、还得再按一次"。
        这个进程只服务这一个窗口，退出它不会有副作用。
        """
        try:
            if self._lan is not None:
                self._lan.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            if self.win is not None:
                self.win.destroy()
        except Exception:  # noqa: BLE001
            pass
        try:
            threading.Timer(0.6, os._exit, args=(0,)).start()
        except Exception:  # noqa: BLE001
            pass
        return True

    # -- 时间码浮窗（v3.6）------------------------------------------------
    def clock_pub(self, payload: str = ''):
        """提词器每 0.4 秒把两个计时都报一次：{run, acc, total, trun, pos}。浮窗只读这个文件。"""
        try:
            data = json.loads(payload) if payload else {}
            if not isinstance(data, dict):
                data = {}
            data['at'] = int(time.time() * 1000)
            return _jwrite(_clock_state_path(), data)
        except Exception:  # noqa: BLE001
            return False

    def clock_cmd(self, seq: int = 0):
        """浮窗上按了开始/暂停/复位/±10 秒：提词器取一条就执行，取过的不再执行。"""
        try:
            cmd = _jread(_clock_cmd_path(), {}) or {}
            cur = int(cmd.get('seq') or 0)
            if cur > int(seq or 0) and cmd.get('act'):
                return {'seq': cur, 'act': cmd.get('act'), 'mode': cmd.get('mode') or 'scroll'}
            return {}
        except Exception:  # noqa: BLE001
            return {}

    def clock_open(self):
        return _spawn_clock()

    def clock_close(self):
        return _clock_close()

    # -- 联机同步（v3.59：局域网主从直连，协议对齐安卓 v1.3.8）----------------
    def _lan_sync(self):
        if self._lan is None:
            self._lan = _LanSync()
        return self._lan

    def _js(self, obj):
        try:
            return json.dumps(obj, ensure_ascii=False)
        except Exception:  # noqa: BLE001
            return '{}'

    def sync_start_host(self, name: str = '', token: str = ''):
        try:
            return self._js(self._lan_sync().start_host(name, token))
        except Exception as t:  # noqa: BLE001
            return self._js({'ok': False, 'error': str(t)})

    def sync_start_slave(self, ip: str = '', port=0, token: str = '', name: str = '', doc_hash: str = ''):
        try:
            return self._js(self._lan_sync().start_slave(ip, port, token, name, doc_hash))
        except Exception as t:  # noqa: BLE001
            return self._js({'ok': False, 'error': str(t)})

    def sync_stop(self):
        try:
            if self._lan is not None:
                self._lan.stop()
            return True
        except Exception:  # noqa: BLE001
            return False

    def sync_send(self, peer_id: str = '', payload: str = ''):
        try:
            return bool(self._lan_sync().send_to(peer_id, payload, bulk=False))
        except Exception:  # noqa: BLE001
            return False

    def sync_send_bulk(self, peer_id: str = '', payload: str = ''):
        try:
            return bool(self._lan_sync().send_to(peer_id, payload, bulk=True))
        except Exception:  # noqa: BLE001
            return False

    def sync_status(self):
        try:
            return self._js(self._lan_sync().status())
        except Exception as t:  # noqa: BLE001
            return self._js({'role': '', 'running': False, 'error': str(t)})

    def sync_poll(self, cursor=0):
        try:
            return self._js(self._lan_sync().poll(cursor))
        except Exception as t:  # noqa: BLE001
            return self._js({'cursor': cursor, 'events': [], 'error': str(t)})

    def sync_discover(self):
        try:
            return bool(self._lan_sync().discover())
        except Exception:  # noqa: BLE001
            return False

    def sync_kick(self, peer_id: str = ''):
        try:
            return bool(self._lan_sync().kick(peer_id))
        except Exception:  # noqa: BLE001
            return False

    def report(self, info: str = ''):
        """自检用：提词页把自身视口和段数报回来，落到 _probe.txt（正常使用时只是往文件写一行）。"""
        try:
            with open('_probe.txt', 'a', encoding='utf-8') as fh:
                fh.write('page: %s\n' % info)
        except Exception:  # noqa: BLE001
            pass
        return True


# ---------------------------------------------------------------- v6.30 字体按需下载
FONT_DL_META = {
    'sourcehan': {
        'name': '思源黑体 / Noto Sans SC', 'family': 'Source Han Sans SC',
        'file': 'sourcehan.otf', 'mime': 'font/otf',
        'urls': [
            'https://gcore.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf',
            'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf',
            'https://fastly.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf',
            'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf',
        ],
    },
    'notoserif': {
        'name': '思源宋体 / Noto Serif SC', 'family': 'Noto Serif SC',
        'file': 'notoserif.otf', 'mime': 'font/otf',
        'urls': [
            'https://gcore.jsdelivr.net/gh/notofonts/noto-cjk@main/Serif/SubsetOTF/SC/NotoSerifSC-Regular.otf',
            'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Serif/SubsetOTF/SC/NotoSerifSC-Regular.otf',
            'https://fastly.jsdelivr.net/gh/notofonts/noto-cjk@main/Serif/SubsetOTF/SC/NotoSerifSC-Regular.otf',
            'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Serif/SubsetOTF/SC/NotoSerifSC-Regular.otf',
        ],
    },
    'harmony': {
        'name': 'HarmonyOS Sans（鸿蒙黑体）', 'family': 'HarmonyOS Sans SC',
        'file': 'harmony.ttf', 'mime': 'font/ttf',
        'urls': [
            'https://unpkg.com/arthub-pdf-fonts@1.0.2/HarmonyOS_Sans_SC_Regular.ttf',
            'https://cdn.jsdelivr.net/npm/arthub-pdf-fonts@1.0.2/HarmonyOS_Sans_SC_Regular.ttf',
            'https://fastly.jsdelivr.net/npm/arthub-pdf-fonts@1.0.2/HarmonyOS_Sans_SC_Regular.ttf',
            'https://gcore.jsdelivr.net/npm/arthub-pdf-fonts@1.0.2/HarmonyOS_Sans_SC_Regular.ttf',
        ],
    },
    'misans': {
        'name': 'MiSans（小米）', 'family': 'MiSans',
        'file': 'misans.otf', 'mime': 'font/otf',
        'urls': [
            'https://unpkg.com/@fontpkg/mi-sans@4.3.0/MiSans-Regular.otf',
            'https://gcore.jsdelivr.net/npm/@fontpkg/mi-sans@4.3.0/MiSans-Regular.otf',
            'https://cdn.jsdelivr.net/npm/@fontpkg/mi-sans@4.3.0/MiSans-Regular.otf',
            'https://fastly.jsdelivr.net/npm/@fontpkg/mi-sans@4.3.0/MiSans-Regular.otf',
        ],
    },
    'puhui': {
        'name': '阿里巴巴普惠体', 'family': 'Alibaba PuHuiTi 3.0',
        'file': 'puhui.ttf', 'mime': 'font/ttf',
        'urls': [
            'https://unpkg.com/@fontpkg/alibaba-pu-hui-ti-3-0@3.1.2/AlibabaPuHuiTi-3-55-Regular.ttf',
            'https://cdn.jsdelivr.net/npm/@fontpkg/alibaba-pu-hui-ti-3-0@3.1.2/AlibabaPuHuiTi-3-55-Regular.ttf',
            'https://gcore.jsdelivr.net/npm/@fontpkg/alibaba-pu-hui-ti-3-0@3.1.2/AlibabaPuHuiTi-3-55-Regular.ttf',
            'https://fastly.jsdelivr.net/npm/@fontpkg/alibaba-pu-hui-ti-3-0@3.1.2/AlibabaPuHuiTi-3-55-Regular.ttf',
        ],
    },
    'wenkai': {
        'name': '霞鹜文楷（LXGW WenKai）', 'family': 'LXGW WenKai',
        'file': 'wenkai.ttf', 'mime': 'font/ttf',
        'urls': [
            'https://unpkg.com/jiki-fonts@1.0.1/lxgw-wenkai-regular.ttf',
            'https://gcore.jsdelivr.net/npm/jiki-fonts@1.0.1/lxgw-wenkai-regular.ttf',
            'https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/LXGWWenKai-Regular.ttf',
            'https://cdn.jsdelivr.net/npm/jiki-fonts@1.0.1/lxgw-wenkai-regular.ttf',
            'https://fastly.jsdelivr.net/npm/jiki-fonts@1.0.1/lxgw-wenkai-regular.ttf',
        ],
    },
}
FONT_DL_LOCK = threading.Lock()
FONT_DL_MIN = 65536
FONT_DL_LIMIT = 64 * 1024 * 1024
_FONT_HEADS = (b'\x00\x01\x00\x00', b'OTTO', b'true', b'ttcf', b'wOFF', b'wOF2')


def _font_dir() -> str:
    d = os.path.join(_data_dir(), 'fonts')
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:  # noqa: BLE001
        pass
    return d


def _font_path(font_id: str):
    m = FONT_DL_META.get(str(font_id or '').strip())
    if not m:
        return None
    return os.path.join(_font_dir(), m['file'])


def _font_valid(path) -> bool:
    try:
        if not path or not os.path.isfile(path) or os.path.getsize(path) < FONT_DL_MIN:
            return False
        with open(path, 'rb') as fh:
            head = fh.read(4)
        return head in _FONT_HEADS
    except Exception:  # noqa: BLE001
        return False


def _font_list_ready():
    return [fid for fid in FONT_DL_META if _font_valid(_font_path(fid))]


def _font_download_one(font_id: str = ''):
    fid = str(font_id or '').strip()
    m = FONT_DL_META.get(fid)
    if not m:
        return {'ok': False, 'error': '未知字体'}
    path = _font_path(fid)
    if _font_valid(path):
        try:
            return {'ok': True, 'already': True, 'id': fid, 'family': m['family'],
                    'size': os.path.getsize(path)}
        except Exception:  # noqa: BLE001
            pass
    if not FONT_DL_LOCK.acquire(timeout=5):
        return {'ok': False, 'error': '已有字体正在下载，请稍候'}
    try:
        if _font_valid(path):
            return {'ok': True, 'already': True, 'id': fid, 'family': m['family'],
                    'size': os.path.getsize(path)}
        last_err = '网络不可用，请稍后重试'
        for url in (m.get('urls') or []):
            part = path + '.part'
            try:
                req = urllib.request.Request(url, headers={
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                })
                with urllib.request.urlopen(req, timeout=30) as resp:
                    try:
                        cl = int(resp.headers.get('Content-Length') or 0)
                    except Exception:  # noqa: BLE001
                        cl = 0
                    if cl > FONT_DL_LIMIT:
                        raise ValueError('字体文件过大')
                    total = 0
                    head = b''
                    with open(part, 'wb') as fh:
                        while True:
                            chunk = resp.read(65536)
                            if not chunk:
                                break
                            if len(head) < 4:
                                head = (head + chunk)[:4]
                            total += len(chunk)
                            if total > FONT_DL_LIMIT:
                                raise ValueError('字体文件过大')
                            fh.write(chunk)
                if total < FONT_DL_MIN:
                    raise ValueError('下载不完整')
                if head[:4] not in _FONT_HEADS:
                    raise ValueError('下载内容不是有效字体')
                os.replace(part, path)
                return {'ok': True, 'id': fid, 'family': m['family'], 'size': total, 'source': url}
            except Exception as exc:  # noqa: BLE001
                last_err = str(exc)[:160] or '网络不可用，请稍后重试'
                try:
                    os.remove(part)
                except OSError:
                    pass
        return {'ok': False, 'error': last_err}
    finally:
        try:
            FONT_DL_LOCK.release()
        except RuntimeError:
            pass


def _font_read_one(font_id: str = ''):
    fid = str(font_id or '').strip()
    m = FONT_DL_META.get(fid)
    if not m:
        return {'ok': False, 'error': '未知字体'}
    path = _font_path(fid)
    if not _font_valid(path):
        return {'ok': False, 'error': '尚未下载该字体'}
    try:
        with open(path, 'rb') as fh:
            data = fh.read()
        return {'ok': True, 'id': fid, 'family': m['family'], 'mime': m.get('mime', 'font/ttf'),
                'size': len(data), 'data_b64': base64.b64encode(data).decode('ascii')}
    except Exception as exc:  # noqa: BLE001
        return {'ok': False, 'error': str(exc)[:160]}


# ---------------------------------------------------------------- JS 桥
class Api:
    def __init__(self):
        self.win = None
        self._full = False
        self.last_dir = os.path.join(os.path.expanduser('~'), 'Documents')
        if not os.path.isdir(self.last_dir):
            self.last_dir = os.path.expanduser('~')
        # 只记住"我们自己保存过的工作副本"路径，打开的原稿永不回写
        self.current_path = None
        # 提词：独立窗口只开一个（**独立进程**，v3.3.2），再按 F9 就换内容，不叠窗口
        self._pproc = None
        self._spawn_lock = threading.Lock()   # 连按两下 F9 时别同时拉起两个提词进程
        self._pstore = _SharedStore(_prompt_state_path())   # 提词稿 + 改动序号（跨进程共享）
        self._prompt_data = ''
        # v3.0 提词窗口改的稿子：改稿从 jsonl 里读回来，落地到主窗口页面
        self._edit_q = _EditLog(_prompt_edit_path())
        self._edit_pump = None
        self._cfg_path = _prompt_cfg_path()
        # 收起：记住收起前的窗口矩形，展开时原样还回去
        self._rect = None
        self._collapsed = False
        # v6.8：AI 服务延迟初始化（首次调用时才读 ai_config.json，避免拖慢启动）
        self._ai_svc = None
        self._ai_lock = threading.Lock()

    def __dir__(self):
        """只把公开的桥方法报给 pywebview —— 这是 v3.4 那场 CPU/内存雪崩的根。

        pywebview 注入 api 时会 dir(js_api) 然后**递归遍历所有非方法属性**
        （util.py::get_functions）。碰到 self.win（Window 对象）就会一路钻
        进 WinForms / COM：native → ActiveControl → ModifierKeys → 再往下，
        每次都跨线程读属性、把属性链拼进日志（…ModifierKeys.Add.Add.Add…），
        最后 RecursionError 把整份注入推翻 —— 页面拿到空壳 api（F9 只能退回
        页内提词），同时日志字符串越拼越长，CPU 66%、内存每秒涨几十 MB。
        只暴露 callable 的公开方法，把递归彻底掐断。
        """
        cls = type(self)
        names = []
        for name in dir(cls):
            if name.startswith('_'):
                continue
            try:
                if callable(getattr(cls, name, None)):
                    names.append(name)
            except Exception:  # noqa: BLE001
                continue
        return names

    # -- v6.30 字体按需下载 -------------------------------------------------
    def font_list(self):
        """列出已下载到本机软件数据目录的字体 id。"""
        return {'ok': True, 'fonts': _font_list_ready()}

    def font_download(self, font_id: str = ''):
        """下载指定字体到 %APPDATA%\\文字切切\\fonts\\（不写系统字体库）。"""
        return _font_download_one(font_id)

    def font_read(self, font_id: str = ''):
        """读取已下载字体（base64），供页面注册 FontFace 立即生效。"""
        return _font_read_one(font_id)

    # -- 页面首帧就绪通知 ----------------------------------------------
    # 页面把界面画好了才回调这里，随即收掉原生启动窗（延 0.18s，让两边对齐再交接）
    def boot_ready(self):
        _slog('boot_ready from page')
        threading.Timer(0.18, _splash_close).start()
        return True

    # -- 界面语言（v3.8）：主界面点了中/EN，写一份共享配置给另外两扇窗 -------------
    def ui_setlang(self, lang: str = ''):
        return _ui_setlang(lang)

    def ui_getlang(self):
        return _ui_lang()

    # -- 离线语音朗读（v5.2，PC 标准版主界面 + 内置提词器）---------------
    def tts_speak(self, text: str = '', voice: str = 'female', engine: str = 'system', rate: float = 1.0, emotion: bool = True, start_ms: int = 0):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_speak(text, voice, engine, rate, emotion, start_ms)

    def tts_stop(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_stop()

    def tts_status(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用', 'playing': False}
        return tts_engine.tts_status()

    def tts_prewarm(self, voice: str = 'female', engine: str = 'system'):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_prewarm(voice, engine)

    def tts_prepare(self, text: str = '', voice: str = 'female', engine: str = 'system', rate: float = 1.0, emotion: bool = True):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_prepare(text, voice, engine, rate, emotion)

    def tts_pause(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_pause()

    def tts_resume(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_resume()

    def tts_cache_info(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_cache_info()

    def tts_cache_clear(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_cache_clear()

    def tts_voices_status(self):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_voices_status()

    def tts_download_voices(self, which: str = 'all'):
        if tts_engine is None:
            return {'ok': False, 'error': '语音模块不可用'}
        return tts_engine.tts_download_voices(which)

    # -- v6.0 P0-1：轻量 VAD 语音跟读（实验）--------------------------------
    def vad_start(self, sens: int = 3, hang_ms: int = 400):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_start(sens, hang_ms)

    def vad_cfg(self, sens: int = 3, hang_ms: int = 400):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_cfg(sens, hang_ms)

    def vad_stop(self):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）'}
        return vad_listen.vad_stop()

    def vad_status(self):
        if vad_listen is None:
            return {'ok': False, 'error': 'VAD 模块不可用（仅 PC 版）', 'listening': False, 'speaking': False}
        return vad_listen.vad_status()

    # -- 提词器键位读写（v5.5：设置中心语音组里直接改提词器朗读热键）------
    _PROMPT_KEY_DEF = {'tts': 'Ctrl+Alt+r'}

    def prompt_keys(self):
        """读提词器键位（%APPDATA%\\文字切切\\prompt_cfg.json 的 keys 段）。

        提词器在它自己的窗口里用这套键位，主界面不共用；设置中心只做展示与改键，
        所以单独开一对读写方法，写的时候只替换 keys，绝不动排版、位置等其他字段。
        """
        try:
            path = _prompt_cfg_path()
            cfg = {}
            try:
                with open(path, 'r', encoding='utf-8') as fh:
                    cfg = json.load(fh)
                if not isinstance(cfg, dict):
                    cfg = {}
            except Exception:  # noqa: BLE001
                cfg = {}
            keys = cfg.get('keys') if isinstance(cfg.get('keys'), dict) else {}
            out = dict(self._PROMPT_KEY_DEF)
            for k, v in keys.items():
                if isinstance(v, str) and v:
                    out[str(k)] = v
            return {'ok': True, 'keys': out, 'path': path}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'error': '读取提词器键位失败：%s' % exc}

    def prompt_key_set(self, action: str = 'tts', keyspec: str = ''):
        """只改一个提词器动作键：合并写 keys，其余配置原样保留，原子写盘。"""
        try:
            action = str(action or '').strip()
            keyspec = str(keyspec or '').strip()
            if not action or not keyspec:
                return {'ok': False, 'error': '参数为空'}
            path = _prompt_cfg_path()
            cfg = {}
            try:
                with open(path, 'r', encoding='utf-8') as fh:
                    cfg = json.load(fh)
                if not isinstance(cfg, dict):
                    cfg = {}
            except Exception:  # noqa: BLE001
                cfg = {}
            keys = cfg.get('keys') if isinstance(cfg.get('keys'), dict) else {}
            keys[action] = keyspec
            cfg['keys'] = keys
            d = os.path.dirname(path)
            if d:
                os.makedirs(d, exist_ok=True)
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as fh:
                json.dump(cfg, fh, ensure_ascii=False)
            os.replace(tmp, path)
            return {'ok': True, 'keys': keys, 'path': path}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'error': '写入提词器键位失败：%s' % exc}

    # -- 原生保存对话框 -------------------------------------------------
    def save_file(self, name: str, text: str, save_as: int = 0):
        try:
            ext = os.path.splitext(str(name or ''))[1].lower()
            if ext in ('.html', '.htm'):
                ftypes = ('网页对照表 (*.html;*.htm)', '所有文件 (*.*)')
            elif ext in ('.txt', '.md', '.csv', '.tsv'):
                ftypes = ('纯文本 (*.txt;*.md;*.csv;*.tsv)', '所有文件 (*.*)')
            else:
                ftypes = ('工作副本或文本 (*.json;*.txt;*.md)', '所有文件 (*.*)')
            if not save_as and self.current_path:
                with open(self.current_path, 'w', encoding='utf-8', newline='') as f:
                    f.write(str(text))
                return {'ok': True, 'path': self.current_path, 'silent': True}

            dlg = getattr(webview, 'FileDialog', None)
            kind = dlg.SAVE if dlg else 20
            paths = self.win.create_file_dialog(
                kind,
                directory=self.last_dir,
                save_filename=str(name or '文字切切.json'),
                file_types=ftypes,
            )
            if not paths:
                return {'ok': False, 'msg': '已取消保存'}
            path = paths[0] if isinstance(paths, (list, tuple)) else str(paths)
            if not os.path.splitext(path)[1]:
                path += '.json'
            with open(path, 'w', encoding='utf-8', newline='') as f:
                f.write(str(text))
            self.last_dir = os.path.dirname(path)
            self.current_path = path
            return {'ok': True, 'path': path}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': '保存失败：%s' % exc}

    # -- v6.17：托盘退出改为页面内确认后，由页面回调完成真正退出 --------------
    def quit_now(self):
        global _quit_in_progress
        try:
            _finish_quit(self.win)
        except Exception:  # noqa: BLE001
            with _quit_lock:
                _quit_in_progress = False
            _safe_exit(0)
        return True

    def quit_cancel(self):
        global _quit_in_progress
        with _quit_lock:
            _quit_in_progress = False
        return True

    # -- 二进制保存（Word .docx）-----------------------------------------
    def save_bytes(self, name: str, b64: str):
        try:
            raw = base64.b64decode(str(b64))
            dlg = getattr(webview, 'FileDialog', None)
            kind = dlg.SAVE if dlg else 20
            paths = self.win.create_file_dialog(
                kind,
                directory=self.last_dir,
                save_filename=str(name or '导出.docx'),
                file_types=('Word 文档 (*.docx)', '所有文件 (*.*)'),
            )
            if not paths:
                return {'ok': False, 'msg': '已取消导出'}
            path = paths[0] if isinstance(paths, (list, tuple)) else str(paths)
            if not os.path.splitext(path)[1]:
                path += '.docx'
            with open(path, 'wb') as f:
                f.write(raw)
            self.last_dir = os.path.dirname(path)
            return {'ok': True, 'path': path}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': '导出失败：%s' % exc}

    # -- 原生打开对话框 -------------------------------------------------
    def open_file(self):
        try:
            dlg = getattr(webview, 'FileDialog', None)
            kind = dlg.OPEN if dlg else 10
            paths = self.win.create_file_dialog(
                kind,
                directory=self.last_dir,
                allow_multiple=False,
                file_types=(
                    '会议文字 (*.txt;*.md;*.markdown;*.log;*.csv;*.tsv;*.json;*.docx;*.doc;*.html;*.htm;*.rtf)',
                    'Word 文档 (*.docx;*.doc)',
                    '所有文件 (*.*)',
                ),
            )
            if not paths:
                return {'ok': False}
            path = paths[0] if isinstance(paths, (list, tuple)) else str(paths)
            if os.path.basename(path).startswith('~$'):
                return {'ok': False, 'msg': '这是 Word 打开文档时留下的临时文件（~$ 开头），请选真正的文档'}
            size = os.path.getsize(path)
            if size > 32 * 1024 * 1024:
                return {'ok': False, 'msg': '文件太大（超过 32MB），先拆一下再打开'}

            ext = os.path.splitext(path)[1].lower()
            with open(path, 'rb') as f:
                raw = f.read()

            heads = []
            if ext == '.docx':
                try:
                    info = docx_structured(path)
                    text = info['text']
                    heads = info['heads']
                except Exception:  # noqa: BLE001
                    text = word_text(path, raw)
            elif ext == '.doc':
                text, heads = word_import(path, raw)
            elif ext == '.pdf':
                return {'ok': False, 'msg': 'PDF 直接读不出文字，请先转成 .docx 或 .txt'}
            elif ext in ('.html', '.htm'):
                text = html_text(raw)
            elif ext == '.rtf':
                text = rtf_text(raw)
            else:
                text = decode_bytes(raw)

            if not text.strip():
                return {'ok': False, 'msg': '这个文件里没有可识别的文字'}
            self.last_dir = os.path.dirname(path)
            # 打开的原稿只读：不记住为可回写路径，保存一律另存
            self.current_path = None
            return {'ok': True, 'name': os.path.basename(path), 'path': path,
                    'text': text, 'heads': heads, 'bytes': size}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': '打开失败：%s' % exc}

    # -- 多文档（v3.4）：每个标签一份 json 文件，另有一个 index.json 记顺序与当前页 --
    def _docs_dir(self):
        d = os.path.join(os.path.dirname(_prompt_state_path()), 'docs')
        if not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        return d

    def docs_boot(self):
        """开机一次：读 index + 每份文档，一次性交给页面（一次 IPC 装配 100 个标签）。"""
        try:
            d = self._docs_dir()
            idx_path = os.path.join(d, 'index.json')
            items, closed_items, active = [], [], ''
            if os.path.isfile(idx_path):
                try:
                    with open(idx_path, 'r', encoding='utf-8') as fh:
                        o = json.load(fh)
                    items = o.get('docs') or []
                    closed_items = o.get('closed') or []
                    active = o.get('active') or ''
                except Exception:  # noqa: BLE001
                    items, closed_items, active = [], [], ''
            out = []
            for it in items[:400]:
                did = str(it.get('id') or '')
                if not did or not did.replace('-', '').replace('_', '').isalnum():
                    continue
                p = os.path.join(d, did + '.json')
                if not os.path.isfile(p):
                    continue
                try:
                    with open(p, 'r', encoding='utf-8') as fh:
                        data = json.load(fh)
                except Exception:  # noqa: BLE001
                    continue
                out.append({'id': did, 'name': it.get('name') or '', 'data': data})
            # v4.6：已关闭标签的文稿 JSON 仍留在 docs/ 下，按 index.json 的 closed 列表读回，
            # 供「最近关闭 / 恢复」使用；只有记录被顶掉或清空时才真正删文件。
            closed_out = []
            for it in closed_items[:40]:
                did = str(it.get('id') or '')
                if not did or not did.replace('-', '').replace('_', '').isalnum():
                    continue
                p = os.path.join(d, did + '.json')
                if not os.path.isfile(p):
                    continue
                try:
                    with open(p, 'r', encoding='utf-8') as fh:
                        data = json.load(fh)
                except Exception:  # noqa: BLE001
                    continue
                closed_out.append({'id': did, 'name': it.get('name') or '',
                                   'closedAt': int(it.get('closedAt') or 0), 'data': data})
            return {'ok': True, 'active': active, 'docs': out, 'closed': closed_out}
        except Exception as exc:  # noqa: BLE001
            _slog('docs_boot !! %r' % (exc,))
            return {'ok': False, 'msg': str(exc)}

    def doc_put(self, doc_id: str, payload: str):
        """落盘一份文档（只写这一份，不碰其它标签）。"""
        try:
            did = str(doc_id or '')
            if not did or not did.replace('-', '').replace('_', '').isalnum():
                return {'ok': False, 'msg': 'bad id'}
            p = os.path.join(self._docs_dir(), did + '.json')
            tmp = p + '.tmp'
            with open(tmp, 'w', encoding='utf-8', newline='') as fh:
                fh.write(str(payload))
            os.replace(tmp, p)
            return {'ok': True}
        except Exception as exc:  # noqa: BLE001
            _slog('doc_put !! %r' % (exc,))
            return {'ok': False, 'msg': str(exc)}

    def doc_index(self, payload: str):
        """记标签顺序 + 当前页。"""
        try:
            o = json.loads(str(payload or '{}'))
            p = os.path.join(self._docs_dir(), 'index.json')
            tmp = p + '.tmp'
            with open(tmp, 'w', encoding='utf-8', newline='') as fh:
                json.dump(o, fh, ensure_ascii=False)
            os.replace(tmp, p)
            return {'ok': True}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': str(exc)}

    def doc_del(self, doc_id: str):
        try:
            did = str(doc_id or '')
            if not did or not did.replace('-', '').replace('_', '').isalnum():
                return {'ok': False}
            p = os.path.join(self._docs_dir(), did + '.json')
            if os.path.isfile(p):
                os.remove(p)
            return {'ok': True}
        except Exception:  # noqa: BLE001
            return {'ok': False}

    # -- 话本模板缓存（v3.14）------------------------------------------
    # 每次启动都从话本开场，但话本要现场"识别"一遍才成块，四百多个块要小一秒。
    # 把建成的话本存成 _template.json（退出不清理），下次直接读它，省掉那次识别。
    def tpl_get(self):
        try:
            p = os.path.join(self._docs_dir(), '_template.json')
            if not os.path.isfile(p):
                return {'ok': False}
            with open(p, 'r', encoding='utf-8') as fh:
                return {'ok': True, 'data': json.load(fh)}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': str(exc)}

    def tpl_put(self, payload: str):
        try:
            p = os.path.join(self._docs_dir(), '_template.json')
            tmp = p + '.tmp'
            with open(tmp, 'w', encoding='utf-8', newline='') as fh:
                fh.write(str(payload))
            os.replace(tmp, p)
            return {'ok': True}
        except Exception as exc:  # noqa: BLE001
            _slog('tpl_put !! %r' % (exc,))
            return {'ok': False, 'msg': str(exc)}

    # -- 一次导入多份（v3.4）--------------------------------------------
    def open_files(self):
        """多选打开：每个文件转成纯文字交回去，一个文件一个标签。"""
        try:
            dlg = getattr(webview, 'FileDialog', None)
            kind = dlg.OPEN if dlg else 10
            paths = self.win.create_file_dialog(
                kind,
                directory=self.last_dir,
                allow_multiple=True,
                file_types=(
                    '会议文字 (*.txt;*.md;*.markdown;*.log;*.csv;*.tsv;*.json;*.docx;*.doc;*.html;*.htm;*.rtf)',
                    'Word 文档 (*.docx;*.doc)',
                    '所有文件 (*.*)',
                ),
            )
            if not paths:
                return {'ok': False}
            if isinstance(paths, (str, bytes)):
                paths = [paths]
            files = []
            for path in list(paths)[:200]:
                name = os.path.basename(path)
                ext = os.path.splitext(path)[1].lower()
                try:
                    if os.path.getsize(path) > 48 * 1024 * 1024:
                        files.append({'name': name, 'error': '文件超过 48MB，先拆一下'})
                        continue
                    if os.path.basename(path).startswith('~$'):
                        files.append({'name': name, 'error': '这是 Word 打开文档时留下的临时文件'
                                                            '（~$ 开头），请选真正的 .doc/.docx'})
                        continue
                    with open(path, 'rb') as fh:
                        raw = fh.read()
                    heads = []
                    if ext == '.docx':
                        try:
                            info = docx_structured(path)
                            text = info['text']
                            heads = info['heads']
                        except Exception:  # noqa: BLE001
                            text = word_text(path, raw)
                    elif ext == '.doc':
                        text, heads = word_import(path, raw)
                    elif ext == '' and raw[:2] == b'PK':
                        info = docx_structured(path)
                        text = info['text']
                        heads = info['heads']
                    elif ext in ('.html', '.htm'):
                        text = html_text(raw)
                    elif ext == '.rtf':
                        text = rtf_text(raw)
                    else:
                        text = decode_bytes(raw)
                    if not text.strip():
                        files.append({'name': name, 'error': '没有可识别的文字'})
                        continue
                    files.append({'name': name, 'text': text, 'heads': heads})
                    self.last_dir = os.path.dirname(path)
                except Exception as exc:  # noqa: BLE001
                    files.append({'name': name, 'error': str(exc)})
            return {'ok': True, 'files': files}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': '打开失败：%s' % exc}

    # -- 剪贴板 ---------------------------------------------------------
    def read_clipboard(self):
        return read_clipboard()

    def clip_seq(self):
        """剪贴板序号：便宜的变化探测，页面拿它决定要不要真去读全文。"""
        try:
            user32.GetClipboardSequenceNumber.restype = wt.DWORD
            user32.GetClipboardSequenceNumber.argtypes = []
            return int(user32.GetClipboardSequenceNumber())
        except Exception:  # noqa: BLE001
            return -1

    def clear_path(self):
        """新建／重新打开文档后，解除"覆盖保存"记忆，避免误写上一份文件。"""
        self.current_path = None
        return True

    def write_clipboard(self, text):
        return write_clipboard(text)

    def clip_kind(self):
        """v6.34：剪贴板内容类型（text / image / files / empty），页面用来给"这条没收录"的准确提示。"""
        return clip_kind()

    # -- 杂项 -----------------------------------------------------------
    def set_fullscreen(self, on: int = 1):
        """提词模式要满屏：pywebview 只给了 toggle，这里记住状态，避免开关重复翻转。"""
        try:
            want = bool(on)
            if self.win is None or want == self._full:
                return self._full
            self.win.toggle_fullscreen()
            self._full = want
            return self._full
        except Exception:  # noqa: BLE001
            return False

    # -- 提词窗口（v2.27）------------------------------------------------
    def prompt_running(self) -> bool:
        """给页面用的只读探针：提词窗口此刻是否还开着。

        提词窗口也能从托盘 / 菜单 / 独立进程直接拉起来，主窗口没收到 open_prompt
        的回执时 PRW.on 会一直是 False，之后主界面改什么字都推不过去。页面每轮
        推稿前探一次，探到在就直接自愈并补推一份。
        """
        return self._prompt_running()

    def _prompt_running(self) -> bool:
        """提词窗口＝一条独立进程（v3.3.2 起）。还活着就复用，不退不叠。"""
        p = self._pproc
        return bool(p is not None and p.poll() is None)

    def open_prompt(self, payload: str = ''):
        """把要念的段落交给提词窗口：写共享稿子 → 进程没开就拉起来，开着就只换内容。

        v3.3.2：提词窗口改成**独立进程**跑。同一个进程里开第二个 WebView2 窗口，pywebview
        要把建窗请求 Invoke 回 GUI 线程，主窗口一忙就永久阻塞——窗口不出来，或者出来了
        页面永远等不到桥、整块黑、标题挂「(未响应)」。独立进程一个窗口，走的是 pywebview
        最稳的单窗口路径；两边只通过 %APPDATA% 下的 json 文件交换稿子，不跨窗口注入 JS。
        """
        try:
            self._prompt_data = str(payload or '')
            self._pstore.set_and_bump('data', self._prompt_data)   # v5.9：写稿 + 升序号一次落盘
            self._start_edit_pump()
            # 桥是并发进来的（连按两下 F9、或者外面再点一次"提词"），
            # 不加锁两个线程会同时看到"没在跑"，各起一个进程，桌面上就两个提词窗
            with self._spawn_lock:
                if self._prompt_running():
                    _slog('prompt already running, payload updated')
                    return {'ok': True, 'reused': True}
                try:
                    if getattr(sys, 'frozen', False):
                        cmd = [sys.executable, '--prompt']
                    else:
                        cmd = [sys.executable, os.path.abspath(__file__), '--prompt']
                    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
                    env = dict(os.environ)
                    env['WW_PARENT_PID'] = str(os.getpid())     # 主程序退，提词窗口跟着退
                    self._pproc = subprocess.Popen(cmd, cwd=os.path.dirname(os.path.abspath(__file__)),
                                                   creationflags=flags, env=env)
                    _slog('prompt process spawned pid=%s' % self._pproc.pid)
                except Exception as exc:  # noqa: BLE001
                    _slog('prompt spawn !! %r' % (exc,))
                    return {'ok': False, 'msg': '提词窗口启动失败：%s' % exc}
            return {'ok': True, 'reused': False}
        except Exception as exc:  # noqa: BLE001
            return {'ok': False, 'msg': '提词窗口打开失败：%s' % exc}

    def prompt_push(self, payload: str = ''):
        """主界面改了稿（改字、冻结、组合、拆开、换选中范围）→ 提词窗口 1 秒内跟着变。

        只写共享状态 + 序号，不跨窗口注入 JS；提词窗口没开就返回 False，主界面据此停掉轮询。
        """
        try:
            if not self._prompt_running():
                return False
            txt = str(payload or '')
            if txt:
                # v4.6：统一同步协议版本校验（v1 旧包只有 segs/scope，仍兼容）
                try:
                    obj = json.loads(txt)
                    if not isinstance(obj, dict):
                        _slog('prompt_push reject: not an object')
                        return False
                    if obj.get('kind') and obj.get('kind') != 'wwq.prompt.sync':
                        _slog('prompt_push reject: kind=%s' % obj.get('kind'))
                        return False
                    if int(obj.get('v') or 1) > 2:
                        _slog('prompt_push reject: proto v%s' % obj.get('v'))
                        return False
                    if not isinstance(obj.get('segs'), list):
                        _slog('prompt_push reject: segs missing')
                        return False
                except Exception as exc:  # noqa: BLE001
                    _slog('prompt_push reject: bad json %r' % (exc,))
                    return False
            if txt and txt != self._pstore.get('data'):
                self._pstore.set_and_bump('data', txt)   # v5.9：写稿 + 升序号一次落盘
                self._prompt_data = txt
            return True
        except Exception:  # noqa: BLE001
            return False

    def clock_open(self):
        """主界面也能拉起/收掉时间码浮窗（视图菜单用）。"""
        return _spawn_clock()

    def clock_close(self):
        return _clock_close()

    def clock_running(self):
        return bool(_clock_hwnd(0.0))

    # -- 提词改稿搬运（v3.0）---------------------------------------------
    def _start_edit_pump(self):
        """提词窗口把改好的段丢进队列，这条线程负责递给主窗口页面落地。

        不在提词窗口的桥接线程里直接 evaluate_js 主窗口：那是跨窗口调用，
        一旦主窗口正在重排就会互相等死。队列 + 独立线程只多花 0.3 秒。
        """
        if self._edit_pump is not None and self._edit_pump.is_alive():
            return
        def loop():
            while True:
                try:
                    item = self._edit_q.get(timeout=0.5)
                except queue.Empty:
                    if not self._prompt_running():
                        return
                    continue
                batch = [item]
                try:
                    while True:
                        batch.append(self._edit_q.get_nowait())
                except queue.Empty:
                    pass
                payload = '[' + ','.join(batch) + ']'
                try:
                    if self.win is not None:
                        self.win.evaluate_js(
                            'window.__ww && window.__ww.promptEdit(%s)' % json.dumps(payload))
                        _slog('prompt edit -> main (%d)' % len(batch))
                except Exception as exc:  # noqa: BLE001
                    _slog('prompt edit !! %r' % (exc,))
        self._edit_pump = threading.Thread(target=loop, daemon=True)
        self._edit_pump.start()

    # -- 收起／展开主窗口（v2.27）----------------------------------------
    def collapse_main(self, on: int = 1, height: int = 0):
        """把主窗口压成"顶上两条"的高度；height 由页面按自身实际高度算好传进来。

        不用 self.win.gui（那层是动态代理，跨线程读属性会自己绕晕），
        直接按标题找 HWND，再走 SetWindowPos。
        """
        try:
            _slog('collapse_main on=%s height=%s' % (on, height))
            u = ctypes.windll.user32
            u.FindWindowW.restype = ctypes.c_void_p
            hwnd = u.FindWindowW(None, APP_TITLE)
            if not hwnd:
                return {'ok': False, 'msg': '找不到主窗口'}

            rc = wt.RECT()
            u.GetWindowRect(ctypes.c_void_p(int(hwnd)), ctypes.byref(rc))
            win_w = rc.right - rc.left
            win_h = rc.bottom - rc.top

            # 这里必须用模块级已经声明过 argtypes 的那个 RECT 类型，别另造结构体
            crr = wt.RECT()
            u.GetClientRect(ctypes.c_void_p(int(hwnd)), ctypes.byref(crr))
            frame = win_h - (crr.bottom - crr.top)   # 标题栏 + 边框，物理像素

            flags = 0x0004 | 0x0010          # SWP_NOZORDER | SWP_NOACTIVATE
            uu = ctypes.WinDLL('user32', use_last_error=True)
            uu.FindWindowW.restype = ctypes.c_void_p
            uu.SetWindowPos.restype = ctypes.c_int
            uu.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
            if on:
                if not self._collapsed:
                    self._rect = (rc.left, rc.top, win_w, win_h)
                    self._collapsed = True
                h = int(height or 0)
                if h <= 80:                   # 页面没给高度：只收界面，不动窗口
                    h = win_h
                else:
                    h += frame                # 页面给的是"内容高度"，加上标题栏才是窗口高度
                r = uu.SetWindowPos(ctypes.c_void_p(int(hwnd)), None, rc.left, rc.top,
                                    win_w, h, flags)
                _slog('  swp ret=%s err=%s want=%sx%s frame=%s' % (
                    r, ctypes.get_last_error(), win_w, h, frame))
            else:
                if self._rect:
                    x, y, w, h2 = self._rect
                    uu.SetWindowPos(ctypes.c_void_p(int(hwnd)), None, x, y, w, h2, flags)
                self._collapsed = False
                self._rect = None
            time.sleep(0.12)
            rc2 = wt.RECT()
            uu.GetWindowRect(ctypes.c_void_p(int(hwnd)), ctypes.byref(rc2))
            _slog('  after %sx%s @%s,%s' % (rc2.right - rc2.left, rc2.bottom - rc2.top,
                                            rc2.left, rc2.top))
            return {'ok': True}
        except Exception as exc:  # noqa: BLE001
            _slog('  collapse !! %r' % (exc,))
            return {'ok': False, 'msg': '收起失败：%s' % exc}

    # -- v6.8：AI 接入（OpenAI 兼容渠道 / 校对 / 规则分析）----------------
    def _ai(self):
        if ai_service is None:
            raise RuntimeError('AI 模块不可用（ai_service 未加载）')
        with self._ai_lock:
            if self._ai_svc is None:
                # 配置放在 %APPDATA%\文字切切\ai_config.json，与提词器配置同目录
                self._ai_svc = ai_service.get_service(os.path.dirname(self._cfg_path))
            return self._ai_svc

    def _ai_safe(self, fn, *args):
        try:
            return fn(*args)
        except Exception as exc:  # noqa: BLE001
            msg = getattr(exc, 'message', None) or str(exc) or exc.__class__.__name__
            return {'ok': False, 'error': str(msg), 'code': getattr(exc, 'code', '')}

    def ai_bootstrap(self):
        return self._ai_safe(lambda: self._ai().bootstrap())

    def ai_provider_save(self, payload=None):
        return self._ai_safe(lambda: self._ai().provider_save(payload or {}))

    def ai_provider_delete(self, provider_id: str = ''):
        return self._ai_safe(lambda: self._ai().provider_delete(provider_id))

    def ai_provider_test(self, payload=None):
        return self._ai_safe(lambda: self._ai().provider_test(payload or {}))

    def ai_provider_models(self, payload=None):
        return self._ai_safe(lambda: self._ai().provider_models(payload or {}))

    def ai_provider_set_default(self, provider_id: str = ''):
        return self._ai_safe(lambda: self._ai().provider_set_default(provider_id))

    def ai_template_save(self, payload=None):
        return self._ai_safe(lambda: self._ai().template_save(payload or {}))

    def ai_template_delete(self, template_id: str = ''):
        return self._ai_safe(lambda: self._ai().template_delete(template_id))

    def ai_settings_save(self, payload=None):
        return self._ai_safe(lambda: self._ai().settings_save(payload or {}))

    def ai_task_start(self, payload=None):
        return self._ai_safe(lambda: self._ai().task_start(payload or {}))

    def ai_task_poll(self, job_id: str = ''):
        return self._ai_safe(lambda: self._ai().task_poll(job_id))

    def ai_task_cancel(self, job_id: str = ''):
        return self._ai_safe(lambda: self._ai().task_cancel(job_id))

    def ai_task_retry(self, job_id: str = ''):
        return self._ai_safe(lambda: self._ai().task_retry(job_id))

    def ai_task_finish_partial(self, job_id: str = ''):
        return self._ai_safe(lambda: self._ai().task_finish_partial(job_id))

    def ai_task_continue(self, job_id: str = ''):
        return self._ai_safe(lambda: self._ai().task_continue(job_id))

    def ai_preflight(self, payload=None):
        return self._ai_safe(lambda: self._ai().proofread_preflight(payload or {}))

    def ai_workspace_save(self, payload=None):
        return self._ai_safe(lambda: self._ai().workspace_save(payload or {}))

    def ai_workspace_load(self):
        return self._ai_safe(lambda: self._ai().workspace_load())

    def ai_workspace_clear(self):
        return self._ai_safe(lambda: self._ai().workspace_clear())

    def ai_history_clear(self):
        return self._ai_safe(lambda: self._ai().history_clear())

    def app_info(self):
        return {'name': '文字切切', 'version': APP_VERSION, 'version_full': APP_VER_FULL,
                'date': APP_DATE, 'shell': 'pywebview'}

    def reveal_path(self, path: str):
        """在资源管理器里定位到刚保存的文件。"""
        try:
            if path and os.path.exists(path):
                os.startfile(os.path.dirname(path))  # noqa: S606
                return True
        except Exception:  # noqa: BLE001
            pass
        return False


_shown = False


def _boot_log(msg):
    """启动诊断：设置 WWW_BOOTLOG 时才写日志（%TEMP%\\文字切切_boot.log）。"""
    if not os.environ.get('WWW_BOOTLOG'):
        return
    try:
        import tempfile
        import time
        path = os.path.join(tempfile.gettempdir(), '文字切切_boot.log')
        with open(path, 'a', encoding='utf-8') as fh:
            fh.write('%.3f %s\n' % (time.time(), msg))
    except Exception:  # noqa: BLE001
        pass


def _fold_shot(api, window):
    """开发期用：WWW_FOLDSHOT=1 —— 走一遍"点收起"的真实链路（JS→原生缩窗），留 40 秒截图。"""
    try:
        time.sleep(3.5)
        window.evaluate_js('window.__ww && window.__ww.collapse(1)')
        time.sleep(45)
    except Exception:  # noqa: BLE001
        pass
    finally:
        os._exit(0)


def _fold_probe(api, window):
    """开发期用：WWW_FOLDPROBE=1 —— 量收起/展开前后的页面高度与窗口矩形，结果写 _probe.txt。"""
    out = []

    def log(s):
        out.append(str(s))

    JS = ("(function(){var r={};"
          "r.api=!!(window.pywebview&&window.pywebview.api&&window.pywebview.api.collapse_main);"
          "window.__ww.collapse(%d);"
          "r.cls=document.body.className;"
          "var h=document.querySelector('header'),mb=document.getElementById('minibar'),"
          "mn=document.querySelector('.menubar'),lf=document.getElementById('btnFoldUI');"
          "r.h=h?h.offsetHeight:-1;r.mb=mb?mb.offsetHeight:-1;r.mn=mn?mn.offsetHeight:-1;"
          "r.fold=lf?lf.textContent:'';r.ih=window.innerHeight;r.sh=document.documentElement.scrollHeight;"
          "return JSON.stringify(r);})()")

    u = ctypes.windll.user32
    u.FindWindowW.restype = ctypes.c_void_p

    class RECT(ctypes.Structure):
        _fields_ = [('l', wt.LONG), ('t', wt.LONG), ('r', wt.LONG), ('b', wt.LONG)]

    def rect(tag):
        hwnd = u.FindWindowW(None, APP_TITLE)
        if not hwnd:
            log('%s: no hwnd' % tag)
            return None
        rc = RECT()
        u.GetWindowRect(ctypes.c_void_p(int(hwnd)), ctypes.byref(rc))
        log('%s %sx%s @%s,%s' % (tag, rc.r - rc.l, rc.b - rc.t, rc.l, rc.t))
        return (rc.l, rc.t, rc.r - rc.l, rc.b - rc.t)

    try:
        time.sleep(3.5)
        rect('before')
        log('collapse js -> %s' % window.evaluate_js(JS % 1))
        time.sleep(1.8)
        log('page -> %s' % window.evaluate_js(
            "(function(){var r={};var h=document.querySelector('header'),"
            "mb=document.getElementById('minibar'),mn=document.querySelector('.menubar');"
            "r.h=h.offsetHeight;r.mb=mb.offsetHeight;r.mn=mn.offsetHeight;"
            "r.ih=window.innerHeight;r.sh=document.documentElement.scrollHeight;"
            "return JSON.stringify(r);})()"))
        box = rect('collapsed')
        # 收起态保持 18 秒，让外面用真截图工具抓一张，再展开
        with open('_probe.txt', 'a', encoding='utf-8') as fh:
            fh.write('\n'.join(out) + '\n\n')
        out.clear()
        time.sleep(18)
        log('expand js -> %s' % window.evaluate_js(JS % 0))
        time.sleep(1.6)
        rect('restored')
    except Exception as exc:  # noqa: BLE001
        log('fold !! %s' % exc)
    finally:
        try:
            with open('_probe.txt', 'a', encoding='utf-8') as fh:
                fh.write('\n'.join(out) + '\n')
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.3)
        os._exit(0)


def _pid_alive(pid: int) -> bool:
    """进程是否还活着。拿不到句柄就当活着（宁可多等，也别把用户正在看的窗口误关）。"""
    try:
        k32 = ctypes.windll.kernel32
        k32.OpenProcess.restype = ctypes.c_void_p
        k32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        k32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(wt.DWORD)]
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = k32.OpenProcess(0x1000, False, int(pid))              # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = wt.DWORD()
        ok = k32.GetExitCodeProcess(ctypes.c_void_p(h), ctypes.byref(code))
        k32.CloseHandle(ctypes.c_void_p(h))
        if not ok:
            return True
        return code.value == 259                                  # STILL_ACTIVE
    except Exception:  # noqa: BLE001
        return True


def _watch_parent(parent_pid):
    """主程序一退出，提词窗口进程跟着退——不然桌面上会孤零零留一个提词窗口。

    用轮询而不是 WaitForSingleObject：句柄跨线程/跨进程复制在冻结包里不稳，
    一旦 WaitForSingleObject 拿到无效句柄就直接返回，看门狗等于没装上。
    """
    try:
        pid = int(parent_pid)
    except Exception:  # noqa: BLE001
        return
    _slog('prompt watchdog armed ppid=%s' % pid)
    miss = 0
    while True:
        if _pid_alive(pid):
            miss = 0
        else:
            miss += 1
            if miss >= 2:                                         # 连查两次都没了才动手，防误判
                break
        time.sleep(0.8)
    _slog('prompt parent gone, exit')
    try:
        _kill_children()
    except Exception:  # noqa: BLE001
        pass
    os._exit(0)


def _run_prompt_process():
    """提词窗口进程（app.py --prompt）：一个进程只开一个窗口，走 pywebview 最稳的单窗口路径。"""
    _slog('prompt process start')
    pid = os.environ.get('WW_PARENT_PID')
    if pid:
        threading.Thread(target=_watch_parent, args=(pid,), daemon=True).start()
    papi = _PromptApi(_SharedStore(_prompt_state_path()), _EditLog(_prompt_edit_path()),
                      _prompt_cfg_path())
    # v3.26：软件合成（花屏兜底）。开关存在提词配置里；开了就把 WebView2 的 GPU 合成关掉。
    # 必须在 create_window 之前设：WebView2 环境就是按那一刻的环境变量建的。
    # v3.44：默认档也关掉 GPU 光栅化（保留 GPU 合成）：文字用 CPU 光栅成稳定瓦片，
    # 合成器只负责平滑搬图层，避免滚动时瓦片接缝/错位形成横线；软件合成档再关 GPU 合成。
    try:
        _soft = 0
        _cp = _prompt_cfg_path()
        if os.path.isfile(_cp):
            with open(_cp, 'r', encoding='utf-8') as _cf:
                _soft = int((json.load(_cf) or {}).get('soft') or 0)
        _has = (os.environ.get('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS') or '').strip()
        # v6.4：提词器窗口最小化/被遮挡时也保持 50ms 级同步定时器与 60ms 事件轮询满速运行
        _bg = ('--disable-background-timer-throttling --disable-backgrounding-occluded-windows '
               '--disable-renderer-backgrounding')
        if '--disable-background-timer-throttling' not in _has:
            _has = (_has + ' ' + _bg).strip()
        if _soft:
            _need = '--disable-gpu --disable-gpu-compositing --disable-gpu-rasterization'
            if '--disable-gpu' not in _has:
                _has = (_has + ' ' + _need).strip()
            os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = _has
            _slog('prompt soft-composite ON (gpu off)')
        else:
            if '--disable-gpu-rasterization' not in _has:
                _has = (_has + ' --disable-gpu-rasterization').strip()
            os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = _has
            _slog('prompt raster CPU stable (gpu compose on)')
    except Exception:  # noqa: BLE001
        pass
    win = webview.create_window(
        '提词 · ' + APP_VER_FULL,
        url=res_path('提词器.html'),
        js_api=papi,
        width=1360,
        height=860,
        min_size=(520, 320),
        background_color='#07080b',
        text_select=False,
        confirm_close=False,
    )
    papi.win = win
    try:
        win._serializable = False
    except Exception:  # noqa: BLE001
        pass
    threading.Timer(0.7, _fit_prompt_window).start()
    # v3.35：窗口刚出来时 DWM 可能还没把边框画完，过一会儿再补刷一次暗色标题栏（幂等）
    threading.Timer(2.4, lambda: _dark_title_bar(_prompt_hwnd(1.0))).start()
    # 提词窗口用**自己独立的 WebView2 数据目录**：跟主窗口共用一个 profile 时，
    # 两个进程会抢同一份锁，启动会互相拖慢甚至卡住（主窗口首帧半天不出来）。
    profile = os.path.join(os.path.dirname(_prompt_cfg_path()), 'prompt_profile')
    webview.start(gui='edgechromium', debug=False, private_mode=False, storage_path=profile)
    try:
        if vad_listen is not None:
            vad_listen.vad_release()
    except Exception:  # noqa: BLE001
        pass
    try:
        if tts_engine is not None:
            tts_engine.tts_stop()
    except Exception:  # noqa: BLE001
        pass
    try:
        _kill_children()
    except Exception:  # noqa: BLE001
        pass
    os._exit(0)


def main():
    if '--clock' in sys.argv:
        return _run_clock_process()
    if '--prompt' in sys.argv:
        return _run_prompt_process()
    _boot_log('script start py=%.2f' % (_T0 - _BOOT_SCRIPT0))
    _boot_log('main enter py=%.2f' % (time.time() - _T0))
    _selftest_mode = bool(os.environ.get('WWW_SELFTEST'))
    # 单实例：抢不到锁就把已有窗口叫出来，然后安静退出（不再叠出第二个 WebView2）
    # 自检模式不受单实例限制：用户开着旧版时也能独立起一个临时实例做构建自检
    if not _selftest_mode and not _single_instance():
        _slog('another instance is running, exit')
        return
    _cleanup_stale_mei()        # v6.17：清掉历次强杀残留的 _MEI* 解压目录，防止 C 盘被 150–300MB/次 撑满
    _boot_log('clean stale mei ok')
    # v6.25：自检模式不碰用户正在运行的应用进程；正常启动时在拿到单实例锁后清掉
    # 旧版本遗留的宿主/提词/浮窗进程（跨版本 exe 文件名不同也清），再确认 42001 端口空闲。
    if not _selftest_mode:
        _reap_stale_hosts()
        _boot_log('reap stale ok')
        _reap_orphan_webviews()     # 再扫一遍父链已断的 WebView2 孤儿，免得卡「正在启动…」
        _boot_log('reap orphan ok')
        if not _clear_legacy_port(42001, 4.0):
            _slog('startup aborted: port 42001 busy')
            _boot_log('port 42001 busy')
            try:
                ctypes.windll.user32.MessageBoxW(
                    None,
                    '内置页面服务端口 42001 被占用，无法启动新版窗口。\n\n'
                    '通常是旧版文字切切（含提词/时间码浮窗）还在后台运行，或其它程序占用。\n'
                    '请先在任务管理器结束所有「文字切切」相关进程，或重启电脑后再打开。',
                    '文字切切', 0x00000030)
            except Exception:  # noqa: BLE001
                pass
            return
        _boot_log('port 42001 free')
    else:
        _reap_orphan_webviews()
        _boot_log('reap orphan ok')
    _start_splash()
    _boot_log('splash started')
    api = Api()
    _boot_log('api built')
    main_profile = ''
    if not _selftest_mode:
        try:
            main_profile = _prepare_main_profile()
            _boot_log('main profile ready')
        except Exception as _exc:  # noqa: BLE001
            _slog('main_profile prepare !! %r' % (_exc,))
    window = webview.create_window(
        APP_TITLE,
        url=res_path('文字切切.html'),
        js_api=api,
        width=1560,
        height=960,
        # 最小高度压到 120：收起时要把窗口缩成"顶上两条"，700 会把它顶住
        min_size=(1080, 120),
        # 页面首帧是"深底＋宣纸小卡"的启动页，窗口底色对齐它，加载期间就不会闪黑也不会闪白
        background_color='#0b0f14',
        text_select=True,
        confirm_close=False,
    )
    _boot_log('window created')
    api.win = window
    # 双保险：就算哪天 __dir__ 被改回去，也标记窗口对象不可序列化，别让注入去遍历它
    try:
        window._serializable = False
    except Exception:  # noqa: BLE001
        pass

    # 提词窗口不再预建：它是独立进程（v3.3.2），F9 时才拉起来，主窗口启动不受影响。

    # 页面自己画完第一帧会回调 boot_ready，那时再收启动窗，中间不会露出黑底；
    # 另有看门狗盯主窗口：主窗口一出现最多 1.1 秒就收，8 秒硬兜底
    def _drop_splash(delay, *_a, **_kw):
        threading.Timer(delay, _splash_close).start()

    try:
        def _on_loaded(*_a, **_kw):
            _slog('loaded event')
            _drop_splash(0.8)
        window.events.loaded += _on_loaded
    except Exception:  # noqa: BLE001
        pass
    threading.Thread(target=_splash_watchdog, daemon=True).start()
    _slog('watchdog thread started, splash_hwnd=%s' % _splash_hwnd)
    threading.Timer(9.5, _splash_close).start()    # 硬兜底：最多 9.5 秒一定收启动窗
    threading.Timer(0.6, _clamp_main_window).start()   # 别让窗口压在任务栏底下

    if not os.environ.get('WWW_SELFTEST'):
        setup_tray_and_hotkey(window)
    if os.environ.get('WWW_FOLDSHOT'):
        threading.Thread(target=_fold_shot, args=(api, window), daemon=True).start()
    elif os.environ.get('WWW_FOLDPROBE'):
        threading.Thread(target=_fold_probe, args=(api, window), daemon=True).start()
    if os.environ.get('WWW_BOOTPROBE'):
        threading.Thread(target=_boot_probe, args=(window,), daemon=True).start()
    _quit_after = os.environ.get('WWW_QUITAFTER')
    if _quit_after:                      # 探针：N 秒后走一次正常退出，验证子进程清理
        threading.Timer(float(_quit_after), lambda: _safe_exit(0)).start()
    if os.environ.get('WWW_SELFTEST'):
        # v5.4：自检用独立 WebView2 数据目录，避免和用户正开着的旧版实例共用浏览器进程导致读到旧页面
        import tempfile as _tf
        _st = os.path.join(_tf.gettempdir(), 'wzq_selftest_wv_' + str(os.getpid()))
        # private_mode=True 让内置文件服务改用随机端口，避免旧版实例占着默认 42001 端口时把旧页面喂过来
        webview.start(lambda: _selftest(window), gui='edgechromium', debug=False, private_mode=True, storage_path=_st)
    else:
        _boot_log('start() call py=%.2f' % (time.time() - _T0))
        # v6.25：主窗口使用独立 WebView2 配置目录（首次自动迁移旧 localStorage）；
        # 端口仍固定 42001（与 localStorage origin 绑定），启动前已清掉旧版进程并确认端口空闲。
        if main_profile:
            webview.start(gui='edgechromium', debug=False, private_mode=False, storage_path=main_profile)
        else:
            webview.start(gui='edgechromium', debug=False, private_mode=False)
    # webview.start() 返回＝窗口都关了：把 WebView2 子进程一起收掉再退
    _safe_exit(0)


# ------------------------------------------------------------------ 托盘 / 热键
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
WM_HOTKEY = 0x0312

_tray_icon = None
_quit_lock = threading.Lock()
_quit_in_progress = False

# 进程级兜底：不管是托盘退出、Ctrl+C 还是异常收尾，都把 WebView2 子进程带走
atexit.register(lambda: _kill_children())


def _clamp_main_window():
    """把主窗口收回屏幕工作区：窗口高 960 在 1080p 上（工作区 1032）会压到任务栏底下，
    底部的"已选/冻结/合并"那条操作条就永远露不全。启动后 0.6 秒校一次，
    只在越界时挪，用户自己摆好的位置不动。"""
    try:
        hwnd = user32.FindWindowW(None, APP_TITLE) or 0
        if not hwnd:
            return
        r = wt.RECT()
        wa = wt.RECT()
        user32.GetWindowRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(wt.RECT)]
        user32.SystemParametersInfoW.argtypes = [wt.UINT, wt.UINT, ctypes.POINTER(wt.RECT), wt.UINT]
        user32.MoveWindow.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int,
                                      ctypes.c_int, ctypes.c_int, wt.BOOL]
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(wa), 0)     # SPI_GETWORKAREA
        ww, wh = wa.right - wa.left, wa.bottom - wa.top
        w, h = min(r.right - r.left, ww), min(r.bottom - r.top, wh)
        x = min(max(r.left, wa.left), wa.right - w)
        y = min(max(r.top, wa.top), wa.bottom - h)
        if (x, y, w, h) != (r.left, r.top, r.right - r.left, r.bottom - r.top):
            user32.MoveWindow(hwnd, x, y, w, h, True)
            _slog('clamp main window -> %s,%s %sx%s' % (x, y, w, h))
    except Exception as exc:  # noqa: BLE001
        _slog('clamp !! %r' % (exc,))


def _bring_front(window):
    try:
        if hasattr(window, 'show'):
            window.show()
        if hasattr(window, 'restore'):
            window.restore()
        # 按标题找 HWND，不去读 window.gui（那是 pywebview 的动态代理，
        # 在非 UI 线程读它的属性会自己绕进 COM 报 "can only be accessed from the UI thread"）
        hwnd = user32.FindWindowW(None, APP_TITLE) or 0
        if hwnd:
            user32.ShowWindow(hwnd, 9)      # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
    except Exception:  # noqa: BLE001
        pass


def _hotkey_loop(window):
    """Ctrl+Alt+W 唤出窗口：独立线程跑消息循环。"""
    if not user32.RegisterHotKey(None, 1, MOD_CONTROL | MOD_ALT, ord('W')):
        return
    msg = wt.MSG()
    try:
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0):
            if msg.message == WM_HOTKEY:
                _bring_front(window)
    finally:
        try:
            user32.UnregisterHotKey(None, 1)
        except Exception:  # noqa: BLE001
            pass


def _ai_quit_state(window):
    """v6.17：真正退出前检查未结束的 AI 任务/未应用缓存，并尽量把工作区落盘。

    返回 (active, cached, msg)；没有需要确认的内容时 msg 为空串。
    """
    try:
        st = window.evaluate_js("(function(){try{if(window.WWAi&&typeof WWAi.hasActiveWork==='function') return WWAi.hasActiveWork();}catch(e){} return {active:0,cached:0};})()")
    except Exception:  # noqa: BLE001
        st = None
    if not isinstance(st, dict):
        st = {}
    active = int(st.get('active') or 0)
    cached = int(st.get('cached') or 0)
    try:
        window.evaluate_js("(function(){try{if(window.WWAi&&typeof WWAi.flushWorkspace==='function') WWAi.flushWorkspace();}catch(e){}})()")
        time.sleep(0.25)
    except Exception:  # noqa: BLE001
        pass
    if active <= 0 and cached <= 0:
        return 0, 0, ''
    parts = []
    if active > 0:
        parts.append('还有 %d 个未完成的 AI 校对任务（已完成批次已保存在本机，下次打开可继续）' % active)
    if cached > 0:
        parts.append('还有 %d 份未应用的 AI 审阅缓存（下次打开可恢复）' % cached)
    msg = '；'.join(parts) + '。\n\n确定现在退出文字切切吗？'
    return active, cached, msg


def _finish_quit(window):
    """真正收尾：停托盘、关窗口、归档并强制退出（会带走 WebView2 子进程）。"""
    global _tray_icon
    try:
        if _tray_icon is not None:
            _tray_icon.stop()
    except Exception:  # noqa: BLE001
        pass
    _tray_icon = None
    try:
        window.destroy()
    except Exception:  # noqa: BLE001
        pass
    _safe_exit(0)          # 带走 WebView2 子进程，不留残留


def _native_quit_confirm(window, msg):
    """兜底：页面内确认框不可用时，在独立线程弹一次原生确认框，不阻塞托盘线程。"""
    global _quit_in_progress
    try:
        try:
            fw = user32.FindWindowW
            fw.restype = ctypes.c_void_p
            fw.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
            hwnd = fw(None, APP_TITLE) or None
        except Exception:  # noqa: BLE001
            hwnd = None
        mb = ctypes.windll.user32.MessageBoxW
        mb.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint]
        mb.restype = ctypes.c_int
        # MB_YESNO=0x4, MB_ICONWARNING=0x30, MB_SETFOREGROUND=0x10000
        r = int(mb(hwnd, msg, '文字切切 · 退出确认', 0x4 | 0x30 | 0x10000))
        if r == 6:  # IDYES
            _finish_quit(window)
            return
    except Exception as exc:  # noqa: BLE001
        _slog('native quit confirm !! %r' % (exc,))
    with _quit_lock:
        _quit_in_progress = False


def _confirm_ai_quit(window):
    """兼容旧调用：返回 True 表示可以直接退出；需要确认时则改为页面内确认并返回 False。"""
    global _quit_in_progress
    active, cached, msg = _ai_quit_state(window)
    if not msg:
        return True
    _bring_front(window)
    shown = False
    try:
        shown = bool(window.evaluate_js(
            "(function(){try{return !!(window.__wwQuitConfirm && window.__wwQuitConfirm(%s));}catch(e){return false;}})()"
            % json.dumps(msg, ensure_ascii=False)))
    except Exception as exc:  # noqa: BLE001
        _slog('quit confirm js !! %r' % (exc,))
    if not shown:
        threading.Thread(target=_native_quit_confirm, args=(window, msg), daemon=True).start()
    return False


def setup_tray_and_hotkey(window):
    """关窗口＝收进托盘；托盘菜单可唤出或真正退出；Ctrl+Alt+W 全局唤出。"""
    global _tray_icon
    try:
        threading.Thread(target=_hotkey_loop, args=(window,), daemon=True).start()
    except Exception:  # noqa: BLE001
        pass

    def on_closing():
        try:
            window.hide()
        except Exception:  # noqa: BLE001
            pass
        return False                        # 不真关，收回托盘

    try:
        window.events.closing += on_closing
    except Exception:  # noqa: BLE001
        pass

    def build_tray():
        global _tray_icon
        try:
            import pystray
            from PIL import Image
            icon_path = res_path(os.path.join('assets', 'logo-256-ink.png'))
            if not os.path.exists(icon_path):
                return
            image = Image.open(icon_path)

            def do_show(icon=None, item=None):
                _bring_front(window)

            def do_quit(icon=None, item=None):
                global _quit_in_progress
                with _quit_lock:
                    if _quit_in_progress:
                        return
                    _quit_in_progress = True
                try:
                    if _confirm_ai_quit(window):
                        _finish_quit(window)
                except Exception as exc:  # noqa: BLE001
                    _slog('do_quit !! %r' % (exc,))
                    with _quit_lock:
                        _quit_in_progress = False

            menu = pystray.Menu(
                pystray.MenuItem('显示主窗口（Ctrl+Alt+W）', do_show, default=True),
                pystray.MenuItem('退出文字切切', do_quit),
            )
            _tray_icon = pystray.Icon('wallww', image, '文字切切 ' + APP_VER_FULL, menu)
            threading.Thread(target=_tray_icon.run, daemon=True).start()
        except Exception:  # noqa: BLE001
            pass

    threading.Thread(target=build_tray, daemon=True).start()


def _boot_probe(window):
    """启动计时探针（WWW_BOOTPROBE=1）：等页面把标签摆出来，读页面自报的时间，写完就正常退出。"""
    path = os.path.join(os.getcwd(), '_bootprobe.txt')

    def log(s):
        try:
            with open(path, 'a', encoding='utf-8') as fh:
                fh.write(str(s) + '\n')
        except Exception:  # noqa: BLE001
            pass

    n = 0
    at = 0
    for _ in range(120):
        time.sleep(0.2)
        try:
            at = int(float(window.evaluate_js("window.__wwBootAt || 0") or 0))
            n = int(window.evaluate_js("document.querySelectorAll('.dt').length") or 0)
        except Exception:  # noqa: BLE001
            continue
        if at > 0 and n:
            break
    time.sleep(0.6)                      # 让话本落地、存盘几笔
    try:
        log('tabs=%d' % n)
        log('bootAt=%d' % at)
        log('now=%s' % window.evaluate_js("Math.round(performance.now())"))
        log('tab0=' + str(window.evaluate_js("(document.querySelector('.dt.on .dtname')||{}).textContent||''")))
        log('blocks=' + str(window.evaluate_js("(window.__ww && __ww.state.blocks.length) || 0")))
        log('stage=' + str(window.evaluate_js("JSON.stringify(window.__wwT || {})")))
        log('words=' + str(window.evaluate_js("(document.querySelector('.stc b')||{}).textContent||''")))
    except Exception as exc:  # noqa: BLE001
        log('probe !! %r' % (exc,))
    _safe_exit(0)


def _selftest(window):
    """构建自检：确认桥接口接上、剪贴板能读能写、页面渲染正常。不动用户的剪贴板内容。"""
    import time
    log_path = os.path.join(os.getcwd(), '_selftest.txt')

    def log(line):
        with open(log_path, 'a', encoding='utf-8') as fh:
            fh.write(str(line) + '\n')

    log('boot')
    time.sleep(4)
    log('awake')
    try:
        original = read_clipboard()
        log('clip-read')
        out = []
        out.append('bridge:' + str(window.evaluate_js("!!(window.pywebview && window.pywebview.api)")))
        log('js1')
        out.append('href  :' + str(window.evaluate_js("location.href")))
        out.append('title :' + str(window.evaluate_js("document.title")))
        out.append('cards :' + str(window.evaluate_js("document.querySelectorAll('.card').length")))
        out.append('ver   :' + str(window.evaluate_js("document.querySelector('.brand small').textContent")))
        out.append('fn    :' + str(window.evaluate_js("typeof window.pywebview.api.save_file")))
        out.append('docx  :' + str(window.evaluate_js("typeof window.pywebview.api.save_bytes")))
        # v5.2：离线语音朗读桥与随包 Piper 女声模型自检
        out.append('ttsFn :' + str(window.evaluate_js("typeof window.pywebview.api.tts_speak") + '/' + str(window.evaluate_js("typeof window.pywebview.api.tts_stop"))))
        out.append('ttsFn2:' + str(window.evaluate_js("typeof window.pywebview.api.tts_prepare") + '/' + str(window.evaluate_js("typeof window.pywebview.api.tts_pause") + '/' + str(window.evaluate_js("typeof window.pywebview.api.tts_resume")))))
        out.append('ttsCch:' + str(window.evaluate_js("typeof window.pywebview.api.tts_cache_info") + '/' + str(window.evaluate_js("typeof window.pywebview.api.tts_cache_clear"))))
        # v5.5：提词器键位读写桥 + 语音设置细化项是否就位
        out.append('pkFn  :' + str(window.evaluate_js("typeof window.pywebview.api.prompt_keys") + '/' + str(window.evaluate_js("typeof window.pywebview.api.prompt_key_set"))))
        out.append('tts55 :' + str(window.evaluate_js("(function(){try{return (__ww.pref('ttsRateMode')+'/'+__ww.pref('ttsLeadMs')+'/'+__ww.pref('ttsAfterRoll')+'/'+__ww.pref('ttsBreakResume')+'/'+__ww.pref('ttsPauseAudio')+'/'+__ww.pref('ttsHotkeyOn'));}catch(e){return 'ERR '+e.message;}})()")))
        # v5.6：设置中心「打断之后」四档 + 引擎支持 start_ms 断点续播
        out.append('tts56 :' + str(window.evaluate_js("(function(){try{var a=__ww.v41.prefSet('ttsBreakResume','point');var v=__ww.pref('ttsBreakResume');__ww.v41.prefSet('ttsBreakResume','exact');return String(a)+'/'+v;}catch(e){return 'ERR '+e.message;}})()")))
        # v5.8：跟读范围 / 防抖 / 断点有效期 / 读完回位 / 提示音 + 快速起读分块
        out.append('tts58 :' + str(window.evaluate_js("(function(){try{var a=__ww.v41.prefSet('ttsFollowScope','seg');var b=__ww.pref('ttsFollowScope');__ww.v41.prefSet('ttsFollowScope','spk');var c=__ww.v41.prefSet('ttsBreakTtlMin',30);var d=__ww.pref('ttsBreakTtlMin');__ww.v41.prefSet('ttsBreakTtlMin',15);return b+'/'+String(c)+'/'+d+'/'+String(__ww.pref('ttsHotkeyGuard'))+'/'+String(__ww.pref('ttsEndBack'))+'/'+String(__ww.pref('ttsCue'));}catch(e){return 'ERR '+e.message;}})()")))
        try:
            out.append('tts58b:' + ('ramp' if getattr(tts_engine, 'CHUNK_RAMP', None) else 'flat'))
        except Exception as _e:
            out.append('tts58b:ERR ' + str(_e))
        try:
            out.append('ttsSig:' + str('start_ms' in tts_engine.TTSEngine.speak.__code__.co_varnames))
        except Exception as _e:
            out.append('ttsSig:ERR ' + str(_e))
        out.append('ttsMod:' + ('ok' if tts_engine is not None else 'missing'))
        out.append('ttsAst:' + ('ok' if os.path.isfile(res_path(os.path.join('assets', 'tts', 'voices', 'zh_CN-huayan-medium.onnx'))) and os.path.isfile(res_path(os.path.join('assets', 'tts', 'piper', 'piper.exe'))) else 'missing'))
        # v6.0：VAD 桥 / 音色包状态（完整版 bundled=true；精简版 bundled=false、首次使用自动下载）
        try:
            out.append('vadFn :' + '/'.join(str(window.evaluate_js("typeof window.pywebview.api." + _n)) for _n in ('vad_start', 'vad_status', 'vad_stop', 'vad_cfg')))
        except Exception as _e:
            out.append('vadFn :ERR ' + str(_e))
        try:
            _vs = tts_engine.tts_voices_status() if tts_engine is not None else {}
            _b = _vs.get('bundled') or {}
            _r = _vs.get('ready') or {}
            out.append('ttsVoi:ok=%s bundled=%s/%s ready=%s/%s deps=%s' % (_vs.get('ok'), _b.get('female'), _b.get('male'), _r.get('female'), _r.get('male'), _vs.get('deps')))
            if _vs.get('depsErr'):
                out.append('ttsDepErr:' + str(_vs.get('depsErr')))
        except Exception as _e:
            out.append('ttsVoi:ERR ' + str(_e))
        try:
            out.append('ttsMale:' + ('ok' if tts_engine is not None and tts_engine.get_engine()._male_ready() else 'no'))
        except Exception as _e:
            out.append('ttsMale:ERR ' + str(_e))
        # 剪贴板自检：原文非空才动，避免把用户复制的一张图片冲掉
        if original:
            write_clipboard('文字切切 · 桌面版自检')
            out.append('clip  :' + read_clipboard())
            write_clipboard(original)
            out.append('restore:' + str(read_clipboard() == original))
        else:
            out.append('clip  :skipped（剪贴板里不是文字，没动它）')

        # 格式兼容自检：GBK 解码、docx 提字、html 去标签
        out.append('gbk   :' + decode_bytes(b'\xd5\xc5\xbd\xa8\xb9\xfa\xa3\xba\xba\xc3'))
        tmp_docx = os.path.join(os.getcwd(), '_selftest.docx')
        try:
            import zipfile
            body = ''.join('<w:p><w:r><w:t>%s</w:t></w:r></w:p>' % s
                           for s in ('张建国：预算先过一遍。', '王海：同意。'))
            doc = ('<?xml version="1.0" encoding="UTF-8"?>'
                   '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                   '<w:body>' + body + '</w:body></w:document>')
            with zipfile.ZipFile(tmp_docx, 'w', zipfile.ZIP_DEFLATED) as zf:
                zf.writestr('word/document.xml', doc)
            out.append('docx  :' + docx_text(tmp_docx).replace('\n', '|'))
        finally:
            try:
                os.remove(tmp_docx)
            except OSError:
                pass
        # v6.8：AI 助手桥接 / 本地服务 / 前端模块自检
        try:
            _ai_svc = ai_service.get_service(os.path.join(os.environ.get('APPDATA') or os.getcwd(), '文字切切')) if ai_service is not None else None
            _ab = _ai_svc.bootstrap() if _ai_svc is not None else {}
            out.append('aiSvc:' + ('ok' if _ab.get('ok') else 'missing') + ' providers=' + str(len(_ab.get('providers') or [])) + ' templates=' + str(len(_ab.get('templates') or [])))
            _eff_ok = (ai_service is not None and ai_service.norm_reasoning_effort('高') == 'high'
                       and ai_service.norm_reasoning_effort('关') == 'off'
                       and ai_service._apply_reasoning_effort({'reasoning_effort': 'off'}, {}, 'chat').get('reasoning_effort') == 'none'
                       and ai_service._apply_reasoning_effort({'reasoning_effort': 'high'}, {}, 'responses').get('reasoning') == {'effort': 'high'})
            out.append('aiEffort:' + ('ok' if _eff_ok else 'missing'))
            _lbl = ai_service.validate_line_edit('张三：你好', '李四：你好', {}, '张三：你好', '', []) if ai_service is not None else {}
            _lbl_ok = bool(_lbl.get('ok') and _lbl.get('label_changed') and _lbl.get('new') == '李四：你好' and not _lbl.get('reason'))
            out.append('aiLabel:' + ('ok' if _lbl_ok else 'missing'))
            _pl = _ab.get('prompt_layer') or {}
            out.append('promptLayer:' + ('ok' if _pl.get('default_seed') else 'missing') + ' chars=' + str(_pl.get('default_chars') or 0) + ' enabled=' + str(_pl.get('enabled')))
        except Exception as _e:
            out.append('aiSvc:ERR ' + str(_e))
        try:
            out.append('aiFn :' + '/'.join(str(window.evaluate_js("typeof window.pywebview.api." + _n)) for _n in (
                'ai_bootstrap', 'ai_provider_save', 'ai_provider_delete', 'ai_provider_test', 'ai_provider_models',
                'ai_provider_set_default', 'ai_template_save', 'ai_template_delete', 'ai_settings_save',
                'ai_task_start', 'ai_task_poll', 'ai_task_cancel', 'ai_task_retry', 'ai_task_finish_partial',
                'ai_task_continue', 'ai_preflight', 'ai_workspace_save', 'ai_workspace_load', 'ai_workspace_clear',
                'ai_history_clear')))
            out.append('aiWeb:' + str(window.evaluate_js("(function(){try{return (window.WWAi && typeof WWAi.settingsHTML==='function' && typeof WWAi.openProofreadCurrent==='function' && typeof WWAi.openRuleAi==='function' && typeof WWAi.openBatchQueue==='function' && typeof WWAi.clearProofCache==='function') ? 'ok' : 'missing';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('aiBatch:' + str(window.evaluate_js("(function(){try{return (window.WWAi && typeof WWAi.openBatchQueue==='function' && typeof WWAi.clearProofCache==='function') ? 'ok' : 'missing';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('aiTabs:' + str(window.evaluate_js("(function(){try{return (window.WWAiHost && typeof WWAiHost.listTabsForAi==='function') ? 'ok' : 'missing';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('aiTab:' + str(window.evaluate_js("!!document.querySelector('#setNav [data-tab=\\\"ai\\\"]')")))
        except Exception as _e:
            out.append('aiFn :ERR ' + str(_e))
        # v6.17：文档对比模块 / 宿主桥 / 退出确认桥自检
        try:
            out.append('compare:' + str(window.evaluate_js("(function(){try{return (window.WWCompare && typeof WWCompare.open==='function' && window.WWCompareHost && typeof WWCompareHost.getDocs==='function' && typeof WWCompareHost.getDocText==='function') ? 'ok' : 'missing';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('compareOpen:' + str(window.evaluate_js("(function(){try{if(!window.WWCompare) return 'missing'; WWCompare.open(); var s=WWCompare.state(); var r=(s && s.open) ? 'ok' : 'fail'; WWCompare.close(); return r;}catch(e){return 'ERR '+e.message;}})()")))
            out.append('compareFs:' + str(window.evaluate_js("(function(){try{if(!window.WWCompare) return 'missing'; WWCompare.open(); var rg=document.getElementById('wcmpFontSize'); var s=WWCompare.state(); var r=(rg && rg.type==='range' && rg.min==='12' && rg.max==='24' && s && s.fontSize===14) ? 'ok' : 'fail'; WWCompare.close(); return r;}catch(e){return 'ERR '+e.message;}})()")))
            # v6.26：文档对比专业增强 + 带编辑锁手动编辑保存桥
            out.append('comparePro:' + str(window.evaluate_js("(function(){try{if(!window.WWCompare || !window.WWCompareHost) return 'missing'; var ok=(String(WWCompare.version)==='6.26' && typeof WWCompareHost.applyDocEdits==='function' && typeof WWCompare.checkSources==='function' && typeof WWCompare.cancel==='function' && typeof WWCompare.copyCurrentHunk==='function'); WWCompare.open(); var ed=document.querySelector('#wcmpPanes .cmp-editlock') || document.querySelector('.cmp-editlock'); var hasOnly=!!document.getElementById('wcmpOnlyDiff'); var hasSearch=!!document.getElementById('wcmpSearch'); var hasUnit=!!document.getElementById('wcmpUnit'); WWCompare.close(); return (ok && hasOnly && hasSearch && hasUnit) ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.24：弹窗遮罩防误关 + 左栏标签页全选导出
            out.append('modalGuard:' + str(window.evaluate_js("(function(){try{var g=document.getElementById('glass'); if(!g) return 'missing'; g.classList.add('on'); g.click(); var r=g.classList.contains('on')?'ok':'fail'; g.classList.remove('on'); return r;}catch(e){return 'ERR '+e.message;}})()")))
            # v6.27：主界面统一「查找 / 替换」面板（规则表 + 命中/历史双页签 + 批量确认/粘贴层）自检
            out.append('findRep:' + str(window.evaluate_js("(function(){try{if(!window.__ww || typeof __ww.frState!=='function' || typeof __ww.frOpen!=='function') return 'missing'; var b=document.getElementById('btnFrPage'); if(!b) return 'missing'; b.click(); var st=__ww.frState(); var m=document.querySelector('#frGlass .modal.frpage'); var rows=document.querySelectorAll('.fr2-rrow').length; var q=document.getElementById('q'); var qHidden=!!(q && q.offsetParent===null); var ok=!!(st && st.open && st.histKeep===20 && m && rows>=1 && qHidden && document.getElementById('frBatchCfm') && document.getElementById('frPasteBox') && document.getElementById('frHistKeep') && document.getElementById('frHistSave') && document.getElementById('frUndoBatch') && document.getElementById('frTabRes') && document.getElementById('frTabHist')); var c=document.getElementById('frClose'); if(c) c.click(); var closed=!__ww.frState().open; return (ok && closed) ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.28：整体界面配色预设（6 套）+ 界面 / 文字编辑 / 提词器口播字体设置自检
            out.append('themeFont:' + str(window.evaluate_js("(function(){try{if(!window.__ww || typeof __ww.pref!=='function' || !__ww.sync || typeof __ww.sync.payload!=='function') return 'missing'; var ids=['teal','iris','ocean','ember','paper','sage'], all=true; for(var i=0;i<ids.length;i++){ var got=__ww.pref('uiTheme',ids[i]); var th=document.documentElement.getAttribute('data-ui-theme'); var tc=document.body.classList.contains('ui-themed'); if(got!==ids[i] || th!==ids[i] || tc!==(ids[i]!=='teal')) all=false; } __ww.pref('uiTheme','paper'); __ww.pref('editFont','wenkai'); __ww.pref('promptFont','misans'); var ef=document.documentElement.getAttribute('data-edit-font'); var pl=null; try{pl=JSON.parse(__ww.sync.payload());}catch(e){} var st=pl && pl.style; var ok=(all && ef==='wenkai' && st && st.theme==='paper' && st.promptFont==='misans'); __ww.pref('uiTheme','teal'); __ww.pref('editFont','default'); __ww.pref('promptFont','sourcehan'); return ok ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.30：字体按需下载桥 + 前端入口自检
            out.append('fontDl:' + str(window.evaluate_js("(function(){try{var a=window.pywebview&&window.pywebview.api; var ok=(a && typeof a.font_list==='function' && typeof a.font_download==='function' && typeof a.font_read==='function' && window.__ww && __ww.fontDl && __ww.fontDl.meta && __ww.fontDl.meta.sourcehan && typeof __ww.fontDl.download==='function'); return ok?'ok':'missing';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.31/v6.32：六套主题全览层次色（云纸白 / 松雾绿浅色 + 曜石紫 / 深海蓝 / 暖茶棕深色）+ Canvas 渲染器存在自检
            out.append('ovTheme:' + str(window.evaluate_js("(function(){try{if(!window.WW || typeof WW.createOvCanvas!=='function') return 'missing'; var ok=true; __ww.pref('uiTheme','paper'); var cs=getComputedStyle(document.documentElement); var a=cs.getPropertyValue('--ov-mode').trim(), c1=cs.getPropertyValue('--ov-card-1').trim(); __ww.pref('uiTheme','sage'); var cs2=getComputedStyle(document.documentElement); var b=cs2.getPropertyValue('--ov-mode').trim(), c2=cs2.getPropertyValue('--ov-card-1').trim(); var dk={iris:'#211c38',ocean:'#102b46',ember:'#2b221a'}; for(var k in dk){ __ww.pref('uiTheme',k); var ck=getComputedStyle(document.documentElement); if(ck.getPropertyValue('--ov-mode').trim()!=='dark' || ck.getPropertyValue('--ov-card-1').trim()!==dk[k] || ck.getPropertyValue('--wire-ctx').trim()==='') ok=false; } __ww.pref('uiTheme','teal'); var c3=getComputedStyle(document.documentElement).getPropertyValue('--ov-mode').trim(); return (ok && a==='light' && c1==='#fffefb' && b==='light' && c2==='#fdfefb' && c3==='') ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.32：六套主题图标 UI 配色 / 选中态 / 顶栏层次 / 全览多主题调色板自检
            out.append('themeDeep:' + str(window.evaluate_js("(function(){try{if(!window.__ww || typeof __ww.pref!=='function') return 'missing'; var exp={teal:['#2dd4bf','#0f1c27',''],iris:['#a995ff','#211c38','dark'],ocean:['#4f9cff','#102b46','dark'],ember:['#f0a35e','#2b221a','dark'],paper:['#2563eb','#fffefb','light'],sage:['#2f8f6b','#fdfefb','light']}; var ok=true; for(var id in exp){ __ww.pref('uiTheme',id); var cs=getComputedStyle(document.documentElement); var ic=cs.getPropertyValue('--t-ic-1').trim(); var sel=cs.getPropertyValue('--sel-outline').trim(); var wire=cs.getPropertyValue('--wire-ctx').trim(); var hd=getComputedStyle(document.querySelector('header')).backgroundImage; if(ic!==exp[id][0] || !sel || !wire || hd.indexOf('gradient')<0) ok=false; if(exp[id][2] && cs.getPropertyValue('--ov-mode').trim()!==exp[id][2]) ok=false; } __ww.pref('uiTheme','teal'); return ok?'ok':'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.33：浅色主题悬停态修复自检（浅色 dim/faint 变量 + 折叠/提词/清除快捷键/收起栏悬停规则）
            out.append('themeHover:' + str(window.evaluate_js("(function(){try{if(!window.__ww || typeof __ww.pref!=='function') return 'missing'; __ww.pref('uiTheme','paper'); var cs=getComputedStyle(document.documentElement); var k1=cs.getPropertyValue('--t-faint').trim(), k2=cs.getPropertyValue('--t-dim').trim(); var has=false; for(var i=0;i<document.styleSheets.length;i++){try{var rs=document.styleSheets[i].cssRules; for(var j=0;j<rs.length;j++){var st=rs[j].selectorText||''; if(st.indexOf('.card .foldbtn:hover')>=0 || st.indexOf('.promptbtn:hover')>=0 || st.indexOf('.km-clr:hover')>=0 || st.indexOf('.striprail:hover')>=0){ has=true; }}}catch(e){}} __ww.pref('uiTheme','teal'); return (k1==='#726e66' && k2==='#5f5c56' && has) ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('tabExp:' + str(window.evaluate_js("(function(){try{var b=document.getElementById('btnTabExportAll'), m=document.getElementById('tabExpMask'), l=document.getElementById('tabExpList'), all=document.getElementById('tabExpAll'); if(!b||!m||!l||!all) return 'missing'; b.click(); var on=m.classList.contains('on'); var hasAll=(l.querySelectorAll('input[data-tedoc]').length===0 || all.checked); m.classList.remove('on'); return (on && hasAll) ? 'ok' : 'fail';}catch(e){return 'ERR '+e.message;}})()")))
            # v6.34：右栏折叠（两块不能同时收起）/ 剪贴板落盘与撤销 / 复制带发言人 / Ctrl+V 铺块
            out.append('clip634:' + str(window.evaluate_js("(function(){try{var C=window.__ww&&__ww.clip; if(!C) return 'missing'; var bp=document.getElementById('btnFoldPaper'),bc=document.getElementById('btnFoldClip'); if(!bp||!bc) return 'missing'; var P=function(){return C.panel();}; if(!P().paper) C.fold('paper'); if(!P().clip) C.fold('clip'); var ok=true; bc.click(); if(P().clip!==false||P().paper!==true) ok=false; bp.click(); if(P().clip!==true||P().paper!==false) ok=false; bc.click(); if(P().clip!==false||P().paper!==true) ok=false; bc.click(); if(!P().paper||!P().clip) ok=false; var saved=(localStorage.getItem(C.key.right)||'').length>0; var it=C.push('__自检条目__','自检'); C.saveNow(); var disk=(localStorage.getItem(C.key.clips)||'').indexOf('__自检条目__')>=0; var id=it&&it.id; C.deleteIds([id]); var gone=!C.list().some(function(x){return x.id===id;}); C.undoDelete(); var back=C.list().some(function(x){return x.id===id;}); __ww.state.clips=__ww.state.clips.filter(function(x){return x.id!==id;}); C.saveNow(); var b=__ww.state.blocks.filter(function(x){return x.kind!=='container';})[0]; var nm=b?((__ww.SMAP[b.sp]||{}).name||''):''; var txt=b?C.copyBlock(b,true):'', hd=b?C.copyBlock(b,false):''; var withLabel=!!(b&&nm&&txt.indexOf(nm)>=0&&hd.indexOf(nm)<0); var n0=__ww.state.blocks.length; var dt=new DataTransfer(); dt.setData('text/plain','自检甲'+String.fromCharCode(10)+'自检乙'); document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true})); var added=__ww.state.blocks.length-n0; if(added>0){ __ww.state.blocks.splice(n0,added); __ww.state.sel=[]; __ww.layout(); } if(added!==2) ok=false; return (ok&&saved&&disk&&gone&&back&&withLabel&&typeof window.pywebview.api.clip_kind==='function') ? 'ok' : ('fail ok='+ok+' save='+saved+' disk='+disk+' gone='+gone+' undo='+back+' label='+withLabel+' paste='+added);}catch(e){return 'ERR '+e.message;}})()")))

            # v6.35：空预览自动收窄 / 选中块后回比例 / 复选框主题描边 / 折叠箭头对比
            _uxjs = ("(function(){try{var W=document.getElementById('previewWrap'), CB=document.querySelector('.clipbox');"
                     "if(!W||!CB||!window.__ww||typeof __ww.selRefresh!=='function') return 'missing';"
                     "return JSON.stringify({h:Math.round(W.getBoundingClientRect().height),"
                     "ch:Math.round(CB.getBoundingClientRect().height),"
                     "c:document.body.classList.contains('rp-paper-compact'),"
                     "n:__ww.state.sel.length});}catch(e){return 'ERR '+e.message;}})()")
            import json as _json

            def _uxg():
                try:
                    return _json.loads(window.evaluate_js(_uxjs))
                except Exception:
                    return {}

            window.evaluate_js("(function(){var C=__ww.clip; var P=C.panel(); if(!P.paper) C.fold('paper'); if(!C.panel().clip) C.fold('clip'); __ww.state.sel=[]; __ww.selRefresh(); return 1;})()")
            time.sleep(0.5)
            _g1 = _uxg()
            window.evaluate_js("(function(){var b=__ww.state.blocks.filter(function(x){return x.kind!=='container';})[0]; if(b) __ww.state.sel=[b.id]; __ww.selRefresh(); return 1;})()")
            time.sleep(0.5)
            _g2 = _uxg()
            window.evaluate_js("(function(){__ww.state.sel=[]; __ww.selRefresh(); return 1;})()")
            time.sleep(0.5)
            _g3 = _uxg()
            _uxok = (bool(_g1.get('c')) and 60 <= int(_g1.get('h') or 0) <= 240
                     and (not _g2.get('c')) and int(_g2.get('h') or 0) >= int(_g1.get('h') or 0) + 40
                     and bool(_g3.get('c')))
            _ck = str(window.evaluate_js("(function(){var cbx=document.querySelector('#clipList .ck input')||document.querySelector('.ckall input'); if(!cbx) return 'nock'; var ap=getComputedStyle(cbx); var pf=document.getElementById('btnFoldClip'); return (ap.appearance||ap.webkitAppearance||'')+'|'+getComputedStyle(pf).color;})()"))
            _ckAp, _, _ckCol = _ck.partition('|')
            if _ckAp != 'none' or (not _ckCol) or _ckCol == 'rgba(0, 0, 0, 0)':
                _uxok = False
            out.append('ux635:' + ('ok' if _uxok else ('fail g1=%s g2=%s g3=%s ck=%s' % (_g1, _g2, _g3, _ck))))
            # v6.25：启动防护（独立 profile / 端口清理） + 新手引导 4 步动画演示
            out.append('startupGuard:' + ('ok' if (callable(_prepare_main_profile) and callable(_clear_legacy_port) and callable(_wait_port_free) and _main_profile_dir().endswith('main_profile')) else 'missing'))
            out.append('onboardAnim:' + str(window.evaluate_js("(function(){try{if(!window.__ww || !__ww.onboard || typeof __ww.onboard.open!=='function' || typeof __ww.onboard.goto!=='function') return 'missing'; __ww.onboard.open(); var ok=true; var checks=[['.ob1-frost','ob1Frost'],['.ob2-blade','ob2Blade'],['.ob3-box','ob3Box'],['.ob4-lines','ob4Scroll']]; for(var i=0;i<checks.length;i++){ __ww.onboard.goto(i); var dm=document.getElementById('obDemo'); var svg=dm&&dm.querySelector('svg'); var el=dm&&dm.querySelector(checks[i][0]); var an=el?getComputedStyle(el).animationName:''; var dur=el?(parseFloat(getComputedStyle(el).animationDuration)||0):0; if(!svg||an.indexOf(checks[i][1])<0||dur<=0.01) ok=false; } var rp=document.getElementById('obReplay'); if(rp){ var old=document.querySelector('#obDemo svg'); rp.click(); var nw=document.querySelector('#obDemo svg'); if(old===nw) ok=false; } __ww.onboard.close(false); var m=document.getElementById('onboardMask'); if(m) m.style.display='none'; return ok?'ok':'fail';}catch(e){return 'ERR '+e.message;}})()")))
            out.append('quitFn:' + str(window.evaluate_js("(function(){try{var a=window.pywebview&&window.pywebview.api; return (a && typeof a.quit_now==='function' && typeof a.quit_cancel==='function' && typeof window.__wwQuitConfirm==='function') ? 'ok' : 'missing';}catch(e){return 'ERR '+e.message;}})()")))
        except Exception as _e:
            out.append('compare:ERR ' + str(_e))
        out.append('html  :' + html_text(b'<p>A</p><p>B</p>').replace('\n', '|'))

        for line in out:
            log(line)
    except Exception as exc:  # noqa: BLE001
        log('SELFTEST FAILED: %s' % exc)
    os._exit(0)


if __name__ == '__main__':
    try:
        main()
    except BaseException:
        import traceback
        import tempfile
        try:
            with open(os.path.join(tempfile.gettempdir(), '文字切切_crash.log'), 'a', encoding='utf-8') as _cfh:
                _cfh.write(traceback.format_exc() + '\n')
        except Exception:  # noqa: BLE001
            pass
        raise