import warnings
import asyncio
warnings.filterwarnings('ignore')
import os, io, re, json, time, datetime, subprocess, importlib.util, queue, collections
import numpy as np, torch, requests, sounddevice as sd
from scipy.io.wavfile import write
import speech_recognition as sr
from silero import silero_tts
from ddgs import DDGS
from fastapi import FastAPI, WebSocket
from pydantic import BaseModel
from fastapi.responses import FileResponse
from threading import Thread, Lock
from urllib.parse import urlparse
from fastapi import Request
from fastapi.responses import JSONResponse

import agent_core  # агентное ядро: цикл «инструмент → результат → решение», стриминг ответа
import learning    # самообучение: мир, опыт, уроки, макросы, авто-навыки, подстройка скорости

try:
    import telegram_bot  # связь с Telegram (нужен VPN), очередь сообщений
except ImportError:
    telegram_bot = None

# Всегда работаем из папки со скриптом, иначе hud.html, skills/ и память не находятся
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE_DIR)

app = FastAPI()

SPEAKER = 'eugene'
MEMORY_FILE = 'alfred_memory.json'
SKILLS_DIR = 'skills'
os.makedirs(SKILLS_DIR, exist_ok=True)
# Системный промпт, инструменты и модель живут в agent_core.py (модель: ALFRED_MODEL / llm_config.json)

print('Загрузка самообучающегося ядра Альфреда...')
# Ryzen 5 4600H: 6 физических ядер. Озвучке — 4 потока, остальные нужны Ollama/распознаванию:
# так синтез следующей фразы не душит генерацию ответа. (Переопределить: ALFRED_TTS_THREADS)
torch.set_num_threads(int(os.environ.get('ALFRED_TTS_THREADS', '4')))
tts_model, _ = silero_tts(language='ru', speaker='v5_ru')
# Озвучка на CPU: Silero работает в разы быстрее реального времени, а 4 ГБ видеопамяти нужны языковой модели.
tts_model.to(torch.device(os.environ.get('ALFRED_TTS_DEVICE', 'cpu')))

# ───────────────────────── безопасность: только локальные страницы ─────────────────────────
LOCAL_HOSTS = ('127.0.0.1', 'localhost', '::1')

def origin_ok(origin):
    """Запросы без Origin (python/node-агенты) пропускаем; из браузера — только с локальных страниц.
    Иначе любой сайт в интернете мог бы слать команды Альфреду на 127.0.0.1:8000."""
    if not origin:
        return True
    try:
        return urlparse(origin).hostname in LOCAL_HOSTS
    except Exception:
        return False

@app.middleware("http")
async def local_only_guard(request: Request, call_next):
    if not origin_ok(request.headers.get('origin')):
        return JSONResponse({'ok': False, 'error': 'forbidden origin'}, status_code=403)
    return await call_next(request)

# ───────────────────────── HUD ─────────────────────────
@app.get("/")
async def serve_hud():
    # тот же файл обслуживает и обычный HUD, и прозрачный оверлей (?overlay=1)
    return FileResponse("hud-new/dist/index.html")

@app.get("/three.min.js")
async def serve_three():
    return FileResponse("three.min.js")

# ───────────────────────── визуальная модель Альфреда ─────────────────────────
MODELS_DIR = os.path.join(BASE_DIR, 'models')
AVATAR_FILE = os.path.join(BASE_DIR, 'avatar_settings.json')
MODEL_EXTS = ('.vrm', '.glb', '.gltf')
os.makedirs(MODELS_DIR, exist_ok=True)

def list_models():
    try:
        return sorted(f for f in os.listdir(MODELS_DIR) if f.lower().endswith(MODEL_EXTS))
    except Exception:
        return []

def load_avatar_selected():
    try:
        with open(AVATAR_FILE, 'r', encoding='utf-8') as f:
            return str(json.load(f).get('model', ''))
    except Exception:
        return ''

@app.get("/api/avatar")
async def get_avatar():
    models = list_models()
    selected = load_avatar_selected()
    if selected not in models:
        selected = ''
    return {'models': [{'name': m, 'url': '/models/' + m} for m in models], 'selected': selected}

class AvatarChoice(BaseModel):
    model: str = ''

@app.post("/api/avatar")
async def set_avatar(choice: AvatarChoice):
    if choice.model and choice.model not in list_models():
        return JSONResponse({'ok': False, 'error': 'модель не найдена в папке models'}, status_code=404)
    with open(AVATAR_FILE, 'w', encoding='utf-8') as f:
        json.dump({'model': choice.model}, f, ensure_ascii=False)
    return {'ok': True}

@app.get("/models/{name}")
async def serve_model(name: str):
    # только имя файла из списка — никаких путей вида ../
    if name not in list_models():
        return JSONResponse({'error': 'not found'}, status_code=404)
    return FileResponse(os.path.join(MODELS_DIR, name))

_overlay_proc = None

def launch_overlay():
    """Запускает прозрачное окно Альфреда поверх рабочего стола (Electron, папка overlay/)."""
    global _overlay_proc
    odir = os.path.join(BASE_DIR, 'overlay')
    if not os.path.exists(os.path.join(odir, 'package.json')):
        return {'ok': False, 'error': 'Папка overlay не найдена'}
    if _overlay_proc and _overlay_proc.poll() is None:
        return {'ok': True, 'already': True}
    cmd = 'npm start' if os.path.exists(os.path.join(odir, 'node_modules')) else 'npm install --no-audit --no-fund && npm start'
    try:
        _overlay_proc = subprocess.Popen(
            cmd, cwd=odir, shell=True,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        )
        return {'ok': True}
    except Exception as e:
        return {'ok': False, 'error': str(e)}

@app.post("/api/overlay")
async def launch_overlay_api():
    return await asyncio.to_thread(launch_overlay)

# Настройки «Альфред на рабочем столе»: единый источник правды для HUD, голоса и Electron-окна.
OVERLAY_SETTINGS_FILE = os.path.join(BASE_DIR, 'overlay_settings.json')
OVERLAY_DEFAULTS = {'roam': 'off', 'scale': 1.0, 'mini': False, 'speed': 1.0, 'rev': 0}
ROAM_MODES = ('off', 'floor', 'free', 'follow')  # стоит · гуляет по низу экрана · по всему экрану · идёт за курсором
_overlay_lock = Lock()

def load_overlay_settings():
    cfg = dict(OVERLAY_DEFAULTS)
    try:
        with open(OVERLAY_SETTINGS_FILE, 'r', encoding='utf-8') as f:
            cfg.update(json.load(f))
    except Exception:
        pass
    cfg['roam'] = cfg['roam'] if cfg['roam'] in ROAM_MODES else 'off'
    cfg['scale'] = max(0.25, min(1.6, float(cfg.get('scale', 1.0))))
    cfg['speed'] = max(0.3, min(3.0, float(cfg.get('speed', 1.0))))
    cfg['mini'] = bool(cfg.get('mini', False))
    return cfg

def update_overlay_settings(**patch):
    with _overlay_lock:
        cfg = load_overlay_settings()
        cfg.update({k: v for k, v in patch.items() if k in OVERLAY_DEFAULTS and k != 'rev' and v is not None})
        cfg['rev'] = int(cfg.get('rev', 0)) + 1
        tmp = OVERLAY_SETTINGS_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False)
        os.replace(tmp, OVERLAY_SETTINGS_FILE)
    return load_overlay_settings() | {'rev': cfg['rev']}

class OverlaySettingsIn(BaseModel):
    roam: str | None = None
    scale: float | None = None
    mini: bool | None = None
    speed: float | None = None

@app.get("/api/overlay/settings")
async def get_overlay_settings():
    return load_overlay_settings() | {'running': bool(_overlay_proc and _overlay_proc.poll() is None)}

@app.post("/api/overlay/settings")
async def set_overlay_settings(body: OverlaySettingsIn):
    patch = body.model_dump()
    if patch.get('roam') not in ROAM_MODES:
        patch['roam'] = None
    if patch.get('scale') is not None:
        patch['scale'] = max(0.25, min(1.6, patch['scale']))
    if patch.get('speed') is not None:
        patch['speed'] = max(0.3, min(3.0, patch['speed']))
    return update_overlay_settings(**patch)

# ───────────────────────── самообучение: API ─────────────────────────
@app.get("/api/learning/status")
async def learning_status():
    return await asyncio.to_thread(learning.status)

class LearningToggle(BaseModel):
    enabled: bool | None = None
    auto_skills: bool | None = None
    world: bool | None = None

@app.post("/api/learning/config")
async def learning_config(body: LearningToggle):
    return learning.set_config(**{k: v for k, v in body.model_dump().items() if v is not None})

@app.post("/api/learning/refresh")
async def learning_refresh():
    n = await asyncio.to_thread(learning.refresh_world, True)
    return {'ok': True, 'new': n}

# ───────────────────────── WebSocket HUD ─────────────────────────
async def run_hud_command(cmd):
    """Команда, набранная в терминале HUD: думаем и отвечаем голосом (не блокируя event loop)."""
    if hud_bridge is not None:
        hud_bridge.set_status('listening', 'mic', '› ' + cmd, 'CMD_IN', 1.4)
    await asyncio.to_thread(ask_agent, cmd, _shared_history, True)  # озвучка идёт внутри, по мере генерации

@app.websocket("/ws")
async def ws_live(websocket: WebSocket):
    if not origin_ok(websocket.headers.get('origin')):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    if hud_bridge is None:
        await websocket.close()
        return

    async def sender():
        last, last_sent, last_hw = None, 0.0, 0.0
        while True:
            now = time.time()
            if now - last_hw > 1.0:  # загрузка CPU/RAM/GPU обновляется раз в секунду — чаще не нужно
                last_hw = now
                try:
                    c, r, g = await asyncio.to_thread(hud_bridge.get_hw_stats)
                    hud_bridge.state_data.update({'cpu': c, 'ram': r, 'gpu': g})
                except Exception:
                    pass
            payload = json.dumps(hud_bridge.state_data, default=str)
            if payload != last or now - last_sent > 1.0:  # шлём только изменения (+ «пульс» раз в секунду)
                await websocket.send_text(payload)
                last, last_sent = payload, now
            await asyncio.sleep(0.1)

    async def receiver():
        # раньше сервер только отправлял данные, и ввод в терминале HUD терялся
        while True:
            raw = await websocket.receive_text()
            try:
                cmd = str(json.loads(raw).get('command', '')).strip()
            except Exception:
                continue
            if cmd:
                asyncio.create_task(run_hud_command(cmd[:2000]))

    tasks = [asyncio.create_task(sender()), asyncio.create_task(receiver())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()

def load_memory():
    if os.path.exists(MEMORY_FILE):
        try:
            with open(MEMORY_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            pass
    return []

def save_memory(fact):
    if not fact or not fact.strip():
        return
    mem = load_memory()
    if fact.strip() not in mem:
        mem.append(fact.strip())
        with open(MEMORY_FILE, 'w', encoding='utf-8') as f:
            json.dump(mem, f, ensure_ascii=False, indent=2)
        print(f'🧠 Запомнил навсегда: {fact.strip()}')

def save_new_skill(skill_data):
    if not isinstance(skill_data, dict):
        return False
    name = re.sub(r'[^a-zA-Z0-9_]', '', skill_data.get('name', ''))
    code = skill_data.get('code', '').strip()
    desc = skill_data.get('description', '').strip()
    if not name or not code or 'def run' not in code:
        return False
    filepath = os.path.join(SKILLS_DIR, f'{name}.py')
    try:
        compile(code, filepath, 'exec')
    except Exception as e:
        print(f'⚠ Навык отклонён из-за опечатки модели: {e}')
        return False
    header = f'# DESCRIPTION: {desc}\n'
    if os.path.exists(filepath):
        # Раньше модель могла молча перезаписать рабочий навык «заглушкой» (так vk_sender.py стал отвечать
        # «Отправлено в ВК» на ЛЮБОЙ запрос). Теперь старая версия сначала сохраняется в skills/_backup.
        bdir = os.path.join(SKILLS_DIR, '_backup')
        os.makedirs(bdir, exist_ok=True)
        try:
            os.replace(filepath, os.path.join(bdir, f'{name}.{int(time.time())}.py.bak'))
        except Exception:
            pass
    with open(filepath, 'w', encoding='utf-8') as f:
        f.write(header + code)
    print(f'🛠 Создан и проверен новый навык: {name}.py ({desc})')
    return True

_skill_cache = {}  # имя файла -> (mtime, модуль): навыки импортируются один раз, а не на каждый запрос

def run_custom_skills(query):
    results = []
    for fname in sorted(os.listdir(SKILLS_DIR)):
        if not fname.endswith('.py'):
            continue
        fpath = os.path.join(SKILLS_DIR, fname)
        try:
            mtime = os.path.getmtime(fpath)
            cached = _skill_cache.get(fname)
            if not cached or cached[0] != mtime:
                with open(fpath, 'r', encoding='utf-8') as f:
                    compile(f.read(), fpath, 'exec')
                spec = importlib.util.spec_from_file_location(fname[:-3], fpath)
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                _skill_cache[fname] = (mtime, mod)
            mod = _skill_cache[fname][1]
            if hasattr(mod, 'run'):
                out = mod.run(query)
                if out:
                    results.append(f'[Навык {fname[:-3]}]: {out}')
        except SyntaxError as e:
            print(f'⚠ Удаляю навык с синтаксической ошибкой {fname}: {e}')
            _skill_cache.pop(fname, None)
            try:
                os.remove(fpath)
            except Exception:
                pass
        except Exception as e:
            # рантайм-ошибка (нет библиотеки, нет сети) — файл НЕ удаляем
            print(f'⚠ Навык {fname} дал ошибку: {e}')
            learning.skill_failed(fname)  # самописные навыки после 3 ошибок отключаются сами
    return '\n'.join(results)

def latin_to_cyrillic(text):
    words = {
        'steam': 'стим', 'youtube': 'ютуб', 'google': 'гугл', 'chrome': 'хром',
        'discord': 'дискорд', 'telegram': 'телеграм', 'cyberpunk': 'киберпанк',
        'witcher': 'ведьмак', 'counter-strike': 'контр страйк', 'dota': 'дота',
        'ollama': 'оллама', 'powershell': 'пауэршелл', 'python': 'питон'
    }
    for k, v in words.items():
        text = re.sub(k, v, text, flags=re.IGNORECASE)

    tr = {
        'a': 'а', 'b': 'б', 'c': 'к', 'd': 'д', 'e': 'е', 'f': 'ф', 'g': 'г',
        'h': 'х', 'i': 'и', 'j': 'дж', 'k': 'к', 'l': 'л', 'm': 'м', 'n': 'н',
        'o': 'о', 'p': 'п', 'q': 'к', 'r': 'р', 's': 'с', 't': 'т', 'u': 'у',
        'v': 'в', 'w': 'в', 'x': 'кс', 'y': 'й', 'z': 'з'
    }
    return ''.join(tr.get(c.lower(), c) for c in text)

_speak_lock = Lock()  # голос из терминала HUD и из основного цикла не должен звучать одновременно

def _tts_clean(text):
    return re.sub(r'[^а-яА-ЯёЁ0-9\s.,!?-]', ' ', latin_to_cyrillic(text))

_tts_cache = {}  # готовые фразы («Да, сэр?», «Открываю, сэр.») звучат мгновенно — без повторного синтеза
_TTS_CACHE_MAX = 120

def _synth(text):
    clean = _tts_clean(text).strip()
    if not re.search(r'[а-яА-ЯёЁ0-9]', clean):
        return None
    audio = _tts_cache.get(clean)
    if audio is None:
        audio = tts_model.apply_tts(text=clean, speaker=SPEAKER, sample_rate=48000).numpy()
        if len(clean) < 90:
            if len(_tts_cache) >= _TTS_CACHE_MAX:
                _tts_cache.pop(next(iter(_tts_cache)))
            _tts_cache[clean] = audio
    return audio

def _prewarm_tts():
    for ph in ('Да, сэр?', 'Выполнено, сэр.', 'Открываю, сэр.', 'Слушаюсь, сэр.', 'Всегда к вашим услугам, сэр.'):
        try:
            _synth(ph)
        except Exception:
            pass

class StreamSpeaker:
    """Конвейер озвучки: пока играет фраза N, уже синтезируется фраза N+1.
    Поэтому Альфред начинает говорить, не дожидаясь конца генерации ответа."""
    def __init__(self):
        self.text_q = queue.Queue()
        self.audio_q = queue.Queue(maxsize=3)
        self.t_synth = Thread(target=self._synth_loop, daemon=True)
        self.t_play = Thread(target=self._play_loop, daemon=True)
        self.t_synth.start()
        self.t_play.start()

    def say(self, sentence):
        self.text_q.put(sentence)

    def close(self, wait=True):
        self.text_q.put(None)
        if wait:
            self.t_play.join()

    def _synth_loop(self):
        while True:
            sentence = self.text_q.get()
            if sentence is None:
                self.audio_q.put(None)
                return
            try:
                audio = _synth(sentence)
                if audio is not None:
                    self.audio_q.put(audio)
            except Exception as e:
                print(f'[Озвучка: {e}]')

    def _play_loop(self):
        with _speak_lock:
            while True:
                audio = self.audio_q.get()
                if audio is None:
                    return
                try:
                    sd.play(audio, samplerate=48000)
                    sd.wait()
                except Exception as e:
                    print(f'[Воспроизведение: {e}]')

def split_sentences(text):
    parts = [p.strip() for p in re.split(r'(?<=[.!?…])\s+|\n+', text) if p.strip()]
    merged = []
    for p in parts:
        if merged and len(merged[-1]) < 20:
            merged[-1] += ' ' + p
        else:
            merged.append(p)
    return merged

def speak(text):
    print(f'\n✓ Альфред: {text}')
    try:
        sp = StreamSpeaker()
        for sentence in split_sentences(text):
            sp.say(sentence)
        sp.close()
    except Exception as e:
        print(f'[Озвучка: {e}]')

_desktop_cache = {'t': 0, 'items': []}

def _desktop_items():
    """Список ярлыков меняется редко — перечитываем раз в 30 секунд, а не на каждый запрос."""
    if time.time() - _desktop_cache['t'] < 30:
        return _desktop_cache['items']
    desktop = os.path.join(os.path.expanduser('~'), 'Desktop')
    pub_desktop = os.path.join(os.environ.get('PUBLIC', r'C:\Users\Public'), 'Desktop')
    items = []
    for d in [desktop, pub_desktop]:
        if os.path.exists(d):
            try:
                items.extend([f for f in os.listdir(d) if f.lower() != 'desktop.ini'])
            except Exception:
                pass
    _desktop_cache.update(t=time.time(), items=items[:40])
    return _desktop_cache['items']

def get_pc_context():
    items = _desktop_items()
    now = datetime.datetime.now()
    months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
              'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
    days = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье']
    date_str = f'{now.day} {months[now.month-1]} {now.year} года, {days[now.weekday()]}, время {now.hour}:{now.minute:02d}'

    mem = load_memory()[-25:]  # свежие факты важнее; длинная память = медленный префилл
    mem_str = '; '.join(mem)[:900] if mem else 'пока нет записей'

    return (
        f'[Дата и время: {date_str}]\n'
        f'[Долговременная память о сэре: {mem_str}]\n'
        f'[Ярлыки и папки на Рабочем столе: {", ".join(items) if items else "пусто"}]'
    )

def run_powershell(cmd):
    if not cmd or not cmd.strip():
        return ''
    # модель может прислать двойные слэши — приводим к одиночным
    cmd = re.sub(r'\\{2,}', r'\\', cmd)
    if 'Start-Process' in cmd:
        if 'steam' in cmd.lower() and 'steam://' not in cmd.lower():
            cmd = 'Start-Process "steam://open/main"'
        elif 'Google Chrome.lnk' in cmd:
            cmd = 'Start-Process "https://ya.ru"'
        m = re.search(r'Desktop\\([^"]+)"', cmd)
        if m and not os.path.exists(os.path.join(os.path.expanduser('~'), 'Desktop', m.group(1))):
            pub = os.path.join(os.environ.get('PUBLIC', r'C:\Users\Public'), 'Desktop')
            cmd = cmd.replace(r'$env:USERPROFILE\Desktop', pub)

    print(f'⚙ Выполняю: {cmd}')
    try:
        full_cmd = f'[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; {cmd}'
        res = subprocess.run(
            ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', full_cmd],
            capture_output=True, text=True, encoding='utf-8', errors='ignore', timeout=15
        )
        if res.returncode != 0 and res.stderr.strip():
            print(f'⚠ Ошибка PowerShell: {res.stderr.strip()[:120]}')
            return f'Ошибка: {res.stderr.strip()[:100]}'
        return res.stdout.strip()
    except Exception as e:
        return f'Ошибка запуска: {e}'

def fetch_webpage_text(url, limit=1200):
    try:
        headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
        html = requests.get(url, headers=headers, timeout=6).text
        text = re.sub(r'<script[^>]*>.*?</script>', '', html, flags=re.DOTALL)
        text = re.sub(r'<style[^>]*>.*?</style>', '', text, flags=re.DOTALL)
        text = re.sub(r'<[^>]+>', ' ', text)
        text = re.sub(r'\s+', ' ', text).strip()
        return text[:limit]
    except Exception:
        return ''

def search_web(query, force=False):
    q = query.lower()

    if any(w in q for w in ['курс', 'доллар', 'евро', 'юан', 'валют']):
        try:
            d = requests.get('https://www.cbr-xml-daily.ru/daily_json.js', timeout=8).json()['Valute']
            return f'Официальный курс ЦБ РФ: доллар — {d["USD"]["Value"]:.2f} руб., евро — {d["EUR"]["Value"]:.2f} руб.'
        except Exception:
            pass

    if 'погод' in q:
        try:
            city = 'Saint+Petersburg' if ('питер' in q or 'петербург' in q) else 'Moscow'
            cur = requests.get(f'https://wttr.in/{city}?format=j1&lang=ru', timeout=8).json()['current_condition'][0]
            return f'Погода: {cur["lang_ru"][0]["value"]}, температура {cur["temp_C"]} градусов, ощущается как {cur["FeelsLikeC"]}.'
        except Exception:
            pass

    if any(w in q for w in ['новост', 'произошло', 'событи', 'в мире', 'в стране']):
        try:
            xml = requests.get('https://lenta.ru/rss/news', timeout=8).text
            titles = re.findall(r'<title><!\[CDATA\[(.*?)\]\]></title>', xml) or re.findall(r'<title>(.*?)</title>', xml)[1:5]
            if titles:
                return 'Свежие реальные новости Ленты.ру:\n' + '\n'.join([f'- {t}' for t in titles[:4]])
        except Exception:
            pass

    web_triggers = ['найди', 'поищи', 'кто такой', 'что такое', 'сколько стоит', 'рецепт', 'расскажи о', 'прочитай', 'в интернете', 'загугли']
    if not force and not any(t in q for t in web_triggers):
        return ''

    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, region='ru-ru', backend='lite', max_results=5 if force else 3))
            if not results:
                return ''
            summary = []
            for r in results[:5 if force else 2]:
                summary.append(f"- {r['title']} ({r.get('href', '')}): {r['body']}")
            first_url = '' if force else results[0].get('href', '')
            if first_url:
                page_text = fetch_webpage_text(first_url)
                if page_text:
                    summary.append(f"[Текст со страницы {first_url}]: {page_text}")
            return '\n'.join(summary)
    except Exception:
        return ''

# Опасные PowerShell-команды не выполняем сразу: Альфред просит голосовое подтверждение.
DANGEROUS_PS = re.compile(
    r'\b(Remove-Item|Remove-ItemProperty|rm|del|erase|rmdir|rd|Format-Volume|Clear-Disk|Stop-Process|taskkill|'
    r'Stop-Computer|Restart-Computer|shutdown|reg\s+delete|Set-ExecutionPolicy|Disable-NetAdapter|Uninstall-\w+)\b',
    re.I)
_pending_ps = None

_agent_lock = Lock()

def run_ps_full(cmd, timeout=40):
    """PowerShell с полным выводом для агента: stdout + stderr + код возврата (модель видит, что реально произошло)."""
    if not cmd or not cmd.strip():
        return 'Пустая команда.'
    cmd = re.sub(r'\\{2,}', r'\\', cmd)  # модель любит удваивать слэши
    print(f'⚙ Выполняю: {cmd}')
    try:
        res = subprocess.run(
            ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
             f'[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; {cmd}'],
            capture_output=True, text=True, encoding='utf-8', errors='ignore', timeout=timeout,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        )
        out = (res.stdout or '').strip()
        err = (res.stderr or '').strip()
        parts = [out] if out else []
        if err:
            parts.append('[stderr] ' + err)
        parts.append(f'[код возврата: {res.returncode}]')
        return '\n'.join(parts)
    except subprocess.TimeoutExpired:
        return f'Ошибка: команда не завершилась за {timeout} секунд.'
    except Exception as e:
        return f'Ошибка запуска: {e}'

_SITES = {'ютуб': 'https://youtube.com', 'youtube': 'https://youtube.com', 'гугл': 'https://google.com',
          'google': 'https://google.com', 'яндекс': 'https://ya.ru', 'браузер': 'https://ya.ru',
          'вк': 'https://vk.com', 'вконтакте': 'https://vk.com', 'почту': 'https://mail.google.com',
          'гитхаб': 'https://github.com', 'github': 'https://github.com'}

def _plural(n, forms):
    n = abs(n) % 100
    if 11 <= n <= 19:
        return forms[2]
    n %= 10
    return forms[0] if n == 1 else forms[1] if 2 <= n <= 4 else forms[2]

_ROAM_FREE = re.compile(r'\b(гуляй|погуляй|прогуляйся|походи)\b.*\b(весь экран|всему экрану|везде|где хочешь|где угодно)\b')
_ROAM_FLOOR = re.compile(r'\b(гуляй|погуляй|прогуляйся|походи|иди гулять)\b')
_ROAM_FOLLOW = re.compile(r'\b(иди ко мне|следуй за (мной|курсором|мышкой)|ходи за (мной|курсором|мышкой))\b')
_ROAM_OFF = re.compile(r'\b(стой|остановись|не гуляй|перестань гулять|хватит гулять|замри|стой на месте)\b')
_SMALLER = re.compile(r'\b(уменьшись|стань (поменьше|меньше|маленьким))\b')
_BIGGER = re.compile(r'\b(увеличься|стань (побольше|больше|большим))\b')
_MINI = re.compile(r'\b(свернись|мини режим|в мини режим|спрячься в уголок|стань иконкой)\b')
_FULL = re.compile(r'\b(развернись|во весь рост|полный рост|вернись в полный рост)\b')
_SHOW = re.compile(r'\b(выйди на рабочий стол|выходи на рабочий стол|выходи гулять|появись на экране)\b')

def overlay_command(q):
    """Голосовое управление «Альфредом на рабочем столе» — без обращения к LLM."""
    cur = load_overlay_settings()
    patch, say = None, None
    if _SHOW.search(q):
        r = launch_overlay()
        return 'Выхожу на рабочий стол, сэр.' if r.get('ok') else 'Не получилось запустить оверлей, сэр: ' + str(r.get('error', ''))
    if _ROAM_FREE.search(q):
        patch, say = {'roam': 'free'}, 'С удовольствием прогуляюсь по всему экрану, сэр.'
    elif _ROAM_FOLLOW.search(q):
        patch, say = {'roam': 'follow'}, 'Иду к вам, сэр.'
    elif _ROAM_OFF.search(q):
        patch, say = {'roam': 'off'}, 'Замираю, сэр.'
    elif _ROAM_FLOOR.search(q):
        patch, say = {'roam': 'floor'}, 'Пойду разомну ноги, сэр.'
    elif _SMALLER.search(q):
        patch, say = {'scale': max(0.25, round(cur['scale'] - 0.2, 2)), 'mini': False}, 'Уменьшаюсь, сэр.'
    elif _BIGGER.search(q):
        patch, say = {'scale': min(1.6, round(cur['scale'] + 0.2, 2)), 'mini': False}, 'Увеличиваюсь, сэр.'
    elif _MINI.search(q):
        patch, say = {'mini': True}, 'Сворачиваюсь, сэр.'
    elif _FULL.search(q):
        patch, say = {'mini': False}, 'Встаю во весь рост, сэр.'
    if not patch:
        return None
    update_overlay_settings(**patch)
    if not (_overlay_proc and _overlay_proc.poll() is None):
        say += ' Окно на рабочем столе пока не запущено — скажите «выйди на рабочий стол».'
    return say

_Q_WORLD = re.compile(r'^(?:расскажи |скажи )?(?:что (?:там )?(?:нового )?(?:в мире|происходит(?: в мире)?|нового)|'
                      r'(?:какие |последние |главные |свежие )?новости(?: сегодня| мира)?|что в мире(?: происходит)?)$')
_Q_REPORT = re.compile(r'(чему ты (научился|научилась)|что ты узнал|как ты (улучшился|развиваешься|учишься)|отч[её]т о (само)?обучении)')
_Q_UNDO = re.compile(r'((отмени|откати|удали) (последнее )?(улучшение|обучение)|отмени (последний )?навык)')

def learning_command(q):
    if _Q_WORLD.match(q.strip(' ?!.')):
        ans = learning.world_answer(q)
        if ans:
            return ans
    if _Q_REPORT.search(q):
        return learning.report()
    if _Q_UNDO.search(q):
        return learning.undo_last()
    if re.search(r'\b(выключи|отключи) самообучение\b', q):
        learning.set_config(enabled=False)
        return 'Самообучение отключено, сэр. Уже накопленные знания остаются.'
    if re.search(r'\b(включи|запусти) самообучение\b', q):
        learning.set_config(enabled=True)
        return 'Самообучение включено, сэр. Продолжаю развиваться.'
    if re.search(r'\b(обнови|обнови-ка) (знания|новости|мир)\b', q):
        Thread(target=learning.refresh_world, args=(True,), daemon=True).start()
        return 'Обновляю картину мира, сэр.'
    return None

def quick_answer(q):
    """Мгновенные ответы без LLM: время, дата, сайты, управление окном на рабочем столе, мир и самообучение."""
    ov = overlay_command(q)
    if ov:
        return ov
    lc = learning_command(q)
    if lc:
        return lc
    now = datetime.datetime.now()
    if re.search(r'\b(который час|сколько времени|сколько сейчас времени|скажи время|время сейчас)\b', q):
        return (f'Сейчас {now.hour} {_plural(now.hour, ("час", "часа", "часов"))} '
                f'{now.minute} {_plural(now.minute, ("минута", "минуты", "минут"))}, сэр.')
    if re.search(r'\b(какое сегодня число|какая сегодня дата|какой сегодня день|какое число)\b', q):
        months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
        days = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье']
        return f'Сегодня {days[now.weekday()]}, {now.day} {months[now.month - 1]}, сэр.'
    m = re.match(r'^(?:открой|запусти|включи|зайди на)\s+(?:сайт\s+)?(.+)$', q)
    if m and m.group(1).strip() in _SITES:
        run_powershell(f'Start-Process "{_SITES[m.group(1).strip()]}"')
        return 'Открываю, сэр.'
    return None

def _build_tools():
    """Инструменты агента. Каждый возвращает строку — РЕАЛЬНЫЙ результат, который увидит модель."""
    def t_powershell(command):
        global _pending_ps
        if DANGEROUS_PS.search(command):
            _pending_ps = command
            print(f'⛔ Опасная команда ждёт подтверждения: {command}')
            return ('__CONFIRM__Сэр, эта команда может удалить данные или остановить программы. '
                    'Скажите «подтверждаю», если уверены, или «отмена».')
        return run_ps_full(command)

    def t_read_file(path):
        with open(os.path.expandvars(os.path.expanduser(path)), 'r', encoding='utf-8', errors='ignore') as f:
            return f.read(30000)

    def t_write_file(path, content):
        full = os.path.expandvars(os.path.expanduser(path))
        os.makedirs(os.path.dirname(os.path.abspath(full)), exist_ok=True)
        with open(full, 'w', encoding='utf-8') as f:
            f.write(content)
        return f'Записано {len(content)} символов в {full}'

    def t_list_dir(path):
        full = os.path.expandvars(os.path.expanduser(path or '.'))
        items = []
        for name in sorted(os.listdir(full))[:200]:
            items.append(name + ('/' if os.path.isdir(os.path.join(full, name)) else ''))
        return '\n'.join(items) or '(папка пуста)'

    def t_web_search(query):
        return search_web(query, force=True) or 'Ничего не найдено.'

    def t_fetch_url(url):
        if not re.match(r'^https?://', url, re.I):
            return 'Разрешены только http(s) ссылки.'
        return fetch_webpage_text(url, limit=5000) or 'Страница недоступна.'

    def t_remember(fact):
        save_memory(fact)
        return 'Запомнил.'

    def t_create_skill(name, description, code):
        return 'Навык создан и проверен.' if save_new_skill({'name': name, 'description': description, 'code': code}) \
            else 'Навык отклонён: нужен корректный Python с функцией def run(query).'

    return {'powershell': t_powershell, 'read_file': t_read_file, 'write_file': t_write_file,
            'list_dir': t_list_dir, 'web_search': t_web_search, 'fetch_url': t_fetch_url,
            'remember': t_remember, 'create_skill': t_create_skill}

_TOOL_MODULE = {'powershell': 'shell', 'read_file': 'shell', 'write_file': 'shell', 'list_dir': 'shell',
                'web_search': 'search', 'fetch_url': 'search', 'remember': 'memory', 'create_skill': 'brain'}

def ask_agent(prompt, history, speak_stream=False, wait_speech=True):
    """
    Главный вход. speak_stream=True — ответ озвучивается по мере генерации (первая фраза звучит, пока
    модель ещё пишет вторую); тогда возвращённый текст повторно озвучивать НЕ нужно.
    wait_speech=False — не ждать конца озвучки (для HTTP-вызовов).
    """
    with _agent_lock:
        return _ask_agent(prompt, history, speak_stream, wait_speech)

def _track_tools(impl, used):
    """Оборачивает инструменты: запоминаем, что вызывалось и удалось ли — это сырьё для самообучения."""
    def wrap(name, fn):
        def w(**kw):
            try:
                out = fn(**kw)
            except Exception:
                used.append({'name': name, 'args': kw, 'ok': False})
                raise
            sout = str(out)
            bad = sout.startswith(('Ошибка', '__CONFIRM__', 'Навык отклонён')) or '[stderr]' in sout \
                or bool(re.search(r'\[код возврата: (?!0)', sout))
            used.append({'name': name, 'args': kw, 'ok': not bad})
            return out
        return w
    return {k: wrap(k, f) for k, f in impl.items()}

def _ps_ok(out):
    return '[код возврата: 0]' in out and '[stderr]' not in out

def _ask_agent(prompt, history, speak_stream, wait_speech):
    global _pending_ps
    t0 = time.time()
    learning.touch()
    clean_q = re.sub(r'\b(альфред|альфредо|альф)\b', '', prompt.lower()).strip(' ,.!?')

    def finish(reply):
        if speak_stream and reply:
            if wait_speech:
                speak(reply)
            else:
                Thread(target=speak, args=(reply,), daemon=True).start()
        return reply

    if _pending_ps:
        if re.search(r'\b(подтверждаю|подтверди|выполняй|выполняйте)\b', clean_q):
            cmd, _pending_ps = _pending_ps, None
            out = run_ps_full(cmd)
            return finish('Прошу прощения, сэр, возникла заминка при выполнении.' if 'Ошибка' in out[:20] or '[stderr]' in out
                          else 'Выполнено, сэр.')
        _pending_ps = None  # любая другая фраза отменяет ожидающую команду
        if re.search(r'\b(отмена|отмени|нет|не надо|стоп)\b', clean_q):
            return finish('Хорошо, сэр, отменил.')

    # оценка предыдущего ответа («молодец», «не то») — обучающий сигнал; одна лишь оценка не требует модели
    fb, only = learning.feedback(clean_q)
    if fb and only:
        return finish('Благодарю, сэр.' if fb == 'good' else 'Прошу прощения, сэр. Учту на будущее.')

    quick = quick_answer(clean_q)
    if quick:
        return finish(quick)

    # привычные действия, которые уже не раз удавались, выполняем сразу — без ожидания языковой модели
    macro = learning.match_macro(clean_q)
    if macro:
        results = [run_ps_full(t['args'].get('command', '')) for t in macro['tools'] if t['name'] == 'powershell']
        if results and all(_ps_ok(r) for r in results):
            learning.macro_used(macro['norm'], True)
            learning.record(prompt, macro['reply'], [], time.time() - t0, via='macro')
            print(f'⚡ Макрос «{macro["norm"]}» — выполнено без модели за {time.time() - t0:.2f} с')
            return finish(macro['reply'])
        learning.macro_used(macro['norm'], False)

    skills_data = run_custom_skills(clean_q)
    # эти навыки сами формируют готовый ответ — LLM не нужна
    if skills_data:
        for direct in ('vision_screen', 'telegram_sender'):
            tag = f'[Навык {direct}]:'
            if tag in skills_data:
                return finish(skills_data.split(tag, 1)[1].split('\n[Навык ', 1)[0].strip())

    context = get_pc_context()
    for extra in (learning.world_context(clean_q), learning.lessons_context(clean_q)):
        if extra:
            context += '\n' + extra
    if skills_data:
        context += f'\n[Результаты навыков по этому запросу]\n{skills_data}'

    speaker = StreamSpeaker() if speak_stream else None
    spoke = []
    used = []

    def on_sentence(sentence):
        if speaker is None:
            return
        if not spoke and hud_bridge is not None:
            hud_bridge.set_status('speaking', 'mic', sentence, 'ОТВЕТ', 1.9)
        spoke.append(sentence)
        speaker.say(sentence)

    def on_tool(name, args):
        if hud_bridge is not None:
            hud_bridge.set_status('thinking', _TOOL_MODULE.get(name, 'brain'), f'{name}…', f'TOOL: {name}', 2.2)

    try:
        reply = agent_core.run_agent(clean_q or prompt, history, _track_tools(_build_tools(), used), context,
                                     on_sentence=on_sentence if speak_stream else None, on_tool=on_tool,
                                     tuning=learning.tuning())
        print(f'\n✓ Альфред: {reply}  [{time.time() - t0:.1f} с]')
        learning.record(prompt, reply, used, time.time() - t0)
        if hud_bridge is not None:
            hud_bridge.set_status(text=reply, log='ОТВЕТ ГОТОВ')
        return reply
    except Exception as e:
        print(f'[Детали ошибки агента: {e}]')
        reply = 'Прошу прощения, сэр, не удалось связаться с языковой моделью. Проверьте, запущена ли Оллама.'
        if speaker is not None and not spoke:
            speaker.say(reply)
        return reply
    finally:
        learning.touch()
        if speaker is not None:
            speaker.close(wait=wait_speech)
            if hud_bridge is not None:
                hud_bridge.set_status('idle', pulse=1.0)

_noise_floor = 20.0

def listen_command():
    fs = 16000
    chunk_samples = int(fs * 0.15)  # короче окно — быстрее реакция
    silence_limit = 5               # ≈0,75 секунды тишины = конец фразы (раньше 1,5 с)
    max_chunks = 100
    global _noise_floor

    print('◆ Жду голос...   ', end='\r')
    audio_chunks = []
    preroll = collections.deque(maxlen=3)  # пока молчим, храним последние 0,45 с: начало слова «Альфред» больше не режется
    speaking = False
    silent_chunks = 0

    with sd.InputStream(samplerate=fs, channels=1, dtype='int16') as stream:
        while True:
            data, _ = stream.read(chunk_samples)
            volume = np.abs(data).mean()
            threshold = max(65, _noise_floor * 2.6)  # порог подстраивается под фоновый шум

            if not speaking:
                _noise_floor = _noise_floor * 0.95 + volume * 0.05
                if volume > threshold:
                    speaking = True
                    print('● Записываю речь...', end='\r')
                    audio_chunks.extend(preroll)
                    audio_chunks.append(data.copy())
                else:
                    preroll.append(data.copy())
            else:
                audio_chunks.append(data.copy())
                if volume < threshold:
                    silent_chunks += 1
                else:
                    silent_chunks = 0

                if silent_chunks >= silence_limit or len(audio_chunks) >= max_chunks:
                    break

    full_audio = np.concatenate(audio_chunks, axis=0)
    wav_io = io.BytesIO()
    write(wav_io, fs, full_audio)
    wav_io.seek(0)

    r = sr.Recognizer()
    with sr.AudioFile(wav_io) as source:
        try:
            text = r.recognize_google(r.record(source), language='ru-RU')
            print(f'\n→ Вы: {text}          ')
            return text.lower()
        except Exception:
            print('◆ Жду голос...   ', end='\r')
            return ''


class TgMessage(BaseModel):
    text: str

@app.get("/api/telegram/status")
async def telegram_status():
    if telegram_bot is None:
        return {'configured': False, 'online': False, 'pending': 0}
    return await asyncio.to_thread(telegram_bot.status)

@app.post("/api/telegram/send")
async def telegram_send(msg: TgMessage):
    """Отправить сообщение владельцу в Telegram. Без VPN встаёт в очередь и уходит само."""
    if telegram_bot is None:
        return JSONResponse({'ok': False, 'error': 'telegram_bot.py не найден'}, status_code=500)
    status, details = await asyncio.to_thread(telegram_bot.send, msg.text[:4000])
    return {'ok': status != 'error', 'status': status, 'details': details}

class ExternalCommand(BaseModel):
    command: str
    speak_reply: bool = True

_shared_history = []

@app.post("/api/external_command")
async def external_command(req: ExternalCommand):
    reply = await asyncio.to_thread(ask_agent, req.command, _shared_history, bool(req.speak_reply), False)
    return {"ok": True, "reply": reply}

def run_fastapi_server():
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="critical")

try:
    import hud_bridge
    hud_bridge.hook_alfred(globals())
except ImportError:
    hud_bridge = None
    print('⚠ hud_bridge не найден, работаю без визуальной панели')

def main():
    history = _shared_history  # одна история на голос, HUD и внешние команды
    fastapi_thread = Thread(target=run_fastapi_server, daemon=True)
    fastapi_thread.start()
    if telegram_bot is not None:
        telegram_bot.start_flusher()  # досылает очередь, как только включится VPN

    Thread(target=agent_core.warmup, daemon=True).start()  # модель грузится в память, пока Альфред здоровается
    Thread(target=_prewarm_tts, daemon=True).start()       # частые фразы синтезируются заранее
    # самообучение: следит за миром, разбирает ошибки, пишет навыки, подстраивает скорость — пока Альфред включён
    learning.start(llm=agent_core.simple_complete,
                   busy=lambda: _agent_lock.locked() or _speak_lock.locked())
    speak('Системы самообучения и управления компьютером активированы, сэр.')

    mem = load_memory()
    if any('новост' in m.lower() and ('запуск' in m.lower() or 'старт' in m.lower()) for m in mem):
        ask_agent('расскажи свежие главные новости на сегодня согласно моей просьбе при запуске', history, True)

    active_until = 0

    while True:
        try:
            text = listen_command()
            if not text:
                continue

            # слово-обращение ищем целиком, иначе «альфа», «альфабет» и т.п. будят Альфреда
            m_wake = re.search(r'\b(альфредо|альфред|альф)\b', text)
            matched = m_wake.group(1) if m_wake else None
            if not matched and time.time() >= active_until:
                continue

            if matched:
                command = text.replace(matched, '').strip(' ,.!?')
            else:
                command = text.strip(' ,.!?')

            if any(w in command for w in ['выключись', 'отбой', 'иди спать', 'до свидания']):
                speak('Перехожу в спящий режим. До встречи, сэр.')
                break
            if command in ['спасибо', 'свободен', 'всё', 'хватит', 'на этом всё', 'спасибо альфред']:
                speak('Всегда к вашим услугам, сэр.')
                active_until = 0
                continue
            if not command:
                speak('Да, сэр?')
                active_until = time.time() + 25
                continue

            ask_agent(command, history, True)
            active_until = time.time() + 25
            for note in learning.pop_announcements():  # «Сэр, я освоил новый навык…»
                speak(note)
        
        except KeyboardInterrupt:
            speak('До встречи, сэр.')
            break

if __name__ == '__main__':
    main()
