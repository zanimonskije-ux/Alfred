import mss
import mss.tools
import base64
import requests
from io import BytesIO
from PIL import Image, ImageGrab

GENERATE_URL = "http://localhost:11434/api/generate"

def get_screenshot_base64():
    try:
        with mss.mss() as sct:
            # Берем первый монитор
            monitor = sct.monitors[1]
            sct_img = sct.grab(monitor)
            img = Image.frombytes("RGB", sct_img.size, sct_img.bgra, "raw", "BGRX")
    except:
        # Резервный метод
        img = ImageGrab.grab()

    img = img.resize((1024, 1024))
    buffered = BytesIO()
    img.save(buffered, format="JPEG")
    return base64.b64encode(buffered.getvalue()).decode('utf-8')

def run(query):
    trigger_words = ["экран", "посмотри", "видишь", "что открыто", "ошибка на"]
    if not any(word in query.lower() for word in trigger_words):
        return None

    img_b64 = get_screenshot_base64()

    try:
        # Шаг 1: Описание на английском (moondream)
        res1 = requests.post(GENERATE_URL, json={
            "model": "moondream",
            "prompt": "Describe what is shown on this computer screen in 2 short sentences.",
            "images": [img_b64],
            "stream": False
        })
        desc_en = res1.json().get("response", "")

        # Шаг 2: Перевод на русский (qwen2.5-coder)
        res2 = requests.post(GENERATE_URL, json={
            "model": "qwen2.5-coder:7b",
            "prompt": f"Переведи на живой русский язык 1-2 предложениями: {desc_en}",
            "system": "Ты — помощник Альфред. Переводи кратко, без вступлений.",
            "stream": False
        })
        return res2.json().get("response", "Не удалось разобрать изображение.")

    except Exception as e:
        return f"Ошибка зрения: {e}"
