import mss
import base64
import requests
from io import BytesIO
from PIL import Image, ImageGrab

GENERATE_URL = "http://localhost:11434/api/generate"


def _text_model():
    """Модель для перевода берём из настроек Альфреда. Раньше тут был жёстко прошит qwen2.5:7b: на 4 ГБ видеопамяти
    он вытеснял основную модель из памяти и каждый ответ после взгляда на экран тормозил на десятки секунд."""
    try:
        import agent_core
        return agent_core.load_config()["model"]
    except Exception:
        return "qwen2.5:3b"

def get_screenshot_base64():
    try:
        with mss.mss() as sct:
            # Берем первый монитор
            monitor = sct.monitors[1]
            sct_img = sct.grab(monitor)
            img = Image.frombytes("RGB", sct_img.size, sct_img.bgra, "raw", "BGRX")
    except Exception:
        # Резервный метод
        img = ImageGrab.grab()

    img = img.convert('RGB')
    img.thumbnail((1024, 1024))  # сохраняем пропорции, а не растягиваем в квадрат
    buffered = BytesIO()
    img.save(buffered, format="JPEG")
    return base64.b64encode(buffered.getvalue()).decode('utf-8')

def run(query):
    trigger_words = ["на экране", "посмотри на экран", "что у меня открыто", "что открыто", "видишь ли", "что ты видишь", "ошибка на экране"]
    if not any(word in query.lower() for word in trigger_words):
        return None

    img_b64 = get_screenshot_base64()

    try:
        # Шаг 1: Описание на английском (moondream)
        res1 = requests.post(GENERATE_URL, json={
            "model": "moondream",
            "prompt": "Describe what is shown on this computer screen in 2 short sentences.",
            "images": [img_b64],
            "stream": False,
            "keep_alive": "10s"  # moondream выгружается сразу — освобождаем видеопамять для основной модели
        }, timeout=120)
        desc_en = res1.json().get("response", "").strip()
        if not desc_en:
            return "Не удалось разобрать изображение: модель moondream ничего не вернула."

        # Шаг 2: Перевод на русский (qwen2.5-coder)
        res2 = requests.post(GENERATE_URL, json={
            "model": _text_model(),
            "prompt": f"Переведи на живой русский язык 1-2 предложениями: {desc_en}",
            "system": "Ты — помощник Альфред. Переводи кратко, без вступлений.",
            "stream": False
        }, timeout=120)
        return res2.json().get("response", "Не удалось разобрать изображение.")

    except Exception as e:
        return f"Ошибка зрения: {e}"
