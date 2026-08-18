# DocQuiz

**The question:** You already have the notes. Why is the first quiz you take still someone else’s generic multiple-choice?

DocQuiz turns **your** document into a practice quiz you can actually finish. Upload a PDF or Word file, paste text, or fetch a link — the app builds Duolingo-style rounds for active recall, keeps a knowledge bank of what you missed, and brings those items back until they stick.

**How we built that:** **Next.js** extracts text (`unpdf` / `mammoth`), an LLM writes the questions, and a **browser knowledge bank** plus spaced mastery (0 / 1 / 2 / 4 / 7 / 14 days) tracks what you still miss. Bring your own key — it stays in the browser unless you set a server key.

**Live demo:** [duolingo-style-exam.vercel.app](https://duolingo-style-exam.vercel.app)

---

## Decision this supports

Reading a PDF is not the same as being able to retrieve it. The waste is finishing a chapter and having no check that used *this* file.

Two decisions DocQuiz is built for:

1. **Practice this material now** — a short round from the document you just uploaded, not a public question bank.
2. **What to redo tomorrow** — missed items and a per-document wrong-book, not a one-shot score.

---

## What you get

- **Quiz from your materials** — lecture notes, specs, papers, pasted text, or a URL
- **Knowledge bank** — key points and questions stay with the document; missed ones come back
- **Mastery + streak** — XP, practice days, attempt history, spaced review
- **Wrong-book** — per document, clearable
- **Themes** — Duo or Bloom
- **Bring your own key** — DeepSeek, OpenAI, Claude, or Kimi in **Profile → Settings**

---

## What it will not claim

Not a LMS. Not a shared class roster. Banks, keys, XP, and streaks live in **localStorage** on this device. Long files are capped (**45,000** characters; analysis splits into up to three chunks). Scanned PDFs with no extractable text fall back to the file name.

---

## What’s in the repo

| Path | |
|---|---|
| `app/page.tsx` | Library, quiz flow, profile |
| `app/api/` | `analyze`, `quiz`, `quiz-bank`, `fetch-link`, `ai-ready` |
| `app/lib/` | extract, documents, bank, mastery, providers |
| `db/` | Drizzle schema (optional persistence) |

---

## How we built it (technical)

Stack: **Next.js 16** · **TypeScript** · **Tailwind** · **Vercel**. PDF via `unpdf`, DOCX via `mammoth`. Also `.txt` / `.md` / `.csv` / `.json`. Optional **vinext** / Cloudflare scripts remain in `package.json` for that deploy path; the public demo is Vercel.

**Generate.** `/api/analyze` profiles the extracted text. `/api/quiz` and `/api/quiz-bank` ask the selected provider for questions (`temperature` 0.35). Provider config is in `app/lib/deepseek.ts` (DeepSeek, OpenAI, Claude, Kimi). The browser can send `apiKey`; the server can also use `OPENAI_API_KEY` / `DEEPSEEK_API_KEY`.

**Remember.** `app/lib/bank.ts` stores question banks locally. `app/lib/mastery.ts` records attempts and schedules review on `[0, 1, 2, 4, 7, 14]` days. Wrong-book and document blobs stay on-device (`app/lib/documents.ts`).

**Limits.** No account sync. A missing extractable text layer means a weak quiz. Do not commit `.env` or paste keys into the repo.

---

## Setup

```sh
git clone https://github.com/MANYI-anewbird/DocQuiz.git
cd DocQuiz
npm install
npm run dev
```

Requires Node.js `>=22.13.0`. Add an API key in **Profile → Settings**, or put `OPENAI_API_KEY` / `DEEPSEEK_API_KEY` in a local `.env` (gitignored).

```sh
npm run lint
npm test
```

---

## License

MIT. See [LICENSE](LICENSE).
