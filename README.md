# AI Code Lab

A desktop workspace for working with AI in a VS Code-style layout: agent chats, project files, a terminal, Git with
GitLab and GitHub servers, and search across your whole Claude Code history — in one window.

*Powered by earthliver.* **Free for personal and noncommercial use; for commercial use, write to
[earthliver@gmail.com](mailto:earthliver@gmail.com).** [Русский — ниже](#по-русски).

## What it does

- **Agents.** Claude Code (through the Claude Agent SDK) and Codex, with tools, permission cards, plan mode,
  subagents, rewind to a prompt, `!` shell commands and Remote Control.
- **Any model.** A Claude subscription or a Claude API key, Codex (any ChatGPT plan or an OpenAI key), OpenAI API,
  Grok, Kimi Code, and any OpenAI-compatible service — local (Ollama, vLLM, LM Studio) or in the cloud (DeepSeek,
  OpenRouter, Qwen, Gemini and others).
- **Files and preview.** Monaco editor, Markdown and HTML preview, Mermaid and PlantUML diagrams, PDF and images,
  "Ask AI about the selection", a file timeline of commits and AI sessions.
- **Git.** Changes and diffs, commit messages written by AI, branches and the history graph, GitLab and GitHub merge
  requests with review comments, chats in a separate git worktree.
- **History and statistics.** Full-text search across every Claude Code session on the machine (also those started
  in a terminal or VS Code), the agents and skills panels, cost and token statistics.
- **Five visual styles** with light and dark themes; the interface is in English and Russian.

Keys are stored encrypted by the operating system (DPAPI on Windows, the Keychain on macOS) and are never shown back
in the window. The app has no telemetry of its own.

## Install

- **Windows 10/11 (x64):** download `AI-Code-Lab-Setup-<version>.exe` from the Releases page and run it. It installs for
  the current user, no administrator rights needed. The installer is not code-signed, so SmartScreen may warn:
  More info → Run anyway. An MSI is also published.
- **macOS (Apple Silicon):** open `AI-Code-Lab-<version>-arm64.dmg` and drag the app to Applications. The app is
  ad-hoc signed, not notarized: on first launch use System Settings → Privacy & Security → Open Anyway, or run
  `xattr -dr com.apple.quarantine "/Applications/AI Code Lab.app"`.

Then open the gear → Accounts and Subscriptions and connect a model. The built-in guide (Help → User Guide) walks
through everything with screenshots.

> **A Claude subscription in this app is at your own risk.** Anthropic's rules say third-party apps must not offer
> claude.ai subscription sign-in without its approval, and AI Code Lab has no such approval. If you don't want to risk
> your account, use a Claude API key.

## Build from source

Node.js 24+, npm 11+, Git. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

```
npm ci
npm run dev        # development window
npm run check      # typecheck, tests, build, licenses, corporate-free check
npm run dist       # Windows installer (NSIS) in release/
```

## License

**Free for personal use and other noncommercial purposes** under the
[PolyForm Noncommercial License 1.0.0](LICENSE) (see also [NOTICE](NOTICE)). Commercial use — for example, in a
company's work, for paid services or inside a commercial product — needs a separate commercial license: write to
[earthliver@gmail.com](mailto:earthliver@gmail.com).

Third-party licenses ship with the app in `THIRD_PARTY_NOTICES.txt`. The Claude Agent SDK and the bundled Claude Code
executable are distributed under Anthropic's terms and are not covered by this license.

---

## По-русски

**AI Code Lab** — рабочее место для работы с ИИ в раскладке VS Code: чаты с агентами, файлы проекта, терминал, Git с
серверами GitLab и GitHub и поиск по всей истории Claude Code — в одном окне.

*Powered by earthliver.* **Бесплатно для личного и некоммерческого использования; для коммерческого — пишите на
[earthliver@gmail.com](mailto:earthliver@gmail.com).**

- **Агенты:** Claude Code (через Claude Agent SDK) и Codex — с инструментами, карточками разрешений, планом,
  субагентами, откатом к запросу, командами `!` и Remote Control.
- **Любые модели:** подписка Claude или ключ Claude API, Codex (любой план ChatGPT или ключ OpenAI), OpenAI API, Grok,
  Kimi Code и любой OpenAI-совместимый сервис — на своей машине (Ollama, vLLM, LM Studio) или в облаке (DeepSeek,
  OpenRouter, Qwen, Gemini и др.).
- **Файлы и превью**, «Спросить ИИ о выделенном», схемы Mermaid и PlantUML, «Хронология» файла.
- **Git:** диффы, сообщение коммита от ИИ, ветки и граф, запросы на слияние GitLab и GitHub с ревью, чат в отдельной
  ветке.
- **История и статистика:** поиск по всем сессиям Claude Code на этом компьютере, панели агента и скилов, стоимость и
  токены.
- Пять стилей оформления, светлая и тёмная тема, интерфейс на русском и английском.

**Установка.** Windows — `AI-Code-Lab-Setup-<версия>.exe` со страницы релизов (для текущего пользователя, без прав
администратора; установщик не подписан — «Подробнее» → «Выполнить в любом случае»). macOS (Apple Silicon) —
`AI-Code-Lab-<версия>-arm64.dmg`, при первом запуске — «Конфиденциальность и безопасность» → «Всё равно открыть».
Подробное руководство со снимками — в приложении: «Справка» → «Руководство».

> **Подписка Claude в этом приложении — на ваш риск.** По правилам Anthropic сторонние приложения без её одобрения не
> должны предлагать вход по подписке claude.ai, а у AI Code Lab такого одобрения нет. Не хотите рисковать учётной
> записью — работайте по ключу Claude API.

**Лицензия — [PolyForm Noncommercial 1.0.0](LICENSE): бесплатно для личного и некоммерческого использования.**
Для коммерческого использования — например, в работе компании, для платных услуг или внутри коммерческого продукта —
нужна отдельная коммерческая лицензия: пишите на [earthliver@gmail.com](mailto:earthliver@gmail.com). Claude Agent SDK
и Claude Code поставляются по условиям Anthropic и под эту лицензию не подпадают.
