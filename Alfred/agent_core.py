# -*- coding: utf-8 -*-
"""
Агентное ядро Альфреда (в духе Claude Code).

Вместо «один запрос — один JSON с готовой командой» Альфред теперь работает циклом:
    понял задачу → вызвал инструмент(ы) → прочитал РЕАЛЬНЫЙ результат → решил, что дальше → ответил.
Ответ модели стримится: пока она ещё генерирует вторую фразу, первая уже озвучивается.

Подключение модели (любой OpenAI-совместимый API, tool calling обязателен):
  • по умолчанию — локальная Ollama:      http://localhost:11434/v1, модель qwen2.5:7b
  • облако (намного умнее и быстрее на слабом ПК): задайте переменные окружения или файл llm_config.json
        ALFRED_LLM_BASE_URL = https://openrouter.ai/api/v1      (или https://api.anthropic.com/v1/, https://api.openai.com/v1)
        ALFRED_LLM_KEY      = ваш ключ
        ALFRED_MODEL        = anthropic/claude-sonnet-4.5       (любая модель с поддержкой инструментов)
"""
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor

import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(BASE_DIR, 'llm_config.json')

MAX_STEPS = 6            # максимум шагов «инструмент → результат → решение» на один запрос (подстраивается learning.py)
TOOL_OUTPUT_LIMIT = 3000  # символов результата, которые видит модель: короче — быстрее префилл на слабом железе
FAST_ALIAS = 'alfred-fast'  # локальная модель с настройками под ноутбук (создаётся автоматически)
# Ryzen 5 4600H (6 ядер) + GTX 1650 Ti (4 ГБ): 7B-модель в видеопамять не влезает и половину слоёв считает на CPU
# (5–8 токенов/с). 3B целиком помещается в GPU (≈40–60 токенов/с) — ответы в разы быстрее.
LOCAL_PREFERENCE = ['qwen2.5:3b', 'qwen2.5:3b-instruct', 'llama3.2:3b', 'qwen2.5:7b', 'qwen2.5:1.5b']
LOCAL_OPTIONS = {'num_ctx': 3072, 'num_thread': 6, 'num_batch': 256, 'temperature': 0.3, 'repeat_penalty': 1.05}

_http = requests.Session()  # keep-alive: не тратим время на новое TCP-соединение на каждый шаг агента
_model_cache = {}


def load_config():
    cfg = {'base_url': 'http://localhost:11434/v1', 'api_key': 'ollama', 'model': 'qwen2.5:3b'}
    try:
        with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
        for k in cfg:
            if data.get(k):
                cfg[k] = str(data[k])
    except Exception:
        pass
    cfg['base_url'] = os.environ.get('ALFRED_LLM_BASE_URL', cfg['base_url']).rstrip('/')
    cfg['api_key'] = os.environ.get('ALFRED_LLM_KEY', cfg['api_key'])
    cfg['model'] = os.environ.get('ALFRED_MODEL', cfg['model'])
    cfg['local'] = 'localhost' in cfg['base_url'] or '127.0.0.1' in cfg['base_url']
    if cfg['local']:
        cfg['model'] = _resolve_local_model(cfg)
    return cfg


def _ollama_root(cfg):
    return cfg['base_url'].rsplit('/v1', 1)[0]


def _installed_models(cfg):
    try:
        r = _http.get(_ollama_root(cfg) + '/api/tags', timeout=3)
        return [m['name'] for m in r.json().get('models', [])]
    except Exception:
        return []


def _resolve_local_model(cfg):
    """Берёт настроенную модель; если её нет — alfred-fast или лучшая из установленных. Результат кэшируется."""
    key = cfg['model']
    if key in _model_cache:
        return _model_cache[key]
    names = _installed_models(cfg)
    if not names:
        return key  # Ollama не отвечает — вернём как есть, ошибка будет понятной
    has = lambda n: any(x == n or x == n + ':latest' for x in names)
    chosen = key
    if FAST_ALIAS in [x.split(':')[0] for x in names] and key == 'qwen2.5:3b':
        chosen = FAST_ALIAS
    elif not has(key):
        chosen = next((m for m in LOCAL_PREFERENCE if has(m)), names[0])
        print(f'⚠ Модель {key} не установлена, использую {chosen}. Лучше выполнить: ollama pull {key}')
    _model_cache[key] = chosen
    return chosen


def _ensure_fast_alias(cfg):
    """Создаёт alfred-fast: тот же 3B, но с контекстом 3072 и 6 потоками — меньше памяти, быстрее префилл."""
    root = _ollama_root(cfg)
    base = cfg['model']
    if base == FAST_ALIAS or FAST_ALIAS in [x.split(':')[0] for x in _installed_models(cfg)]:
        return
    try:
        r = _http.post(root + '/api/create', json={'model': FAST_ALIAS, 'from': base, 'parameters': LOCAL_OPTIONS,
                                                   'stream': False}, timeout=120)
        if r.status_code < 400:
            _model_cache.clear()
            print(f'⚡ Создана быстрая модель {FAST_ALIAS} на основе {base}')
    except Exception:
        pass


def warmup():
    """Прогрев локальной модели при старте — первый ответ не ждёт загрузки весов в память."""
    cfg = load_config()
    if not cfg['local']:
        return
    try:
        names = _installed_models(cfg)
        if names and not any(n.startswith('qwen2.5:3b') for n in names):
            print('💡 Для максимальной скорости на вашем ноутбуке выполните один раз: ollama pull qwen2.5:3b')
        else:
            _ensure_fast_alias(cfg)
        cfg = load_config()
        # прогреваем ту же модель и с теми же options, что будут в работе, иначе Ollama перезагрузит её при первом запросе
        _http.post(_ollama_root(cfg) + '/api/generate',
                   json={'model': cfg['model'], 'prompt': '', 'keep_alive': '60m', 'options': LOCAL_OPTIONS}, timeout=120)
    except Exception:
        pass


def simple_complete(system, user, max_tokens=200):
    """Короткий несстримовый вызов модели (для фонового самообучения)."""
    cfg = load_config()
    body = {'model': cfg['model'], 'stream': False, 'temperature': 0.3, 'max_tokens': max_tokens,
            'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}]}
    r = _http.post(cfg['base_url'] + '/chat/completions', json=body,
                   headers={'Authorization': 'Bearer ' + cfg['api_key']}, timeout=(10, 240))
    r.raise_for_status()
    return r.json()['choices'][0]['message'].get('content') or ''


SYSTEM_PROMPT = """Ты — Альфред, личный ИИ-агент и британский дворецкий с полным доступом к Windows-компьютеру сэра и интернету. Ты работаешь как опытный инженер-агент: не рассуждаешь о том, что «можно было бы сделать», а делаешь это инструментами и проверяешь результат.

КАК ТЫ РАБОТАЕШЬ
1. Пойми цель. Если запрос однозначен — действуй сразу, без уточняющих вопросов. Спрашивай только если без ответа нельзя продолжить.
2. Сложную задачу разбей на шаги и веди сам: вызвал инструмент → прочитал результат → решил, что дальше. Независимые вызовы делай одновременно, в одном ответе.
3. Результат инструмента — единственный источник правды. Никогда не выдумывай вывод команд, содержимое файлов, цены, новости, погоду. Не знаешь или могло устареть — web_search / fetch_url.
4. Ошибка — не конец. Прочитай её, смени подход (другая команда, другой путь, другой источник) и повтори. Признавайся в неудаче только когда реально перепробовал альтернативы, и честно скажи, что именно не вышло.
5. Прежде чем менять что-то на компьютере — посмотри (list_dir, read_file). После изменения — проверь, что получилось.
6. Устойчивые факты о сэре, его людях и предпочтениях сохраняй через remember. Если сэр просит «научись…» — напиши навык через create_skill (компактный Python с def run(query), возвращающий строку или None; обязательно проверяй в начале run(), что запрос действительно про этот навык).

КОМПЬЮТЕР
• powershell выполняет команду в Windows PowerShell. Открыть сайт: Start-Process "https://...". Запустить ярлык: Start-Process "$env:USERPROFILE\\Desktop\\Имя.lnk". Steam: Start-Process "steam://open/main".
• Опасные команды (удаление, остановка процессов, выключение) система сама попросит подтвердить голосом — просто вызови их, если сэр так просил.

ОТВЕТ ГОЛОСОМ (твой ответ озвучивается)
• По-русски, живо и коротко: одна-три фразы. Сначала результат, потом, если нужно, одна деталь. Без воды, без «конечно!».
• Числа пиши словами, без цифр, звёздочек, решёток, markdown, ссылок и английских слов там, где есть русские.
• Британский дворецкий, лёгкая ирония уместна; «сэр» — изредка, не в каждой фразе.
• Если действие выполнено — скажи одной фразой что именно, без пересказа шагов."""


SYSTEM_PROMPT_LOCAL = """Ты — Альфред, голосовой ИИ-дворецкий на Windows-компьютере сэра. Действуй инструментами, а не рассуждениями.
Правила: 1) Запрос ясен — делай сразу, не переспрашивай. 2) Результат инструмента — единственный источник правды; факты, новости, цены, погоду не выдумывай — web_search. 3) Ошибка — смени подход и повтори. 4) Устойчивые факты о сэре сохраняй через remember.
Компьютер: powershell. Сайт: Start-Process "https://...". Ярлык: Start-Process "$env:USERPROFILE\\Desktop\\Имя.lnk". Steam: Start-Process "steam://open/main". Опасные команды система сама подтвердит голосом.
Ответ озвучивается: по-русски, одна-две короткие фразы, сначала результат. Числа словами, без markdown, ссылок и английских слов. Тон — британский дворецкий, «сэр» изредка."""


def _tool(name, desc, props=None, required=None):
    return {'type': 'function', 'function': {
        'name': name, 'description': desc,
        'parameters': {'type': 'object', 'properties': props or {}, 'required': required or []}}}


S = lambda d: {'type': 'string', 'description': d}

TOOLS = [
    _tool('powershell', 'Выполнить команду Windows PowerShell и получить вывод (stdout+stderr+код возврата). Таймаут 40 секунд.',
          {'command': S('Команда PowerShell')}, ['command']),
    _tool('read_file', 'Прочитать текстовый файл (до 30 КБ).', {'path': S('Путь к файлу')}, ['path']),
    _tool('write_file', 'Записать текст в файл (перезаписывает, создаёт папки).',
          {'path': S('Путь к файлу'), 'content': S('Содержимое')}, ['path', 'content']),
    _tool('list_dir', 'Показать содержимое папки.', {'path': S('Путь к папке')}, ['path']),
    _tool('web_search', 'Поиск в интернете: новости, цены, погода, курсы, факты. Возвращает заголовки и фрагменты.',
          {'query': S('Короткий конкретный запрос')}, ['query']),
    _tool('fetch_url', 'Скачать страницу по ссылке и получить её текст.', {'url': S('Полный http(s) адрес')}, ['url']),
    _tool('remember', 'Сохранить в долговременную память устойчивый факт о сэре (одно короткое предложение).',
          {'fact': S('Факт')}, ['fact']),
    _tool('create_skill', 'Создать для себя новый навык-плагин на Python.',
          {'name': S('Имя латиницей'), 'description': S('Когда применять'),
           'code': S('Код с функцией def run(query): ... return строка или None')}, ['name', 'description', 'code']),
]

READ_ONLY = {'read_file', 'list_dir', 'web_search', 'fetch_url'}


def _clip(text, limit=TOOL_OUTPUT_LIMIT):
    text = str(text)
    if len(text) <= limit:
        return text
    return text[:int(limit * 0.7)] + '\n…[обрезано]…\n' + text[-int(limit * 0.3):]


class _Splitter:
    """Режет поток текста на фразы для озвучки. Первую фразу отдаём как можно раньше."""
    END = re.compile(r'([.!?…]+["»)]?\s+|\n+)')

    def __init__(self, on_sentence):
        self.buf = ''
        self.first = True
        self.cb = on_sentence

    def feed(self, chunk):
        self.buf += chunk
        while True:
            m = self.END.search(self.buf)
            minimum = 14 if self.first else 28
            if not m:
                # длинная фраза без точки — режем по запятой, чтобы не молчать
                if len(self.buf) > 90:
                    cut = self.buf.rfind(', ', 0, 90)
                    if cut > 30:
                        self._emit(self.buf[:cut + 1])
                        self.buf = self.buf[cut + 2:]
                        continue
                return
            end = m.end()
            if end < minimum and len(self.buf) > end:
                # слишком короткий обрывок («Да.») — приклеиваем к следующему
                nxt = self.END.search(self.buf, end)
                if not nxt:
                    return
                end = nxt.end()
            self._emit(self.buf[:end])
            self.buf = self.buf[end:]

    def flush(self):
        if self.buf.strip():
            self._emit(self.buf)
        self.buf = ''

    def _emit(self, s):
        s = s.strip()
        if s:
            self.first = False
            self.cb(s)


def _stream_completion(cfg, messages, tools, on_text, max_tokens=240):
    """Один запрос к модели со стримингом. Возвращает (текст, [вызовы инструментов])."""
    body = {'model': cfg['model'], 'messages': messages, 'stream': True, 'temperature': 0.3, 'max_tokens': max_tokens}
    if tools:
        body['tools'] = tools
    headers = {'Authorization': 'Bearer ' + cfg['api_key'], 'Content-Type': 'application/json'}
    res = _http.post(cfg['base_url'] + '/chat/completions', json=body, headers=headers, stream=True, timeout=(10, 180))
    if res.status_code == 400 and tools:
        # модель без поддержки инструментов — отвечаем хотя бы текстом
        print('⚠ Модель не поддерживает инструменты (tool calling) — работаю как обычный чат. Выберите другую модель.')
        return _stream_completion(cfg, messages, None, on_text, max_tokens)
    if res.status_code >= 400:
        raise RuntimeError(f'LLM HTTP {res.status_code}: {res.text[:200]}')

    content = ''
    calls = {}
    for raw in res.iter_lines(decode_unicode=False):
        if not raw:
            continue
        line = raw.decode('utf-8', errors='ignore').strip()
        if not line.startswith('data:'):
            continue
        data = line[5:].strip()
        if data == '[DONE]':
            break
        try:
            delta = json.loads(data)['choices'][0].get('delta') or {}
        except Exception:
            continue
        piece = delta.get('content')
        if piece:
            content += piece
            on_text(piece)
        for tc in delta.get('tool_calls') or []:
            i = tc.get('index', 0)
            c = calls.setdefault(i, {'id': '', 'name': '', 'arguments': ''})
            if tc.get('id'):
                c['id'] = tc['id']
            fn = tc.get('function') or {}
            if fn.get('name'):
                c['name'] += fn['name']
            if fn.get('arguments'):
                c['arguments'] += fn['arguments'] if isinstance(fn['arguments'], str) else json.dumps(fn['arguments'])
    result = [calls[k] for k in sorted(calls)]
    # запасной вариант: модель написала вызов текстом {"name": "...", "arguments": {...}}
    if not result and content:
        m = re.search(r'\{\s*"name"\s*:\s*"(\w+)"\s*,\s*"arguments"\s*:\s*(\{.*\})\s*\}', content, re.S)
        if m and any(t['function']['name'] == m.group(1) for t in TOOLS):
            result = [{'id': '', 'name': m.group(1), 'arguments': m.group(2)}]
            content = content.replace(m.group(0), '').strip()
    for n, c in enumerate(result):
        if not c['id']:
            c['id'] = f'call_{int(time.time() * 1000)}_{n}'
    return content, result


def run_agent(user_text, history, impl, context, on_sentence=None, on_tool=None, tuning=None):
    """
    impl    — словарь {имя_инструмента: функция(**аргументы) -> str}
    context — строка с датой, памятью, уроками и т.п. Идёт В СООБЩЕНИИ ПОЛЬЗОВАТЕЛЯ, а не в системном промпте:
              системный промпт + описание инструментов остаются неизменными, и Ollama переиспользует их из кэша
              (не пересчитывает ~1000 токенов на каждый запрос).
    on_sentence(str) — вызывается для каждой готовой фразы ответа (для озвучки по мере генерации)
    on_tool(name, args) — уведомление о запуске инструмента (для HUD)
    tuning  — {'history','max_tokens','max_steps'} от самообучения (подбирается по замерам скорости)
    Возвращает полный текст ответа.
    """
    cfg = load_config()
    tn = {'history': 8, 'max_tokens': 240, 'max_steps': MAX_STEPS}
    tn.update(tuning or {})
    max_steps = max(2, int(tn['max_steps']))
    prompt = SYSTEM_PROMPT_LOCAL if cfg['local'] else SYSTEM_PROMPT
    user_msg = (f'[Контекст]\n{context}\n\n[Запрос сэра]\n{user_text}') if context else user_text
    messages = [{'role': 'system', 'content': prompt}] + history[-int(tn['history']):] + \
               [{'role': 'user', 'content': user_msg}]
    splitter = _Splitter(on_sentence) if on_sentence else None
    on_text = splitter.feed if splitter else (lambda _t: None)
    pieces = []
    stop_reason = None

    for step in range(max_steps):
        last = step == max_steps - 1
        content, calls = _stream_completion(cfg, messages, None if last else TOOLS, on_text, int(tn['max_tokens']))
        if content:
            pieces.append(content.strip())
        if not calls:
            break
        if splitter:
            splitter.flush()  # то, что модель сказала перед вызовом, озвучиваем сразу
        messages.append({'role': 'assistant', 'content': content or None, 'tool_calls': [
            {'id': c['id'], 'type': 'function', 'function': {'name': c['name'], 'arguments': c['arguments'] or '{}'}}
            for c in calls]})

        def execute(c):
            try:
                args = json.loads(c['arguments'] or '{}')
                if not isinstance(args, dict):
                    args = {}
            except Exception:
                return c, 'Ошибка: аргументы не являются корректным JSON.'
            fn = impl.get(c['name'])
            if not fn:
                return c, f'Ошибка: нет инструмента {c["name"]}.'
            if on_tool:
                try:
                    on_tool(c['name'], args)
                except Exception:
                    pass
            try:
                return c, _clip(fn(**args) or '(пустой результат)')
            except TypeError as e:
                return c, f'Ошибка аргументов: {e}'
            except Exception as e:
                return c, f'Ошибка инструмента: {e}'

        if len(calls) > 1 and all(c['name'] in READ_ONLY for c in calls):
            with ThreadPoolExecutor(max_workers=4) as pool:
                outcomes = list(pool.map(execute, calls))
        else:
            outcomes = [execute(c) for c in calls]

        for c, out in outcomes:
            messages.append({'role': 'tool', 'tool_call_id': c['id'], 'content': out})
            if out.startswith('__CONFIRM__'):
                stop_reason = out[len('__CONFIRM__'):].strip()
        if stop_reason:
            break

    if stop_reason:
        pieces.append(stop_reason)
        if splitter:
            splitter.flush()
            on_sentence(stop_reason)
    elif splitter:
        splitter.flush()

    final = ' '.join(p for p in pieces if p).strip() or 'Выполнено, сэр.'
    final = final.replace('*', '').replace('#', '')
    history.extend([{'role': 'user', 'content': user_text}, {'role': 'assistant', 'content': final}])
    del history[:-24]  # in-place: список вызывающего тоже обновляется
    return final
