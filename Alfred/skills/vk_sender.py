import time, re

TRIGGER = re.compile(r'(напиши|отправь|скажи).*(в вк|вконтакте|во вконтакте)|(в вк|вконтакте).*(напиши|отправь|скажи)', re.I)

def run(query: str) -> str:
    # ВАЖНО: run_custom_skills вызывает run() у ВСЕХ навыков на КАЖДЫЙ запрос.
    # Без этой проверки навык кликал по экрану и жал Enter при любой фразе («какая погода?»).
    if not TRIGGER.search(query):
        return None

    import pyautogui, pyperclip, pygetwindow as gw  # тяжёлые импорты — только когда навык реально нужен

    m = re.search(r'(?:напиши|отправь|скажи)\s*(?:в вк\s*|вконтакте\s*)?(?:[А-Яа-яA-Za-z\-]+\s*[А-Яа-яA-Za-z\-]*)\s*(?::\s*|текст\s*|сообщение\s*|что\s*)?(.+)', query, re.I)
    text = m.group(1).strip().strip('"') if m else query
    wins = [w for w in gw.getAllWindows() if any(k in w.title.lower() for k in ('opera', 'вконтакте', 'vk'))]
    if wins:
        win = wins[0]  # раньше обращались к списку: wins.isMinimized -> AttributeError
        try:
            if win.isMinimized:
                win.restore()
            win.activate()
        except Exception:
            pass
        time.sleep(0.8)
    w, h = pyautogui.size()
    pyautogui.click(w * 0.55, h * 0.93)
    time.sleep(0.3)
    pyperclip.copy(text)
    pyautogui.hotkey('ctrl', 'v')
    time.sleep(0.2)
    pyautogui.press('enter')
    return f'Отправил в открытый диалог ВК: {text}'
