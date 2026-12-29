# Privacy

Effective date: 10 November 2026

Jarvis is an open-source desktop app, a modified version of Roamies by Ken Kai. This page says, in plain words, what
data Jarvis handles and where it goes.

## The short version

- The developer runs no servers and collects nothing from you.
- There is no analytics or telemetry.
- Data leaves your computer only to services you choose to use, listed below.

## What leaves your computer, and where it goes

**The AI provider you sign in to** (Anthropic via Claude Code, OpenAI/ChatGPT, or a provider you add with an API
key) receives:

- your messages and the conversation so far
- a "live state" block: the date and time, your time zone, the name or title of the app and window in front,
  and the facts and commitments Jarvis has saved in memory
- screenshots or window text and the titles of open browser tabs, when Jarvis looks at your screen to answer

Jarvis uses its configured text model to extract useful preferences and project checkpoints after completed
Classic requests and at the end of a Live call. With only a Live Gemini key configured, it uses Gemini for
that call's memory pass. Saved notes are stored with the other memory entries and can be removed in the
**Memory** panel.

**Fish Audio** or **Google** (Gemini), whichever you pick as the voice, receives the text of each reply to speak it, only if spoken replies are on. It uses your own key for that service (for Gemini, the Gemini key you added for the AI is used unless you save a separate one for the voice).

**Fish Audio**, in **Live** mode with Fish Audio picked as its provider (macOS; Gemini is the default), receives everything
your microphone hears while a call is open, with your key, and answers in its voice. As in any Live call, it is also sent
what the model needs to help you: Jarvis's instructions, the most relevant things it remembers about you, your open
reminders, and the text its tools return (a page, a file or a window you ask about). No screenshots or pictures are sent
to it. A Live call, with either provider, ends when you hang up, or by itself after the silence set on the **Speaking** page.

**A decision model**, only if you pick one on the **Decision Router** page (none is picked by default): Google's
Gemini Decision 2, TypeSafe's Jev, or a Laya server you run yourself. It receives the words of each request and the name
of the app in front, to propose how to handle it. The proposal is only logged for comparison, without your words.
Checking whether it's ready sends it a fixed example sentence, never yours. With **Local rules** nothing is sent.

**GitHub** is used to download a skill when you ask Jarvis to install one
(the link you gave, or the page it found for it).

**Hugging Face** is used once, on Windows and Linux, to download the speech model. On a Mac it's used only if you pick
**Cohere** under **Hear with** on the **Listening** page and press Download.

**Wikipedia** is used to fetch photos for photo cards, and websites' `favicon.ico` is fetched for source cards.

**Websites** that you or the agent open or fetch (for example with its `web_fetch` tool) receive the usual
request a browser would send.

**Search engines**: when the agent searches the web (its `web_search` tool) on a model from Anthropic, Anthropic
runs the search. On other providers, or when that search fails, the search words go to DuckDuckGo and, if it
doesn't answer, to Brave, Bing or Google.

**Connected apps and services (MCP servers)**: only the ones you ask Jarvis to connect, and only after you say yes.
When the agent uses one, it receives what that call needs (for example the text of an issue to create, or the
words to search for), plus any key you gave it. A remote server is run by that service; one that runs on your
computer can reach the internet like any program. Jarvis itself never sends your conversation, memory or files
to them on its own.

Each provider's own privacy policy applies to what is sent to it.

## Speech, microphone and screen

- **macOS:** speech is turned into text on your Mac by Apple's on-device recognizer. On Macs where on-device
  recognition isn't available, Apple's recognizer may use Apple's servers, under Apple's terms.
- **macOS, with Cohere picked under Hear with (Classic mode):** what you say is turned into text on your Mac by the
  Cohere Transcribe model. Apple's on-device recognizer runs beside it as a backup, and never through Apple's servers
  while Cohere is in use. The sound is held in memory for that one take and isn't saved or sent.
- **Windows and Linux:** speech is turned into text on your computer (Parakeet).
- The microphone is used only while you hold the talk keys (or, on Linux with Wayland, from your talk shortcut
  until you press it again or pause).
- **Wake word (macOS, off by default):** when you turn it on, the microphone stays open so Jarvis can hear
  "Hey Jarvis", and macOS shows its microphone dot the whole time. That audio is turned into text only on your Mac
  (it never starts on a Mac that would need Apple's servers). Nothing is kept or sent anywhere until you say the phrase;
  the log notes only when it heard speech and how close that came to the phrase, never what was said.
- **Memory sync (off by default):** if you choose a sync folder, Jarvis writes your reminders, commitments and
  remembered facts to `Jarvis Sync/<random id>.json` in it, so your other computer can read them. Everything in that
  folder is encrypted (AES-256-GCM) with a key made from a passphrase you type on each computer; the key is kept in
  your Keychain (macOS), with DPAPI (Windows) or in your keyring (Linux), and the passphrase itself isn't stored. Your
  sync service sees only encrypted files and random file names. Conversations, sign-ins and keys are never written
  there. Stop syncing in the panel to remove the key from this computer; the folder copy stays until you delete it.
- The screen is captured only when Jarvis answers something about your screen, or when you mark an area. On Linux
  with Wayland it's taken through your desktop's screenshot portal; the copy the portal saves is deleted right away.

## What's stored on your computer

Everything lives in one **Jarvis** folder in your home folder (`~/Jarvis`, on Windows `%USERPROFILE%\Jarvis`)
and stays on your computer:

| File or folder           | What's in it                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `Data/settings.json`     | your settings                                                                       |
| `Data/memory.json`       | facts Jarvis learned and your commitments                                          |
| `Data/sessions/`         | conversations (the newest 60 are kept)                                              |
| `Data/logs/`             | activity logs: tool names, timings, errors and short snippets of tool results (such as a line of window or page text); text you type into apps or files is reduced to its length; kept 7 days. The app's own logs (`sidekick.log`, `sidekick-voice.log`, `sidekick-guide.log`) are here too |
| `Data/usage.jsonl`       | token counts and timings only, never content                                       |
| `Data/jobs.json`         | your scheduled jobs (never synced to another computer)                             |
| `Data/mcp.json`          | your connections; their keys and tokens are kept with your other keys, not here   |
| `Data/models/`           | the speech model, on Linux and, if you downloaded Cohere, on a Mac (on Windows it's in `%LOCALAPPDATA%\Jarvis\models`) |
| `Skills/`                | the skills Jarvis learned or you installed, one folder each with its `SKILL.md`   |
| `Agents/`                | what background agents made                                                         |

Your AI sign-ins are in `~/.gg/auth.json` (on Windows, `%USERPROFILE%\.gg\auth.json`), shared with GG Coder.

Older versions kept Jarvis' data in `~/.gg/sidekick` and `~/.gg/sidekick.json`. The first launch after
updating copies it into `~/Jarvis/Data` and leaves the old copy where it was, with a `MOVED.txt` note. You can
delete the old copy once you're happy everything came across.

**Save Diagnostics** (the panel's General page under Help, or the tray icon's menu) writes one `jarvis-diagnostics-….log` file to
your Downloads folder, only when you ask. It holds the logs above, your system and screen details, your microphones and
permission states, and your settings. Keys, tokens, email addresses, names, your home folder and user name are removed
first. Nothing is uploaded: it stays on your computer unless you choose to send it (for example by attaching it to a
GitHub issue).

Your Fish Audio key, your Gemini voice key and the keys for your connections are kept in the macOS Keychain, encrypted with DPAPI on Windows, or in your desktop's keyring
(through the Secret Service) on Linux.

You can see what Jarvis remembers on the panel's **Memory** page, and remove it with **Forget** or
**Forget Everything**. Learned skills, connections and scheduled jobs are on the **Abilities** page, under its
**Skills**, **Connections** and **Routines** tabs, each with **Remove**.

## Deleting everything

Follow the [Uninstall](README.md#uninstall) steps in the README.

## Children

Jarvis isn't made for children under 13 (or the minimum age in their country), and it doesn't ask about age.
Parents should supervise any use by children.

## Changes

Changes to this notice are made in this file on GitHub, so its history shows what changed and when.

## Questions

[Open an issue](https://github.com/EricTechPro/jarvis/issues).
