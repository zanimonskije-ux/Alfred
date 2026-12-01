import asyncio, ctypes, json, subprocess, time, functools

state_data = {
    'state': 'idle',
    'active_module': 'mic',
    'cpu': 12,
    'ram': 45,
    'gpu': 8,
    'text': 'Системы 3D JARVIS активированы, сэр.',
    'log': 'SYSTEM READY',
    'pulse': 1.0
}

_li = _lt = _lg = _lgt = 0

def get_hw_stats():
    global _li, _lt, _lg, _lgt
    ram_p, cpu_p = 50, 15
    try:
        class MEM(ctypes.Structure):
            _fields_ = [
                ('dwLength', ctypes.c_ulong),
                ('dwMemoryLoad', ctypes.c_ulong),
                ('a', ctypes.c_ulonglong * 7)
            ]
        m = MEM()
        m.dwLength = ctypes.sizeof(MEM)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        ram_p = int(m.dwMemoryLoad)
    except Exception:
        pass

    try:
        class FT(ctypes.Structure):
            _fields_ = [('l', ctypes.c_ulong), ('h', ctypes.c_ulong)]
        i1, k1, u1 = FT(), FT(), FT()
        ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(i1), ctypes.byref(k1), ctypes.byref(u1))
        i = (i1.h * 4294967296) + i1.l
        t = ((k1.h + u1.h) * 4294967296) + k1.l + u1.l
        if _lt and t != _lt:
            cpu_p = max(1, min(100, int(100 * (1.0 - (i - _li) / (t - _lt)))))
        _li, _lt = i, t
    except Exception:
        pass

    if time.time() - _lgt > 2.5:
        _lgt = time.time()
        try:
            out = subprocess.check_output(
                ['nvidia-smi', '--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
                timeout=1,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)
            )
            _lg = int(out.decode().strip().splitlines()[0])
        except Exception:
            pass

    return cpu_p, ram_p, _lg

def set_status(state=None, module=None, text=None, log=None, pulse=None):
    if state:
        state_data['state'] = state
    if module:
        state_data['active_module'] = module
    if text is not None:
        state_data['text'] = str(text)
    if log:
        state_data['log'] = str(log)
    if pulse is not None:
        state_data['pulse'] = pulse

def hook_alfred(ns):
    mp = {
        'listen_command': ('listening', 'mic', 'Слушаю...', 1.6),
        'ask_agent': ('thinking', 'brain', 'Думаю...', 2.4),
        'search_web': ('thinking', 'search', 'Поиск...', 2.1),
        'save_memory': ('thinking', 'memory', 'Память...', 1.8),
        'run_powershell': ('thinking', 'shell', 'Shell...', 2.2),
        'speak': ('speaking', 'mic', None, 1.9)
    }
    for fn, (st, mod, lg, pls) in mp.items():
        orig = ns.get(fn)
        if callable(orig) and not getattr(orig, '_jh', False):
            def mk(f, s, m, l, p, nm):
                @functools.wraps(f)
                def wr(*a, **kw):
                    tx = (a[0] if a else kw.get('text')) if nm == 'speak' else None
                    set_status(s, m, tx, l, p)
                    try:
                        r = f(*a, **kw)
                        if nm == 'ask_agent' and r:
                            set_status(text=r, log='ОТВЕТ ГОТОВ')
                        if nm == 'listen_command' and r:
                            set_status(text='› ' + r, log='VOICE_IN')
                        return r
                    except Exception as e:
                        set_status('error', log=f'ERR: {e}', pulse=2.8)
                        raise
                    finally:
                        if nm in ('speak', 'listen_command'):
                            set_status('idle', pulse=1.0)
                wr._jh = True
                return wr
            ns[fn] = mk(orig, st, mod, lg, pls, fn)
