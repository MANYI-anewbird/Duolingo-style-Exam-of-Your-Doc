"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACCEPT_TYPES,
  addDocuments,
  addTextDocument,
  addWrongBookItem,
  clearWrongBook,
  clearWrongBookForDocument,
  createQuizId,
  deleteDocument,
  fileKind,
  formatBytes,
  getDocumentBlob,
  listDocuments,
  listWrongBook,
  removeWrongBookByQuestion,
  saveQuiz,
  updateDocument,
  type QuizConfig,
  type QuizQuestion,
  type StoredDocument,
  type StoredQuiz,
  type WrongBookItem,
} from "./lib/documents";
import { arrayBufferToBase64 } from "./lib/base64";
import {
  applySessionToBank,
  bankProgress,
  bankStats,
  getQuestionBank,
  normalizeKnowledge,
  samplePracticeRound,
  saveQuestionBank,
  stripBankMeta,
  type BankQuestion,
  type PracticeCount,
  type PracticePool,
  type PracticeStyle,
  type QuestionBank,
} from "./lib/bank";
import {
  clearAttemptsForDocument,
  createAttemptId,
  formatRelativeTime,
  listAttemptsForDocument,
  saveAttempt,
  type QuizAttempt,
} from "./lib/mastery";
import {
  AI_PROVIDERS,
  applyTheme,
  displayStreak,
  loadActiveAiApiKey,
  loadAiApiKey,
  loadAiProvider,
  loadMute,
  loadStreak,
  loadTheme,
  loadXp,
  maskApiKey,
  recordPracticeDay,
  saveAiApiKey,
  saveAiProvider,
  saveMute,
  saveTheme,
  saveXp,
  type AiProvider,
  type AppTheme,
  type StreakState,
} from "./lib/prefs";
import {
  playComplete,
  playCorrect,
  playTap,
  playWrong,
  playXp,
  setSoundMuted,
} from "./lib/sounds";
import { DuckLoader } from "./components/DuckLoader";

type Section = "today" | "library" | "profile";
type LibraryScreen =
  | { kind: "list" }
  | { kind: "detail"; docId: string }
  | { kind: "quiz"; quiz: StoredQuiz; docName: string; wrongBook?: boolean };

/** Keep analyze payloads manageable on mobile networks. */
const MAX_ANALYZE_BYTES = 2_500_000;

export default function Home() {
  const [section, setSection] = useState<Section>("today");
  const [xp, setXp] = useState(0);
  const [streak, setStreak] = useState<StreakState>({ count: 0, lastPracticeDay: null });
  const [muted, setMuted] = useState(false);
  const [theme, setTheme] = useState<AppTheme>("duo");
  const [toast, setToast] = useState("");
  const [docs, setDocs] = useState<StoredDocument[]>([]);
  const [ready, setReady] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [linkSheetOpen, setLinkSheetOpen] = useState(false);
  const [libraryScreen, setLibraryScreen] = useState<LibraryScreen>({ kind: "list" });
  const [setupDocId, setSetupDocId] = useState<string | null>(null);
  const [setupQueueIds, setSetupQueueIds] = useState<string[]>([]);
  const [wrongItems, setWrongItems] = useState<WrongBookItem[]>([]);
  const notifiedBankReadyRef = useRef<Set<string>>(new Set());
  const [hasClientKey, setHasClientKey] = useState(false);
  const [serverAiReady, setServerAiReady] = useState(false);

  const canUseAi = hasClientKey || serverAiReady;

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2800);
  }

  function refreshApiKeyState() {
    setHasClientKey(Boolean(loadActiveAiApiKey()));
  }

  function requireAiAccess(action = "analyze files"): boolean {
    if (canUseAi) return true;
    notify(`Add your API key in Profile → Settings to ${action}`);
    setSection("profile");
    return false;
  }

  async function refreshDocs() {
    const next = await listDocuments();
    setDocs(next);
    setReady(true);
    return next;
  }

  async function refreshWrongBook() {
    setWrongItems(await listWrongBook());
  }

  useEffect(() => {
    const nextXp = loadXp();
    const nextMute = loadMute();
    const nextStreak = loadStreak();
    const nextTheme = loadTheme();
    setXp(nextXp);
    setMuted(nextMute);
    setSoundMuted(nextMute);
    setStreak(nextStreak);
    setTheme(nextTheme);
    applyTheme(nextTheme);
    refreshApiKeyState();
    void fetch("/api/ai-ready")
      .then((response) => response.json())
      .then((data: { ready?: boolean }) => setServerAiReady(Boolean(data.ready)))
      .catch(() => setServerAiReady(false));
    void refreshDocs().catch(() => {
      setReady(true);
      notify("Could not load your library");
    });
    void refreshWrongBook();
  }, []);

  // Toast when later files in a multi-upload batch finish their banks.
  useEffect(() => {
    if (setupQueueIds.length <= 1) return;
    for (const id of setupQueueIds) {
      const doc = docs.find((item) => item.id === id);
      if (!doc || doc.bankStatus !== "ready") continue;
      if (notifiedBankReadyRef.current.has(id)) continue;
      notifiedBankReadyRef.current.add(id);
      if (id === setupDocId) continue;
      const readyCount = setupQueueIds.filter((qid) => {
        const item = docs.find((d) => d.id === qid);
        return item?.bankStatus === "ready";
      }).length;
      notify(
        `${doc.name} · bank ready (${readyCount}/${setupQueueIds.length})`,
      );
    }
  }, [docs, setupQueueIds, setupDocId]);

  function changeTheme(next: AppTheme) {
    setTheme(next);
    saveTheme(next);
    applyTheme(next);
    notify(next === "duo" ? "Duo theme on" : "Bloom theme on");
  }

  function earnXp(points: number) {
    setXp((value) => {
      const next = value + points;
      saveXp(next);
      return next;
    });
  }

  function markPracticed() {
    setStreak((current) => recordPracticeDay(current));
  }

  type QuizSessionSummary = {
    correct: number;
    total: number;
    accuracy: number;
    sessionXp: number;
    bestStreak: number;
    startedAt: number;
    correctPrompts: string[];
    missedPrompts: string[];
    correctQuestionIds: string[];
    missedQuestionIds: string[];
  };

  async function handleQuizSessionComplete(summary: QuizSessionSummary) {
    markPracticed();
    if (libraryScreen.kind !== "quiz") return;

    const quiz = libraryScreen.quiz;
    const isWrongBook = Boolean(libraryScreen.wrongBook);

    try {
      const missed = new Set(summary.missedQuestionIds || []);
      const correct = new Set(summary.correctQuestionIds || []);
      const touchedIds = Array.from(new Set([...missed, ...correct]));

      const byDoc = new Map<
        string,
        Array<{ questionId: string; correct: boolean; missed: boolean }>
      >();

      for (const rawId of touchedIds) {
        const parsed = parsePracticeQuestionId(rawId);
        let documentId = parsed.documentId;
        let questionId = parsed.questionId;

        if (isWrongBook) {
          if (!documentId) {
            const fromBook = wrongItems.find((item) => {
              const bare = bareQuestionId(item.question.id || "");
              return bare === questionId;
            });
            documentId = fromBook?.documentId;
            if (fromBook) questionId = bareQuestionId(fromBook.question.id || questionId);
          }
        } else {
          documentId = quiz.documentId;
          questionId = bareQuestionId(rawId);
        }

        if (!documentId || documentId === "wrong-book") continue;

        const list = byDoc.get(documentId) || [];
        list.push({
          questionId,
          correct: correct.has(rawId),
          missed: missed.has(rawId),
        });
        byDoc.set(documentId, list);
      }

      if (byDoc.size === 0 && !isWrongBook && quiz.documentId !== "wrong-book") {
        byDoc.set(
          quiz.documentId,
          touchedIds.map((id) => ({
            questionId: bareQuestionId(id),
            correct: correct.has(id),
            missed: missed.has(id),
          })),
        );
      }

      let attemptIndex = 0;
      for (const [documentId, outcomes] of byDoc) {
        const doc = docs.find((item) => item.id === documentId);
        if (!doc) continue;
        attemptIndex += 1;

        const useFullSummary = !isWrongBook || byDoc.size === 1;
        const docCorrect = outcomes.filter((o) => o.correct).length;
        const docTotal = Math.max(outcomes.length, 1);
        await saveAttempt({
          id: createAttemptId(),
          quizId: `${quiz.id}${byDoc.size > 1 ? `_${attemptIndex}` : ""}`,
          documentId: doc.id,
          documentName: doc.name,
          startedAt: summary.startedAt,
          finishedAt: Date.now(),
          correct: useFullSummary ? summary.correct : docCorrect,
          total: useFullSummary ? summary.total : docTotal,
          accuracy: useFullSummary
            ? summary.accuracy
            : docCorrect / docTotal,
          sessionXp: useFullSummary
            ? summary.sessionXp
            : Math.round(summary.sessionXp / byDoc.size),
          bestStreak: summary.bestStreak,
        });

        const bank = await getQuestionBank(documentId);
        if (bank) {
          const merged = new Map<
            string,
            { questionId: string; correct: boolean; missed: boolean }
          >();
          for (const outcome of outcomes) {
            const prev = merged.get(outcome.questionId);
            merged.set(outcome.questionId, {
              questionId: outcome.questionId,
              correct: Boolean(prev?.correct || outcome.correct),
              missed: Boolean(prev?.missed || outcome.missed),
            });
          }
          const nextBank = applySessionToBank(bank, Array.from(merged.values()));
          await saveQuestionBank(nextBank);
          await updateDocument(documentId, {
            lastPracticedAt: Date.now(),
            practiceCount: (doc.practiceCount || 0) + 1,
            bankProgress: bankProgress(nextBank),
          });
        } else {
          await updateDocument(documentId, {
            lastPracticedAt: Date.now(),
            practiceCount: (doc.practiceCount || 0) + 1,
          });
        }
      }

      await refreshDocs();
    } catch (error) {
      console.error("Failed to save attempt/bank progress", error);
    }
  }

  async function buildQuestionBank(doc: StoredDocument) {
    await updateDocument(doc.id, {
      bankStatus: "building",
      bankError: undefined,
    });
    await refreshDocs();
    try {
      const response = await fetch("/api/quiz-bank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: doc.name,
          summary: doc.summary,
          excerpt: doc.excerpt,
          knowledge: doc.knowledge || [],
          style: "all_mcq",
          apiKey: loadActiveAiApiKey() || undefined,
          provider: loadAiProvider(),
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        questions?: BankQuestion[];
      };
      if (!response.ok) throw new Error(data.error || "Question bank failed");
      if (!data.questions?.length) throw new Error("No questions in bank");

      const previous = await getQuestionBank(doc.id);
      const prevByPrompt = new Map(
        (previous?.questions || []).map((q) => [normalizePrompt(q.prompt), q]),
      );

      const bank: QuestionBank = {
        documentId: doc.id,
        questions: data.questions.map((q, index) => {
          const prev = prevByPrompt.get(normalizePrompt(q.prompt || ""));
          return {
            ...q,
            id: q.id || `bq_${index + 1}`,
            everCorrect: prev?.everCorrect || false,
            seenCount: prev?.seenCount || 0,
            missCount: prev?.missCount || 0,
          };
        }),
        createdAt: previous?.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      await saveQuestionBank(bank);
      await updateDocument(doc.id, {
        bankStatus: "ready",
        bankError: undefined,
        bankProgress: bankProgress(bank),
      });
      await refreshDocs();
      notify(`Question bank ready · ${bank.questions.length} questions`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Question bank failed";
      await updateDocument(doc.id, { bankStatus: "error", bankError: message });
      await refreshDocs();
      notify(message);
    }
  }

  function normalizePrompt(prompt: string) {
    return prompt.trim().toLowerCase().replace(/\s+/g, " ");
  }

  function toggleMute() {
    setMuted((current) => {
      const next = !current;
      saveMute(next);
      setSoundMuted(next);
      notify(next ? "Sound off" : "Sound on");
      return next;
    });
  }

  async function analyzeDocument(doc: StoredDocument) {
    await updateDocument(doc.id, { status: "analyzing", analysisError: undefined });
    await refreshDocs();

    try {
      const blob = await getDocumentBlob(doc.id);
      const payload: Record<string, string> = {
        fileName: doc.name,
        mimeType: doc.type,
      };

      if (blob) {
        const buffer = await blob.arrayBuffer();
        if (buffer.byteLength > MAX_ANALYZE_BYTES) {
          throw new Error(
            `File is too large to analyze (${formatBytes(buffer.byteLength)}). Max is ${formatBytes(MAX_ANALYZE_BYTES)} — try a smaller file, export text, or paste a link.`,
          );
        }
        payload.contentBase64 = arrayBufferToBase64(buffer);
      } else if (doc.excerpt) {
        payload.text = doc.excerpt;
      } else {
        payload.text = `File name: ${doc.name}`;
      }

      const apiKey = loadActiveAiApiKey();
      if (apiKey) payload.apiKey = apiKey;
      payload.provider = loadAiProvider();

      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as {
        error?: string;
        category?: string;
        summary?: string;
        keyTopics?: string[];
        excerpt?: string;
        knowledge?: Array<{ id?: string; title?: string; point?: string; isKey?: boolean }>;
      };

      if (!response.ok) {
        throw new Error(data.error || "Analysis failed");
      }

      const knowledge = normalizeKnowledge(data.knowledge);
      const readyDoc = await updateDocument(doc.id, {
        status: "ready",
        category: data.category || "Uncategorized",
        summary: data.summary || "",
        keyTopics: data.keyTopics || knowledge.filter((n) => n.isKey).map((n) => n.title),
        excerpt: data.excerpt || "",
        knowledge,
        analysisError: undefined,
        bankStatus: "building",
        bankError: undefined,
        bankProgress: 0,
      });
      await refreshDocs();
      notify(`Knowledge tree ready · ${(data.category || "Uncategorized").trim()}`);
      if (readyDoc) {
        await buildQuestionBank(readyDoc);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Analysis failed";
      await updateDocument(doc.id, { status: "error", analysisError: message });
      await refreshDocs();
      notify(message);
    }
  }

  async function startDefaultPractice(docId: string) {
    const doc = docs.find((item) => item.id === docId);
    if (!doc) {
      notify("Document missing");
      return;
    }
    if (doc.status !== "ready" || doc.bankStatus === "building") {
      setSection("library");
      setLibraryScreen({ kind: "detail", docId });
      return;
    }
    if (doc.bankStatus === "error") {
      setSection("library");
      setLibraryScreen({ kind: "detail", docId });
      notify(doc.bankError || "Rebuild the question bank first");
      return;
    }
    try {
      const bank = await getQuestionBank(docId);
      if (!bank || bank.questions.length === 0) {
        setSection("library");
        setLibraryScreen({ kind: "detail", docId });
        notify("No question bank yet — rebuild from the document");
        return;
      }
      const questions = samplePracticeRound(bank, {
        pool: "key",
        count: 5,
        style: "all_mcq",
      });
      if (questions.length === 0) {
        notify("Could not sample practice questions");
        return;
      }
      const quiz: StoredQuiz = {
        id: createQuizId(),
        documentId: doc.id,
        mode: "quiz_bank",
        config: { count: questions.length, style: "all_mcq", pool: "key" },
        questions: stripBankMeta(questions),
        createdAt: Date.now(),
      };
      await saveQuiz(quiz);
      earnXp(quiz.questions.length);
      setSection("library");
      setLibraryScreen({ kind: "quiz", quiz, docName: doc.name });
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not start practice");
    }
  }

  async function handleUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    if (!requireAiAccess("upload and analyze")) return;
    const allFiles = Array.from(fileList);
    const files = allFiles.filter((file) => file.size <= MAX_ANALYZE_BYTES);
    const skipped = allFiles.length - files.length;
    if (files.length === 0) {
      notify(
        `File too large to analyze (max ${formatBytes(MAX_ANALYZE_BYTES)}). Try a smaller file or paste a link.`,
      );
      return;
    }
    setUploading(true);
    try {
      const created = await addDocuments(files);
      await refreshDocs();
      setSection("library");
      setLibraryScreen({ kind: "list" });
      const queueIds = created.map((doc) => doc.id);
      notifiedBankReadyRef.current = new Set();
      setSetupQueueIds(queueIds);
      setSetupDocId(queueIds[0] ?? null);
      notify(
        skipped > 0
          ? `Uploaded ${created.length} · skipped ${skipped} over ${formatBytes(MAX_ANALYZE_BYTES)}`
          : created.length === 1
            ? `Uploaded ${created[0].name}`
            : `Uploaded ${created.length} files — preparing ${created.length} banks`,
      );
      earnXp(created.length * 5);
      setUploading(false);

      // Analyze in background; setup sheet is already open for the first file.
      for (const doc of created) {
        await analyzeDocument(doc);
      }
    } catch (error) {
      const detail =
        error instanceof Error && error.message
          ? error.message
          : "Upload failed — try again";
      console.error("Upload failed", error);
      notify(detail);
      setUploading(false);
    }
  }

  async function handleImportLink(url: string) {
    const trimmed = url.trim();
    if (!trimmed) {
      notify("Paste a link first");
      return;
    }
    if (!requireAiAccess("import links")) return;

    setUploading(true);
    try {
      const response = await fetch("/api/fetch-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await response.json()) as {
        error?: string;
        title?: string;
        text?: string;
        url?: string;
        mimeType?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "Couldn’t import that link");
      }
      if (!data.text) {
        throw new Error("Couldn’t find readable text on that page");
      }

      const created = await addTextDocument({
        name: data.title || "Imported link",
        text: data.text,
        mimeType: data.mimeType || "text/plain",
        sourceUrl: data.url || trimmed,
      });
      await refreshDocs();
      setLinkSheetOpen(false);
      setSection("library");
      setLibraryScreen({ kind: "list" });
      setSetupQueueIds([created.id]);
      notifiedBankReadyRef.current = new Set();
      setSetupDocId(created.id);
      notify(`Imported ${created.name}`);
      earnXp(5);
      setUploading(false);
      await analyzeDocument(created);
    } catch (error) {
      const detail =
        error instanceof Error && error.message
          ? error.message
          : "Link import failed — try again";
      console.error("Link import failed", error);
      notify(detail);
      setUploading(false);
    }
  }

  async function handleDelete(id: string, name: string) {
    const ok =
      typeof window !== "undefined"
        ? window.confirm(`Delete “${name}”? This cannot be undone.`)
        : true;
    if (!ok) return;

    try {
      await deleteDocument(id);
      await clearAttemptsForDocument(id);
      setDocs((current) => current.filter((doc) => doc.id !== id));
      if (libraryScreen.kind === "detail" && libraryScreen.docId === id) {
        setLibraryScreen({ kind: "list" });
      }
      if (libraryScreen.kind === "quiz" && libraryScreen.quiz.documentId === id) {
        setLibraryScreen({ kind: "list" });
      }
      if (setupDocId === id) {
        setSetupDocId(null);
      }
      await refreshDocs();
      await refreshWrongBook();
      notify(`Deleted ${name}`);
    } catch (error) {
      console.error("Delete failed", error);
      notify(error instanceof Error ? error.message : "Could not delete file");
    }
  }

  async function handleDeleteMany(ids: string[]): Promise<boolean> {
    if (ids.length === 0) return false;
    const ok =
      typeof window !== "undefined"
        ? window.confirm(
            `Delete ${ids.length} file${ids.length === 1 ? "" : "s"}? This cannot be undone.`,
          )
        : true;
    if (!ok) return false;

    try {
      for (const id of ids) {
        await deleteDocument(id);
        await clearAttemptsForDocument(id);
      }
      const idSet = new Set(ids);
      setDocs((current) => current.filter((doc) => !idSet.has(doc.id)));
      if (libraryScreen.kind === "detail" && idSet.has(libraryScreen.docId)) {
        setLibraryScreen({ kind: "list" });
      }
      if (
        libraryScreen.kind === "quiz" &&
        idSet.has(libraryScreen.quiz.documentId)
      ) {
        setLibraryScreen({ kind: "list" });
      }
      if (setupDocId && idSet.has(setupDocId)) {
        setSetupDocId(null);
      }
      await refreshDocs();
      await refreshWrongBook();
      notify(
        ids.length === 1 ? "Deleted 1 file" : `Deleted ${ids.length} files`,
      );
      return true;
    } catch (error) {
      console.error("Batch delete failed", error);
      notify(error instanceof Error ? error.message : "Could not delete files");
      return false;
    }
  }

  const selectedDoc =
    libraryScreen.kind === "detail"
      ? docs.find((doc) => doc.id === libraryScreen.docId) || null
      : null;
  const setupDoc = setupDocId ? docs.find((doc) => doc.id === setupDocId) || null : null;
  const setupQueueIndex = setupDocId ? setupQueueIds.indexOf(setupDocId) : -1;
  const setupQueueTotal = setupQueueIds.length;

  function closeSetupSheet() {
    setSetupDocId(null);
  }

  function advanceSetupQueue() {
    if (!setupDocId || setupQueueIds.length === 0) {
      closeSetupSheet();
      return;
    }
    const index = setupQueueIds.indexOf(setupDocId);
    const nextId = index >= 0 ? setupQueueIds[index + 1] : undefined;
    if (nextId) {
      setSetupDocId(nextId);
      return;
    }
    closeSetupSheet();
  }

  return (
    <div className={`mobile-app ${libraryScreen.kind === "quiz" ? "quiz-mode" : ""}`}>
      <header className="top-chrome">
        <div className="brand">
          <img className="brand-mark" src="/lumio-logo.png" alt="" width={34} height={34} />
          <span>Lumio</span>
        </div>
        <div className="stat-pills">
          <button
            className="pill streak"
            onClick={() =>
              notify(
                displayStreak(streak) > 0
                  ? `${displayStreak(streak)}-day streak — practice today to keep it`
                  : "Practice today to start a streak",
              )
            }
          >
            <span>🔥</span>
            {displayStreak(streak)}
          </button>
          <button className="pill xp" onClick={() => notify(`${xp.toLocaleString()} total XP`)}>
            <span>ϟ</span>
            {xp.toLocaleString()}
          </button>
        </div>
      </header>

      <div className="app-scroll">
        {section === "today" && (
          <TodayView
            docs={docs}
            wrongItems={wrongItems}
            streak={displayStreak(streak)}
            canUseAi={canUseAi}
            goLibrary={() => {
              setSection("library");
              setLibraryScreen({ kind: "list" });
            }}
            goProfile={() => setSection("profile")}
            openDoc={(id) => {
              setSection("library");
              setLibraryScreen({ kind: "detail", docId: id });
            }}
            onStartPractice={(id) => void startDefaultPractice(id)}
            onRebuildBank={(doc) => void buildQuestionBank(doc)}
            onUpload={handleUpload}
            onOpenLink={() => {
              if (!requireAiAccess("import links")) return;
              setLinkSheetOpen(true);
            }}
            uploading={uploading}
            onPracticeWrong={() => {
              if (wrongItems.length === 0) {
                notify("No wrong questions yet");
                return;
              }
              setSection("library");
              setLibraryScreen({
                kind: "quiz",
                quiz: buildWrongBookQuiz(wrongItems, "wrong-book"),
                docName: "Wrong book",
                wrongBook: true,
              });
            }}
            onClearWrong={async () => {
              if (wrongItems.length === 0) return;
              const ok = window.confirm("Clear all wrong questions?");
              if (!ok) return;
              await clearWrongBook();
              await refreshWrongBook();
              notify("Wrong book cleared");
            }}
          />
        )}
        {section === "library" && libraryScreen.kind === "list" && (
          <LibraryView
            docs={docs}
            ready={ready}
            uploading={uploading}
            onUpload={handleUpload}
            onOpenLink={() => {
              if (!requireAiAccess("import links")) return;
              setLinkSheetOpen(true);
            }}
            onDelete={handleDelete}
            onDeleteMany={handleDeleteMany}
            onOpen={(id) => setLibraryScreen({ kind: "detail", docId: id })}
            onRetryAnalyze={(doc) => void analyzeDocument(doc)}
            onRetryBank={(doc) => void buildQuestionBank(doc)}
          />
        )}
        {section === "library" && libraryScreen.kind === "detail" && selectedDoc && (
          <DocumentDetailView
            doc={selectedDoc}
            wrongItems={wrongItems.filter((item) => item.documentId === selectedDoc.id)}
            onBack={() => setLibraryScreen({ kind: "list" })}
            onRetry={() => void analyzeDocument(selectedDoc)}
            onDelete={() => void handleDelete(selectedDoc.id, selectedDoc.name)}
            notify={notify}
            onPracticeWrong={() => {
              const items = wrongItems.filter(
                (item) => item.documentId === selectedDoc.id,
              );
              if (items.length === 0) {
                notify("No wrong questions for this file");
                return;
              }
              setLibraryScreen({
                kind: "quiz",
                quiz: buildWrongBookQuiz(items, selectedDoc.id),
                docName: selectedDoc.name,
                wrongBook: true,
              });
            }}
            onClearWrong={async () => {
              const items = wrongItems.filter(
                (item) => item.documentId === selectedDoc.id,
              );
              if (items.length === 0) return;
              const ok = window.confirm(
                `Clear ${items.length} wrong question${items.length === 1 ? "" : "s"} for this file?`,
              );
              if (!ok) return;
              await clearWrongBookForDocument(selectedDoc.id);
              await refreshWrongBook();
              notify("Cleared wrong questions for this file");
            }}
            onQuizReady={(quiz) => {
              earnXp(quiz.questions.length);
              setLibraryScreen({
                kind: "quiz",
                quiz,
                docName: selectedDoc.name,
              });
            }}
            onRebuildBank={() => void buildQuestionBank(selectedDoc)}
          />
        )}
        {section === "library" && libraryScreen.kind === "detail" && !selectedDoc && (
          <section className="empty-files">
            <h2>Document missing</h2>
            <button className="btn-primary" onClick={() => setLibraryScreen({ kind: "list" })}>
              BACK TO LIBRARY
            </button>
          </section>
        )}
        {section === "library" && libraryScreen.kind === "quiz" && (
          <QuizPlayer
            quiz={libraryScreen.quiz}
            docName={libraryScreen.docName}
            wrongBook={Boolean(libraryScreen.wrongBook)}
            onExit={() => {
              void refreshWrongBook();
              if (libraryScreen.wrongBook) {
                if (libraryScreen.quiz.documentId !== "wrong-book") {
                  setLibraryScreen({
                    kind: "detail",
                    docId: libraryScreen.quiz.documentId,
                  });
                  return;
                }
                setSection("today");
                setLibraryScreen({ kind: "list" });
                return;
              }
              setLibraryScreen({
                kind: "detail",
                docId: libraryScreen.quiz.documentId,
              });
            }}
            onEarn={earnXp}
            onSessionComplete={(summary) => void handleQuizSessionComplete(summary)}
            onMiss={async (question) => {
              const parsed = parsePracticeQuestionId(question.id || "");
              const fromBook = wrongItems.find(
                (item) =>
                  item.question.type === question.type &&
                  item.question.prompt === question.prompt,
              );
              const documentId =
                fromBook?.documentId ||
                parsed.documentId ||
                (libraryScreen.quiz.documentId !== "wrong-book"
                  ? libraryScreen.quiz.documentId
                  : "");
              const sourceDoc = docs.find((doc) => doc.id === documentId);
              if (!documentId) {
                notify("Couldn’t save this miss to the wrong book");
                return;
              }
              await addWrongBookItem({
                documentId,
                documentName:
                  fromBook?.documentName ||
                  sourceDoc?.name ||
                  libraryScreen.docName,
                question: {
                  ...question,
                  id: bareQuestionId(question.id || `q_${Date.now()}`),
                },
              });
              await refreshWrongBook();
            }}
            onMaster={async (question) => {
              const parsed = parsePracticeQuestionId(question.id || "");
              const fromBook = wrongItems.find(
                (item) =>
                  item.question.type === question.type &&
                  item.question.prompt === question.prompt,
              );
              const documentId =
                fromBook?.documentId ||
                parsed.documentId ||
                (libraryScreen.quiz.documentId !== "wrong-book"
                  ? libraryScreen.quiz.documentId
                  : "");
              if (!documentId) return;
              await removeWrongBookByQuestion(documentId, {
                ...question,
                id: bareQuestionId(question.id || ""),
              });
              await refreshWrongBook();
            }}
            notify={notify}
          />
        )}
        {section === "profile" && (
          <ProfileView
            xp={xp}
            streak={displayStreak(streak)}
            fileCount={docs.length}
            wrongCount={wrongItems.length}
            muted={muted}
            theme={theme}
            onToggleMute={toggleMute}
            onThemeChange={changeTheme}
            onOpenWrongBook={() => setSection("today")}
            onApiKeyChange={refreshApiKeyState}
            notify={notify}
          />
        )}
      </div>

      <nav
        className="bottom-nav bottom-nav-3"
        aria-label="Main"
        hidden={libraryScreen.kind === "quiz"}
      >
        <button
          className={section === "today" ? "active" : ""}
          onClick={() => setSection("today")}
        >
          <span>◎</span>
          Today
        </button>
        <button
          className={section === "library" ? "active" : ""}
          onClick={() => {
            setSection("library");
            if (libraryScreen.kind === "quiz") {
              if (libraryScreen.wrongBook) {
                setLibraryScreen({ kind: "list" });
              } else {
                setLibraryScreen({
                  kind: "detail",
                  docId: libraryScreen.quiz.documentId,
                });
              }
            }
          }}
        >
          <span>▣</span>
          Library
        </button>
        <button
          className={section === "profile" ? "active" : ""}
          onClick={() => setSection("profile")}
        >
          <span>○</span>
          Profile
        </button>
      </nav>

      {toast && (
        <div className="toast" role="status">
          <i>✓</i>
          {toast}
        </div>
      )}

      {setupDoc && (
        <QuizSetupModal
          doc={setupDoc}
          queueIndex={setupQueueIndex >= 0 ? setupQueueIndex : 0}
          queueTotal={Math.max(1, setupQueueTotal)}
          onClose={closeSetupSheet}
          onRetry={() => void analyzeDocument(setupDoc)}
          onRetryBank={() => void buildQuestionBank(setupDoc)}
          notify={notify}
          onStartPractice={() => {
            const id = setupDoc.id;
            closeSetupSheet();
            void startDefaultPractice(id);
          }}
          onOpenDoc={() => {
            const id = setupDoc.id;
            closeSetupSheet();
            setSection("library");
            setLibraryScreen({ kind: "detail", docId: id });
          }}
          onNextFile={setupQueueTotal > 1 ? advanceSetupQueue : undefined}
        />
      )}

      {linkSheetOpen && (
        <LinkImportSheet
          busy={uploading}
          onClose={() => {
            if (!uploading) setLinkSheetOpen(false);
          }}
          onImport={(url) => void handleImportLink(url)}
        />
      )}
    </div>
  );
}

function UploadButton({
  onUpload,
  uploading,
  label = "UPLOAD FILES",
  className = "btn-primary",
}: {
  onUpload: (files: FileList | null) => void;
  uploading: boolean;
  label?: string;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_TYPES}
        hidden
        onChange={(event) => {
          onUpload(event.target.files);
          event.target.value = "";
        }}
      />
      <button
        className={className}
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? "WORKING…" : label}
      </button>
    </>
  );
}

function LinkImportSheet({
  busy,
  onClose,
  onImport,
}: {
  busy: boolean;
  onClose: () => void;
  onImport: (url: string) => void;
}) {
  const [url, setUrl] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function submit() {
    if (busy) return;
    onImport(url);
  }

  return (
    <div className="setup-modal" role="dialog" aria-modal="true" aria-label="Import from link">
      <button className="setup-backdrop" aria-label="Close" onClick={onClose} disabled={busy} />
      <div className="setup-sheet link-import-sheet">
        <div className="setup-sheet-handle" aria-hidden />
        <div className="setup-sheet-top">
          <div>
            <div className="eyebrow">IMPORT</div>
            <h2>Paste a link</h2>
          </div>
          <button className="setup-close" onClick={onClose} aria-label="Close" disabled={busy}>
            ×
          </button>
        </div>
        <p className="link-import-copy">
          Lumio will fetch the page, extract the text, and turn it into study material.
        </p>
        <label className="search-box search-input link-import-input">
          <span>↗</span>
          <input
            ref={inputRef}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/article"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
            }}
          />
        </label>
        <button
          className="btn-primary"
          disabled={busy || !url.trim()}
          onClick={submit}
        >
          {busy ? "IMPORTING…" : "IMPORT LINK"}
        </button>
      </div>
    </div>
  );
}

function ProgressRing({
  value,
  size = 44,
  stroke = 5,
}: {
  value: number;
  size?: number;
  stroke?: number;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(value || 0)));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c - (pct / 100) * c;
  return (
    <span className="progress-ring" style={{ width: size, height: size }} aria-label={`${pct}% mastered`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          className="progress-ring-track"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          fill="none"
        />
        <circle
          className="progress-ring-value"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <strong>{pct}%</strong>
    </span>
  );
}

function TodayView({
  docs,
  wrongItems,
  streak,
  canUseAi,
  goLibrary,
  goProfile,
  openDoc,
  onStartPractice,
  onRebuildBank,
  onUpload,
  onOpenLink,
  uploading,
  onPracticeWrong,
  onClearWrong,
}: {
  docs: StoredDocument[];
  wrongItems: WrongBookItem[];
  streak: number;
  canUseAi: boolean;
  goLibrary: () => void;
  goProfile: () => void;
  openDoc: (id: string) => void;
  onStartPractice: (id: string) => void;
  onRebuildBank: (doc: StoredDocument) => void;
  onUpload: (files: FileList | null) => void;
  onOpenLink: () => void;
  uploading: boolean;
  onPracticeWrong: () => void;
  onClearWrong: () => void;
}) {
  const readyDocs = docs.filter((doc) => doc.status === "ready");
  const analyzingDocs = docs.filter(
    (doc) =>
      doc.status === "analyzing" ||
      doc.status === "uploaded" ||
      doc.bankStatus === "building",
  );
  const bankFailedDocs = readyDocs.filter((doc) => doc.bankStatus === "error");
  const dueDocs = readyDocs
    .filter((doc) => (doc.bankProgress || 0) < 100 && doc.bankStatus === "ready")
    .sort((a, b) => (a.bankProgress || 0) - (b.bankProgress || 0));
  const coolingDocs = readyDocs
    .filter((doc) => (doc.bankProgress || 0) >= 100 && doc.bankStatus === "ready")
    .slice(0, 3);
  const continueDoc = dueDocs[0] || null;
  const moreDue = dueDocs.slice(1, 4);
  const nextCooling = coolingDocs[0] || null;
  const failedDoc = bankFailedDocs[0] || null;

  if (docs.length === 0) {
    return (
      <div className="today-view">
        <div className="today-header">
          <p className="home-greeting">Today</p>
          <h1>Start learning</h1>
        </div>
        {!canUseAi ? (
          <section className="practice-focus today-focus">
            <div className="practice-focus-copy">
              <div className="eyebrow">SETUP</div>
              <h2>Add your API key</h2>
              <p>Pick OpenAI, Claude, DeepSeek, or Kimi in Profile, then paste a key to unlock quizzes.</p>
            </div>
            <button className="btn-primary practice-focus-cta" type="button" onClick={goProfile}>
              OPEN PROFILE
            </button>
          </section>
        ) : (
          <section className="practice-focus today-focus">
            <div className="practice-focus-copy">
              <div className="eyebrow">FIRST STEP</div>
              <h2>Add study material</h2>
              <p>Upload a file or paste a link. Lumio will summarize it and build a quiz.</p>
            </div>
            <div className="import-actions">
              <UploadButton
                onUpload={onUpload}
                uploading={uploading}
                label="UPLOAD A FILE"
                className="btn-primary practice-focus-cta"
              />
              <button
                className="btn-secondary practice-focus-cta"
                disabled={uploading}
                onClick={onOpenLink}
              >
                PASTE A LINK
              </button>
            </div>
          </section>
        )}
      </div>
    );
  }

  const focusMode = continueDoc
    ? "due"
    : failedDoc
      ? "bank_error"
      : analyzingDocs.length > 0
        ? "working"
        : nextCooling
          ? "cooling"
          : "empty";

  return (
    <div className="today-view">
      <div className="today-header">
        <p className="home-greeting">
          Today{streak > 0 ? ` · ${streak}-day streak` : ""}
        </p>
        <h1>
          {focusMode === "due"
            ? "Review due"
            : focusMode === "bank_error"
              ? "Needs a fix"
              : focusMode === "working"
                ? "Almost ready"
                : "You’re caught up"}
        </h1>
      </div>

      <section className="practice-focus today-focus">
        <div className="practice-focus-copy">
          <div className="eyebrow">
            {focusMode === "due"
              ? "DUE NOW"
              : focusMode === "bank_error"
                ? "BANK FAILED"
                : focusMode === "working"
                  ? "WORKING"
                  : "UP NEXT"}
          </div>
          <h2>
            {focusMode === "due" && continueDoc ? (
              <DocName name={continueDoc.name} maxWords={4} maxChars={26} />
            ) : focusMode === "bank_error" && failedDoc ? (
              <DocName name={failedDoc.name} maxWords={4} maxChars={26} />
            ) : focusMode === "working" ? (
              "Analyzing your file…"
            ) : nextCooling ? (
              <DocName name={nextCooling.name} maxWords={4} maxChars={26} />
            ) : (
              "Open your library"
            )}
          </h2>
          <p>
            {focusMode === "due" && continueDoc ? (
              <>
                {continueDoc.category} · {continueDoc.bankProgress || 0}% of bank mastered
              </>
            ) : focusMode === "bank_error" && failedDoc ? (
              failedDoc.bankError || "Question bank failed — rebuild to practice"
            ) : focusMode === "working" ? (
              "This usually takes a moment"
            ) : nextCooling ? (
              "This bank is complete — retake anytime from Library"
            ) : (
              "Upload or finish analysis to practice"
            )}
          </p>
        </div>
        {focusMode === "due" && continueDoc ? (
          <button
            className="btn-primary practice-focus-cta"
            type="button"
            onClick={() => onStartPractice(continueDoc.id)}
          >
            START PRACTICE
          </button>
        ) : focusMode === "bank_error" && failedDoc ? (
          <button
            className="btn-primary practice-focus-cta"
            type="button"
            onClick={() => onRebuildBank(failedDoc)}
          >
            RETRY BANK
          </button>
        ) : (
          <button className="btn-primary practice-focus-cta" type="button" onClick={goLibrary}>
            OPEN LIBRARY
          </button>
        )}
      </section>

      {wrongItems.length > 0 ? (
        <>
          <button className="practice-secondary" type="button" onClick={onPracticeWrong}>
            <span className="practice-secondary-icon">↻</span>
            <span className="practice-secondary-copy">
              <strong>Review mistakes</strong>
              <small>
                {wrongItems.length} question{wrongItems.length === 1 ? "" : "s"} waiting
              </small>
            </span>
            <span className="practice-secondary-go">Retry</span>
          </button>
          <button className="btn-ghost practice-clear" type="button" onClick={onClearWrong}>
            Clear wrong book
          </button>
        </>
      ) : null}

      {analyzingDocs.length > 0 ? (
        <div className="today-status today-status-duck">
          <DuckLoader
            phase={
              analyzingDocs.some((doc) => doc.bankStatus === "building")
                ? "building"
                : "analyzing"
            }
            label="loading"
          />
          <p>
            Reading {analyzingDocs.length} file{analyzingDocs.length === 1 ? "" : "s"}…
          </p>
        </div>
      ) : null}

      {bankFailedDocs.length > 1 ? (
        <div className="today-more">
          <div className="section-row">
            <h2>Also needs fix</h2>
          </div>
          {bankFailedDocs.slice(1, 4).map((doc) => (
            <button key={doc.id} className="today-file-row" onClick={() => openDoc(doc.id)}>
              <span className="today-file-main">
                <DocName name={doc.name} className="doc-name-strong" maxWords={3} maxChars={24} />
                <span className="file-ring-placeholder is-error" aria-hidden>
                  !
                </span>
              </span>
              <small>Bank failed</small>
            </button>
          ))}
        </div>
      ) : null}

      {moreDue.length > 0 ? (
        <div className="today-more">
          <div className="section-row">
            <h2>Also due</h2>
            <button className="text-upload" onClick={goLibrary}>
              Library
            </button>
          </div>
          {moreDue.map((doc) => (
            <button
              key={doc.id}
              className="today-file-row"
              onClick={() => onStartPractice(doc.id)}
            >
              <span className="today-file-main">
                <DocName name={doc.name} className="doc-name-strong" maxWords={3} maxChars={24} />
                <ProgressRing value={doc.bankProgress || 0} size={36} stroke={4} />
              </span>
              <small>{doc.category}</small>
            </button>
          ))}
        </div>
      ) : null}

      {coolingDocs.length > 0 ? (
        <div className="today-more">
          <div className="section-row">
            <h2>Cooling</h2>
          </div>
          {coolingDocs.map((doc) => (
            <button key={doc.id} className="today-file-row" onClick={() => openDoc(doc.id)}>
              <span className="today-file-main">
                <DocName name={doc.name} className="doc-name-strong" maxWords={3} maxChars={24} />
                <ProgressRing value={doc.bankProgress || 0} size={36} stroke={4} />
              </span>
              <small>Bank complete</small>
            </button>
          ))}
        </div>
      ) : readyDocs.length === 0 ? (
        <button className="today-library-link" type="button" onClick={goLibrary}>
          Browse library
        </button>
      ) : null}
    </div>
  );
}

function ProfileView({
  xp,
  streak,
  fileCount,
  wrongCount,
  muted,
  theme,
  onToggleMute,
  onThemeChange,
  onOpenWrongBook,
  onApiKeyChange,
  notify,
}: {
  xp: number;
  streak: number;
  fileCount: number;
  wrongCount: number;
  muted: boolean;
  theme: AppTheme;
  onToggleMute: () => void;
  onThemeChange: (theme: AppTheme) => void;
  onOpenWrongBook: () => void;
  onApiKeyChange: () => void;
  notify: (message: string) => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [provider, setProvider] = useState<AiProvider>("deepseek");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [savedKey, setSavedKey] = useState("");
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    const nextProvider = loadAiProvider();
    setProvider(nextProvider);
    setSavedKey(loadAiApiKey(nextProvider));
  }, []);

  function selectProvider(next: AiProvider) {
    setProvider(next);
    saveAiProvider(next);
    setSavedKey(loadAiApiKey(next));
    setApiKeyDraft("");
    setShowKey(false);
    onApiKeyChange();
  }

  function saveKey() {
    const next = apiKeyDraft.trim();
    if (!next) {
      notify("Paste an API key first");
      return;
    }
    saveAiApiKey(provider, next);
    saveAiProvider(provider);
    setSavedKey(next);
    setApiKeyDraft("");
    setShowKey(false);
    onApiKeyChange();
    const label = AI_PROVIDERS.find((item) => item.id === provider)?.label || provider;
    notify(`${label} key saved on this device`);
  }

  function clearKey() {
    saveAiApiKey(provider, "");
    setSavedKey("");
    setApiKeyDraft("");
    onApiKeyChange();
    notify("API key cleared");
  }

  const providerMeta = AI_PROVIDERS.find((item) => item.id === provider) || AI_PROVIDERS[0];

  return (
    <div className="profile-view">
      <div className="profile-card">
        <div className="profile-avatar">HM</div>
        <div>
          <h1>Hongman Yi</h1>
          <p>Learner</p>
        </div>
      </div>

      <div className="profile-stats">
        <div className="profile-stat">
          <strong>{xp.toLocaleString()}</strong>
          <span>Total XP</span>
        </div>
        <div className="profile-stat">
          <strong>{streak}</strong>
          <span>Streak</span>
        </div>
        <div className="profile-stat">
          <strong>{wrongCount}</strong>
          <span>Wrong</span>
        </div>
      </div>

      <section className="settings-card">
        <div className="eyebrow">PREFERENCES</div>
        <h2>Look & sound</h2>
        <p>Theme and sound effects for practice sessions.</p>

        <div className="prefs-block">
          <div className="prefs-label">Appearance</div>
          <div className="theme-picker" role="group" aria-label="Theme">
            <button
              type="button"
              className={`theme-option ${theme === "duo" ? "is-active" : ""}`}
              onClick={() => onThemeChange("duo")}
            >
              <span className="theme-swatch theme-swatch-duo" aria-hidden />
              <strong>Duo</strong>
              <small>Blue & green</small>
            </button>
            <button
              type="button"
              className={`theme-option ${theme === "bloom" ? "is-active" : ""}`}
              onClick={() => onThemeChange("bloom")}
            >
              <span className="theme-swatch theme-swatch-bloom" aria-hidden />
              <strong>Bloom</strong>
              <small>Warm & calm</small>
            </button>
          </div>
        </div>

        <div className="prefs-block prefs-block-sound">
          <div className="prefs-label">Sound effects</div>
          <button className="prefs-sound-row" type="button" onClick={onToggleMute}>
            <span className="home-action-icon sky prefs-sound-icon" aria-hidden>
              {muted ? "🔇" : "🔊"}
            </span>
            <span className="prefs-sound-copy">
              <strong>{muted ? "Muted" : "On"}</strong>
              <small>{muted ? "Tap to turn sounds on" : "Tap to mute"}</small>
            </span>
          </button>
        </div>
      </section>

      <section className={`settings-card settings-collapsible${settingsOpen ? " is-open" : ""}`}>
        <button
          className="settings-toggle"
          type="button"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((value) => !value)}
        >
          <div>
            <div className="eyebrow">SETTINGS</div>
            <h2>API keys</h2>
            <p>
              {savedKey
                ? `${providerMeta.label} · ${maskApiKey(savedKey)}`
                : "Choose a provider, then paste your key"}
            </p>
          </div>
          <span className="settings-chevron" aria-hidden>
            {settingsOpen ? "▴" : "▾"}
          </span>
        </button>

        {settingsOpen ? (
          <div className="settings-panel">
            <div className="prefs-label">Provider</div>
            <div className="provider-chip-row" role="group" aria-label="AI provider">
              {AI_PROVIDERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`chip${provider === item.id ? " active" : ""}`}
                  onClick={() => selectProvider(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <label className="search-box search-input settings-key-input">
              <span>∗</span>
              <input
                type={showKey ? "text" : "password"}
                value={apiKeyDraft}
                onChange={(event) => setApiKeyDraft(event.target.value)}
                placeholder={
                  savedKey
                    ? `Saved · ${maskApiKey(savedKey)}`
                    : providerMeta.placeholder
                }
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
              />
            </label>

            <div className="settings-actions">
              <button
                className="btn-primary"
                type="button"
                onClick={saveKey}
                disabled={!apiKeyDraft.trim()}
              >
                SAVE KEY
              </button>
              <button
                className="btn-secondary"
                type="button"
                onClick={() => setShowKey((value) => !value)}
                disabled={!apiKeyDraft}
              >
                {showKey ? "HIDE" : "SHOW"}
              </button>
              {savedKey ? (
                <button className="btn-ghost" type="button" onClick={clearKey}>
                  Clear
                </button>
              ) : null}
            </div>
            <small className="settings-hint">
              {savedKey
                ? `Ready with ${providerMeta.label}`
                : `Get a key at ${providerMeta.hint}. Stays on this device.`}
            </small>
          </div>
        ) : null}
      </section>

      <button className="home-action" onClick={onOpenWrongBook}>
        <span className="home-action-icon peach">↻</span>
        <div className="home-action-copy">
          <strong>Wrong book</strong>
          <small>
            {wrongCount === 0
              ? "No missed questions yet"
              : `${wrongCount} question${wrongCount === 1 ? "" : "s"} to retry`}
          </small>
        </div>
      </button>

      <div className="profile-note">
        <b>{fileCount}</b> file{fileCount === 1 ? "" : "s"} in your library
      </div>
    </div>
  );
}

function LibraryView({
  docs,
  ready,
  uploading,
  onUpload,
  onOpenLink,
  onDelete,
  onDeleteMany,
  onOpen,
  onRetryAnalyze,
  onRetryBank,
}: {
  docs: StoredDocument[];
  ready: boolean;
  uploading: boolean;
  onUpload: (files: FileList | null) => void;
  onOpenLink: () => void;
  onDelete: (id: string, name: string) => void;
  onDeleteMany: (ids: string[]) => boolean | Promise<boolean>;
  onOpen: (id: string) => void;
  onRetryAnalyze: (doc: StoredDocument) => void;
  onRetryBank: (doc: StoredDocument) => void;
}) {
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [openSwipeId, setOpenSwipeId] = useState<string | null>(null);

  const filtered = docs.filter((doc) =>
    `${doc.name} ${doc.category}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const grouped = useMemo(() => {
    const map = new Map<string, StoredDocument[]>();
    for (const doc of filtered) {
      const key = doc.category || "Uncategorized";
      const list = map.get(key) || [];
      list.push(doc);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered]);

  function exitSelectMode() {
    setSelecting(false);
    setSelectedIds(new Set());
    setOpenSwipeId(null);
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelectedIds(new Set(filtered.map((doc) => doc.id)));
  }

  const selectedCount = selectedIds.size;

  return (
    <div className={`library-view${selecting ? " is-selecting" : ""}`}>
      <div className="library-hero library-hero-row">
        <div>
          <h1>Your library</h1>
          <p>
            {!ready
              ? "Loading…"
              : docs.length === 0
                ? "No files uploaded yet"
                : `${docs.length} file${docs.length === 1 ? "" : "s"} · AI organized`}
          </p>
        </div>
        <div className="library-action-row">
          <button
            className="btn-secondary library-upload-btn"
            disabled={uploading}
            onClick={onOpenLink}
          >
            LINK
          </button>
          <UploadButton
            onUpload={onUpload}
            uploading={uploading}
            label="UPLOAD"
            className="btn-primary library-upload-btn"
          />
        </div>
      </div>

      <label className="search-box search-input">
        <span>⌕</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search files or folders…"
          disabled={docs.length === 0}
        />
      </label>

      {docs.length > 0 ? (
        <div className="library-select-row">
          {selecting ? (
            <>
              <span className="library-select-hint">
                {selectedCount === 0 ? "Tap to select" : `${selectedCount} selected`}
              </span>
              <div className="library-select-actions">
                {filtered.length > 0 ? (
                  <button
                    className="library-select-link"
                    type="button"
                    onClick={selectAllFiltered}
                  >
                    Select all
                  </button>
                ) : null}
                <button
                  className="library-select-link"
                  type="button"
                  onClick={exitSelectMode}
                >
                  Done
                </button>
              </div>
            </>
          ) : (
            <button
              className="library-select-link library-select-link-end"
              type="button"
              onClick={() => {
                setSelecting(true);
                setOpenSwipeId(null);
                setSelectedIds(new Set());
              }}
            >
              Select
            </button>
          )}
        </div>
      ) : null}

      {!ready ? (
        <p className="muted-line">Loading your library…</p>
      ) : docs.length === 0 ? (
        <section className="empty-files">
          <div className="empty-icon">▣</div>
          <h2>No files yet</h2>
          <p>Upload a document or paste a link. DeepSeek will summarize and file it into a category.</p>
          <div className="import-actions">
            <UploadButton onUpload={onUpload} uploading={uploading} label="UPLOAD A FILE" />
            <button className="btn-secondary" disabled={uploading} onClick={onOpenLink}>
              PASTE A LINK
            </button>
          </div>
        </section>
      ) : filtered.length === 0 ? (
        <p className="muted-line">No files match “{query}”.</p>
      ) : (
        <div className="category-stack">
          {grouped.map(([category, items]) => (
            <section className="category-group" key={category}>
              <div className="category-head">
                <h3>{category}</h3>
                <small>
                  {items.length} file{items.length === 1 ? "" : "s"}
                </small>
              </div>
              <div className="file-list">
                {items.map((doc) => (
                  <LibraryFileRow
                    key={doc.id}
                    doc={doc}
                    selecting={selecting}
                    selected={selectedIds.has(doc.id)}
                    swipeOpen={openSwipeId === doc.id}
                    onSwipeOpenChange={(open) =>
                      setOpenSwipeId((current) =>
                        open ? doc.id : current === doc.id ? null : current,
                      )
                    }
                    onToggleSelect={() => toggleSelected(doc.id)}
                    onOpen={() => onOpen(doc.id)}
                    onDelete={() => onDelete(doc.id, doc.name)}
                    onRetryAnalyze={() => onRetryAnalyze(doc)}
                    onRetryBank={() => onRetryBank(doc)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {selecting && selectedCount > 0 ? (
        <div className="library-batch-bar">
          <span>
            {selectedCount} selected
          </span>
          <button
            className="btn-primary library-batch-delete"
            type="button"
            onClick={() => {
              const ids = Array.from(selectedIds);
              void (async () => {
                const deleted = await onDeleteMany(ids);
                if (deleted) exitSelectMode();
              })();
            }}
          >
            DELETE
          </button>
        </div>
      ) : null}
    </div>
  );
}

const SWIPE_DELETE_WIDTH = 84;

function LibraryFileRow({
  doc,
  selecting,
  selected,
  swipeOpen,
  onSwipeOpenChange,
  onToggleSelect,
  onOpen,
  onDelete,
  onRetryAnalyze,
  onRetryBank,
}: {
  doc: StoredDocument;
  selecting: boolean;
  selected: boolean;
  swipeOpen: boolean;
  onSwipeOpenChange: (open: boolean) => void;
  onToggleSelect: () => void;
  onOpen: () => void;
  onDelete: () => void;
  onRetryAnalyze: () => void;
  onRetryBank: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef(0);
  const startY = useRef(0);
  const baseOffset = useRef(0);
  const axis = useRef<"none" | "x" | "y">("none");
  const active = useRef(false);
  const offsetRef = useRef(0);
  const rowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  useEffect(() => {
    if (selecting) {
      setOffset(0);
      return;
    }
    setOffset(swipeOpen ? -SWIPE_DELETE_WIDTH : 0);
  }, [swipeOpen, selecting]);

  function finishSwipe() {
    if (!active.current) return;
    active.current = false;
    setDragging(false);
    if (axis.current !== "x") {
      axis.current = "none";
      return;
    }
    axis.current = "none";
    const shouldOpen = offsetRef.current <= -SWIPE_DELETE_WIDTH * 0.45;
    onSwipeOpenChange(shouldOpen);
    setOffset(shouldOpen ? -SWIPE_DELETE_WIDTH : 0);
  }

  return (
    <div className={`file-swipe${selecting ? " is-selecting" : ""}${selected ? " is-selected" : ""}`}>
      <div className="file-swipe-actions" aria-hidden={selecting || offset === 0}>
        <button
          className="file-swipe-delete"
          type="button"
          tabIndex={swipeOpen ? 0 : -1}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onSwipeOpenChange(false);
            onDelete();
          }}
        >
          Delete
        </button>
      </div>
      <div
        ref={rowRef}
        className="file-row"
        style={{
          transform: `translateX(${offset}px)`,
          transition: dragging ? "none" : "transform 0.22s ease",
        }}
        onPointerDown={(event) => {
          if (selecting || event.button !== 0) return;
          // Ignore press on nested action buttons (retry)
          const target = event.target as HTMLElement;
          if (target.closest("button.text-upload, button.file-swipe-delete")) return;
          active.current = true;
          axis.current = "none";
          startX.current = event.clientX;
          startY.current = event.clientY;
          baseOffset.current = swipeOpen ? -SWIPE_DELETE_WIDTH : 0;
          setDragging(true);
          rowRef.current?.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!active.current || selecting) return;
          const dx = event.clientX - startX.current;
          const dy = event.clientY - startY.current;
          if (axis.current === "none") {
            if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
            axis.current = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
            if (axis.current === "y") {
              active.current = false;
              setDragging(false);
              try {
                rowRef.current?.releasePointerCapture(event.pointerId);
              } catch {
                /* ignore */
              }
              return;
            }
          }
          if (axis.current !== "x") return;
          const next = Math.min(0, Math.max(-SWIPE_DELETE_WIDTH, baseOffset.current + dx));
          offsetRef.current = next;
          setOffset(next);
        }}
        onPointerUp={() => finishSwipe()}
        onPointerCancel={() => finishSwipe()}
      >
        {selecting ? (
          <button
            className={`file-check${selected ? " is-on" : ""}`}
            type="button"
            aria-label={selected ? "Deselect file" : "Select file"}
            aria-pressed={selected}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleSelect();
            }}
          >
            {selected ? "✓" : ""}
          </button>
        ) : null}
        <button
          className="file-main"
          type="button"
          onClick={() => {
            if (selecting) {
              onToggleSelect();
              return;
            }
            if (swipeOpen || offsetRef.current < -12) {
              onSwipeOpenChange(false);
              setOffset(0);
              return;
            }
            onOpen();
          }}
        >
          <span className={`file-type kind-${fileKind(doc).toLowerCase()}`}>
            {fileKind(doc)}
          </span>
          <div className="file-copy">
            <DocName name={doc.name} className="doc-name-title" />
            <small>
              {formatBytes(doc.size)} · {statusLabel(doc)}
            </small>
          </div>
        </button>
        {doc.status === "error" && !selecting ? (
          <button
            className="text-upload"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onRetryAnalyze();
            }}
          >
            Retry
          </button>
        ) : null}
        {doc.status === "ready" && doc.bankStatus === "error" && !selecting ? (
          <button
            className="text-upload"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onRetryBank();
            }}
          >
            Retry
          </button>
        ) : null}
        {doc.status === "ready" && doc.bankStatus !== "error" ? (
          doc.bankStatus === "building" ? (
            <span className="file-ring-placeholder" aria-label="Building bank">
              …
            </span>
          ) : (
            <ProgressRing value={doc.bankProgress || 0} size={36} stroke={4} />
          )
        ) : doc.status === "analyzing" || doc.status === "uploaded" ? (
          <span className="file-ring-placeholder" aria-label="Processing">
            …
          </span>
        ) : doc.status === "error" || doc.bankStatus === "error" ? (
          <span className="file-ring-placeholder is-error" aria-hidden>
            !
          </span>
        ) : (
          <span className="file-ring-placeholder" aria-hidden>
            …
          </span>
        )}
      </div>
    </div>
  );
}

function statusLabel(doc: StoredDocument): string {
  if (doc.status === "analyzing") return "Analyzing…";
  if (doc.status === "uploaded") return "Uploaded";
  if (doc.status === "error") return doc.analysisError || "Error";
  if (doc.bankStatus === "building") return "Building bank…";
  if (doc.bankStatus === "error") return "Bank failed";
  if (doc.status === "ready") return "Ready";
  return "Uploaded";
}

function DocumentDetailView({
  doc,
  wrongItems,
  onBack,
  onRetry,
  onDelete,
  notify,
  onPracticeWrong,
  onClearWrong,
  onQuizReady,
  onRebuildBank,
}: {
  doc: StoredDocument;
  wrongItems: WrongBookItem[];
  onBack: () => void;
  onRetry: () => void;
  onDelete: () => void;
  notify: (m: string) => void;
  onPracticeWrong: () => void;
  onClearWrong: () => void;
  onQuizReady: (quiz: StoredQuiz) => void;
  onRebuildBank: () => void;
}) {
  const [count, setCount] = useState<PracticeCount>(5);
  const [style, setStyle] = useState<PracticeStyle>("all_mcq");
  const [pool, setPool] = useState<PracticePool>("key");
  const [starting, setStarting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);
  const [bank, setBank] = useState<QuestionBank | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [nextAttempts, nextBank] = await Promise.all([
        listAttemptsForDocument(doc.id),
        getQuestionBank(doc.id),
      ]);
      if (!alive) return;
      setAttempts(nextAttempts.slice(0, 8));
      setBank(nextBank);
    })();
    return () => {
      alive = false;
    };
  }, [doc.id, doc.bankProgress, doc.bankStatus, doc.practiceCount]);

  const stats = bankStats(bank);

  async function startPractice() {
    if (doc.status !== "ready") {
      notify("Wait for analysis to finish");
      return;
    }
    if (doc.bankStatus === "building") {
      notify("Question bank is still building");
      return;
    }
    let active = bank;
    if (!active || active.questions.length === 0) {
      notify("No question bank yet — rebuild from settings");
      return;
    }
    setStarting(true);
    try {
      const sampled = samplePracticeRound(active, { pool, count, style });
      if (sampled.length === 0) {
        notify(pool === "key" ? "No key questions in this bank yet" : "Question bank is empty");
        return;
      }
      const questions = sampled;
      const quiz: StoredQuiz = {
        id: createQuizId(),
        documentId: doc.id,
        mode: "quiz_bank",
        config: {
          count: count === "full" ? questions.length : Number(count),
          style,
          pool,
        },
        questions: stripBankMeta(questions),
        createdAt: Date.now(),
      };
      await saveQuiz(quiz);
      onQuizReady(quiz);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not start practice");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="doc-detail">
      <div className="doc-detail-top">
        <button className="back-link" onClick={onBack}>
          ← Library
        </button>
        <button className="file-delete detail-delete" type="button" onClick={onDelete}>
          Delete
        </button>
      </div>
      <div className="library-hero doc-hero">
        <div className="doc-hero-row">
          <div>
            <h1>
              <DocName name={doc.name} className="doc-name-hero" maxWords={4} maxChars={28} />
            </h1>
            <p>
              {doc.category} · {statusLabel(doc)}
              {doc.sourceUrl ? ` · Link` : ""}
            </p>
          </div>
          {doc.status === "ready" ? <ProgressRing value={doc.bankProgress || 0} size={64} stroke={6} /> : null}
        </div>
        {doc.status === "ready" ? (
          <small className="bank-meta">
            {stats.total
              ? `${stats.mastered}/${stats.total} bank · ${stats.keyTotal} key questions`
              : doc.bankStatus === "building"
                ? "Building question bank…"
                : doc.bankStatus === "error"
                  ? doc.bankError || "Bank failed"
                  : "Take a quiz to start mastery"}
          </small>
        ) : null}
        {doc.sourceUrl ? (
          <a className="source-link" href={doc.sourceUrl} target="_blank" rel="noreferrer">
            {doc.sourceUrl.replace(/^https?:\/\//i, "")}
          </a>
        ) : null}
      </div>

      {doc.status === "error" && (
        <section className="continue-sheet">
          <div className="eyebrow">ANALYSIS FAILED</div>
          <h3>Couldn’t organize this file</h3>
          <p>{doc.analysisError || "Unknown error"}</p>
          <button className="btn-primary" onClick={onRetry}>
            RETRY ANALYSIS
          </button>
        </section>
      )}

      {(doc.status === "analyzing" || doc.status === "uploaded" || doc.bankStatus === "building") && (
        <section className="analyze-card is-duck">
          <div className="analyze-card-copy">
            <div className="eyebrow">{doc.bankStatus === "building" ? "BANK" : "ANALYZING"}</div>
            <h3>
              {doc.bankStatus === "building"
                ? "Building your question bank"
                : "DeepSeek is reading this file"}
            </h3>
          </div>
          <DuckLoader
            key={`${doc.id}-${doc.bankStatus === "building" ? "bank" : "analyze"}`}
            phase={doc.bankStatus === "building" ? "building" : "analyzing"}
            label="loading"
          />
        </section>
      )}

      {doc.status === "ready" && doc.bankStatus === "error" ? (
        <section className="continue-sheet">
          <div className="eyebrow">BANK FAILED</div>
          <h3>Couldn’t build the question bank</h3>
          <p>{doc.bankError || "Try again — your knowledge tree is still saved."}</p>
          <button className="btn-primary" onClick={onRebuildBank}>
            RETRY BANK
          </button>
        </section>
      ) : null}

      {doc.status === "ready" && doc.bankStatus !== "error" ? (
        <PracticeFocusCard
          count={count}
          setCount={setCount}
          style={style}
          setStyle={setStyle}
          pool={pool}
          setPool={setPool}
          starting={starting}
          showSettings={showSettings}
          setShowSettings={setShowSettings}
          onStart={() => void startPractice()}
          bankReady={doc.bankStatus === "ready" && stats.total > 0}
          bankBuilding={doc.bankStatus === "building"}
          keyTotal={stats.keyTotal}
          total={stats.total}
          onRebuildBank={onRebuildBank}
          status={doc.status}
        />
      ) : null}

      {doc.status === "ready" && attempts.length > 0 ? (
        <section className="history-card">
          <div className="section-row">
            <h2>Recent attempts</h2>
          </div>
          <div className="history-list">
            {attempts.map((attempt) => (
              <div key={attempt.id} className="history-row is-static">
                <span>
                  <strong>{Math.round(attempt.accuracy * 100)}% accuracy</strong>
                  <small>
                    {attempt.correct}/{attempt.total} · {formatRelativeTime(attempt.finishedAt)}
                  </small>
                </span>
                <span className="history-meta">+{attempt.sessionXp} XP</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {doc.status === "ready" && wrongItems.length > 0 ? (
        <button className="practice-secondary" type="button" onClick={onPracticeWrong}>
          <span className="practice-secondary-icon">↻</span>
          <span className="practice-secondary-copy">
            <strong>Review mistakes</strong>
            <small>
              {wrongItems.length} question{wrongItems.length === 1 ? "" : "s"} from this file
            </small>
          </span>
          <span className="practice-secondary-go">Retry</span>
        </button>
      ) : null}

      {doc.status === "ready" && wrongItems.length > 0 ? (
        <button className="btn-ghost practice-clear" type="button" onClick={onClearWrong}>
          Clear mistakes for this file
        </button>
      ) : null}

      <SummaryPanel doc={doc} showSummary={showSummary} setShowSummary={setShowSummary} />
    </div>
  );
}

function QuizSetupModal({
  doc,
  queueIndex = 0,
  queueTotal = 1,
  onClose,
  onRetry,
  onRetryBank,
  notify,
  onStartPractice,
  onOpenDoc,
  onNextFile,
}: {
  doc: StoredDocument;
  queueIndex?: number;
  queueTotal?: number;
  onClose: () => void;
  onRetry: () => void;
  onRetryBank: () => void;
  notify: (m: string) => void;
  onStartPractice: () => void;
  onOpenDoc: () => void;
  onNextFile?: () => void;
}) {
  const multi = queueTotal > 1;
  const hasNext = Boolean(onNextFile) && queueIndex < queueTotal - 1;

  return (
    <div className="setup-modal" role="dialog" aria-modal="true" aria-label="Upload setup">
      <button className="setup-backdrop" aria-label="Close" onClick={onClose} />
      <div className="setup-sheet">
        <div className="setup-sheet-handle" aria-hidden />
        <div className="setup-sheet-top">
          <div>
            <div className="eyebrow">
              {multi ? `FILE ${queueIndex + 1} OF ${queueTotal}` : "UPLOADED"}
            </div>
            <h2>
              <DocName name={doc.name} className="doc-name-hero" maxWords={4} maxChars={26} />
            </h2>
            <p>{statusLabel(doc)}</p>
          </div>
          <button className="setup-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {doc.status === "error" ? (
          <section className="continue-sheet">
            <div className="eyebrow">ANALYSIS FAILED</div>
            <h3>Couldn’t analyze this file</h3>
            <p>{doc.analysisError || "Unknown error"}</p>
            <div className="import-actions">
              <button className="btn-primary" onClick={onRetry}>
                RETRY ANALYSIS
              </button>
              {hasNext ? (
                <button className="btn-secondary" onClick={onNextFile}>
                  NEXT FILE
                </button>
              ) : null}
            </div>
          </section>
        ) : doc.bankStatus === "error" ? (
          <section className="continue-sheet">
            <div className="eyebrow">BANK FAILED</div>
            <h3>Couldn’t build the question bank</h3>
            <p>{doc.bankError || "Try again — your knowledge tree is still saved."}</p>
            <div className="import-actions">
              <button className="btn-primary" onClick={onRetryBank}>
                RETRY BANK
              </button>
              {hasNext ? (
                <button className="btn-secondary" onClick={onNextFile}>
                  NEXT FILE
                </button>
              ) : null}
            </div>
          </section>
        ) : (
          <section className="continue-sheet">
            <div className="eyebrow">
              {doc.bankStatus === "building"
                ? "BUILDING BANK"
                : doc.bankStatus === "ready"
                  ? "READY"
                  : "WORKING"}
            </div>
            <h3>
              {doc.bankStatus === "ready"
                ? "Ready to practice"
                : doc.bankStatus === "building"
                  ? "Creating your question bank"
                  : "Building knowledge tree"}
            </h3>
            {doc.bankStatus === "ready" ? (
              <p>
                {multi
                  ? "Practice this file, or jump to the next one in your upload."
                  : "Start a quick round now, or open the file to customize."}
              </p>
            ) : (
              <DuckLoader
                key={`${doc.id}-${doc.bankStatus === "building" ? "bank" : "analyze"}`}
                phase={doc.bankStatus === "building" ? "building" : "analyzing"}
                label="loading"
              />
            )}
            {doc.bankStatus === "ready" ? (
              <div className="import-actions">
                <button
                  className="btn-primary"
                  onClick={() => {
                    onStartPractice();
                    notify("Starting practice");
                  }}
                >
                  START PRACTICE
                </button>
                {hasNext ? (
                  <button className="btn-secondary" onClick={onNextFile}>
                    NEXT FILE
                  </button>
                ) : (
                  <button className="btn-secondary" onClick={onOpenDoc}>
                    CUSTOMIZE
                  </button>
                )}
              </div>
            ) : hasNext ? (
              <button className="btn-secondary" type="button" onClick={onNextFile}>
                SKIP TO NEXT
              </button>
            ) : null}
          </section>
        )}
      </div>
    </div>
  );
}

function PracticeFocusCard({
  count,
  setCount,
  style,
  setStyle,
  pool,
  setPool,
  starting,
  showSettings,
  setShowSettings,
  onStart,
  bankReady,
  bankBuilding,
  keyTotal,
  total,
  onRebuildBank,
  status = "ready",
}: {
  count: PracticeCount;
  setCount: (count: PracticeCount) => void;
  style: PracticeStyle;
  setStyle: (style: PracticeStyle) => void;
  pool: PracticePool;
  setPool: (pool: PracticePool) => void;
  starting: boolean;
  showSettings: boolean;
  setShowSettings: (value: boolean | ((current: boolean) => boolean)) => void;
  onStart: () => void;
  bankReady: boolean;
  bankBuilding: boolean;
  keyTotal: number;
  total: number;
  onRebuildBank: () => void;
  status?: StoredDocument["status"];
}) {
  const busy = starting || status === "analyzing" || status === "uploaded" || bankBuilding;
  const styleLabel = style === "all_mcq" ? "Multiple choice" : "Mixed types";
  const poolLabel = pool === "key" ? "Key knowledge" : "Full bank";
  const countLabel = count === "full" ? "All questions" : `${count} questions`;

  return (
    <section className="practice-focus">
      <div className="practice-focus-copy">
        <div className="eyebrow">PRACTICE</div>
        <h2>Start a round</h2>
        <p>
          {countLabel} · {poolLabel} · {styleLabel}
          {total ? ` · Bank ${total}Q` : ""}
        </p>
      </div>

      <button
        className="btn-primary practice-focus-cta"
        disabled={!bankReady || busy}
        onClick={onStart}
      >
        {bankBuilding
          ? "BUILDING BANK…"
          : starting
            ? "STARTING…"
            : "START PRACTICE"}
      </button>

      <button
        className="practice-settings-toggle"
        type="button"
        onClick={() => setShowSettings((value) => !value)}
      >
        {showSettings ? "Hide customize" : "Customize"}
        <span>{showSettings ? "▴" : "▾"}</span>
      </button>

      {showSettings ? (
        <div className="practice-settings">
          <div className="config-block">
            <label>Question pool</label>
            <div className="chip-row">
              <button
                className={pool === "key" ? "chip active" : "chip"}
                onClick={() => setPool("key")}
                type="button"
              >
                Key ({keyTotal})
              </button>
              <button
                className={pool === "all" ? "chip active" : "chip"}
                onClick={() => setPool("all")}
                type="button"
              >
                All ({total})
              </button>
            </div>
          </div>

          <div className="config-block">
            <label>How many questions?</label>
            <div className="chip-row">
              {([5, 10, 15, "full"] as const).map((value) => (
                <button
                  key={String(value)}
                  className={count === value ? "chip active" : "chip"}
                  onClick={() => setCount(value)}
                  type="button"
                >
                  {value === "full" ? "Full pool" : value}
                </button>
              ))}
            </div>
            <p className="config-hint">
              Default samples 5 from key. Full pool runs every question in the selected pool
              (key-first). Rounds mix ~60% new · 20% missed · 20% past.
            </p>
          </div>

          <div className="config-block">
            <label>Question style</label>
            <div className="chip-row">
              <button
                className={style === "all_mcq" ? "chip active" : "chip"}
                onClick={() => setStyle("all_mcq")}
                type="button"
              >
                Multiple choice
              </button>
              <button
                className={style === "mixed" ? "chip active" : "chip"}
                onClick={() => setStyle("mixed")}
                type="button"
              >
                Mixed
              </button>
            </div>
          </div>

          <button className="btn-ghost" type="button" onClick={onRebuildBank}>
            Rebuild question bank
          </button>
        </div>
      ) : null}
    </section>
  );
}

function SummaryPanel({
  doc,
  showSummary,
  setShowSummary,
}: {
  doc: StoredDocument;
  showSummary: boolean;
  setShowSummary: (value: boolean | ((current: boolean) => boolean)) => void;
}) {
  const analyzing = doc.status === "analyzing" || doc.status === "uploaded";
  const knowledge = doc.knowledge || [];
  const keyNodes = knowledge.filter((node) => node.isKey);
  const moreNodes = knowledge.filter((node) => !node.isKey);
  const [showMore, setShowMore] = useState(moreNodes.length <= 6);

  useEffect(() => {
    setShowMore(moreNodes.length <= 6);
  }, [doc.id, moreNodes.length]);

  const visibleMore = showMore ? moreNodes : moreNodes.slice(0, 0);
  const rootLabel = doc.category && doc.category !== "Uncategorized" ? doc.category : "Concepts";

  return (
    <section className="summary-card">
      <button className="summary-toggle" onClick={() => setShowSummary((value) => !value)}>
        <span>Knowledge tree</span>
        <span>{showSummary ? "Hide" : "Show"}</span>
      </button>

      {analyzing ? (
        <div className="analyze-inline">
          <div className="analyze-orbit tiny" aria-hidden />
          <div>
            <p className="summary-pending">Reading your document…</p>
          </div>
        </div>
      ) : null}

      {doc.status === "ready" && showSummary ? (
        <>
          <p className="kt-summary">{doc.summary || "No summary"}</p>

          {knowledge.length > 0 ? (
            <div className="knowledge-tree" role="tree" aria-label="Knowledge tree">
              <div className="kt-root">
                <span className="kt-dot kt-dot-root" aria-hidden />
                <div className="kt-copy">
                  <strong>{rootLabel}</strong>
                  <small>
                    {keyNodes.length} key · {knowledge.length} concepts
                  </small>
                </div>
              </div>

              {keyNodes.length > 0 ? (
                <div className="kt-branch">
                  <div className="kt-branch-label">
                    <span className="kt-dot kt-dot-label" aria-hidden />
                    <span>Key</span>
                  </div>
                  {keyNodes.map((node) => (
                    <div className="kt-node is-key" key={node.id} role="treeitem">
                      <span className="kt-dot" aria-hidden />
                      <div className="kt-copy">
                        <strong>{node.title}</strong>
                        <small>{node.point}</small>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {moreNodes.length > 0 ? (
                <div className="kt-branch is-more">
                  <div className="kt-branch-label">
                    <span className="kt-dot kt-dot-label is-more" aria-hidden />
                    <span>More</span>
                  </div>
                  {visibleMore.map((node) => (
                    <div className="kt-node is-more" key={node.id} role="treeitem">
                      <span className="kt-dot is-more" aria-hidden />
                      <div className="kt-copy">
                        <strong>{node.title}</strong>
                        <small>{node.point}</small>
                      </div>
                    </div>
                  ))}
                  {!showMore ? (
                    <button
                      className="kt-more-toggle"
                      type="button"
                      onClick={() => setShowMore(true)}
                    >
                      <span className="kt-dot is-more" aria-hidden />
                      <span>Show {moreNodes.length} more</span>
                    </button>
                  ) : moreNodes.length > 6 ? (
                    <button
                      className="kt-more-toggle"
                      type="button"
                      onClick={() => setShowMore(false)}
                    >
                      <span className="kt-dot is-more" aria-hidden />
                      <span>Show less</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {knowledge.length === 0 && doc.keyTopics.length > 0 ? (
            <div className="topic-chips">
              {doc.keyTopics.map((topic) => (
                <span key={topic}>{topic}</span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {doc.status === "ready" && !showSummary ? (
        <p className="summary-pending">
          {knowledge.length
            ? `${keyNodes.length} key · ${knowledge.length} total concepts — tap Show`
            : "Summary ready — tap Show when you want it."}
        </p>
      ) : null}

      {doc.status === "error" ? (
        <p className="summary-pending">{doc.analysisError || "Summary unavailable"}</p>
      ) : null}
    </section>
  );
}

function QuizPlayer({
  quiz,
  docName,
  wrongBook = false,
  onExit,
  onEarn,
  onSessionComplete,
  onMiss,
  onMaster,
  notify,
}: {
  quiz: StoredQuiz;
  docName: string;
  wrongBook?: boolean;
  onExit: () => void;
  onEarn: (points: number) => void;
  onSessionComplete?: (summary: {
    correct: number;
    total: number;
    accuracy: number;
    sessionXp: number;
    bestStreak: number;
    startedAt: number;
    correctPrompts: string[];
    missedPrompts: string[];
    correctQuestionIds: string[];
    missedQuestionIds: string[];
  }) => void;
  onMiss?: (question: QuizQuestion) => void | Promise<void>;
  onMaster?: (question: QuizQuestion) => void | Promise<void>;
  notify: (m: string) => void;
}) {
  const XP_REWARD = 10;
  const [queue, setQueue] = useState<QuizQuestion[]>(() => [...quiz.questions]);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [fillValue, setFillValue] = useState("");
  const [orderItems, setOrderItems] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [lastResult, setLastResult] = useState<"correct" | "wrong" | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [sessionXp, setSessionXp] = useState(0);
  const [correctHits, setCorrectHits] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [xpBursts, setXpBursts] = useState<{ id: number; amount: number }[]>([]);
  const [starBursts, setStarBursts] = useState<number[]>([]);
  const [shake, setShake] = useState(false);
  const [finished, setFinished] = useState(false);
  const [celebrateXp, setCelebrateXp] = useState(0);
  const originalCount = quiz.questions.length;
  const burstId = useRef(0);
  const startedAtRef = useRef(Date.now());
  const correctPromptsRef = useRef<string[]>([]);
  const missedPromptsRef = useRef<string[]>([]);
  const correctIdsRef = useRef<string[]>([]);
  const missedIdsRef = useRef<string[]>([]);
  const sessionSavedRef = useRef(false);

  const question = queue[index];
  const progress =
    queue.length === 0
      ? 100
      : ((index + (checked && lastResult === "correct" ? 1 : 0)) / queue.length) * 100;

  useEffect(() => {
    setSelected(null);
    setFillValue("");
    setChecked(false);
    setLastResult(null);
    setShake(false);
    if (question?.type === "order") {
      const options = question.options?.length
        ? [...question.options]
        : Array.isArray(question.answer)
          ? [...question.answer]
          : [];
      setOrderItems(shuffle(options));
    } else {
      setOrderItems([]);
    }
  }, [index, question]);

  useEffect(() => {
    if (!finished || sessionSavedRef.current) return;
    flushSession("complete");
    playComplete();
    const target = sessionXp;
    const start = performance.now();
    const duration = 900;
    let frame = 0;
    function tick(now: number) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setCelebrateXp(Math.round(target * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  function flushSession(mode: "complete" | "exit") {
    if (sessionSavedRef.current) return false;
    const missedUnique = Array.from(new Set(missedPromptsRef.current));
    const correctUnique = Array.from(new Set(correctPromptsRef.current));
    const missedIds = Array.from(new Set(missedIdsRef.current));
    const correctIds = Array.from(new Set(correctIdsRef.current));
    const answeredIds = new Set([...missedIds, ...correctIds]);
    if (mode === "exit" && answeredIds.size === 0) return false;

    sessionSavedRef.current = true;
    const total = mode === "complete" ? originalCount : Math.max(answeredIds.size, 1);
    const correct =
      mode === "complete"
        ? Math.max(0, originalCount - missedUnique.length)
        : correctIds.length;
    const accuracy = total > 0 ? Math.max(0, Math.min(1, correct / total)) : 0;
    onSessionComplete?.({
      correct,
      total,
      accuracy,
      sessionXp,
      bestStreak,
      startedAt: startedAtRef.current,
      correctPrompts: correctUnique,
      missedPrompts: missedUnique,
      correctQuestionIds: correctIds,
      missedQuestionIds: missedIds,
    });
    return true;
  }

  function requestExit() {
    const saved = flushSession("exit");
    if (saved) notify("Progress saved");
    onExit();
  }

  function isCorrect(): boolean {
    if (!question) return false;
    if (question.type === "mcq") {
      return normalize(selected || "") === normalize(String(question.answer));
    }
    if (question.type === "fill") {
      return normalize(fillValue) === normalize(String(question.answer));
    }
    const expected = Array.isArray(question.answer)
      ? question.answer.map(String)
      : question.options || [];
    return (
      orderItems.length === expected.length &&
      orderItems.every((item, i) => normalize(item) === normalize(expected[i] || ""))
    );
  }

  function spawnXpBurst(amount: number) {
    burstId.current += 1;
    const id = burstId.current;
    setXpBursts((current) => [...current, { id, amount }]);
    setStarBursts((current) => [...current, id]);
    window.setTimeout(() => {
      setXpBursts((current) => current.filter((burst) => burst.id !== id));
      setStarBursts((current) => current.filter((burst) => burst !== id));
    }, 1100);
  }

  function checkAnswer() {
    if (!question) return;
    if (question.type === "mcq" && !selected) {
      notify("Pick an option first");
      return;
    }
    if (question.type === "fill" && !fillValue.trim()) {
      notify("Type an answer first");
      return;
    }
    const ok = isCorrect();
    setChecked(true);
    setLastResult(ok ? "correct" : "wrong");
    if (ok) {
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      setBestStreak((value) => Math.max(value, nextStreak));
      setCorrectHits((value) => value + 1);
      setSessionXp((value) => value + XP_REWARD);
      onEarn(XP_REWARD);
      spawnXpBurst(XP_REWARD);
      playCorrect();
      window.setTimeout(() => playXp(), 120);
      correctPromptsRef.current = [...correctPromptsRef.current, question.prompt];
      const baseId = question.id.replace(/_retry_\d+$/, "");
      correctIdsRef.current = [...correctIdsRef.current, baseId];
      void onMaster?.(question);
    } else {
      setStreak(0);
      setShake(true);
      window.setTimeout(() => setShake(false), 450);
      setRetryCount((value) => value + 1);
      setQueue((current) => [
        ...current,
        {
          ...question,
          id: `${question.id || "q"}_retry_${Date.now()}`,
        },
      ]);
      playWrong();
      missedPromptsRef.current = [...missedPromptsRef.current, question.prompt];
      // Keep original bank id for progress (strip retry suffix)
      const baseId = question.id.replace(/_retry_\d+$/, "");
      missedIdsRef.current = [...missedIdsRef.current, baseId];
      void onMiss?.(question);
    }
  }

  function next() {
    if (index >= queue.length - 1) {
      setFinished(true);
      return;
    }
    setIndex((value) => value + 1);
  }

  function pickOption(option: string) {
    if (checked) return;
    playTap();
    setSelected(option);
  }

  if (finished) {
    return (
      <section className="quiz-celebrate">
        <div className="celebrate-burst" aria-hidden>
          {Array.from({ length: 18 }).map((_, i) => (
            <span key={i} style={{ ["--i" as string]: i }} />
          ))}
        </div>
        <div className="celebrate-badge">LESSON COMPLETE</div>
        <h2>You did it!</h2>
        <p>
          {originalCount} question{originalCount === 1 ? "" : "s"} cleared
          {wrongBook ? " from wrong book" : ` · ${docName}`}
        </p>
        <div className="celebrate-xp-card">
          <span className="celebrate-xp-label">XP EARNED</span>
          <strong>+{celebrateXp}</strong>
        </div>
        <div className="celebrate-stats">
          <div>
            <b>{Math.round(((originalCount - new Set(missedPromptsRef.current).size) / Math.max(1, originalCount)) * 100)}%</b>
            <span>Accuracy</span>
          </div>
          <div>
            <b>{retryCount}</b>
            <span>Retries</span>
          </div>
          <div>
            <b>{bestStreak}</b>
            <span>Best streak</span>
          </div>
        </div>
        <button className="btn-primary celebrate-cta" onClick={onExit}>
          {wrongBook ? "CONTINUE" : "CLAIM & CONTINUE"}
        </button>
      </section>
    );
  }

  if (!question) {
    return (
      <section className="empty-files">
        <h2>No questions</h2>
        <button className="btn-primary" onClick={onExit}>
          BACK
        </button>
      </section>
    );
  }

  const feedbackTitle =
    lastResult === "correct"
      ? streak >= 3
        ? `${streak} in a row!`
        : wrongBook
          ? "Got it!"
          : "Nice!"
      : "Almost";
  const feedbackBody =
    lastResult === "correct"
      ? `+${XP_REWARD} XP`
      : question.explanation ||
        (Array.isArray(question.answer)
          ? `Answer: ${question.answer.join(" → ")}`
          : `Answer: ${question.answer}`);

  const optionLetters = ["A", "B", "C", "D", "E", "F"];

  return (
    <div
      className={`quiz-player ${checked ? `is-${lastResult}` : ""} ${shake ? "is-shake" : ""}`}
    >
      {xpBursts.map((burst) => (
        <div key={burst.id} className="xp-burst" aria-hidden>
          +{burst.amount} XP
        </div>
      ))}
      {starBursts.map((id) => (
        <div key={`stars-${id}`} className="correct-stars" aria-hidden>
          <span className="correct-star-main">★</span>
          {Array.from({ length: 5 }).map((_, i) => (
            <span
              key={i}
              className="correct-star"
              style={{ ["--i" as string]: i }}
            >
              ★
            </span>
          ))}
        </div>
      ))}

      <header className="quiz-top">
        <button className="quiz-close" onClick={requestExit} aria-label="Close">
          ×
        </button>
        <div className="quiz-progress" aria-hidden>
          <i style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
        </div>
        {streak >= 2 ? (
          <div className="quiz-streak-pill">{streak}🔥</div>
        ) : (
          <div className="quiz-session-xp" title="Session XP">
            {sessionXp}
          </div>
        )}
      </header>

      <div key={question.id} className="quiz-stage">
        <p className="quiz-meta">
          {(question.id || "").includes("_retry_") ? "Review" : "Question"}{" "}
          {Math.min(index + 1, originalCount)} of {originalCount}
        </p>
        <h2 className="quiz-prompt">{question.prompt}</h2>

        {question.type === "mcq" && (
          <div className="quiz-options">
            {(question.options || []).map((option, optionIndex) => {
              const state = !checked
                ? selected === option
                  ? "selected"
                  : ""
                : normalize(option) === normalize(String(question.answer))
                  ? "correct"
                  : selected === option
                    ? "wrong"
                    : "dim";
              return (
                <button
                  key={option}
                  className={`quiz-option ${state}`}
                  disabled={checked}
                  onClick={() => pickOption(option)}
                >
                  <span className="quiz-option-letter">
                    {optionLetters[optionIndex] || optionIndex + 1}
                  </span>
                  <span className="quiz-option-text">{option}</span>
                </button>
              );
            })}
          </div>
        )}

        {question.type === "fill" && (
          <input
            className={`quiz-fill ${checked ? (lastResult === "correct" ? "correct" : "wrong") : ""}`}
            value={fillValue}
            disabled={checked}
            placeholder="Type your answer"
            onChange={(event) => setFillValue(event.target.value)}
          />
        )}

        {question.type === "order" && (
          <div className="quiz-options">
            {orderItems.map((item, itemIndex) => (
              <div
                className={`order-row ${checked ? (lastResult === "correct" ? "correct" : "wrong") : ""}`}
                key={`${item}-${itemIndex}`}
              >
                <span className="quiz-option-letter">{itemIndex + 1}</span>
                <span className="quiz-option-text">{item}</span>
                <div className="order-buttons">
                  <button
                    disabled={checked || itemIndex === 0}
                    onClick={() => {
                      playTap();
                      setOrderItems((items) => moveItem(items, itemIndex, itemIndex - 1));
                    }}
                  >
                    ↑
                  </button>
                  <button
                    disabled={checked || itemIndex === orderItems.length - 1}
                    onClick={() => {
                      playTap();
                      setOrderItems((items) => moveItem(items, itemIndex, itemIndex + 1));
                    }}
                  >
                    ↓
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {!checked ? (
        <div className="quiz-footer">
          <button
            className="btn-primary quiz-check"
            disabled={
              (question.type === "mcq" && !selected) ||
              (question.type === "fill" && !fillValue.trim())
            }
            onClick={checkAnswer}
          >
            CHECK
          </button>
        </div>
      ) : (
        <div className={`quiz-feedback ${lastResult}`}>
          <div className="quiz-feedback-row">
            <span className="quiz-feedback-icon" aria-hidden>
              {lastResult === "correct" ? "✓" : "!"}
            </span>
            <div className="quiz-feedback-copy">
              <strong>{feedbackTitle}</strong>
              <p>{feedbackBody}</p>
            </div>
          </div>
          <button
            className={`btn-primary quiz-continue ${lastResult}`}
            onClick={next}
          >
            {index >= queue.length - 1 ? "FINISH" : "CONTINUE"}
          </button>
        </div>
      )}
    </div>
  );
}


function WrongBookSection({
  items,
  eyebrow = "WRONG BOOK",
  emptyText,
  filledText,
  showDocName = false,
  clearLabel = "Clear all",
  onPractice,
  onClear,
}: {
  items: WrongBookItem[];
  eyebrow?: string;
  emptyText: string;
  filledText: string;
  showDocName?: boolean;
  clearLabel?: string;
  onPractice: () => void;
  onClear: () => void;
}) {
  return (
    <section className="wrong-book-card">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h3>
          {items.length} missed question{items.length === 1 ? "" : "s"}
        </h3>
        <p>{items.length === 0 ? emptyText : filledText}</p>
      </div>
      <div className="wrong-book-actions">
        <button className="btn-primary" disabled={items.length === 0} onClick={onPractice}>
          RETRY WRONG
        </button>
        {items.length > 0 ? (
          <button className="btn-ghost" onClick={onClear}>
            {clearLabel}
          </button>
        ) : null}
      </div>
      {items.length > 0 ? (
        <ul className="wrong-book-list">
          {items.slice(0, 8).map((item) => (
            <li key={item.id}>
              <b>{item.question.prompt}</b>
              <small>
                {showDocName ? (
                  <>
                    <DocName
                      name={item.documentName}
                      maxWords={2}
                      maxChars={16}
                      className="doc-name-inline"
                    />{" "}
                    ·{" "}
                  </>
                ) : null}
                missed {item.missCount}× · {item.question.type.toUpperCase()}
              </small>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function buildWrongBookQuiz(items: WrongBookItem[], documentId: string): StoredQuiz {
  const questions = shuffle(
    items.map((item, index) => {
      const bare = bareQuestionId(item.question.id || `w${index + 1}`);
      return {
        ...item.question,
        // Encode source document so multi-doc wrong-book rounds can update banks.
        id: `${item.documentId}::${bare}`,
      };
    }),
  );
  const count: QuizConfig["count"] =
    questions.length <= 5 ? 5 : questions.length <= 10 ? 10 : 15;
  return {
    id: createQuizId(),
    documentId,
    mode: "quiz_bank",
    config: {
      count,
      style: "mixed",
    },
    questions,
    createdAt: Date.now(),
  };
}

function stripRetrySuffix(id: string): string {
  return id.replace(/_retry_\d+$/, "");
}

function bareQuestionId(id: string): string {
  const base = stripRetrySuffix(id);
  if (base.includes("::")) return base.slice(base.lastIndexOf("::") + 2);
  return base;
}

function parsePracticeQuestionId(id: string): { documentId?: string; questionId: string } {
  const base = stripRetrySuffix(id);
  const sep = base.indexOf("::");
  if (sep > 0) {
    return {
      documentId: base.slice(0, sep),
      questionId: base.slice(sep + 2),
    };
  }
  return { questionId: base };
}

function DocName({
  name,
  className = "",
  maxWords = 3,
  maxChars = 22,
}: {
  name: string;
  className?: string;
  maxWords?: number;
  maxChars?: number;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const short = shortenDocName(name, maxWords, maxChars);
  const truncated = short !== name;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span
      ref={rootRef}
      className={`doc-name ${truncated ? "is-truncated" : ""} ${open ? "is-open" : ""} ${className}`.trim()}
      title={truncated && !open ? name : undefined}
      onClick={(event) => {
        if (!truncated) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen((value) => !value);
      }}
    >
      <span className="doc-name-text">{short}</span>
      {open && truncated ? (
        <span className="doc-name-tip" role="tooltip">
          {name}
        </span>
      ) : null}
    </span>
  );
}

function shortenDocName(name: string, maxWords = 3, maxChars = 22): string {
  const trimmed = name.trim();
  if (trimmed.length <= maxChars) return trimmed;

  const words = trimmed.split(/[\s_\-]+/).filter(Boolean);
  if (words.length > 1) {
    const picked: string[] = [];
    for (const word of words) {
      if (picked.length >= maxWords) break;
      const next = picked.length ? `${picked.join(" ")} ${word}` : word;
      if (picked.length > 0 && next.length > maxChars) break;
      picked.push(word);
      if (next.length >= maxChars) break;
    }
    const short = picked.join(" ");
    if (short.length > 0 && short.length < trimmed.length) {
      return `${short}...`;
    }
  }

  return `${trimmed.slice(0, maxChars).trimEnd()}...`;
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
