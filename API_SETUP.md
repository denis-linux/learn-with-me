# Отдельный файл с API-настройками

Создайте `.env` копированием `.env.example`, если скрипт запуска ещё не сделал это.
Не называйте файл `.env.txt`. После правок остановите и запустите сервер заново.
Не добавляйте `.env` в Git или архивы. Настройки читаются сервером, не передаются
в клиентскую сборку. Никаких ранее присланных пользователем секретов здесь нет.

## GigaChat — основной вариант

| Переменная | Значение |
|---|---|
| AI_PROVIDER | gigachat |
| GIGACHAT_AUTH_KEY | Authorization Key из Studio, строка без префикса Basic |
| GIGACHAT_SCOPE | GIGACHAT_API_PERS для физлица; другой scope только по условиям вашего проекта |
| GIGACHAT_BASE_URL | https://api.giga.chat/v1 |
| GIGACHAT_MODEL | Доступная вашему проекту модель с изображениями; исходно GigaChat-2-Max |
| GIGACHAT_STRUCTURED | true; false отключает response_format, но сервер всё равно проверяет JSON |
| GIGACHAT_CA_BUNDLE | Необязательно: путь к PEM-файлу доверенных CA |
| AI_ACCESS_CODE | Необязательно локально; задайте для общего сервера с платным API |

`npm run check:api` проверяет OAuth и список моделей. Он не проверяет качество
математики или чтения фотографии. Ни ключ, ни полученный токен не выводятся.
Временный токен хранится в памяти сервера, обновляется перед истечением и после 401.

Ошибка сертификата: следуйте официальной инструкции
https://developers.sber.ru/docs/ru/gigachat/certificates . Сохраните официальный PEM
и укажите его абсолютный путь в GIGACHAT_CA_BUNDLE. Сервер добавит его к стандартным
доверенным CA. Не используйте NODE_TLS_REJECT_UNAUTHORIZED=0 и не отключайте проверку TLS.
Сертификаты и их доверие нужно настроить на вашем компьютере; приложение их не устанавливает.

Источники протокола:
- https://developers.sber.ru/docs/ru/gigachat/guides/working-with-files
- https://developers.sber.ru/docs/ru/gigachat/guides/structured-output
- https://developers.sber.ru/docs/ru/gigachat/models/main

## Другой vision API

```dotenv
AI_PROVIDER=openai
LLM_API_KEY=ваш_ключ
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-5.4
LLM_JSON_MODE=json_object
```

Поддерживается OpenAI-совместимый `/chat/completions` с изображением в `image_url`
(data URL). Для сервера без JSON mode используйте `LLM_JSON_MODE=plain`.
Для своей модели можно указать локальный совместимый сервер и пустой ключ,
например http://localhost:8000/v1; модель должна принимать изображения.
Совместимость с каждым сторонним сервером отдельно не проверена.

401 — проверьте ключ; 403/404 — доступ и имя модели; 429 — квота/лимиты.
Формат ответа не прошёл проверку — повторите запрос или выберите более подходящую модель.
Никаких запросов к модели при открытии страницы или при обычном рисовании нет.
