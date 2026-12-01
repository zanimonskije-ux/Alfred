import time, re, pyautogui, pyperclip, pygetwindow as gw

def run(query: str) -> str:
    m = re.search(r'(?:напиши|отправь|скажи)\s*(?:в вк\s*|вконтакте\s*)?(?:[А-Яа-яA-Za-z\-]+\s*[А-Яа-яA-Za-z\-]*)\s*(?::\s*|текст\s*|сообщение\s*|что\s*)?(.+)', query, re.I)
    text = m.group(1).strip().strip('"') if m else query
    wins = [w for w in gw.getAllWindows() if any(k in w.title.lower() for k in ('opera', 'вконтакте', 'vk'))]
    if wins:
        try:
            if wins.isMinimized: wins.restore()
            wins.activate()
        except Exception: pass
        time.sleep(0.8)
    w, h = pyautogui.size()
    pyautogui.click(w * 0.55, h * 0.93)
    time.sleep(0.3)
    pyperclip.copy(text)
    pyautogui.hotkey('ctrl', 'v')
    time.sleep(0.2)
    pyautogui.press('enter')
    return f'Отправил в открытый диалог ВК: {text}'
