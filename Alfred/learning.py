# -*- coding: utf-8 -*-
"""
Самообучение Альфреда — работает в фоне, пока Альфред включён.

ЧЕСТНО О ТОМ, ЧТО ЭТО ТАКОЕ. Веса языковой модели на ноутбуке с 4 ГБ видеопамяти дообучать нельзя
(нужны десятки гигабайт и часы). Поэтому Альфред улучшается тем, что реально работает на любом ПК:

  1. МИР.      Раз в ~20 минут читает новостные ленты, курсы ЦБ, погоду → хранит сводку и «горячие темы».
               Вопрос «что в мире?» отвечается мгновенно из этой сводки, без ожидания модели.
  2. ОПЫТ.     Каждый диалог пишется в SQLite (запрос, инструменты, ответ, время, оценка).
               Фразы «молодец / не то, неправильно» — это обратная связь для обучения.
  3. УРОКИ.    Когда в простое он разбирает свои ошибки и сам пишет себе правило («в следующий раз…»);
               правила подмешиваются в запросы похожей темы.
  4. МАКРОСЫ.  Если одно и то же действие («открой ютуб») удалось 2+ раза — оно выполняется
               мгновенно, без модели (скорость ответа растёт по мере использования).
  5. НАВЫКИ.   Если Альфред несколько раз не справился с одним типом запроса, он пишет себе новый навык
               (Python), проверяет его в изолированном процессе и ставит в skills/auto_*.py.
               Код проходит статическую проверку (без os/subprocess/open/eval) и автоотключается при ошибках.
  6. НАСТРОЙКА. По своим замерам скорости сам подбирает длину истории и лимит ответа.

Всё изменённое пишется в журнал (learning/changelog.md) — любое улучшение можно откатить командой
«отмени последнее улучшение». Выключить всё: «выключи самообучение» или learning/config.json.
"""
import ast
import collections
import concurrent.futures as cf
import datetime
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET

import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, 'learning')
SKILLS_DIR = os.path.join(BASE_DIR, 'skills')
DB_FILE = os.path.join(DATA_DIR, 'learning.db')
WORLD_FILE = os.path.join(DATA_DIR, 'world.json')
CONFIG_FILE = os.path.join(DATA_DIR, 'config.json')
TUNING_FILE = os.path.join(DATA_DIR, 'tuning.json')
CHANGELOG = os.path.join(DATA_DIR, 'changelog.md')
os.makedirs(DATA_DIR, exist_ok=True)

DEFAULTS = {
    'enabled': True,          # главный выключатель самообучения
    'world': True,            # следить за новостями/курсами/погодой
    'world_interval_min': 20,
    'world_llm_summary': True,  # сводка мира силами модели (только в простое)
    'reflect': True,          # разбирать свои ошибки и писать уроки
    'macros': True,           # мгновенные повторы удавшихся действий
    'auto_skills': True,      # писать себе новые навыки
    'tune': True,             # подстраивать скорость
    'idle_seconds': 45,       # сколько тишины считать «простоем»
}

FEEDS = [
    ('Лента.ру', 'https://lenta.ru/rss/news'),
    ('РИА Новости', 'https://ria.ru/export/rss2/archive/index.xml'),
    ('BBC Русская служба', 'https://feeds.bbci.co.uk/russian/rss.xml'),
    ('Хабр', 'https://habr.com/ru/rss/news/?fl=ru'),
]
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Alfred/2.0'}

_lock = threading.RLock()
_state = {'started': False, 'busy': lambda: False, 'llm': None, 'last_activity': time.time(),
          'last_id': 0, 'announce': [], 'last_world_try': 0, 'last_skill_try': 0, 'stop': False}


# ───────────────────────── конфиг и БД ─────────────────────────
def _read_json(path, default):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def _write_json(path, data):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def config():
    cfg = dict(DEFAULTS)
    cfg.update({k: v for k, v in _read_json(CONFIG_FILE, {}).items() if k in DEFAULTS})
    return cfg


def set_config(**kw):
    cfg = config()
    cfg.update({k: v for k, v in kw.items() if k in DEFAULTS})
    _write_json(CONFIG_FILE, cfg)
    return cfg


def _db():
    con = sqlite3.connect(DB_FILE, timeout=10)
    con.row_factory = sqlite3.Row
    con.executescript('''
    CREATE TABLE IF NOT EXISTS interactions(
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, query TEXT, norm TEXT, reply TEXT,
        tools TEXT, ok INTEGER, latency REAL, feedback INTEGER DEFAULT 0, reflected INTEGER DEFAULT 0, via TEXT DEFAULT 'llm');
    CREATE TABLE IF NOT EXISTS lessons(
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, text TEXT, keywords TEXT, uses INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS macros(
        norm TEXT PRIMARY KEY, tools TEXT, reply TEXT, hits INTEGER DEFAULT 0, fails INTEGER DEFAULT 0, ts REAL);
    CREATE TABLE IF NOT EXISTS topics(word TEXT PRIMARY KEY, n INTEGER, last REAL);
    CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, kind TEXT, text TEXT, ref TEXT);
    CREATE TABLE IF NOT EXISTS skill_log(name TEXT PRIMARY KEY, ts REAL, errors INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, trigger_norm TEXT);
    ''')
    return con


def log_change(kind, text, ref=''):
    try:
        with _lock, _db() as con:
            con.execute('INSERT INTO changes(ts,kind,text,ref) VALUES(?,?,?,?)', (time.time(), kind, text, ref))
        with open(CHANGELOG, 'a', encoding='utf-8') as f:
            f.write(f'- {datetime.datetime.now():%Y-%m-%d %H:%M} [{kind}] {text}\n')
    except Exception as e:
        print(f'[learning] журнал: {e}')


def announce(text):
    with _lock:
        _state['announce'].append(text)


def pop_announcements():
    with _lock:
        out, _state['announce'] = _state['announce'], []
    return out


# ───────────────────────── текст ─────────────────────────
WAKE = re.compile(r'\b(альфредо|альфред|альф)\b')
STOP = set('это как что для при или его она они мне нам вас ещё еще уже там тут был была были будет быть '
           'этот эта эти того тому также более очень после перед между через если чтобы когда только '
           'сказал сказала заявил заявила сообщил сообщила россии россия новости который которая которые'.split())


def norm(q):
    q = WAKE.sub(' ', (q or '').lower())
    q = re.sub(r'[^\w\s]', ' ', q)
    return re.sub(r'\s+', ' ', q).strip()


def keywords(text, n=8):
    words = [w for w in norm(text).split() if len(w) >= 4 and w not in STOP]
    # грубое усечение окончаний, чтобы «открой/открыть», «ютуб/ютубе» совпадали
    stems = [w[:max(4, len(w) - 2)] for w in words]
    return list(dict.fromkeys(stems))[:n]


# ───────────────────────── МИР ─────────────────────────
def _clean(s):
    s = re.sub(r'<!\[CDATA\[|\]\]>', '', s or '')
    s = re.sub(r'<[^>]+>', ' ', s)
    s = s.replace('&quot;', '"').replace('&amp;', '&').replace('&nbsp;', ' ').replace('&#39;', "'")
    return re.sub(r'\s+', ' ', s).strip()


def _fetch_feed(item):
    name, url = item
    try:
        r = requests.get(url, headers=UA, timeout=8)
        r.raise_for_status()
        root = ET.fromstring(r.content)
        out = []
        for it in root.iter('item'):
            title = _clean(it.findtext('title'))
            if len(title) < 15:
                continue
            out.append({'src': name, 'title': title, 'desc': _clean(it.findtext('description'))[:220],
                        'date': (it.findtext('pubDate') or '')[:31]})
            if len(out) >= 14:
                break
        return out
    except Exception as e:
        print(f'[learning] лента {name}: {e}')
        return []


def _fetch_rates():
    try:
        d = requests.get('https://www.cbr-xml-daily.ru/daily_json.js', headers=UA, timeout=8).json()['Valute']
        res = {}
        for code in ('USD', 'EUR', 'CNY'):
            v = d[code]
            res[code] = {'value': round(v['Value'] / v['Nominal'], 2), 'prev': round(v['Previous'] / v['Nominal'], 2)}
        return res
    except Exception:
        return {}


def _fetch_weather():
    try:
        j = requests.get('https://wttr.in/?format=j1&lang=ru', headers=UA, timeout=8).json()
        cur = j['current_condition'][0]
        area = (j.get('nearest_area') or [{}])[0].get('areaName', [{}])[0].get('value', '')
        return {'city': area, 'desc': cur['lang_ru'][0]['value'], 'temp': cur['temp_C'], 'feels': cur['FeelsLikeC']}
    except Exception:
        return {}


def world():
    return _read_json(WORLD_FILE, {})


def refresh_world(force=False):
    """Скачивает новости/курсы/погоду. Возвращает число новых заголовков."""
    old = world()
    with cf.ThreadPoolExecutor(max_workers=6) as pool:
        feeds_f = [pool.submit(_fetch_feed, f) for f in FEEDS]
        rates_f, weather_f = pool.submit(_fetch_rates), pool.submit(_fetch_weather)
        items = [it for f in feeds_f for it in f.result()]
        rates, weather = rates_f.result(), weather_f.result()
    if not items and not rates:
        return 0
    seen_old = {norm(h['title']) for h in old.get('headlines', [])}
    uniq, seen = [], set()
    # чередуем источники, чтобы сводка не состояла из одной ленты
    by_src = collections.defaultdict(list)
    for it in items:
        by_src[it['src']].append(it)
    for i in range(14):
        for src in by_src:
            if i < len(by_src[src]):
                it = by_src[src][i]
                key = norm(it['title'])
                if key not in seen:
                    seen.add(key)
                    it['new'] = key not in seen_old
                    uniq.append(it)
    new_count = sum(1 for u in uniq if u['new'])
    # горячие темы + накопительная память тем (чем чаще слово встречается в новостях, тем «важнее» тема)
    cnt = collections.Counter(w for u in uniq for w in set(norm(u['title']).split()) if len(w) >= 5 and w not in STOP)
    hot = [w for w, c in cnt.most_common(10) if c >= 2][:8]
    try:
        with _lock, _db() as con:
            for w, c in cnt.items():
                if c >= 2:
                    con.execute('INSERT INTO topics(word,n,last) VALUES(?,?,?) ON CONFLICT(word) DO UPDATE SET n=n+?, last=?',
                                (w, c, time.time(), c, time.time()))
    except Exception:
        pass
    data = {'ts': time.time(), 'headlines': uniq[:40], 'rates': rates or old.get('rates', {}),
            'weather': weather or old.get('weather', {}), 'hot': hot, 'summary': old.get('summary', ''),
            'summary_ts': old.get('summary_ts', 0), 'new_count': new_count}
    _write_json(WORLD_FILE, data)
    print(f'🌍 Мир обновлён: {len(uniq)} заголовков, новых {new_count}')
    return new_count


def _llm_world_summary():
    w = world()
    heads = [h['title'] for h in w.get('headlines', [])][:14]
    if not heads or not _state['llm']:
        return
    text = _state['llm'](
        'Ты редактор новостной сводки. Пиши по-русски, спокойно, без цифр-списков, markdown и оценок.',
        'Вот свежие заголовки:\n' + '\n'.join('- ' + h for h in heads) +
        '\n\nСделай сводку из трёх коротких предложений: что сейчас главное в мире и в России.', 160)
    text = (text or '').replace('*', '').replace('#', '').strip()
    if len(text) > 40:
        w['summary'], w['summary_ts'] = text, time.time()
        _write_json(WORLD_FILE, w)
        print('🌍 Сводка мира обновлена моделью')


def _age_text(ts):
    m = int((time.time() - ts) / 60)
    return 'только что' if m < 2 else f'{m} мин назад' if m < 90 else f'{m // 60} ч назад'


def world_answer(q=''):
    """Мгновенный ответ «что в мире?» из накопленной сводки. None — данных нет/устарели."""
    w = world()
    if not w or time.time() - w.get('ts', 0) > 6 * 3600:
        return None
    heads = [h for h in w.get('headlines', []) if h.get('new')] or w.get('headlines', [])
    top = [h['title'].rstrip('.') for h in heads[:4]]
    if not top:
        return None
    if w.get('summary') and time.time() - w.get('summary_ts', 0) < 3 * 3600:
        return w['summary']
    return 'Главное на данный момент, сэр. ' + '. '.join(top) + '.'


def world_context(query=''):
    """Короткая строка для запроса к модели. Подмешиваем только если вопрос про мир — иначе лишние токены."""
    q = (query or '').lower()
    if not re.search(r'новост|мир|происход|событи|курс|доллар|евро|юан|погод|сейчас|сегодня|тренд|актуальн|что нового', q):
        return ''
    w = world()
    if not w:
        return ''
    parts = [f'[Что известно о мире (обновлено {_age_text(w["ts"])})]']
    if w.get('summary'):
        parts.append(w['summary'])
    parts.append('Заголовки: ' + '; '.join(h['title'] for h in w.get('headlines', [])[:6]))
    r = w.get('rates') or {}
    if r.get('USD'):
        parts.append(f'Курс ЦБ: доллар {r["USD"]["value"]}, евро {r["EUR"]["value"]} руб.')
    wt = w.get('weather') or {}
    if wt:
        parts.append(f'Погода ({wt.get("city", "")}): {wt["desc"]}, {wt["temp"]} градусов.')
    return '\n'.join(parts)[:1400]


# ───────────────────────── ОПЫТ ─────────────────────────
NEG = re.compile(r'\b(не то|неправильно|не так|ты ошибся|ошибся|неверно|не сработало|не работает|плохо|тупишь|ерунда|бред)\b')
POS = re.compile(r'\b(молодец|отлично|супер|правильно|то что нужно|умница|так держать|здорово|замечательно)\b')


def feedback(text):
    """Определяет оценку предыдущего ответа. Возвращает ('good'|'bad'|None, это_только_оценка)."""
    q = norm(text)
    kind = 'bad' if NEG.search(q) else 'good' if POS.search(q) else None
    if not kind:
        return None, False
    only = len(q.split()) <= 3
    if _state['last_id']:
        try:
            with _lock, _db() as con:
                con.execute('UPDATE interactions SET feedback=?, reflected=0 WHERE id=?',
                            (1 if kind == 'good' else -1, _state['last_id']))
                row = con.execute('SELECT norm FROM interactions WHERE id=?', (_state['last_id'],)).fetchone()
                if kind == 'bad' and row:  # макрос, который подвёл, выкидываем сразу
                    con.execute('DELETE FROM macros WHERE norm=?', (row['norm'],))
        except Exception as e:
            print(f'[learning] feedback: {e}')
    return kind, only


SAFE_MACRO = re.compile(r'^\s*Start-Process\s+("[^"\r\n`;|&]+"|\'[^\'\r\n`;|&]+\')\s*$', re.I)
FAIL_REPLY = re.compile(r'прошу прощения|не удалось|не могу|не получилось|ошибк|заминка', re.I)


def record(query, reply, tools, latency, via='llm'):
    """Записывает диалог. tools — [{'name','args','ok'}]. Возвращает id."""
    if not config()['enabled']:
        return 0
    try:
        ok = 0 if (FAIL_REPLY.search(reply or '') or any(not t.get('ok', True) for t in tools)) else 1
        n = norm(query)
        with _lock, _db() as con:
            cur = con.execute('INSERT INTO interactions(ts,query,norm,reply,tools,ok,latency,via) VALUES(?,?,?,?,?,?,?,?)',
                              (time.time(), query[:400], n, (reply or '')[:600], json.dumps(tools, ensure_ascii=False)[:2000],
                               ok, latency, via))
            _state['last_id'] = cur.lastrowid
            # повышаем в макросы только безопасное: открыть сайт/программу одной командой Start-Process
            if ok and via == 'llm' and tools and all(t['name'] == 'powershell' and SAFE_MACRO.match(str(t['args'].get('command', '')))
                                                     for t in tools) and len(n) >= 4:
                short = reply if reply and len(reply) < 80 else 'Выполнено, сэр.'
                con.execute('INSERT INTO macros(norm,tools,reply,hits,ts) VALUES(?,?,?,1,?) '
                            'ON CONFLICT(norm) DO UPDATE SET hits=hits+1, tools=excluded.tools, reply=excluded.reply, ts=excluded.ts',
                            (n, json.dumps([{'name': t['name'], 'args': t['args']} for t in tools], ensure_ascii=False), short, time.time()))
        return _state['last_id']
    except Exception as e:
        print(f'[learning] record: {e}')
        return 0


def touch():
    _state['last_activity'] = time.time()


def match_macro(query):
    if not (config()['enabled'] and config()['macros']):
        return None
    n = norm(query)
    if len(n) < 4:
        return None
    try:
        with _lock, _db() as con:
            row = con.execute('SELECT * FROM macros WHERE norm=? AND hits>=2 AND fails=0', (n,)).fetchone()
        if row:
            return {'norm': n, 'tools': json.loads(row['tools']), 'reply': row['reply']}
    except Exception:
        pass
    return None


def macro_used(n, ok=True):
    try:
        with _lock, _db() as con:
            if ok:
                con.execute('UPDATE macros SET hits=hits+1 WHERE norm=?', (n,))
            else:
                con.execute('DELETE FROM macros WHERE norm=?', (n,))
    except Exception:
        pass


def lessons_context(query, k=3):
    if not (config()['enabled'] and config()['reflect']):
        return ''
    kws = set(keywords(query))
    if not kws:
        return ''
    try:
        with _lock, _db() as con:
            rows = con.execute('SELECT id,text,keywords FROM lessons ORDER BY id DESC LIMIT 120').fetchall()
            scored = []
            for r in rows:
                common = len(kws & set((r['keywords'] or '').split(',')))
                if common:
                    scored.append((common, r['id'], r['text']))
            scored.sort(reverse=True)
            picked = scored[:k]
            for _, lid, _t in picked:
                con.execute('UPDATE lessons SET uses=uses+1 WHERE id=?', (lid,))
        if picked:
            return '[Мои уроки из прошлого опыта]\n' + '\n'.join('- ' + t for _, _, t in picked)
    except Exception:
        pass
    return ''


# ───────────────────────── РАЗБОР ОШИБОК ─────────────────────────
def _reflect_once():
    if not (_state['llm'] and config()['reflect']):
        return False
    with _lock, _db() as con:
        row = con.execute('SELECT * FROM interactions WHERE reflected=0 AND (feedback<0 OR (ok=0 AND via="llm")) '
                          'ORDER BY id DESC LIMIT 1').fetchone()
        if not row:
            return False
        con.execute('UPDATE interactions SET reflected=1 WHERE id=?', (row['id'],))
    text = _state['llm'](
        'Ты анализируешь работу голосового ассистента Альфреда на Windows. Пиши по-русски.',
        f'Запрос сэра: «{row["query"]}»\nВызовы инструментов: {row["tools"]}\nОтвет Альфреда: «{row["reply"]}»\n'
        f'Результат: {"сэр недоволен" if row["feedback"] < 0 else "ошибка выполнения"}.\n\n'
        'Сформулируй ОДНО короткое правило (до 150 символов), начинающееся со слов «В следующий раз», '
        'как Альфреду поступить в подобном случае. Только правило, без пояснений.', 90)
    text = (text or '').strip().strip('«»"').replace('\n', ' ')
    if not text.lower().startswith('в следующий раз') or len(text) < 25:
        return True
    text = text[:200]
    with _lock, _db() as con:
        dup = con.execute('SELECT 1 FROM lessons WHERE text=?', (text,)).fetchone()
        if not dup:
            con.execute('INSERT INTO lessons(ts,text,keywords) VALUES(?,?,?)', (time.time(), text, ','.join(keywords(row['query']))))
    if not dup:
        log_change('урок', text)
        print(f'🎓 Новый урок: {text}')
    return True


# ───────────────────────── САМОУЛУЧШЕНИЕ: НОВЫЕ НАВЫКИ ─────────────────────────
ALLOWED_IMPORTS = {'re', 'json', 'datetime', 'time', 'math', 'random', 'requests', 'collections', 'statistics',
                   'string', 'html', 'base64', 'hashlib', 'urllib', 'urllib.parse', 'decimal', 'fractions', 'itertools'}
BAD_NAMES = {'eval', 'exec', 'compile', '__import__', 'open', 'input', 'globals', 'locals', 'vars', 'getattr', 'setattr',
             'delattr', 'breakpoint', 'exit', 'quit', 'os', 'sys', 'subprocess', 'shutil', 'ctypes', 'socket', 'pickle',
             'importlib', 'builtins', 'pathlib', 'winreg', 'multiprocessing', 'threading'}
BAD_ATTRS = {'system', 'popen', 'remove', 'rmdir', 'unlink', 'rmtree', 'post', 'put', 'delete', 'patch', 'write', 'writelines',
             '__class__', '__subclasses__', '__globals__', '__builtins__', '__dict__', 'environ'}


def check_skill_code(code):
    """Статическая проверка навыка. Возвращает None, если безопасно, иначе строку-причину."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return f'синтаксис: {e}'
    has_run = False
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == 'run' and len(node.args.args) >= 1:
            has_run = True
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name not in ALLOWED_IMPORTS:
                    return f'запрещён импорт {a.name}'
        elif isinstance(node, ast.ImportFrom):
            if (node.module or '') not in ALLOWED_IMPORTS or node.level:
                return f'запрещён импорт {node.module}'
        elif isinstance(node, ast.Name) and node.id in BAD_NAMES:
            return f'запрещено имя {node.id}'
        elif isinstance(node, ast.Attribute) and node.attr in BAD_ATTRS:
            return f'запрещён атрибут {node.attr}'
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            return 'global/nonlocal запрещены'
    return None if has_run else 'нет функции run(query)'


_HARNESS = r'''
import json, runpy, sys
mod = runpy.run_path(sys.argv[1])
out = {}
for key, q in json.loads(sys.argv[2]).items():
    try:
        r = mod['run'](q)
        out[key] = r if (r is None or isinstance(r, str)) else '__BAD_TYPE__'
    except Exception as e:
        out[key] = '__ERR__ ' + repr(e)
print('@@' + json.dumps(out, ensure_ascii=False))
'''


def sandbox_test(code, positive_query):
    """Запуск навыка в отдельном процессе: на целевой запрос отвечает строкой, на посторонний — молчит (None)."""
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, 'skill.py')
        with open(path, 'w', encoding='utf-8') as f:
            f.write(code)
        try:
            res = subprocess.run([sys.executable, '-c', _HARNESS, path,
                                  json.dumps({'pos': positive_query, 'neg1': 'привет как дела', 'neg2': 'открой ютуб'}, ensure_ascii=False)],
                                 capture_output=True, text=True, timeout=25, cwd=d, encoding='utf-8', errors='ignore')
        except subprocess.TimeoutExpired:
            return 'таймаут'
        m = re.search(r'@@(\{.*\})', res.stdout or '', re.S)
        if not m:
            return 'нет результата: ' + (res.stderr or '')[-150:]
        out = json.loads(m.group(1))
    if any(str(v).startswith(('__ERR__', '__BAD_TYPE__')) for v in out.values()):
        return 'ошибка выполнения: ' + str(out)[:150]
    if not out.get('pos'):
        return 'не отвечает на целевой запрос'
    if out.get('neg1') or out.get('neg2'):
        return 'срабатывает на посторонние запросы'
    return None


def _json_from(text):
    m = re.search(r'\{.*\}', text or '', re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except Exception:
        return None


def _find_failing_pattern():
    """Тема запросов, с которой Альфред не справился ≥2 раз и для которой навык ещё не писали."""
    with _lock, _db() as con:
        rows = con.execute('SELECT query,norm FROM interactions WHERE (ok=0 OR feedback<0) AND via="llm" '
                           'AND ts>? ORDER BY id DESC LIMIT 60', (time.time() - 14 * 86400,)).fetchall()
        tried = {r['trigger_norm'] for r in con.execute('SELECT trigger_norm FROM skill_log').fetchall()}
    groups = collections.defaultdict(list)
    for r in rows:
        kw = frozenset(keywords(r['query'], 4))
        if kw:
            groups[kw].append(r['query'])
    for kw, qs in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        key = ','.join(sorted(kw))
        if len(qs) >= 2 and key not in tried:
            return key, qs[0], qs[:3]
    return None


def _auto_skill_once():
    cfg = config()
    if not (_state['llm'] and cfg['auto_skills']):
        return False
    with _lock, _db() as con:
        n_auto = con.execute('SELECT COUNT(*) c FROM skill_log WHERE enabled=1').fetchone()['c']
    if n_auto >= 20:
        return False
    found = _find_failing_pattern()
    if not found:
        return False
    key, sample, examples = found
    with _lock, _db() as con:  # помечаем сразу: одна попытка на тему
        con.execute('INSERT OR REPLACE INTO skill_log(name,ts,errors,enabled,trigger_norm) VALUES(?,?,0,0,?)',
                    ('_try_' + key[:40], time.time(), key))
    reply = _state['llm'](
        'Ты пишешь небольшие навыки-плагины на Python для голосового ассистента. Отвечай ТОЛЬКО JSON.',
        'Ассистент не справился с запросами такого типа:\n' + '\n'.join('- ' + e for e in examples) +
        '\n\nНапиши навык. JSON: {"name":"латиницей_snake_case","description":"когда применять","code":"..."}.\n'
        'Требования к code: функция def run(query): query — строка в нижнем регистре. Если запрос НЕ про эту тему — '
        'return None. Иначе вернуть короткий ответ по-русски (строка). Разрешены только импорты: re, json, datetime, math, '
        'random, requests (только requests.get, timeout=6), collections. Запрещены os, sys, subprocess, open, eval, exec. '
        'Без ввода с клавиатуры. Не используй markdown.', 700)
    data = _json_from(reply)
    if not isinstance(data, dict):
        return True
    name = re.sub(r'[^a-z0-9_]', '', str(data.get('name', '')).lower())[:30]
    code = str(data.get('code', '')).replace('```python', '').replace('```', '').strip()
    desc = str(data.get('description', ''))[:120]
    if not name or not code:
        return True
    why = check_skill_code(code) or sandbox_test(code, sample.lower())
    if why:
        print(f'🛠 Автонавык «{name}» отклонён: {why}')
        log_change('навык-отказ', f'{name}: {why}')
        return True
    fname = f'auto_{name}'
    path = os.path.join(SKILLS_DIR, fname + '.py')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(f'# DESCRIPTION: {desc}\n# AUTO-GENERATED by learning.py\n{code}\n')
    with _lock, _db() as con:
        con.execute('INSERT OR REPLACE INTO skill_log(name,ts,errors,enabled,trigger_norm) VALUES(?,?,0,1,?)', (fname, time.time(), key))
    log_change('навык', f'{fname}: {desc}', ref=fname)
    announce(f'Сэр, я освоил новый навык: {desc}.')
    print(f'🛠 Альфред сам написал и проверил навык {fname}.py — {desc}')
    return True


def skill_failed(fname):
    """Вызывается загрузчиком навыков, когда авто-навык упал. После 3 ошибок — отключаем."""
    name = fname[:-3] if fname.endswith('.py') else fname
    if not name.startswith('auto_'):
        return
    try:
        with _lock, _db() as con:
            con.execute('UPDATE skill_log SET errors=errors+1 WHERE name=?', (name,))
            row = con.execute('SELECT errors FROM skill_log WHERE name=?', (name,)).fetchone()
            if row and row['errors'] >= 3:
                _disable_skill(name, con)
    except Exception:
        pass


def _disable_skill(name, con=None):
    path = os.path.join(SKILLS_DIR, name + '.py')
    if os.path.exists(path):
        os.replace(path, path + '.disabled')
    try:
        if con is None:
            with _lock, _db() as c2:
                c2.execute('UPDATE skill_log SET enabled=0 WHERE name=?', (name,))
        else:
            con.execute('UPDATE skill_log SET enabled=0 WHERE name=?', (name,))
    except Exception:
        pass
    log_change('откат', f'навык {name} отключён после ошибок')


def undo_last():
    """Откат последнего улучшения (навык или урок)."""
    with _lock, _db() as con:
        row = con.execute("SELECT * FROM changes WHERE kind IN ('навык','урок') ORDER BY id DESC LIMIT 1").fetchone()
        if not row:
            return 'Откатывать нечего, сэр: самостоятельных улучшений пока не было.'
        con.execute('DELETE FROM changes WHERE id=?', (row['id'],))
        if row['kind'] == 'урок':
            con.execute('DELETE FROM lessons WHERE text=?', (row['text'],))
            what = 'урок'
        else:
            what = 'навык'
    if row['kind'] == 'навык':
        _disable_skill(row['ref'])
    log_change('откат', f'по просьбе сэра отменён {what}: {row["text"][:80]}')
    return f'Отменил, сэр. Убрал {what}: {row["text"][:90]}.'


# ───────────────────────── НАСТРОЙКА СКОРОСТИ ─────────────────────────
def tuning():
    t = {'history': 8, 'max_tokens': 220, 'max_steps': 6}
    t.update(_read_json(TUNING_FILE, {}))
    return t


def _tune():
    if not config()['tune']:
        return
    with _lock, _db() as con:
        lat = [r['latency'] for r in con.execute(
            'SELECT latency FROM interactions WHERE via="llm" AND latency>0 ORDER BY id DESC LIMIT 25').fetchall()]
    if len(lat) < 8:
        return
    lat.sort()
    med = lat[len(lat) // 2]
    old = tuning()
    new = dict(old)
    if med > 12:      # медленно: короче историю и ответ, меньше шагов
        new.update(history=6, max_tokens=150, max_steps=4)
    elif med > 7:
        new.update(history=7, max_tokens=190, max_steps=5)
    elif med < 4:     # быстро — можно позволить себе больше контекста
        new.update(history=10, max_tokens=260, max_steps=7)
    else:
        new.update(history=8, max_tokens=220, max_steps=6)
    if new != old:
        _write_json(TUNING_FILE, new)
        log_change('настройка', f'медиана ответа {med:.1f} с → история {new["history"]}, лимит ответа {new["max_tokens"]} ток.')


# ───────────────────────── ОТЧЁТ ─────────────────────────
def status():
    cfg = config()
    out = {'enabled': cfg['enabled'], 'config': cfg, 'tuning': tuning()}
    try:
        with _lock, _db() as con:
            out['interactions'] = con.execute('SELECT COUNT(*) c FROM interactions').fetchone()['c']
            out['good'] = con.execute('SELECT COUNT(*) c FROM interactions WHERE feedback>0').fetchone()['c']
            out['bad'] = con.execute('SELECT COUNT(*) c FROM interactions WHERE feedback<0').fetchone()['c']
            out['lessons'] = [r['text'] for r in con.execute('SELECT text FROM lessons ORDER BY id DESC LIMIT 5')]
            out['macros'] = [r['norm'] for r in con.execute('SELECT norm FROM macros WHERE hits>=2 ORDER BY hits DESC LIMIT 8')]
            out['skills'] = [r['name'] for r in con.execute('SELECT name FROM skill_log WHERE enabled=1 ORDER BY ts DESC')]
            out['topics'] = [r['word'] for r in con.execute('SELECT word FROM topics ORDER BY n DESC LIMIT 8')]
            out['changes'] = [{'ts': r['ts'], 'kind': r['kind'], 'text': r['text']}
                              for r in con.execute('SELECT ts,kind,text FROM changes ORDER BY id DESC LIMIT 8')]
    except Exception as e:
        out['error'] = str(e)
    w = world()
    out['world'] = {'ts': w.get('ts', 0), 'summary': w.get('summary', ''), 'hot': w.get('hot', []),
                    'headlines': [h['title'] for h in w.get('headlines', [])[:6]]}
    return out


def report():
    s = status()
    parts = []
    n = s.get('interactions', 0)
    parts.append(f'Мы поговорили {n} раз.' if n else 'Мы только начинаем, сэр.')
    if s.get('lessons'):
        parts.append('Недавний урок: ' + s['lessons'][0].replace('В следующий раз', 'в следующий раз') + '.')
    if s.get('skills'):
        parts.append(f'Сам освоил навыков: {len(s["skills"])}.')
    if s.get('macros'):
        parts.append(f'Мгновенно выполняю привычные действия: {len(s["macros"])}.')
    if s['world']['ts']:
        parts.append('Мир изучал ' + _age_text(s['world']['ts']) + '.')
        if s['world']['hot']:
            parts.append('Сейчас в новостях чаще всего: ' + ', '.join(s['world']['hot'][:4]) + '.')
    return ' '.join(parts)


# ───────────────────────── ФОНОВЫЙ ЦИКЛ ─────────────────────────
def _idle_for():
    return time.time() - _state['last_activity']


def _loop():
    time.sleep(8)
    next_tune = time.time() + 600
    while not _state['stop']:
        try:
            cfg = config()
            if cfg['enabled']:
                # 1. мир: лёгкая сетевая работа, можно и не в простое
                if cfg['world'] and time.time() - world().get('ts', 0) > cfg['world_interval_min'] * 60 \
                        and time.time() - _state['last_world_try'] > 120:
                    _state['last_world_try'] = time.time()
                    refresh_world()
                # 2. всё, что грузит модель/процессор, — только когда Альфред свободен
                quiet = _idle_for() >= cfg['idle_seconds'] and not _state['busy']()
                if quiet:
                    w = world()
                    if cfg['world'] and cfg['world_llm_summary'] and w.get('headlines') and \
                            w.get('new_count', 0) >= 4 and time.time() - w.get('summary_ts', 0) > 30 * 60:
                        _llm_world_summary()
                    elif _reflect_once():
                        pass
                    elif time.time() - _state['last_skill_try'] > 1800:
                        _state['last_skill_try'] = time.time()
                        _auto_skill_once()
                if time.time() > next_tune:
                    next_tune = time.time() + 900
                    _tune()
        except Exception as e:
            print(f'[learning] цикл: {e}')
        time.sleep(15)


def start(llm=None, busy=None):
    """llm(system, user, max_tokens) -> str — простой вызов модели; busy() -> True, если Альфред занят."""
    if _state['started']:
        return
    _state['started'] = True
    _state['llm'] = llm
    if busy:
        _state['busy'] = busy
    _state['last_activity'] = time.time()
    threading.Thread(target=_loop, daemon=True, name='alfred-learning').start()
    print('🧠 Самообучение запущено: мир, опыт, уроки, навыки, настройка скорости')


def stop():
    _state['stop'] = True
