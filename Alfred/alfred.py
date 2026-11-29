import warnings
import asyncio
warnings.filterwarnings('ignore')
import os, io, re, json, time, datetime, subprocess, importlib.util, glob
import numpy as np, torch, requests, sounddevice as sd
from scipy.io.wavfile import write
import speech_recognition as sr
from silero import silero_tts
from ddgs import DDGS
from fastapi import FastAPI, WebSocket
from fastapi.responses import FileResponse, HTMLResponse
from threading import Thread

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

@app.get("/")
async def serve_hud():
    return FileResponse("hud.html")

@app.get("/three.min.js")
async def serve_three():
    return FileResponse("three.min.js")

@app.websocket("/ws")
async def ws_live(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            try:
                c, r, g = hud_bridge.get_hw_stats()
                hud_bridge.state_data.update({'cpu': c, 'ram': r, 'gpu': g})
            except Exception:
                pass
            await websocket.send_text(json.dumps(hud_bridge.state_data, default=str))
            await asyncio.sleep(0.15)
    except Exception:
        pass

@app.websocket("/ws_old")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    while True:
        data = await websocket.receive_text()
        pc_info = get_pc_context()
        await websocket.send_text(json.dumps({
            "memory": pc_info.split('\n')[1].split(': ')[1],
            "skills": pc_info.split('\n')[2].split(': ')[1],
            "desktop": pc_info.split('\n')[3].split(': ')[1]
        }))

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
    for fname in os.listdir(SKILLS_DIR):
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
            except Exception as e:
                print(f'⚠ Удаляю битый навык {fname}: {e}')
                try:
                    os.remove(fpath)
                except Exception:
                    pass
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

def speak(text):
    print(f'\n✓ Альфред: {text}')
    try:
        clean = re.sub(r'[^а-яА-ЯёЁ0-9\s.,!?-]', ' ', latin_to_cyrillic(text))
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
    if 'steam' in cmd.lower():
        cmd = 'Start-Process "steam://open/main"'
    if 'Google Chrome.lnk' in cmd or 'браузер' in cmd.lower():
        cmd = 'Start-Process "https://ya.ru"'
    if r'\Desktop\\' in cmd and 'Start-Process' in cmd:
        m = re.search(r'Desktop\\([^"]+)', cmd)
        if m and not os.path.exists(os.path.join(os.path.expanduser('~'), 'Desktop', m.group(1))):
            cmd = cmd.replace(r'$env:USERPROFILE\Desktop', r'C:\Users\Public\Desktop')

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
            d = requests.get('https://cbr-xml-daily.ru', timeout=8).json()['Valute']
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
            xml = requests.get('https://lenta.ru', timeout=8).text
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

def ask_agent(prompt, history):
    clean_q = re.sub(r'\b(альфред|альфредо|альф)\b', '', prompt.lower()).strip(' ,.!?')
    pc_info = get_pc_context()

    need_web = any(w in clean_q for w in ['погод', 'новост', 'курс', 'найди', 'поищи', 
                                           'сколько стоит', 'кто такой', 'что такое', 
                                           'счет', 'матч', 'прогноз', 'интернет', 'загугли'])
    web_data = search_web(clean_q) if need_web else ''
    skills_data = run_custom_skills(clean_q)

    if skills_data and "[Навык vision_screen]:" in skills_data:
        return skills_data.split("[Навык vision_screen]:", 1)[1].strip()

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
            json={'model': MODEL, 'messages': messages, 'format': 'json', 'stream': False, 'options': {'temperature': 0.3}},
            timeout=50
        )
        raw_content = res.json().get('message', {}).get('content', '{}')
        parsed = json.loads(raw_content)
    
        ps_cmd = parsed.get('ps_command', '').strip()
        new_mem = parsed.get('new_memory', '').strip()
        new_skill = parsed.get('new_skill', {})
        reply = parsed.get('reply', 'Выполнено, сэр.').replace('*', '').replace('#', '').strip()

        if new_mem:
            save_memory(new_mem)

        if isinstance(new_skill, dict) and new_skill.get('name'):
            save_new_skill(new_skill)

        if ps_cmd:
            cmd_out = run_powershell(ps_cmd)
            if 'Ошибка' in cmd_out:
                reply = 'Прошу прощения, сэр, при выполнении системной команды возникла небольшая заминка.'

        if len(history) > 20:
            history = history[-20:]
    
        history.extend([{'role': 'user', 'content': user_payload}, {'role': 'assistant', 'content': raw_content}])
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

def run_fastapi_server():
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="critical")

try:
    import hud_bridge
    hud_bridge.hook_alfred(globals())
except ImportError:
    print('⚠ hud_bridge не найден, работаю без визуальной панели')

def main():
    history = []
    speak('Системы самообучения и управления компьютером активированы, сэр.')

    mem = load_memory()
    if any('новост' in m.lower() and ('запуск' in m.lower() or 'старт' in m.lower()) for m in mem):
        speak(ask_agent('расскажи свежие главные новости на сегодня согласно моей просьбе при запуске', history))

    fastapi_thread = Thread(target=run_fastapi_server, daemon=True)
    fastapi_thread.start()

    active_until = 0

    while True:
        try:
            text = listen_command()
            if not text:
                continue

            triggers = ['альфред', 'альфредо', 'альф']
            matched = next((t for t in triggers if t in text), None)
            if not matched and time.time() >= active_until:
                continue

            if matched:
                command = text.replace(matched, '').strip(' ,.!?')
            else:
                command = text.strip(' ,.!?')

            if any(w in command for w in ['выключись', 'отбой', 'спать', 'до свидания']):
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

            skill_done = False
            for sp in sorted(glob.glob(os.path.join(SKILLS_DIR, '*.py'))):
                try:
                    spec = importlib.util.spec_from_file_location("sk", sp)
                    mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)
                    if hasattr(mod, "run"):
                        res = mod.run(command)
                        if res:
                            speak(res)
                            active_until = time.time() + 25
                            skill_done = True
                            break
                except Exception as se:
                    print(f"[Skill err]: {se}")
        
            if skill_done:
                continue
        
            speak(ask_agent(command, history))
            active_until = time.time() + 25
        
        except KeyboardInterrupt:
            speak('До встречи, сэр.')
            break

if __name__ == '__main__':
    main()
