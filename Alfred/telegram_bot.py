"""
Telegram-связь Альфреда (бот @Alfred_1955_bot).

В России api.telegram.org открывается только с VPN, поэтому модуль работает так:
  * send(text)   — пробует отправить сразу; если Telegram недоступен (VPN выключен),
                   кладёт сообщение в очередь telegram_outbox.json и сообщает об этом;
  * фоновый поток (start_flusher) раз в FLUSH_EVERY секунд проверяет доступность Telegram
    и, как только вы включили VPN, сам досылает всё из очереди;
  * сообщения уходят ТОЛЬКО в chat_id из настроек — голосом/текстом адрес изменить нельзя.

Настройки (по приоритету):
  1. переменные окружения ALFRED_TG_TOKEN, ALFRED_TG_CHAT_ID, ALFRED_TG_PROXY
  2. файл telegram_config.json рядом с alfred.py (он в .gitignore — токен не попадёт в git)
     {"bot_token": "123:ABC", "chat_id": "757959654", "proxy": ""}
Если VPN работает как прокси (а не на весь ПК) — укажите proxy, например "socks5h://127.0.0.1:1080"
(нужен пакет requests[socks]).
"""
import json
import os
import re
import time
from threading import Lock, Thread

import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(BASE_DIR, 'telegram_config.json')
OUTBOX_FILE = os.path.join(BASE_DIR, 'telegram_outbox.json')

FLUSH_EVERY = 20          # как часто проверять, не включился ли VPN, сек
CONNECT_TIMEOUT = 6       # без VPN соединение с Telegram «висит» — не ждём долго
MAX_QUEUE = 100           # очередь не раздуваем
MAX_AGE = 24 * 3600       # устаревшие сообщения (старше суток) не досылаем
TG_LIMIT = 4096           # лимит длины одного сообщения Telegram

_lock = Lock()
_flusher_started = False
_last_online = None


# ───────────────────────── настройки ─────────────────────────
def _config():
    cfg = {'bot_token': '', 'chat_id': '', 'proxy': ''}
    try:
        with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
        for k in cfg:
            cfg[k] = str(data.get(k, '') or '').strip()
    except Exception:
        pass
    cfg['bot_token'] = os.environ.get('ALFRED_TG_TOKEN', cfg['bot_token']).strip()
    cfg['chat_id'] = os.environ.get('ALFRED_TG_CHAT_ID', cfg['chat_id']).strip()
    cfg['proxy'] = os.environ.get('ALFRED_TG_PROXY', cfg['proxy']).strip()
    return cfg


def is_configured():
    c = _config()
    return bool(c['bot_token'] and c['chat_id'])


def _safe(err):
    """В тексте сетевых ошибок requests есть полный URL с токеном — вырезаем его из логов."""
    return re.sub(r'bot\d+:[A-Za-z0-9_-]+', 'bot***', str(err))


# ───────────────────────── низкий уровень ─────────────────────────
class TelegramUnavailable(Exception):
    """Нет связи с api.telegram.org (чаще всего — выключен VPN)."""


class TelegramRejected(Exception):
    """Telegram ответил отказом (неверный токен/chat_id, бот заблокирован и т.п.) — повтор бесполезен."""


def _call(method, params=None, timeout=CONNECT_TIMEOUT):
    c = _config()
    if not c['bot_token']:
        raise TelegramRejected('не задан токен бота (telegram_config.json)')
    proxies = {'http': c['proxy'], 'https': c['proxy']} if c['proxy'] else None
    url = f"https://api.telegram.org/bot{c['bot_token']}/{method}"
    try:
        r = requests.post(url, data=params or {}, timeout=(timeout, 15), proxies=proxies)
    except requests.exceptions.RequestException as e:
        raise TelegramUnavailable(_safe(e))
    try:
        data = r.json()
    except Exception:
        # captive-портал / заглушка провайдера вместо Telegram — тоже «нет связи»
        raise TelegramUnavailable(f'неожиданный ответ HTTP {r.status_code}')
    if data.get('ok'):
        return data
    code = data.get('error_code')
    if code == 429:
        wait = int((data.get('parameters') or {}).get('retry_after', 5))
        raise TelegramUnavailable(f'слишком часто, подожду {wait} с')
    if code and code >= 500:
        raise TelegramUnavailable(f"ошибка сервера Telegram {code}")
    raise TelegramRejected(data.get('description', f'ошибка {code}'))


def is_online():
    """True, если Telegram сейчас доступен (VPN включён) и токен рабочий."""
    global _last_online
    try:
        _call('getMe')
        _last_online = True
        return True
    except TelegramUnavailable:
        _last_online = False
        return False
    except TelegramRejected:
        # связь есть, но токен неверный — это не «нет VPN»
        _last_online = True
        return True


def _split(text):
    text = text.strip()
    return [text[i:i + TG_LIMIT] for i in range(0, len(text), TG_LIMIT)] or ['']


def _deliver(text):
    """Отправляет одно сообщение (с разбивкой на части). Бросает TelegramUnavailable/TelegramRejected."""
    chat_id = _config()['chat_id']
    if not chat_id:
        raise TelegramRejected('не задан chat_id (telegram_config.json)')
    for part in _split(text):
        _call('sendMessage', {'chat_id': chat_id, 'text': part})


# ───────────────────────── очередь ─────────────────────────
def _load_outbox():
    try:
        with open(OUTBOX_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_outbox(items):
    try:
        if items:
            with open(OUTBOX_FILE, 'w', encoding='utf-8') as f:
                json.dump(items, f, ensure_ascii=False, indent=2)
        elif os.path.exists(OUTBOX_FILE):
            os.remove(OUTBOX_FILE)
    except Exception as e:
        print(f'⚠ Не удалось сохранить очередь Telegram: {e}')


def pending_count():
    with _lock:
        return len(_load_outbox())


def _enqueue(text):
    with _lock:
        items = _load_outbox()
        items.append({'text': text, 'ts': time.time()})
        del items[:-MAX_QUEUE]
        _save_outbox(items)


def flush():
    """Досылает очередь. Возвращает, сколько сообщений ушло."""
    sent = 0
    with _lock:
        items = _load_outbox()
        now = time.time()
        items = [i for i in items if now - float(i.get('ts', now)) < MAX_AGE]
        while items:
            try:
                _deliver(str(items[0].get('text', '')))
            except TelegramUnavailable:
                break  # VPN снова выключили — оставляем остаток до следующего раза
            except TelegramRejected as e:
                print(f'⚠ Telegram отклонил сообщение из очереди, пропускаю: {_safe(e)}')
            items.pop(0)
            sent += 1
        _save_outbox(items)
    if sent:
        print(f'✈ Telegram: досланы сообщения из очереди — {sent}')
    return sent


def _flusher_loop():
    while True:
        time.sleep(FLUSH_EVERY)
        try:
            if is_configured() and pending_count():
                flush()
        except Exception as e:
            print(f'⚠ Фоновая отправка Telegram: {_safe(e)}')


def start_flusher():
    """Запускает фоновую досылку очереди (вызывать один раз при старте Альфреда)."""
    global _flusher_started
    if _flusher_started:
        return
    _flusher_started = True
    Thread(target=_flusher_loop, daemon=True).start()


# ───────────────────────── публичный API ─────────────────────────
def send(text):
    """
    Отправить сообщение владельцу. Возвращает (status, details):
      'sent'   — доставлено;
      'queued' — Telegram недоступен (нет VPN), сообщение в очереди и уйдёт само;
      'error'  — отказ (не настроен бот, неверный токен/чат) — details содержит причину.
    """
    text = (text or '').strip()
    if not text:
        return 'error', 'пустое сообщение'
    if not is_configured():
        return 'error', 'бот не настроен: заполните telegram_config.json'
    try:
        # сначала старое из очереди, чтобы порядок сообщений не нарушился
        if pending_count():
            flush()
            if pending_count():  # очередь не разгрузилась — значит VPN выключен, не ждём таймаут ещё раз
                _enqueue(text)
                return 'queued', 'Telegram недоступен'
        _deliver(text)
        return 'sent', ''
    except TelegramUnavailable as e:
        _enqueue(text)
        print('✈ Telegram недоступен (VPN выключен?) — сообщение в очереди, уйдёт само')
        return 'queued', _safe(e)
    except TelegramRejected as e:
        return 'error', _safe(e)


def status():
    online = is_online() if is_configured() else False
    return {
        'configured': is_configured(),
        'online': online,
        'pending': pending_count(),
    }
