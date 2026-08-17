# Duolingo-style Exam of Your Doc

Turn any document into a practice quiz you can actually finish.

Upload a PDF, Word file, or paste text — the app builds Duolingo-style rounds for active recall, keeps a knowledge bank of what you missed, and tracks mastery over time.

**Live demo:** [duolingo-style-exam.vercel.app](https://duolingo-style-exam.vercel.app)

---

## What it does

- **Quiz from your own materials** — lecture notes, specs, papers, or a pasted article
- **Knowledge bank** — missed questions come back until they stick
- **Mastery + streak** — XP, practice days, and a wrong-book per document
- **Bring your own key** — OpenAI, DeepSeek, and other providers; the key stays in the browser unless you configure a server key

---

## Stack

Next.js · TypeScript · Tailwind · Vercel · optional Cloudflare (vinext) · Drizzle

```
app/            # UI, quiz flow, library, profile
app/api/        # analyze, quiz, quiz-bank, fetch-link
app/lib/        # documents, mastery, bank, providers
```

---

## Local setup

```sh
git clone https://github.com/MANYI-anewbird/Duolingo-style-Exam-of-Your-Doc.git
cd Duolingo-style-Exam-of-Your-Doc
npm install
npm run dev
```

Requires Node.js `>=22.13.0`. Add an API key in **Profile → Settings** to generate quizzes.

---

## License

MIT. See [LICENSE](LICENSE).
