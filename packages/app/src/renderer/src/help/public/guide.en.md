# User Guide

AI Code Lab is a workspace for working with AI in a VS Code-style layout. It brings together agent chats, project files, Git with GitLab and GitHub servers, and search across your session history.

AI Code Lab is free for personal and noncommercial use (PolyForm Noncommercial License 1.0.0). Commercial use needs a separate license: write to earthliver@gmail.com.

This guide shows how to use all of it, step by step, with screenshots. The screenshots use the Modern style with the dark theme. Click a screenshot to see it full size. For what changed in recent versions, see Help → [What's New](whats-new.en.md).

> Some screenshots show the agent on a Claude API key; with a Claude subscription sign-in the window looks the same.

## Getting started

### Installing and updating

1. Download the installer `AI-Code-Lab-Setup-<version>.exe` from the releases page on GitHub and run it. The app installs for the current user, no administrator rights needed. Shortcuts appear in the Start menu and on the desktop.
2. The installer is not signed. If Windows shows "Windows protected your PC", click "More info" → "Run anyway".
3. To build from source: `npm run pack`, then `scripts\install-local.ps1` (see `CONTRIBUTING.md` in the repository).

To update, close the app and install the new version over the old one. Settings, keys and history are stored separately and stay. After an update, the app shows a notification with a link to What's New.

#### On a Mac (Apple Silicon)

1. Open `AI-Code-Lab-<version>-arm64.dmg` (from the releases page, or built with `npm run dist:mac`) and drag the app to Applications. You need a Mac with Apple Silicon (M1 or later). Building from source is described in `CONTRIBUTING.md` in the repository.
2. The app is not signed by Apple, so on first launch macOS says it cannot verify the developer. Open System Settings → Privacy & Security and click "Open Anyway" for AI Code Lab at the bottom. Or run one command in Terminal: `xattr -dr com.apple.quarantine "/Applications/AI Code Lab.app"`.
3. The app keeps keys and sign-ins in the Keychain. The first time you save one, macOS asks for access to the "AI Code Lab Safe Storage" item: click "Always Allow". After an update the question may come back: an unsigned build gets a new signature every time.
4. Keyboard shortcuts are the same as in VS Code for Mac: ⌘ (Cmd) instead of Ctrl. This guide writes them for Windows: Ctrl+Shift+P on a Mac is ⇧⌘P. Menus and tooltips on a Mac show the keys as symbols.
5. The red button hides the window: the app stays in the Dock, and clicking its icon brings the window back. Quit with ⌘Q. To update, quit the app and drag the new version to Applications, replacing the old one.

Not available on a Mac yet: additional Claude sign-ins (the main Claude Code sign-in works) and polling the 5-hour / 7-day subscription limits (limits arrive with the agent's replies).

### Connect a model

Open the gear at the end of the icon row → Accounts and Subscriptions.

- **Claude (subscription)**: the Claude Code agent under your sign-in: CLAUDE.md, skills, MCP servers, tools with permissions. If you have already signed in to Claude Code on this computer, the main sign-in is picked up by itself; click Check. If not, Sign In to Claude Code on its card opens a terminal tab where Claude Code signs you in; then click Check again. For more Claude accounts use Add → Sign In by link; each has its own sign-in in a separate folder.
- **Claude API**: paste the key and click Check. The "Allow the Claude Code agent on this key" checkbox turns on an agent with tools. The agent reads and edits files in the project folder, runs commands, and asks permission for its actions. Without the checkbox, the key gives a plain chat.
- **OpenAI API**: a chat without tools.
- **OpenAI-compatible service**: any server with an OpenAI-style API, on this machine (Ollama, vLLM, LM Studio) or in the cloud (DeepSeek, OpenRouter, Qwen, Gemini and others). Enter the address up to `/v1` and a key if needed. Addresses on this machine and on a private network are reached directly, cloud services through the proxy from Network; plain http works only for your own machine and a private network.
- **Codex**: an OpenAI agent under your usual Codex sign-in, see [Codex](#codex).
- **Grok (subscription)**: a SuperGrok sign-in with a device code. It is a chat: no tools, files or working folder.
- **Kimi Code (subscription)**: create the key in the Kimi Code console (kimi.com/code/console). The app runs Claude Code with the Kimi address and one Kimi model for every role, subagents included. The address (international api.kimi.ai or Chinese api.kimi.com) is chosen on the card. Check sends one short request through Claude Code. Under the Kimi Code rules the key is for interactive work, not for automated runs. The remaining quota is in the Kimi Code console.

![Claude API account: key saved, agent allowed](img/en/accounts-key.png)

Keys are encrypted by the system: DPAPI on Windows, the Keychain on macOS. They are never shown back in the window: you only see the start and end of the key.

> **A Claude subscription in this app is at your own risk.** Anthropic's rules say third-party apps must not offer claude.ai subscription sign-in without its approval, and AI Code Lab has no such approval. The account is yours: if you don't want to risk it, work with a Claude API key.

If models are unavailable, the same tab has Check Network and Proxy Settings. By default the proxy comes from `HTTPS_PROXY`, and without it the Windows system proxy is used.

### Open a project folder

File → Open Folder…, or the button on the Welcome page. The folder becomes a workspace: the window layout and open tabs are remembered separately for each workspace. Recent workspaces are on the Welcome page and in the command palette.

## The window

![Parts of the window](img/en/overview.png)

1. **Menu.** Next to it is the search box: a click opens quick navigation to a file or a tab.
2. **Section icons:** Explorer, Chats and History, Git, Skills. The gear on the right opens a menu: accounts, settings, shortcuts, style, theme and language.
3. **Side panel of the selected section.** Shown here: Chats, with open chats, past sessions by project, and the prompt feed.
4. **Tabs.** You can drag them, split the window into groups, pin tabs (like in Chrome) and collect them into colored groups. All of this is in the tab's context menu.
5. **Chat header:** account, folder, model, effort, permission mode and Instruction.
6. **Chat feed.** To its left is the Prompts rail: a click opens the outline, and a click on a row jumps to that prompt. Open or collapsed, it stays that way in other tabs and after a restart.
7. **Input box.**
8. **Status bar:** Git branch, pipeline, the model, context and limits of the tab's chat (click for [statistics](#statistics)), today's spend, notifications.

The command palette is **Ctrl+Shift+P** or **F1**. It lists everything the app can do, with keyboard shortcuts.

To learn what a button or a menu item does, hover over it: rest the pointer for a third of a second and a hint appears. From the keyboard, it appears for the focused element.

## Chatting with the agent

### New chat

New Chat in the Chats panel, or **Ctrl+Alt+N**. Next to the button are four more:

- chat in another folder;
- chat with a chosen account;
- [chat in a separate branch](#chat-in-a-separate-branch);
- terminal.

The agent works in the chat folder. You can change the folder by clicking it in the header until you send the first message.

![Chat header](img/en/chat-header.png)

The header, left to right:

- the account and its AI policy label;
- the chat folder;
- the model;
- effort: how much the model thinks before answering;
- the permission mode;
- the [Instruction](#chat-instruction) button.

Below them: the agent state, how full the context is, and the chat cost since the tab was opened.

Main permission modes:

- Ask: every file change and every command waits for your approval;
- Accept Edits: the agent edits files on its own and asks before commands;
- Plan: the agent first proposes a plan and changes nothing until you approve it.

### The feed

The feed shows what the agent is doing:

- its thoughts, collapsed; click to expand;
- tool cards: file reads, edits with a diff, commands with output, searches;
- the answer;
- the time and cost under each turn.

Edit cards can be expanded: added lines are green, removed lines are red.

A file link in a reply opens on click: a relative one from the chat folder, a full path as it is, and one with a line number (`file.ts#L42` or `file.ts:42`) right at that line. What the app can show opens in a tab; Word and Excel documents and archives open in an external program. You can change this in Settings → Chat → File links in replies. Right-click a link for both ways, Open With, revealing the file in the Explorer panel and in Windows Explorer, and copying the path. Where a link really points is shown in its hint and in the first line of the menu. A document with macros, a script, a file outside the workspace or a program is opened by an external program only after a question. Word, Excel and PowerPoint documents from a link also ask first by default: such a document can fetch an external template from the network on its own. You can keep the question for untrusted folders only or turn it off: Settings → Chat → Office documents from links.

![Feed: prompt, file edit with a diff, command and turn summary](img/en/chat-feed.png)

While the agent is working, a small animal runs at the bottom of the feed: a cat, a capybara, a hedgehog and others. When the agent is waiting for you, the animal sits. Stop interrupts the turn.

### Permissions

In Ask mode, the agent shows a card before an edit or a command:

- Allow: once;
- For This Session: while this chat is open;
- Always…: the rule is saved to the project settings; before saving, the app shows which rule and where;
- Deny…: you can add a note for the agent.

![The agent asks permission to run a command](img/en/chat-permission.png)

Always does not save rules that are too broad (any command, all files). For the first fraction of a second the buttons are inactive, so a stray Enter cannot approve anything.

### The input box

- While the cursor is elsewhere and the box is empty, it is collapsed: two lines without the row of buttons. Click the box or start typing and the buttons appear. While the agent is working, Stop stays in the collapsed box. In a new chat the cursor is in the box right away.
- **Enter** sends, **Shift+Enter** adds a new line. You can paste an image from the clipboard.
- **@** mentions a file from the chat folder.
- **/** lists commands and skills with descriptions and search. The chosen command goes to the start of the box, and the text you type after it becomes its arguments.
- **Buttons at the input box**: by default **Handoff** (the agent writes a task summary to `HANDOFF.md` for the next session) and **Compact** (condense the history into a summary when the context fills up; the pie on the button shows how full it is). The set is configurable, see [Input box buttons](#input-box-buttons).
- **!command**: a PowerShell command in the chat folder, without the model. Its output appears in the feed, and the agent sees it with your next message.
- **Clock**: [send later](#send-later).

### Input box buttons

The input box can have up to four buttons of your own. To configure them, use the gear next to the buttons, right-click any of them → Configure Buttons…, Settings → Chat → Input box buttons, or the Command Palette → Input Box Buttons: Configure….

![An own button Go on: one of 100 icons, a request text, on click through a dialog](img/en/quick-buttons.png)

Each button has:

- **a title** of up to 24 characters;
- **an icon**, one of 100: codicon icons, the Handoff hand and the pie that fills up as the context is used, like the one on Compact;
- **an action**:
  - **an agent skill or command**, for example `handoff`, `compact` or a skill of your own; you can add a fixed addition after the command. Such buttons show up only in a chat with the agent and only if it knows the command;
  - **a request text**, for example "Continue from where you stopped";
  - **an app action**: any command from the palette, such as a new chat, Explain Changes and others;
- **on click**:
  - **right away**: the command or request goes without questions;
  - **through a dialog**, as Handoff and Compact did: for a command, a dialog with a "what to add" field; for a request, the text to edit before sending; for an action, a "run it?" question. You can set your own dialog title and question.

Request texts and app actions work in any chat; skills and commands work in a chat with the agent. The buttons do not touch what you have typed in the input box; while the agent is busy, the command waits in the queue. Restore Defaults brings back Handoff and Compact.

### Badges on tabs

On the chat tab and in the Open Chats list:

- **yellow "!"**: the agent is waiting for you: a permission, an answer to a question, or plan approval. The tab tooltip says what exactly;
- **red "!"**: the turn ended with an error;
- **green dot**: the agent answered and you haven't opened the tab since. The dot goes out when you open it.

![Tabs: "answered, unread" and "waiting for permission"](img/en/chat-tabs.png)

![Open Chats in the Chats panel](img/en/chats-open.png)

If the agent is waiting and the window is minimized or behind other windows, the app's taskbar button flashes and a Windows notification appears. Clicking the notification opens that chat.

### Rewind to a prompt

If the agent did the wrong thing, you can return the files to how they were before any of your prompts. Hover over a prompt in the feed: a ↶ icon appears in its corner.

![Rewind icon in the corner of a prompt](img/en/chat-rewind.png)

First the app shows which files and how many lines will be restored. Then it offers a choice:

- **Rewind files**: the conversation stays, the files are restored;
- **Files and conversation (fork)**: the files are restored, and a new tab opens with the history up to that prompt and its text in the input box. You can edit the prompt and send it again;
- **Cancel**.

Only the agent's own edits are rewound. Commands, git and your manual edits stay as they are. The agent is told about the rewind with your next message. Rewind works when the agent is not in the middle of a turn. In the transcript of a past session, the same button is in the prompt's action row.

### Send later

Type a message and click the clock next to Send.

![Send later menu](img/en/chat-schedule-menu.png)

Options:

- in 30 minutes, 1 hour or 3 hours;
- tomorrow at 9:00;
- At a set time…, for example `18:30`;
- after the subscription limit resets, with the exact time.

A bar with the send time appears above the input box. It also has Send now and Do not send; the latter puts the text back in the input box.

![The message waits for its time](img/en/chat-scheduled.png)

A scheduled message survives an app restart. If the app was closed at the send time, the message is not sent on its own: the bar offers to send it manually.

If a turn stopped because the subscription limit ran out, the error in the feed has a "Continue after the reset" button. It schedules "Continue from where you stopped." for the reset time.

### Chat instruction

The Instruction button in the header sets your own instruction for the agent, for this chat only. For example: "keep answers short", "add a test to every code change", "write comments in English". Enter adds a new line; Ctrl+Enter or OK saves.

![This chat's instruction](img/en/chat-instruction.png)

While an instruction is set, the button is highlighted. In a new chat the instruction becomes part of the system prompt. In a chat already in progress it goes to the agent with your next message. To remove the instruction, clear the text.

### Workspace defaults

If a project needs a different model, effort or permission mode, set them up in one chat. Then choose "Use this chat's model, effort and mode as the workspace default" in the command palette. New chats in this workspace will open with them.

![The command in the palette](img/en/chat-defaults.png)

You can view and reset the defaults in Settings → Chat. The general defaults for all workspaces and the cost question threshold are there too.

![Settings → Chat](img/en/settings-chat.png)

### Question before an expensive message

If a chat on an API key has cost more than the threshold, the app asks before the next message whether to send it. The cost counts from when the tab was opened. The question repeats at each next step: $1, $2 and so on. The threshold is set in Settings → Chat. By default it is off (0).

![Cost question before sending](img/en/chat-budget.png)

Cancel keeps your text in the input box.

There is also a subscription limit threshold: if the 5-hour or 7-day window is 90 % full or more, the app asks whether to send the message. Once it has asked, it doesn't ask again until the window resets. This threshold is also in Settings → Chat.

### Today's spend

The status bar shows "today $…": how much the app's chats cost today at API prices. The tooltip shows the last 7 days.

![Today's spend in the status bar](img/en/chat-spend.png)

For API keys this is money charged; for the subscription it is an estimate, nothing is charged to the subscription. Sessions started from a terminal or VS Code are not counted.

### Chat in a separate branch

To let the agent experiment without touching your working copy, open a chat in a separate branch: click the branch icon in the Chats panel or choose "New chat in a separate branch (git worktree)…" in the palette. The app suggests a name for the new branch.

![Branch name for the new chat](img/en/chat-worktree-dialog.png)

The branch starts from the current one. A separate folder `<repository>.worktrees\<branch>` appears next to the repository: the agent works there, and your main folder stays as it was. The folder is trusted the same way as the repository.

![A branch chat in Open Chats](img/en/chat-worktree.png)

This folder is not in the Git panel: commits there are made by the agent or by a terminal opened in that folder. When you close the chat, the app asks what to do with the folder:

- Keep;
- Delete the folder, keep the branch;
- Delete the folder and the branch.

You cannot lose uncommitted changes: if there are any, git refuses. The branch is deleted only if it has already been merged.

### Codex

Codex is an OpenAI agent with tools: it reads and edits files in the chat folder and runs commands. The app works with it under **your usual Codex sign-in** (the `~\.codex` folder). The app neither reads nor changes the sign-in, it only runs the Codex CLI.

- **Connect.** You need the Codex CLI installed (`npm i -g @openai/codex`) and signed in: `codex login` in a terminal. Then Accounts and Subscriptions → ChatGPT (Codex) → Add. The app clicks Check itself: the card shows the email, the workspace, the plan and the Codex models.
- **Any Codex sign-in will do:** a ChatGPT plan (Plus, Pro, Business and others) or an OpenAI key.
- **New chat.** New Chat with Account… → your Codex account. The model and the effort are chosen in the header, as for Claude.
- **Permission modes:**
  - Ask: Codex only reads and asks with a card before every write;
  - Accept Edits: it writes in the chat folder on its own and asks before going outside it;
  - Auto: Codex's own auto-review handles the approvals.

  Codex has no Plan mode.
- **The approval card:** Allow is once, In This Session allows such actions until the session ends, Deny….
- **Codex subscription limits** (5 hours and a week) are in the header of that chat and in the limits line at the bottom while its tab is open.
- **History.** Codex chats are in Chats and found by search; Continue resumes the same Codex conversation.

### Remote Control: continue from your phone

Remote Control lets you drive Claude Code on this computer from the Claude app on your phone or from claude.ai/code in a browser. The app's chats run through the Agent SDK, which does not support Remote Control, so the app starts Claude Code itself in a terminal tab. A Claude subscription sign-in is needed.

There are two modes:

- **This chat from your phone.** Use the **Remote** button in the chat header, the `/remote-control` (or `/rc`) command in the input box, or the palette → Remote Control: Continue This Chat from the Phone. The app stops the chat process and opens the same session in Claude Code with Remote Control in a terminal tab. The session shows up in claude.ai/code and in the Claude app under the chat title. While Remote Control runs, you cannot write to this chat in the app: a bar above the input box shows the Show the Terminal and Stop Remote Control buttons. Once you stop Remote Control or close the terminal tab, the chat goes on in the app again.
- **Server in a folder.** Use the palette → Remote Control: Server in a Folder…. `claude remote-control` starts in the folder you pick: new sessions opened from your phone or claude.ai/code run here, in this folder. Space in the terminal tab shows a QR code for the phone; Ctrl+C or closing the tab stops the server.

On the first run Claude Code asks whether to trust the folder (`[y/N]`: answer `y` and Enter) and asks to enable Remote Control (`(y/n)`: a single `y` key, no Enter). After the app restarts, Remote Control does not come back on its own: for the server, Enter in the tab starts it again, and the chat goes on in the app.

## Files and preview

- **Explorer**: the workspace tree. Right-click for New File…, a new folder, Rename…, Open Terminal Here, Reveal in File Explorer.
- **Ctrl+P**: quickly open a file by name.
- **Editor**: Monaco, as in VS Code. A file's encoding and line endings are kept as they were.
- **Markdown and HTML** open as a preview. The Preview / Source switch is in the bar above the file.
- **Mermaid and PlantUML diagrams** are drawn right in the window, in a chat answer and in the Markdown preview. Under a diagram, Code shows its text and Copy Code copies it, so you can paste the diagram into a document. Both are drawn on this computer: the diagram text goes nowhere. If the code has an error, the code stays and the reason shows under it.
- **Timeline** at the bottom of the Explorer: the history of the open file, both Git commits and AI sessions that changed it. A commit opens its changes, a session opens its transcript.

### Pick an element in the HTML preview

To ask the agent to fix a specific block on a page, click "Pick element" in the bar above the HTML preview. Hovering highlights elements. A click sends a description of the element (its selector, text and the start of its markup) to the input box of an open chat. Add what to do and send.

![Pick element: hovering highlights a table cell](img/en/html-pick.png)

If several chats are open, the app asks which one. If none are open, the text goes to the clipboard. Click the button again to leave pick mode.

The preview page runs in an isolated sandbox: it sees only its own file's folder and cannot read other files on disk. External addresses load only with the External Resources checkbox.

### Ask AI about the selection

Select text in a file (code, Markdown, a specification, plain text) and ask AI to work on exactly that fragment. It works in the editor, in the Markdown preview, on the right side of a diff, in a tab of a file from the Git server and in a chat or transcript feed. This is a module: if you don't need it, turn it off in Settings → Modules.

- **Ctrl+I** opens the request menu.
- **Right-click** → Ask AI About the Selection…. Right below it is the **quick menu**: the requests of the General section (by default Explain, Improve the wording, Shorten and simplify, Translate RU ↔ EN). This works in the editor, the Markdown preview, a diff and a chat.
- **The "Ask AI" button** appears above the selection. To hide it, see Settings → Ask AI about the selection.

![Specification lines selected, Ctrl+I opens the request menu](img/en/selection-ai.png)

Choose a request, then where to send it: an open chat or a new chat with the agent in the file's folder. The request text appears in the input box: the task, the file path, the line numbers and the fragment itself. Add to it if needed and send it; the request is never sent on its own.

| Request | What you get |
|---|---|
| Explain | what the text says or what the code does |
| Improve the wording, Shorten and simplify | an edit: the agent changes only the selected lines |
| Translate RU ↔ EN | a translation with consistent terms |
| Review the requirement | issues with line numbers: completeness, clarity, testability, contradictions |
| Questions for the customer | what is undefined and what can be read in different ways |
| Acceptance criteria (Given / When / Then) | the main flow, alternatives and errors |
| Test cases | a table: steps, expected result; positive, negative, boundary |
| Rewrite as a user story or use case | a story with criteria or a scenario with flows |
| Mermaid diagram | a sequence, flowchart or state diagram, drawn right in the chat |
| PlantUML diagram | the same in PlantUML: a sequence, activity, state, component or class diagram, also drawn in the chat |
| Fields and validation table | fields, types, required, validation rules |
| Check against the rest of the document | contradictions with other sections; agent only, since it reads the whole file |
| Custom Request… | any task in your own words |

How it works:

- **The agent** sees the folder's files: it gets the path and the lines and edits only them. If the file has unsaved changes, the app offers to save it before the edit.
- **A chat on an API key or with a local model** does not see files: the fragment goes as text, and the corrected version comes back as the answer.
- **In the Markdown preview** the source lines of the blocks you selected in are sent, plus exactly what you selected.
- **A Git version** in a diff is not edited: the answer comes to the chat.
- **A file from the Git server** (Files on the server, no clone) is not on this computer: even an agent gets only the fragment with its branch or commit, and an edit comes back as an answer in the chat. Check against the rest of the document is not offered here.
- **In a chat or transcript feed**, select part of an answer or of your own request. By default the request goes into the input box of the same chat (This chat); you can pick a new chat with the agent or another open chat instead. Whole paragraphs or a whole table of an answer are sent as their Markdown source, part of a paragraph as exactly the selected words. Requests with a file mask and Check against the rest of the document are not offered here: the fragment has no file.

#### The requests editor

You can tailor the menu to yourself: the sections, their order and the items. There is a separate Requests for the Selection tab for that. There are three ways to open it:

- in the Ctrl+I menu, the last item Manage Requests…;
- Settings → Ask AI about the selection → Open the Requests Editor;
- the Command Palette → Requests for the Selection: Manage….

On the left is the menu by section; on the right is the form of the selected section or request: the title, the task text, the file masks and the "Agent edits the file" checkbox. The app adds the fragment, the file path and the line numbers to the task itself.

![The requests editor: an own section FS analysis on top, a request with the *.md mask, Translate among the built-in requests not in the menu](img/en/selection-prompts.png)

**Sections.**

- "New section" above the list adds a section.
- Clicking a section heading opens its form: rename it, move it with the arrows, add a request to it or delete it entirely.
- A section shows up in the menu once it has at least one request.
- The original sections (Mine, General, For specifications) can be renamed and deleted too.
- **General is also the quick menu** (the lightning icon at its heading): a request moved into this section shows up in the right-click menu over a selection straight away. This stays so after the section is renamed; delete it and the right-click menu keeps only Ask AI About the Selection….

**Requests.**

- "New request" adds a request to the selected section: fill in the form and press Add.
- The arrows in the form change the order. At the edge of a section a request moves into the next section, and the Section field moves it to any other one.
- Requests and sections can also be dragged with the mouse: a request onto another request or onto a section heading, a section onto another section heading.

**Built-in requests.**

- A built-in request can be rewritten: change the title or the text and press Save. The request keeps its place and is marked "changed", and Restore the Original undoes the change.
- Until you change a built-in request, its text follows the window language and is updated with the app.
- Remove from the Menu moves a built-in request to the "Built-in, not in the menu" group at the bottom of the list. Built-in requests from a deleted section go there too. Back to the Menu puts a request back into its original section or into the one you pick.

**File masks**, separated by commas, limit where a request shows up in the menu. `*.md` matches the name in any folder, `specs/**` the path from the project folder root. Empty means all files.

The editor does not lose an unsaved change: when you move to another item, it asks whether to save it.

#### Export, import and the default menu

The buttons above the form:

- **Export…** saves the whole menu (sections, your own requests and changes to built-in ones) to a JSON file. This is how you move the menu to another computer or hand it to a colleague.
- **Import…** reads such a file or a team requests file `.efpat/prompts.json`, which becomes one section. After you pick the file, the app asks how to apply it:
  - **Add** adds the sections and requests that are missing. A section with the same title is topped up, repeats are skipped, and what is already there stays as it is.
  - **Replace** makes the menu exactly what is in the file.
- **Restore Defaults** returns the default menu: your own sections and requests are deleted, changes to built-in requests are undone. Before that you can press Export First… to save the current menu to a file. Team requests from the project folder do not change.

#### Team requests

Shared team requests live in the `.efpat/prompts.json` file in the project folder. Everyone who opens the folder sees it, and changes travel through Git together with the specifications. In the menu these requests come first, in the "Team (project folder)" group.

In the requests editor the "Team: <folder>" group shows the file read-only: you edit it as a regular file with the Open File button. If there is no file, clicking "No requests file: create one with an example" creates it. The ⟳ button reloads the file after you edit it.

```json
{
  "version": 1,
  "prompts": [
    { "title": "Check against the FS checklist", "text": "Check the fragment against our checklist...", "edits": false, "files": "specs/**" }
  ]
}
```

Team requests are read only from a **trusted** folder; otherwise any downloaded repository could slip in its own tasks. In an untrusted folder the menu shows "Project requests not loaded: the folder is not trusted"; clicking it offers to trust the folder. If the file has an error, the menu shows a line with the reason, and clicking it opens the file.

### Explain changes

A version comparison tab (changes from the Git panel, the Timeline, a merge request, or disk ↔ editor) has an Explain Changes button above the diff on the right. It sends the diff hunks to AI together with the version labels:

- **What changed in the requirements**: what was added, changed and removed by meaning, what it affects and which questions it raises;
- **Summary of changes for the customer**: business language, a "was → now" list;
- **Check the changes for contradictions and gaps**: with line references;
- **Custom Request…**

The rest works as for a selection: you choose a chat, the text appears in the input box, and you send it. A very long diff goes as its first hunks, and the app gives the agent a `git diff` command so it can see the rest itself.

## History and search

All sessions, whether from the app, a terminal or VS Code, go into one index. Open search with **Ctrl+Shift+F**, with the button to the right of the search box at the top of the window, or type `#` in the palette.

![History search](img/en/history-search.png)

| Query | Finds |
|---|---|
| `report` | word forms too: "report", "reports", "reporting" |
| `"exact phrase"`, `pre*` | a phrase, words with a prefix |
| `-word` | without this word |
| `a OR b` | either word |
| `in:prompt`, `in:answer`, `in:tool` | only in prompts, answers, tools |
| `file:report`, `cmd:npm`, `model:opus`, `project:sales` | by file, command, model, project |
| `after:2026-10-01`, `date:week`, `is:error` | by date, with an error |

Filters by message kind, project, month and model are on the left; the preview is on the right. A double click opens the transcript.

**A past session in the Chats panel** opens on click as a regular chat tab: the earlier conversation is in the feed, and a new message continues the session. A single click gives a preview tab, which the next one replaces until you send a message. A double click opens a permanent tab.

You get the transcript instead of a chat if VS Code or a terminal is running the session right now, or if the session cannot be continued. The Open Transcript item in the session's context menu opens the transcript of any session.

In a transcript you can:

- continue the session right under the history;
- fork from any prompt;
- star it;
- rename it;
- export it to Markdown.

## Statistics

How much work with AI costs and where it goes: cost, tokens, prompts and sessions by day, week and month. Open it **by clicking the limits line** at the bottom of the window, from the Command Palette (Statistics) or from the gear menu.

![Statistics: period totals and cost by model family](img/en/stats.png)

- **Cost is an estimate at API prices**: what the same work would cost with a key. For Claude subscriptions it is not a bill. Codex, Grok and local models have no price list, so they show tokens only, counted separately in the totals as "not priced".
- **Period and step**: 7, 30 or 90 days, a year, all time; by day, week or month. Days follow your time zone. The period, step, measure and split are remembered for next time; the default is 30 days.
- **Measure**: cost, tokens, prompts or sessions. Cost and tokens can be split by model family or by source: terminal, VS Code, AI Code Lab, API key chats, Codex, Grok.
- **Breakdowns**: models, sources, projects, accounts, tools (with the error share) and the "When you work" map of prompts by day of the week and hour. Click a bar to filter by it; Filter… adds a filter from a list, and the cross on a filter removes it.
- **The most expensive sessions** of the period: click one to open it.
- Every chart has an "As a table" view: the icon in the top right corner.

The data comes from the history: Claude Code sessions (including additional Claude accounts), and app chats. After an app update the history is rebuilt once; while it is being indexed, the statistics are incomplete.

## Git

### The Git panel

The Git panel shows all repositories in the workspace: changes, the index, and one commit form for the active repository.

- **✨** writes the commit message from the diff.
- **Ctrl+Enter** commits.
- The branch and the ↓↑ counters are in the status bar. Fetch, pull and push always ask for confirmation.
- History shows the branch graph.
- A file diff opens in a tab; the [Explain Changes](#explain-changes) button tells what changed by meaning.

![Git panel: the agent's edits and a commit message](img/en/git-panel.png)

If the agent edited files, a hint offers to commit them after its turn. A commit is made only with your button.

**Search, order and filter.** With several repositories, a Find a repository box sits above the list. It searches names, paths, branches and server addresses; with several words, all of them must match. Esc clears the box.

- **The order button:**
  - Changed first, the default;
  - By last change, by the last commit or uncommitted edit, whichever is newer; the time shows in the repository row;
  - By name;
  - By source, in groups: local repositories first, then servers.
- **The filter button.** Source: local or a server such as gitlab.com. How recent: changed in the last day, 7 or 30 days, or only with uncommitted changes. While a filter is on, the button is highlighted and the list says Showing N of M.
- The order and the filter are remembered for the workspace, the search until the app closes.

### GitLab and GitHub servers

Connect a server in Accounts → Git servers with a personal token: for GitLab, the `api` scope (`read_api` is enough for viewing only); for GitHub, `repo`. Then the repository in the Git panel gets an "external · host" label. It opens the project tab:

- merge requests;
- branches with comparison;
- commits and who pushed what;
- pipelines with jobs.

To browse project files without downloading: Open Project on Server… → Files. To download a project: Clone Repository…. A clone is marked untrusted until you trust the folder, so hooks and settings of someone else's project do not run on their own.

### Review: comments into the chat

In a merge request tab, under Discussion, check the comments the agent should take into account and click "To chat…". The selection goes to the input box of an open chat. Line comments come with the piece of the diff around the line.

![Two comments selected, then "To chat…"](img/en/forge-review.png)

### Line comment

In the request's Files tab, hover over a diff line: a comment button appears by the line number.

![Comment button on a diff line](img/en/forge-line.png)

Write the text (Markdown) and click OK. The sending needs one more confirmation in a Windows dialog. If commits were added to the branch in the meantime, the comment is not sent, because the lines may have moved: refresh the request and try again.

![Comment text](img/en/forge-line-dialog.png)

Merge… also works only after a confirmation in a Windows dialog, and only if the branch hasn't changed since you looked at it.

## Modules

Parts of the app that you can turn off if you don't need them: Settings → Modules. Each module has a checkbox, a description and Module settings.

| Module | What it gives | Turning it off |
|---|---|---|
| Limits line | the model, context and limits of the tab's chat at the bottom of the window, today's spend | at once |
| Ask AI about the selection | Ctrl+I, the context menu and the button above the selection, Explain Changes in a diff | at once; your requests are kept |
| Statistics | the tab with charts | at once |

A tab of a turned-off module left from last time shows "The module is off" and a Turn on button.

**The limits line** shows the chat of the open tab, and on a file tab the last chat:

- **Claude (main sign-in)**: the model and context by your template, the 5-hour and 7-day limits;
- **an additional Claude account**: the limits of that account;
- **Codex**: the model, context and Codex limits for 5 hours and a week;
- **Grok**: the model and the tab's cost (an estimate); Grok does not report limits;
- **API keys**: the tab's cost, with today's spend next to it;
- **a local model**: the model only.

The highlight thresholds are in Settings → Status Bar. Clicking the line opens Statistics filtered by the tab's provider.

## Settings and appearance

- **Style and theme**: gear → Style… and Color Theme…. Five styles (Modern, Dossier, Lab Journal, Flask, Console), each with a light and a dark variant.
- **Interface language**: Russian or English, applied after a restart.
- **Interface Font Size**: Settings → Appearance. To scale the whole window, use Ctrl+= and Ctrl+-.
- **Chat Tab Icon**: Settings → Appearance. By default it is the model letter (O for Opus, S for Sonnet, H for Haiku, F for Fable). You can switch to the provider mark in its color (the Claude mark, as on the Claude Code extension tab in VS Code), the same mark in a single color, the tool mark (Claude Code, Codex) or the plain tab icon. Whichever you choose, the icon tooltip names the model that answers.
- **The Settings tab** opens with its sections collapsed: click a heading to expand a section, or Expand All at the top to expand them all. Links to settings from elsewhere (for example, Proxy Settings in Accounts) expand the right section straight away.
- **Groups and navigation.** The sections are arranged in groups: Interface, Chat and Agents, Modules, Network and Security. On the right there is a list of groups and sections: it stays in place while you scroll, and a click expands a section and takes you to it. A narrow tab has no list.
- **Search settings**: the field at the top of the tab. It searches labels and hints: only the matching rows and module cards stay on the tab, and the matches are highlighted. Several words must all be found. A section found by its heading is shown in full. Esc clears the search.
- **Keyboard Shortcuts**: gear → Keyboard Shortcuts. Any shortcut can be reassigned.

| Keys | Action |
|---|---|
| Ctrl+Shift+P, F1 | command palette |
| Ctrl+P | open a file; `>` for commands, `#` for history search |
| Ctrl+Alt+N | new chat |
| Ctrl+Shift+F | history search |
| Ctrl+B, Ctrl+J | side and bottom panels |
| Ctrl+\\ | split the editor |
| Ctrl+W, Ctrl+Shift+T | close a tab, reopen a closed one |
| Ctrl+Shift+` | new terminal |

### VPN only

Settings → VPN → Work only when the VPN is connected. While there is no internal network (neither the office nor the VPN), the app sends nothing to models: no chat messages, agent processes, ✨ commit messages, Check or account sign-in.

If the network drops while you work, the running turn stops, the agent process closes, and the chat shows a "VPN disconnected" warning. When the network is back, the next message continues the same session. At the bottom left there is a **VPN** or **no VPN** badge; clicking it checks the network at once.

The internal network is recognised by a host that is visible only inside it: by default your Windows domain controller. The app opens a TCP connection to its private address and closes it at once, with no login or password. If the computer is not in a domain, set your own host and port (for example, an internal server reachable only over the VPN); the check interval is set in the same place. Before stopping sessions the app checks the network twice more, so one lost answer does not interrupt your work. The check is off by default.

## Data and feedback

- Settings and keys are in `%APPDATA%\AI Code Lab`. The history index, logs and chat transcripts are in `%LOCALAPPDATA%\AI Code Lab`. Both folders open from the About tab.
- Agent sessions are written to the usual `%USERPROFILE%\.claude\projects`, so a terminal and VS Code see them too.
- The app log is `%LOCALAPPDATA%\AI Code Lab\logs\main.log`, or Help → Open Logs Folder. Secrets never get into the log.

Send comments and bug reports to the Issues of the AI Code Lab repository on GitHub: what you did, what you expected, what happened. If you can, attach a screenshot and the log, with anything you don't want to share removed.
