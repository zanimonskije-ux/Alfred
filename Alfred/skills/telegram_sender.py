# DESCRIPTION: Отправляет сэру сообщения в Telegram через бота @Alfred_1955_bot (нужен VPN; без него сообщение ждёт в очереди)
import re

# «отправь мне в телеграм ...», «напиши мне в тг: ...», «пришли мне смс ...», «отправь через бота ...»
_VERB = r'(?:отправь|напиши|пришли|скинь|кинь|сообщи)\w*'
_TG = r'(?:телеграм\w*|телегу|телеге|тг|telegram)'
SEND = re.compile(
    rf'\b{_VERB}\b.*\b{_TG}\b'                       # отправь мне в телеграм ...
    rf'|\b{_TG}\b.*\b{_VERB}\b'                      # в телеграм отправь ...
    rf'|\b{_VERB}\b.*\bмне\b.*\b(?:смс|sms)\b'       # пришли мне смс ...  («напиши смс маме» — не наш случай)
    rf'|\b{_VERB}\b\s+(?:смс|sms)\s+мне\b'
    rf'|\b{_VERB}\b.*\bчерез\s+(?:моего\s+)?бота\b', # отправь через бота ...
    re.I,
)
STATUS = re.compile(
    r'(проверь|есть ли|работает ли|доступен ли|доступна ли).*(впн|vpn|телеграм\w*|связь)'
    r'|(впн|vpn).*(включен|включён|работает)'
    r'|(включен|включён|работает|есть)\s+ли\s+.*(впн|vpn|телеграм\w*)',
    re.I,
)

# служебные слова в начале фразы, которые не входят в текст сообщения
_FILLER = re.compile(
    r'^(?:пожалуйста|альфред|'
    r'(?:отправь|напиши|пришли|скинь|кинь|сообщи)(?:те)?|'
    r'мне|'
    r'(?:в|на|через)\s+(?:телеграм\w*|телегу|телеге|тг|telegram)|'
    r'телеграм\w*|телегу|телеге|тг|telegram|'
    r'(?:через\s+)?(?:моего\s+)?бота|в\s+бота|бот|'
    r'смс|sms|сообщение|текст|что|[:,\-—.])'
    r'(?![а-яa-z0-9])\s*',
    re.I,
)
_TAIL = re.compile(r'\s+(?:мне\s+)?(?:в|на|через)\s+(?:телеграм\w*|телегу|телеге|тг|telegram|бота)\s*$', re.I)


def _extract(query):
    text = query.strip()
    for _ in range(12):
        new = _FILLER.sub('', text, count=1)
        if new == text:
            break
        text = new
    text = _TAIL.sub('', text).strip(' "\'«»')
    return text


def run(query):
    # run_custom_skills вызывает run() у ВСЕХ навыков на КАЖДЫЙ запрос — реагируем только на свою фразу.
    q = (query or '').strip()
    if not q:
        return None

    if STATUS.search(q) and not SEND.search(q):
        import telegram_bot
        if not telegram_bot.is_configured():
            return 'Бот Telegram не настроен, сэр. Заполните файл telegram_config.json.'
        st = telegram_bot.status()
        if st['online']:
            tail = f' В очереди сообщений: {st["pending"]}.' if st['pending'] else ''
            return 'Telegram доступен, сэр, связь есть.' + tail
        return 'Telegram недоступен, сэр. Похоже, VPN выключен. Включите его, и я отправлю всё накопленное.'

    if not SEND.search(q):
        return None

    import telegram_bot

    text = _extract(q)
    if not text:
        return 'Что именно отправить вам в Telegram, сэр?'

    status, details = telegram_bot.send(text)
    if status == 'sent':
        return 'Отправил вам в Telegram, сэр.'
    if status == 'queued':
        return 'Telegram сейчас недоступен, сэр. Включите VPN, и сообщение уйдёт автоматически.'
    return f'Не удалось отправить в Telegram, сэр: {details}'
