# Публикация в интернете

Страница — **полностью статический сайт**: HTML, CSS, JS и звук считаются в браузере.
Сервер, база данных и постоянно включённый компьютер не нужны. После публикации
адрес работает круглосуточно, а ваш ПК может быть выключен.

Текущая публикация: <https://3djacket.github.io/monochord/>  
Репозиторий: <https://github.com/3dJacket/monochord>

Проект лежит в постоянной папке `E:\Install\Sound\Monochord\monochord` (не во временном
каталоге). Дальше описаны способы публикации с нуля и обновление через GitHub Pages.

## Сборка

```sh
npm ci          # один раз, по package-lock.json
npm run build   # создаёт dist/
npm run preview # локальная проверка production-сборки
```

На хостинг загружается только содержимое `dist/` (~140 КБ). Папки `src`, `tests`
и `node_modules` для работы сайта не нужны.

## Вариант 1 — Netlify Drop (самый быстрый)

1. Соберите проект: `npm run build`.
2. Откройте <https://app.netlify.com/drop>.
3. Перетащите папку `dist` в окно браузера.
4. Войдите или зарегистрируйтесь — иначе временный сайт будет удалён.
5. Получите адрес вида `https://имя.netlify.app`; имя меняется в настройках сайта.
6. Обновление: перетащите новую папку `dist` на страницу Deploys или подключите
   Git-репозиторий — тогда сайт будет пересобираться при каждом push.

Для Git-подключения в репозитории уже есть `netlify.toml`:

```toml
[build]
  command = "npm run build"
  publish = "dist"
```

## Вариант 2 — Cloudflare Pages

1. Загрузите проект в GitHub/GitLab.
2. <https://pages.cloudflare.com> → Create a project → Connect to Git.
3. Build command: `npm run build`, Build output directory: `dist`.
4. Framework preset: Vite (или None).

Бесплатный тариф, HTTPS и свой домен включены.

## Вариант 3 — Vercel

1. <https://vercel.com> → Add New Project → Import Git Repository.
2. Framework: Vite; Build Command: `npm run build`; Output Directory: `dist`.

## Вариант 4 — GitHub Pages

1. Создайте репозиторий и запушьте проект.
2. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Добавьте `.github/workflows/deploy.yml`:

```yaml
name: Deploy to GitHub Pages
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - uses: actions/configure-pages@v5
      - run: npm ci
      - run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

Адрес будет `https://<логин>.github.io/<репозиторий>/`. В `vite.config.js` уже стоит
`base: './'`, поэтому сайт работает и в подпапке, и в корне домена.

На бесплатном плане GitHub Pages доступен для **публичных** репозиториев; для
приватных нужен GitHub Pro/Team/Enterprise. Мягкие лимиты: сайт до 1 ГБ,
около 100 ГБ трафика в месяц и 10 сборок в час — этой странице (~140 КБ) хватает
с огромным запасом. Pages отдаёт только статику: PHP, Node-сервер и база данных
там не работают, но этому проекту они и не нужны.

## Свой домен

В панели хостинга добавьте домен и пропишите DNS-записи, которые он покажет
(обычно `CNAME` на адрес хостинга). HTTPS-сертификат выдаётся автоматически.
Сам домен покупается отдельно, если не устраивает бесплатный поддомен хостинга.

## Что важно знать

- **HTTPS обязателен для микрофона.** Калибровка деки через микрофон работает
  только на HTTPS или `localhost`; Netlify, Cloudflare, Vercel и GitHub Pages
  дают HTTPS сразу.
- **Звук включается кнопкой.** Браузеры не разрешают автозапуск аудио без жеста
  пользователя — кнопка «Включить звук» это и делает.
- **Настройки хранятся в браузере посетителя** (`localStorage`), а не на сервере.
  У каждого человека свой строй и корпус. Чтобы передать настройку, используйте
  «Сохранить проект» (JSON) и загрузку JSON в таблице.
- **Шрифты** подгружаются с Google Fonts. Если Google недоступен, страница
  останется рабочей, но покажет системные шрифты. При желании шрифты можно
  положить в `public/` и подключить локально — тогда внешних зависимостей не будет.
- **Обновления.** После `npm run build` и повторной публикации адрес не меняется;
  сохранённые настройки посетителей при этом остаются.
- **Временная ссылка без хостинга.** `npm run dev -- --host 0.0.0.0`, затем
  `cloudflared tunnel --url http://localhost:5173` (или ngrok). Ссылка живёт,
  пока включены компьютер и туннель — для постоянной работы нужен хостинг.

Бесплатных тарифов Netlify/Cloudflare/Vercel/GitHub Pages для этой страницы
достаточно с большим запасом.
