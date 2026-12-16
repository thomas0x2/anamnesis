# Anamnesis

A desktop tutor that teaches the way memory research says works: short interactive steps, questions before answers, nudges instead of solutions, and a persistent model of your understanding that decides what comes next. It works for any course you give it the materials for, and it plans your studying across all of them up to the exams.

The tutor is a language model you choose per task (Claude, Google Gemini or OpenAI), on your own subscription or API key. It reads the relevant pages of your course materials, so it uses their notation and numbering, and every card can open the exact page.

The app ships with a hand-made map of 87 concepts for **Numerical Methods for CS** (NumCS, ETH Zurich). Every other course is built on your computer from its own PDFs.

> *Anamnesis* (ἀνάμνησις): recollection. Plato's idea that learning is remembering. Here, learning is retrieving.

## Contents

* [What it does](#what-it-does)
* [Install and run](#install-and-run)
* [AI providers and API keys](#ai-providers-and-api-keys)
* [First steps](#first-steps)
* [Settings worth knowing](#settings-worth-knowing)
* [Privacy](#privacy)
* [Development](#development)
* [Credits](#credits)

## What it does

### Courses built from their materials

In the sidebar on the left, choose **New course…** under the courses, then point the course at the folder where you keep its files: the script, each week's slides, problem sets, solutions, old exams and Jupyter notebooks. Each file is read on your computer and the model turns it into concepts with their prerequisites, linked to what the map already has. Lectures are mapped in course order, and missing prerequisite links are filled in afterwards, so a later chapter is never taught before its basics. A problem set adds no duplicate concepts but ties each task to the concepts it practises. New files in the folder are picked up when the app opens or comes to the front, so the course map grows week by week.

The **Materials** page lists every file and what it added to the map. You can change a file's kind, map it again, remove it, or **Rebuild map** to start the course map over. Every course keeps its own progress; how you like to learn is shared.

### A tutor agent behind every session

Learning a topic, practice and spaced reviews all run with a tutor agent that builds each card on the fly with its tools: probe questions, the plan of reasoning steps, explanations with equations, plots and interactive widgets, checks, the right page of the script. It reads your mind model before it decides what to do and writes to it afterwards. The **Tutor** page starts an open conversation, and switching course does not stop a running session.

**Learning a concept** has three phases:

1. **Probe.** A few quick diagnostic questions (with an honest "I don't know" button) find out what you already know about the goal and its prerequisites.
2. **Plan.** The tutor builds a dependency tree of reasoning steps from what you already understand to the goal. You can mark steps you already know (they are skipped) or have them taught. The tree follows your checks as you walk it.
3. **Teach.** Each step runs *predict → explain → check*: you guess the next step first, the tutor builds on your guess, then a check shows whether it landed. A failed check gets a different explanation, not the same one again. At the end you explain the whole chain back in your own words.

**Side lessons.** Type or dictate a question at any moment, even in the middle of a card. The open card is paused, the tutor answers properly with its full toolset, and **Resume** takes you back to the card when you are done. A concept you miss twice in a row is offered again as **Relearn**.

**Card types.** Multiple choice (with shuffled options and no give-away patterns), numeric answers, fill-in blanks that render math and accept equivalent expressions (with a live preview of what you type), ordering, free answers graded by the model, and **proof cards** where you arrange steps, fill in the decisive term, pick the justification or write a step yourself. Every graded answer comes with a confidence slider (guess, unsure, fairly sure, certain) that starts unset, so it never suggests a level.

**Practice that gets harder.** Each concept has a difficulty staircase from L1 (recall) to L5 (exam transfer). Three clean answers in a row raise the level and one miss lowers it. Harder levels combine concepts and make cues less familiar. Topics are interleaved.

**Spaced reviews.** Every concept has an FSRS-6 memory model. Reviews come back just before you would forget, least-remembered first.

**Nudges, not answers.** Hints form a ladder from "what is asked?" to almost the whole step. The full solution is always one click away, but using it counts honestly.

### Interactive visuals

The tutor writes interactive widgets for the idea at hand, all on one widget kit so they look like the rest of the app and run in a sandbox without network access:

* sliders, toggles, draggable points, animations, plots, vector fields, heat maps, level curves and bit patterns;
* **3-D views** you turn by dragging: surfaces, parametric surfaces, planes, vectors, curves and point grids;
* **control systems**: root locus with draggable poles, step response, Bode and Nyquist plots, block diagrams of the loop;
* **neuron models**: leaky integrate-and-fire, Hodgkin-Huxley, FitzHugh-Nagumo, f-I curves, Nernst and GHK;
* **computer systems**: an x86-64 assembly stepper with registers, flags and stack, and a cache simulator.

For NumCS there are also fourteen ready-made demos (interpolation and the Runge phenomenon, Chebyshev polynomials, Fourier series, aliasing, splines, quadrature, Newton's method, the SVD, least squares and more), plus plots and Mermaid diagrams.

### Running code

The tutor can run code on your computer: **run blocks** on a card let you edit a snippet and run it, with output streaming in and matplotlib figures shown as images, and what you ran goes back to the tutor. The tutor can also run code itself, for instance to check a program's output before showing it. Supported are Python, C, C++ and x86-64 assembly, with whichever toolchains your computer has (Settings → Learning lists them, or how to install them). Every run is sandboxed: a fresh temporary folder, no network, no access to your home folder, and limits on time, memory and output. Code that needs Linux (raw syscalls, its own `_start`) runs in a throwaway Docker container if Docker is installed. Turn it off with **Settings → Learning → Let the tutor run code**.

### Exams, plan and today

**Exam prep** tracks each course toward its exam: set the exam date, how many problem sets the course has and how many mock exams you want to write, and see what is done and the pace you need.

* **Problem sets** come from the course folder (PDFs and Jupyter notebooks), from a whole **Code Expert** course (series, due dates and your points), or from **GitLab** (a group with one repository per exercise, or one repository with a folder per exercise, with CI test results). You sign in once in the app's own window; no token is needed.
* **Check my solution** takes a scan, photos or a tablet PDF of your own work (handwriting is fine) or typed answers. The model grades every task against the problem statement (and the official solution, if the course has one), and the grade updates the concepts each task tests in your mind model. **Check my code** does the same for code on Code Expert, GitLab or in a notebook.
* **Cheat sheet.** If the exam allows one, the tutor suggests entries while you learn (formulas, conditions, conventions, pitfalls you hit), you collect them per course, and you copy the sheet out as Markdown.

**Plan** looks across all courses. It estimates the work left before each exam (concepts to learn, reviews due, problem sets and mock exams still to do, timed from your logged minutes) and spreads it over the days until a week before the exam, so you see how long to study each day in total and per course. The next concept always works toward one problem set at a time, prerequisites first, and once a set's topics are covered the plan suggests solving it while it is fresh. Concepts no problem set or mock exam needs are skipped by default. Due reviews take at most about a quarter of the day's time while there is new material left. Once you start a course, the plan keeps you on it for a block (90 minutes by default) instead of flipping between courses.

**Today** is the overview across all courses: what is left of today's study time, where to start, what is due soon, each course's status and study time over two weeks. **Course** is the dashboard of the course picked in the sidebar. The sidebar on the left lists your courses, the most recent tutor chats of every course (a click opens one, in its course) and Settings. It runs the full height of the window; the sidebar button at the top left (or Cmd/Ctrl+B) hides it completely and brings it back.

### Study time and breaks

The clock in the top bar counts study time per course, day and session. You start and pause it yourself; it also starts when you talk to the tutor and pauses after a while without activity (both adjustable). Started, every minute counts for the open course, whether you work in the app, on paper or in a lecture. The tutor suggests a break at a natural pause when one is due (by default 10 minutes after 50 minutes of study and 25 minutes after about 2.5 hours), and a break screen counts it down.

### Your mind model and stats

**Mind model.** Mastery with an uncertainty band, memory strength, practice level, understanding, independence and transfer, misconceptions (active and resolved), the tutor's notes and your own, and the evidence behind every number. Everything is editable.

**Stats.** Readiness per chapter, calibration (how often you are right when you say you are sure), accuracy by difficulty, activity, study time, upcoming reviews, and help needed over time. Every chart has a table view.

**Insight points** reward evidence of understanding (a prediction you committed to, a check solved without help, an explanation of the whole chain, a confident error you corrected), never time spent or clicks.

### Voice

Answers can be dictated. By default Whisper runs locally on your computer (the model downloads once). With a Google AI key, Gemini can transcribe the recording instead (better with technical terms, and it writes spoken math as LaTeX). For text that appears while you speak, choose a live model: Gemini Live or OpenAI live. Cloud transcription sends the audio to that provider; if it fails, the local model takes over. Cards can be read aloud with your system voices.

### Small things

While the tutor thinks, the waiting card shows trivia about the course you are studying: the history behind a result, the people a theorem is named after, surprising places an idea is used. Model errors show the provider's real message, with **Details** and **Copy details**. The interface is dark, with a blue accent and Liquid Glass on the top bar and buttons.

## Install and run

You need macOS (the app is built and tested there), [Node.js](https://nodejs.org) 22 or newer, and at least one AI provider (see [below](#ai-providers-and-api-keys)).

### Set up

```bash
git clone https://github.com/thomas0x2/anamnesis.git
cd anamnesis
npm ci
```

`npm ci` installs exactly the versions in `package-lock.json`. `npm install` works too.

### Run in development

```bash
npm run dev       # starts the app with hot reload
```

### Run the built version

```bash
npm run build     # production build into out/
npm start         # starts the built app
```

To build a standalone app you can keep in Applications:

```bash
npm run dist:mac
```

Then open `dist/mac-arm64/Anamnesis.app` (or `dist/mac/Anamnesis.app` on an Intel Mac) and drag it to Applications if you like.

### Update

```bash
git pull
npm ci
```

Run `npm ci` after every pull that changes `package-lock.json`. The app refuses to start when the installed packages don't match the lockfile, because old packages break things quietly (math showing as raw `$…$`, for one). The Blue Glass interface, for example, added Tailwind and the Liquid Glass components, so an older install needs `npm ci` (or `npm install`) before it starts. Settings shows the build at the bottom (commit and date), so you can check you are on the latest version.

## AI providers and API keys

**Settings → Tutor** sets the provider, model and effort separately for three tasks: the **tutor**, **building course maps** and **grading**. Bulk work can run on a cheaper model than the tutor. The **Cost** row shows what the calls cost today and this month. API keys are stored encrypted with the macOS keychain and are only used for the app's own calls.

**Claude** runs through the [Claude Code](https://docs.anthropic.com/en/docs/claude-code) command line tool:

```bash
npm install -g @anthropic-ai/claude-code
claude            # sign in with your Claude account, then quit
```

By default your Claude subscription pays. To use API credits instead, create a key in the [Anthropic Console](https://console.anthropic.com/settings/keys), add credits under Billing, choose **API credits** in Settings → Tutor and paste the key. Without a model name the CLI uses your Claude Code default; you can name a model and a fallback model.

**Google Gemini** runs on the Gemini API with your own key: create one in [Google AI Studio](https://aistudio.google.com/apikey) (turn on billing there for higher limits) and paste it into **Google AI API key**. The model field suggests current models and, once a key is saved, lists the ones your key can use. The Gemini CLI is also offered, but Google only lets it sign in on company plans (Gemini Code Assist Standard or Enterprise). The same key powers Gemini voice transcription.

**OpenAI** runs on the Responses API with your own key from the [OpenAI platform](https://platform.openai.com/api-keys); paste it into **OpenAI API key**. Nothing is stored at OpenAI (`store: false`); the conversation is kept on your computer. The same key powers OpenAI live transcription.

Effort maps to each provider's reasoning or thinking levels. Failed calls are logged with their full details to `logs/model-errors.jsonl` in the data folder.

## First steps

On first start a short welcome tour connects the tutor (it can test the Claude Code CLI; if you use Gemini or OpenAI, set them up in Settings → Tutor), asks for the NumCS lecture notes if you want that course, and lets you tick a few notes about how you learn.

**Add a course:** sidebar → **New course…**, fill in the name and, if you know it, the exam format, choose the folder where you keep its files, and let the app read them. Mapping a set of slides takes about a minute; a long script is read in parts and takes a few minutes.

**Set up the exam:** in **Exam prep**, set the exam date and the number of problem sets and mock exams, and link Code Expert or GitLab if the course uses them. From then on **Plan** and **Today** tell you what to study each day.

## Settings worth knowing

* **Tutor.** Provider, model and effort per task; Claude subscription or API credits; API keys; usage and cost.
* **Course materials.** How many PDF pages the tutor gets as context for one step (default 8), and whether steps are grounded in the script's text at all.
* **Voice.** Speech recognition (local Whisper, Gemini, Gemini Live or OpenAI live), language (English, German or auto), speech output, voice and rate.
* **Learning.** Agent sessions or fixed guided sessions, target retention for reviews (default 90%), items per practice session, **Skip optional concepts** (on by default), **Let the tutor run code** with the toolchains found, and the Docker image for Linux code.
* **Study time and breaks.** Whether the tutor suggests breaks and the rhythm (50/10 by default, 25/5, 90/15 or your own), how long to stay with one course, when the clock pauses by itself, and whether it starts when you talk to the tutor.
* **Your data.** Export everything as JSON, import it again, or reset.

## Privacy

* Your PDFs never leave your computer as files and are not part of this repository. Only the text of the few pages relevant to the current step is sent to the model you chose. When you add a material, its text is sent once (in parts) to build the course map; the map is stored in your data folder. Check that your course's materials may be used this way.
* The NumCS script's title page asks that it not be uploaded to generative AI without the author's consent. The author agreed to this use for this app. If that agreement does not cover you, turn off **Settings → Course materials → Ground steps in the script**; the tutor then works from section and theorem numbers, and you can still open every page in the app.
* Solutions you upload for checking are copied to your data folder (`courses/<id>/work/`) and read from there.
* Your learner model, sessions, settings, courses and their maps are JSON files in `~/Library/Application Support/Anamnesis` (written atomically, with one backup each).
* How long each model call takes is logged to `logs/model-timing.jsonl` in that folder: times, token counts and tool names only, never prompts or answers. `node scripts/timing-report.mjs` summarises it.
* The Claude Code CLI runs with no built-in tools, no slash commands and no settings, in an empty working folder. The tutor agent can only use the app's own tools (cards, plan, mind model, script pages, the code sandbox), served on 127.0.0.1 with a per-chat token. Widgets run in a sandboxed frame without network access.
* Code Expert and GitLab are read with your own sign-in in the app's window, read-only.

## Development

```bash
npm run dev          # Electron with hot reload
npm test             # unit tests (vitest)
npm run typecheck    # main + renderer
npm run build        # production build into out/
npm run e2e          # browser end-to-end run with the scripted tutor (needs Playwright)
npm run e2e -- --electron   # the same flow in the built desktop app (run npm run build first)
```

`ANAMNESIS_FAKE=1` replaces the model with a scripted tutor that shows every card type and screen, which is handy for development and the end-to-end tests.

Running the UI in a normal browser (for development or screenshots):

```bash
ANAMNESIS_FAKE=1 npm run dev-server   # API on 127.0.0.1:5318
npm run web                           # UI on 127.0.0.1:5317
```

Leave out `ANAMNESIS_FAKE=1` to use the real providers from the browser. `?backend=demo` in the URL runs entirely in the browser with the scripted tutor. `ANAMNESIS_SCRIPT=/path/to/script.pdf` hands the dev server the NumCS script.

`node_modules/.bin/jiti scripts/try-step.ts <conceptId> [phase] [pdfPath]` sends one real tutor step and prints the cards and timings, which is handy when changing prompts.

Project layout:

```
courses/numcs/course.json   the built-in course graph: concepts, prerequisites, script pages, demos
src/shared/                 pure logic shared by all processes (learner model, FSRS, grading, planning, prompts,
                            schemas, numerics, Code Expert / GitLab / notebook parsing)
src/node/                   providers (Claude Code CLI, Gemini, OpenAI), the tutor agents and their MCP tool bridge,
                            the code runner and Linux container, live transcription, JSON storage
src/main/, src/preload/     Electron main process and the bridge to the renderer
src/renderer/src/           React UI: engine/ (app state, sessions, script index), views/, components/, widgets/
                            (widget kit), demos/, voice/, liquid-glass/
scripts/                    dependency check, dev server, end-to-end run, prompt tryout, timing report
tests/unit/                 unit tests
docs/                       the learning science behind the design, and the architecture
```

More: [docs/LEARNING_SCIENCE.md](docs/LEARNING_SCIENCE.md) explains which findings shaped which feature, and [docs/DESIGN.md](docs/DESIGN.md) describes how the app works inside.

## Credits

Inspired by [learnharness](https://github.com/amosblomqvist/learnharness). Memory model: [FSRS-6](https://github.com/open-spaced-repetition) by the open-spaced-repetition project. Liquid Glass components from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) (MIT). Built with Electron, React, Tailwind, KaTeX, pdf.js, math.js, Mermaid, dagre and transformers.js.

The NumCS course content belongs to the lecture notes by V. Gradinaru (ETH Zurich). This repository contains only a map of the script's structure (concept names, prerequisites, page ranges), not its text. Courses you add are built on your computer from your own files and never become part of the repository.
