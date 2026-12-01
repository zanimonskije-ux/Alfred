import warnings
import asyncio
warnings.filterwarnings('ignore')
import os, io, re, json, time, datetime, subprocess, importlib.util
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

try:
    import telegram_bot  # связь с Telegram (нужен VPN), очередь сообщений
except ImportError:
    telegram_bot = None

# Всегда работаем из папки со скриптом, иначе hud.html, skills/ и память не находятся
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE_DIR)

app = FastAPI()

MODEL = 'qwen2.5:7b'
SPEAKER = 'eugene'
MEMORY_FILE = 'alfred_memory.json'
SKILLS_DIR = 'skills'
os.makedirs(SKILLS_DIR, exist_ok=True)

SYSTEM_PROMPT = """Ты — Альфред, самообучающийся ИИ-агент и британский дворецкий с полным доступом к Windows-компьютеру сэра и интернету.
Ты умеешь запоминать факты о сэре, выполнять команды в PowerShell и писать для себя новые модули-навыки (плагины).

ОТВЕЧАЙ СТРОГО В ФОРМАТЕ JSON:
{
  "ps_command": "команда для Windows PowerShell (или пустая строка)",
  "new_memory": "новый факт/правило, которое сэр попросил запомнить о себе или о ПК (или пустая строка)",
  "new_skill": {
    "name": "имя_навыка_латиницей (или пустая строка)",
    "description": "когда применять этот навык",
    "code": "простой рабочий Python-код без сложных кавычек с функцией def run(query): возвращающей строку"
  },
  "reply": "твой голосовой ответ сэру (2-3 предложения, живой русский язык, лёгкая ирония, числа словами, без цифр и звёздочек)"
}

ПРАВИЛА ДЛЯ ps_command:
Если сэр просит открыть браузер: Start-Process "https://ya.ru"
Если просит открыть сайт или поиск на YouTube: Start-Process "https://youtube.com"
Если просит запустить ярлык/игру с рабочего стола: Start-Process "$env:USERPROFILE\\Desktop\\ИмяЯрлыка.lnk"
Работа с папками и файлами: New-Item, Rename-Item, Remove-Item, Set-Content.
Если сэр просит "запомни, что..." — запиши суть в "new_memory", а "ps_command" оставь пустым.
Если сэр просит "научись..." или "добавь себе функцию..." — напиши компактный Python-код с функцией def run(query): в "new_skill".
"""

print('Загрузка самообучающегося ядра Альфреда...')
tts_model, _ = silero_tts(language='ru', speaker='v5_ru')
tts_model.to(torch.device('cpu'))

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

@app.post("/api/overlay")
async def launch_overlay():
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

# ───────────────────────── WebSocket HUD ─────────────────────────
async def run_hud_command(cmd):
    """Команда, набранная в терминале HUD: думаем и отвечаем голосом (не блокируя event loop)."""
    if hud_bridge is not None:
        hud_bridge.set_status('listening', 'mic', '› ' + cmd, 'CMD_IN', 1.4)
    reply = await asyncio.to_thread(ask_agent, cmd, _shared_history)
    if reply:
        await asyncio.to_thread(speak, reply)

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
        while True:
            try:
                c, r, g = await asyncio.to_thread(hud_bridge.get_hw_stats)
                hud_bridge.state_data.update({'cpu': c, 'ram': r, 'gpu': g})
            except Exception:
                pass
            await websocket.send_text(json.dumps(hud_bridge.state_data, default=str))
            await asyncio.sleep(0.15)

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
    with open(filepath, 'w', encoding='utf-8') as f:
        f.write(header + code)
    print(f'🛠 Создан и проверен новый навык: {name}.py ({desc})')
    return True

def run_custom_skills(query):
    results = []
    for fname in sorted(os.listdir(SKILLS_DIR)):
        if fname.endswith('.py'):
            fpath = os.path.join(SKILLS_DIR, fname)
            try:
                with open(fpath, 'r', encoding='utf-8') as f:
                    compile(f.read(), fpath, 'exec')
                spec = importlib.util.spec_from_file_location(fname[:-3], fpath)
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                if hasattr(mod, 'run'):
                    out = mod.run(query)
                    if out:
                        results.append(f'[Навык {fname[:-3]}]: {out}')
            except SyntaxError as e:
                print(f'⚠ Удаляю навык с синтаксической ошибкой {fname}: {e}')
                try:
                    os.remove(fpath)
                except Exception:
                    pass
            except Exception as e:
                # рантайм-ошибка (нет библиотеки, нет сети) — файл НЕ удаляем
                print(f'⚠ Навык {fname} дал ошибку: {e}')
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

def speak(text):
    print(f'\n✓ Альфред: {text}')
    try:
        clean = re.sub(r'[^а-яА-ЯёЁ0-9\s.,!?-]', ' ', latin_to_cyrillic(text))
        with _speak_lock:
            audio = tts_model.apply_tts(text=clean, speaker=SPEAKER, sample_rate=48000)
            sd.play(audio.numpy(), samplerate=48000)
            sd.wait()
    except Exception as e:
        print(f'[Озвучка: {e}]')

def get_pc_context():
    desktop = os.path.join(os.path.expanduser('~'), 'Desktop')
    pub_desktop = os.path.join(os.environ.get('PUBLIC', r'C:\Users\Public'), 'Desktop')
    items = []
    for d in [desktop, pub_desktop]:
        if os.path.exists(d):
            try:
                items.extend([f for f in os.listdir(d) if f.lower() != 'desktop.ini'])
            except Exception:
                pass

    now = datetime.datetime.now()
    months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
              'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
    days = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье']
    date_str = f'{now.day} {months[now.month-1]} {now.year} года, {days[now.weekday()]}, время {now.hour}:{now.minute:02d}'

    mem = load_memory()
    mem_str = '; '.join(mem) if mem else 'пока нет записей'

    skills_list = [f[:-3] for f in os.listdir(SKILLS_DIR) if f.endswith('.py')]

    return (
        f'[Дата и время: {date_str}]\n'
        f'[Долговременная память о сэре: {mem_str}]\n'
        f'[Установленные навыки-плагины: {", ".join(skills_list) if skills_list else "базовые"}]\n'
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

def fetch_webpage_text(url):
    try:
        headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
        html = requests.get(url, headers=headers, timeout=6).text
        text = re.sub(r'<script[^>]*>.*?</script>', '', html, flags=re.DOTALL)
        text = re.sub(r'<style[^>]*>.*?</style>', '', text, flags=re.DOTALL)
        text = re.sub(r'<[^>]+>', ' ', text)
        text = re.sub(r'\s+', ' ', text).strip()
        return text[:1200]
    except Exception:
        return ''

def search_web(query):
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
    if not any(t in q for t in web_triggers):
        return ''

    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, region='ru-ru', backend='lite', max_results=3))
            if not results:
                return ''
            summary = []
            for r in results[:2]:
                summary.append(f"- {r['title']}: {r['body']}")
            first_url = results[0].get('href', '')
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

def ask_agent(prompt, history):
    global _pending_ps
    clean_q = re.sub(r'\b(альфред|альфредо|альф)\b', '', prompt.lower()).strip(' ,.!?')

    if _pending_ps:
        if re.search(r'\b(подтверждаю|подтверди|выполняй|выполняйте)\b', clean_q):
            cmd, _pending_ps = _pending_ps, None
            out = run_powershell(cmd) or ''
            return 'Прошу прощения, сэр, возникла заминка при выполнении.' if out.startswith('Ошибка') else 'Выполнено, сэр.'
        _pending_ps = None  # любая другая фраза отменяет ожидающую команду
        if re.search(r'\b(отмена|отмени|нет|не надо|стоп)\b', clean_q):
            return 'Хорошо, сэр, отменил.'
    pc_info = get_pc_context()

    need_web = any(w in clean_q for w in ['погод', 'новост', 'курс', 'найди', 'поищи', 
                                           'сколько стоит', 'кто такой', 'что такое', 
                                           'счет', 'матч', 'прогноз', 'интернет', 'загугли'])
    web_data = search_web(clean_q) if need_web else ''
    skills_data = run_custom_skills(clean_q)

    # эти навыки сами формируют готовый ответ — LLM не нужна (иначе она ещё и придумает лишнюю PowerShell-команду)
    if skills_data:
        for direct in ('vision_screen', 'telegram_sender'):
            tag = f'[Навык {direct}]:'
            if tag in skills_data:
                return skills_data.split(tag, 1)[1].split('\n[Навык ', 1)[0].strip()

    user_payload = f'{pc_info}\n'
    if skills_data:
        user_payload += f'{skills_data}\n'
    if web_data:
        user_payload += f'[Свежие данные из интернета:\n{web_data}]\n'
    user_payload += f'Запрос сэра: {clean_q or prompt}'

    messages = [{'role': 'system', 'content': SYSTEM_PROMPT}] + history[-4:] + [{'role': 'user', 'content': user_payload}]

    try:
        res = requests.post(
            'http://localhost:11434/api/chat',
            json={'model': MODEL, 'messages': messages, 'format': 'json', 'stream': False,
                  'keep_alive': '30m', 'options': {'temperature': 0.3}},
            timeout=120
        )
        raw_content = res.json().get('message', {}).get('content', '{}')
        parsed = json.loads(raw_content)
    
        ps_cmd = str(parsed.get('ps_command') or '').strip()
        new_mem = str(parsed.get('new_memory') or '').strip()
        new_skill = parsed.get('new_skill') or {}
        reply = str(parsed.get('reply') or 'Выполнено, сэр.').replace('*', '').replace('#', '').strip()

        if new_mem:
            save_memory(new_mem)

        if isinstance(new_skill, dict) and new_skill.get('name'):
            save_new_skill(new_skill)

        if ps_cmd and DANGEROUS_PS.search(ps_cmd):
            _pending_ps = ps_cmd
            print(f'⛔ Опасная команда ждёт подтверждения: {ps_cmd}')
            reply = 'Сэр, эта команда может удалить данные или остановить программы. Скажите «подтверждаю», если уверены, или «отмена».'
            ps_cmd = ''

        if ps_cmd:
            cmd_out = run_powershell(ps_cmd) or ''
            if cmd_out.startswith('Ошибка'):
                reply = 'Прошу прощения, сэр, при выполнении системной команды возникла небольшая заминка.'

        # в историю кладём только сам запрос (без контекста ПК), чтобы она не раздувалась
        history.extend([{'role': 'user', 'content': clean_q or prompt}, {'role': 'assistant', 'content': raw_content}])
        del history[:-20]  # in-place: прежнее присваивание history = ... не влияло на список вызывающего
        return reply
    except Exception as e:
        print(f'[Детали ошибки агента: {e}]')
        return 'Прошу прощения, сэр, произошла небольшая заминка в обработке запроса.'

def listen_command():
    fs = 16000
    chunk_samples = int(fs * 0.25)
    silence_limit = 6
    max_chunks = 60
    threshold = 65

    print('◆ Жду голос...   ', end='\r')
    audio_chunks = []
    speaking = False
    silent_chunks = 0

    with sd.InputStream(samplerate=fs, channels=1, dtype='int16') as stream:
        while True:
            data, _ = stream.read(chunk_samples)
            volume = np.abs(data).mean()

            if not speaking:
                if volume > threshold:
                    speaking = True
                    print('● Записываю речь...', end='\r')
                    audio_chunks.append(data.copy())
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
    reply = await asyncio.to_thread(ask_agent, req.command, _shared_history)
    if req.speak_reply and reply:
        Thread(target=speak, args=(reply,), daemon=True).start()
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
    history = []
    fastapi_thread = Thread(target=run_fastapi_server, daemon=True)
    fastapi_thread.start()
    if telegram_bot is not None:
        telegram_bot.start_flusher()  # досылает очередь, как только включится VPN

    speak('Системы самообучения и управления компьютером активированы, сэр.')

    mem = load_memory()
    if any('новост' in m.lower() and ('запуск' in m.lower() or 'старт' in m.lower()) for m in mem):
        speak(ask_agent('расскажи свежие главные новости на сегодня согласно моей просьбе при запуске', history))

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

            speak(ask_agent(command, history))
            active_until = time.time() + 25
        
        except KeyboardInterrupt:
            speak('До встречи, сэр.')
            break

if __name__ == '__main__':
    main()
