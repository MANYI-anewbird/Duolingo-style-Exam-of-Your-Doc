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
  listQuizzesForDocument,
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
  clearAttemptsForDocument,
  createAttemptId,
  formatRelativeTime,
  formatReviewEta,
  listAttemptsForDocument,
  mapOutcomesToTopics,
  saveAttempt,
  sortCoolingDocs,
  sortDueDocs,
  updateMasteryFromAttempt,
  type QuizAttempt,
} from "./lib/mastery";
import {
  applyTheme,
  displayStreak,
  loadDeepSeekApiKey,
  loadMute,
  loadStreak,
  loadTheme,
  loadXp,
  maskApiKey,
  recordPracticeDay,
  saveDeepSeekApiKey,
  saveMute,
  saveTheme,
  saveXp,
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

type Section = "today" | "library" | "profile";
type LibraryScreen =
  | { kind: "list" }
  | { kind: "detail"; docId: string }
  | { kind: "quiz"; quiz: StoredQuiz; docName: string; wrongBook?: boolean };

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
  const [wrongItems, setWrongItems] = useState<WrongBookItem[]>([]);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2800);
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
    void refreshDocs().catch(() => {
      setReady(true);
      notify("Could not load your library");
    });
    void refreshWrongBook();
  }, []);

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
  };

  async function handleQuizSessionComplete(summary: QuizSessionSummary) {
    markPracticed();
    if (libraryScreen.kind !== "quiz" || libraryScreen.wrongBook) return;

    const quiz = libraryScreen.quiz;
    const doc = docs.find((item) => item.id === quiz.documentId);
    if (!doc) return;

    const topicDeltas = mapOutcomesToTopics(
      doc.keyTopics || [],
      summary.correctPrompts,
      summary.missedPrompts,
    );

    try {
      await saveAttempt({
        id: createAttemptId(),
        quizId: quiz.id,
        documentId: doc.id,
        documentName: doc.name,
        startedAt: summary.startedAt,
        finishedAt: Date.now(),
        correct: summary.correct,
        total: summary.total,
        accuracy: summary.accuracy,
        sessionXp: summary.sessionXp,
        bestStreak: summary.bestStreak,
        topicDeltas,
      });

      const masteryPatch = updateMasteryFromAttempt(doc, summary, topicDeltas);
      await updateDocument(doc.id, masteryPatch);
      await refreshDocs();
    } catch (error) {
      console.error("Failed to save attempt/mastery", error);
    }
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
        // Keep request size manageable for mobile networks.
        if (buffer.byteLength <= 2_500_000) {
          payload.contentBase64 = arrayBufferToBase64(buffer);
        } else {
          payload.text = `File name: ${doc.name}\n(File too large for full parse; classify from name.)`;
        }
      } else {
        payload.text = `File name: ${doc.name}`;
      }

      const apiKey = loadDeepSeekApiKey();
      if (apiKey) payload.apiKey = apiKey;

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
      };

      if (!response.ok) {
        throw new Error(data.error || "Analysis failed");
      }

      await updateDocument(doc.id, {
        status: "ready",
        category: data.category || "Uncategorized",
        summary: data.summary || "",
        keyTopics: data.keyTopics || [],
        excerpt: data.excerpt || "",
        analysisError: undefined,
      });
      await refreshDocs();
      notify(`Organized into ${(data.category || "Uncategorized").trim()}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Analysis failed";
      await updateDocument(doc.id, { status: "error", analysisError: message });
      await refreshDocs();
      notify(message);
    }
  }

  async function handleUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    try {
      const created = await addDocuments(files);
      await refreshDocs();
      setSection("library");
      setLibraryScreen({ kind: "list" });
      setSetupDocId(created[0]?.id ?? null);
      notify(
        created.length === 1
          ? `Uploaded ${created[0].name}`
          : `Uploaded ${created.length} files`,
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

  const selectedDoc =
    libraryScreen.kind === "detail"
      ? docs.find((doc) => doc.id === libraryScreen.docId) || null
      : null;
  const setupDoc = setupDocId ? docs.find((doc) => doc.id === setupDocId) || null : null;

  return (
    <div className={`mobile-app ${libraryScreen.kind === "quiz" ? "quiz-mode" : ""}`}>
      <header className="top-chrome">
        <div className="brand">
          <span className="brand-mark">L</span>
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
            goLibrary={() => {
              setSection("library");
              setLibraryScreen({ kind: "list" });
            }}
            openDoc={(id) => {
              setSection("library");
              setLibraryScreen({ kind: "detail", docId: id });
            }}
            onUpload={handleUpload}
            onOpenLink={() => setLinkSheetOpen(true)}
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
            onOpenLink={() => setLinkSheetOpen(true)}
            onDelete={handleDelete}
            onOpen={(id) => setLibraryScreen({ kind: "detail", docId: id })}
            onRetryAnalyze={(doc) => void analyzeDocument(doc)}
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
              const fromBook = wrongItems.find(
                (item) =>
                  item.question.type === question.type &&
                  item.question.prompt === question.prompt,
              );
              const sourceDoc = docs.find(
                (doc) => doc.id === libraryScreen.quiz.documentId,
              );
              await addWrongBookItem({
                documentId: fromBook?.documentId || libraryScreen.quiz.documentId,
                documentName:
                  fromBook?.documentName ||
                  sourceDoc?.name ||
                  libraryScreen.docName,
                question,
              });
              await refreshWrongBook();
            }}
            onMaster={async (question) => {
              const fromBook = wrongItems.find(
                (item) =>
                  item.question.type === question.type &&
                  item.question.prompt === question.prompt,
              );
              await removeWrongBookByQuestion(
                fromBook?.documentId || libraryScreen.quiz.documentId,
                question,
              );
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
          onClose={() => setSetupDocId(null)}
          onRetry={() => void analyzeDocument(setupDoc)}
          notify={notify}
          onQuizReady={(quiz) => {
            setSetupDocId(null);
            earnXp(quiz.questions.length);
            setSection("library");
            setLibraryScreen({
              kind: "quiz",
              quiz,
              docName: setupDoc.name,
            });
          }}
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

function MasteryStars({
  value,
  max = 5,
  size = "md",
}: {
  value: number;
  max?: number;
  size?: "sm" | "md";
}) {
  const filled = Math.max(0, Math.min(max, Math.round(value || 0)));
  return (
    <span className={`mastery-stars ${size === "sm" ? "is-sm" : ""}`} aria-label={`${filled} of ${max} stars`}>
      {Array.from({ length: max }).map((_, index) => (
        <span key={index} className={index < filled ? "is-on" : ""}>
          ★
        </span>
      ))}
    </span>
  );
}

function TodayView({
  docs,
  wrongItems,
  streak,
  goLibrary,
  openDoc,
  onUpload,
  onOpenLink,
  uploading,
  onPracticeWrong,
  onClearWrong,
}: {
  docs: StoredDocument[];
  wrongItems: WrongBookItem[];
  streak: number;
  goLibrary: () => void;
  openDoc: (id: string) => void;
  onUpload: (files: FileList | null) => void;
  onOpenLink: () => void;
  uploading: boolean;
  onPracticeWrong: () => void;
  onClearWrong: () => void;
}) {
  const readyDocs = docs.filter((doc) => doc.status === "ready");
  const analyzingDocs = docs.filter(
    (doc) => doc.status === "analyzing" || doc.status === "uploaded",
  );
  const dueDocs = sortDueDocs(readyDocs);
  const coolingDocs = sortCoolingDocs(readyDocs).slice(0, 3);
  const continueDoc = dueDocs[0] || null;
  const moreDue = dueDocs.slice(1, 4);
  const nextCooling = coolingDocs[0] || null;

  if (docs.length === 0) {
    return (
      <div className="today-view">
        <div className="today-header">
          <p className="home-greeting">Today</p>
          <h1>Start learning</h1>
        </div>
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
      </div>
    );
  }

  return (
    <div className="today-view">
      <div className="today-header">
        <p className="home-greeting">
          Today{streak > 0 ? ` · ${streak}-day streak` : ""}
        </p>
        <h1>
          {continueDoc
            ? "Review due"
            : analyzingDocs.length > 0
              ? "Almost ready"
              : "You’re caught up"}
        </h1>
      </div>

      <section className="practice-focus today-focus">
        <div className="practice-focus-copy">
          <div className="eyebrow">
            {continueDoc ? "DUE NOW" : analyzingDocs.length > 0 ? "WORKING" : "UP NEXT"}
          </div>
          <h2>
            {continueDoc ? (
              <DocName name={continueDoc.name} maxWords={4} maxChars={26} />
            ) : analyzingDocs.length > 0 ? (
              "Analyzing your file…"
            ) : nextCooling ? (
              <DocName name={nextCooling.name} maxWords={4} maxChars={26} />
            ) : (
              "Open your library"
            )}
          </h2>
          <p>
            {continueDoc ? (
              <>
                {continueDoc.category} · <MasteryStars value={continueDoc.mastery} size="sm" /> mastery
              </>
            ) : analyzingDocs.length > 0 ? (
              "This usually takes a moment"
            ) : nextCooling ? (
              `Next review ${formatReviewEta(nextCooling.nextReviewAt).toLowerCase()}`
            ) : (
              "Upload or finish analysis to practice"
            )}
          </p>
        </div>
        {continueDoc ? (
          <button
            className="btn-primary practice-focus-cta"
            onClick={() => openDoc(continueDoc.id)}
          >
            START PRACTICE
          </button>
        ) : (
          <button className="btn-primary practice-focus-cta" onClick={goLibrary}>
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
        <div className="today-status">
          <div className="analyze-orbit tiny" aria-hidden />
          <p>
            Reading {analyzingDocs.length} file{analyzingDocs.length === 1 ? "" : "s"}…
          </p>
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
            <button key={doc.id} className="today-file-row" onClick={() => openDoc(doc.id)}>
              <span className="today-file-main">
                <DocName name={doc.name} className="doc-name-strong" maxWords={3} maxChars={24} />
                <MasteryStars value={doc.mastery} size="sm" />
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
                <MasteryStars value={doc.mastery} size="sm" />
              </span>
              <small>{formatReviewEta(doc.nextReviewAt)}</small>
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
  notify: (message: string) => void;
}) {
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [savedKey, setSavedKey] = useState("");
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    setSavedKey(loadDeepSeekApiKey());
  }, []);

  function saveKey() {
    const next = apiKeyDraft.trim();
    if (!next) {
      notify("Paste an API key first");
      return;
    }
    saveDeepSeekApiKey(next);
    setSavedKey(next);
    setApiKeyDraft("");
    setShowKey(false);
    notify("API key saved on this device");
  }

  function clearKey() {
    saveDeepSeekApiKey("");
    setSavedKey("");
    setApiKeyDraft("");
    notify("API key cleared");
  }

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
        <div className="eyebrow">APPEARANCE</div>
        <h2>Theme</h2>
        <p>Duo for energetic practice. Bloom for a calmer, warmer study feel.</p>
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
      </section>

      <section className="settings-card">
        <div className="eyebrow">SETTINGS</div>
        <h2>DeepSeek API key</h2>
        <p>
          After you download Lumio, paste your own key here. It stays on this device and is used
          to analyze docs and generate quizzes.
        </p>
        <label className="search-box search-input settings-key-input">
          <span>∗</span>
          <input
            type={showKey ? "text" : "password"}
            value={apiKeyDraft}
            onChange={(event) => setApiKeyDraft(event.target.value)}
            placeholder={savedKey ? `Saved · ${maskApiKey(savedKey)}` : "sk-…"}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <div className="settings-actions">
          <button className="btn-primary" type="button" onClick={saveKey} disabled={!apiKeyDraft.trim()}>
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
            ? `Ready · ${maskApiKey(savedKey)}`
            : "Get a key at platform.deepseek.com — required unless the server already has one."}
        </small>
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

      <button className="home-action" onClick={onToggleMute}>
        <span className="home-action-icon sky">{muted ? "🔇" : "🔊"}</span>
        <div className="home-action-copy">
          <strong>Sound effects</strong>
          <small>{muted ? "Muted — tap to turn on" : "On — tap to mute"}</small>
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
  onOpen,
  onRetryAnalyze,
}: {
  docs: StoredDocument[];
  ready: boolean;
  uploading: boolean;
  onUpload: (files: FileList | null) => void;
  onOpenLink: () => void;
  onDelete: (id: string, name: string) => void;
  onOpen: (id: string) => void;
  onRetryAnalyze: (doc: StoredDocument) => void;
}) {
  const [query, setQuery] = useState("");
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

  return (
    <div className="library-view">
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
                  <div className="file-row" key={doc.id}>
                    <button className="file-main" onClick={() => onOpen(doc.id)}>
                      <span className={`file-type kind-${fileKind(doc).toLowerCase()}`}>
                        {fileKind(doc)}
                      </span>
                      <div className="file-copy">
                        <DocName name={doc.name} className="doc-name-title" />
                        <small>
                          {formatBytes(doc.size)} · {statusLabel(doc)}
                          {doc.status === "ready" ? (
                            <>
                              {" · "}
                              <MasteryStars value={doc.mastery} size="sm" />
                            </>
                          ) : null}
                        </small>
                      </div>
                    </button>
                    {doc.status === "error" ? (
                      <button
                        className="text-upload"
                        onClick={(event) => {
                          event.stopPropagation();
                          onRetryAnalyze(doc);
                        }}
                      >
                        Retry
                      </button>
                    ) : null}
                    <button
                      className="file-delete"
                      type="button"
                      aria-label={`Delete ${doc.name}`}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onDelete(doc.id, doc.name);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function statusLabel(doc: StoredDocument): string {
  if (doc.status === "analyzing") return "Analyzing…";
  if (doc.status === "ready") return "Ready";
  if (doc.status === "error") return doc.analysisError || "Error";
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
}) {
  const [count, setCount] = useState<QuizConfig["count"]>(5);
  const [style, setStyle] = useState<QuizConfig["style"]>("all_mcq");
  const [generating, setGenerating] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);
  const [banks, setBanks] = useState<StoredQuiz[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [nextAttempts, nextBanks] = await Promise.all([
        listAttemptsForDocument(doc.id),
        listQuizzesForDocument(doc.id),
      ]);
      if (!alive) return;
      setAttempts(nextAttempts.slice(0, 8));
      setBanks(nextBanks.slice(0, 6));
    })();
    return () => {
      alive = false;
    };
  }, [doc.id, doc.practiceCount, doc.lastPracticedAt]);

  async function generateQuiz() {
    if (doc.status !== "ready") {
      notify("Wait for analysis to finish");
      return;
    }
    setGenerating(true);
    try {
      const response = await fetch("/api/quiz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: doc.name,
          summary: doc.summary,
          excerpt: doc.excerpt,
          keyTopics: doc.keyTopics,
          count,
          style,
          apiKey: loadDeepSeekApiKey() || undefined,
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        questions?: QuizQuestion[];
      };
      if (!response.ok) throw new Error(data.error || "Quiz generation failed");
      if (!data.questions?.length) throw new Error("No questions returned");

      const quiz: StoredQuiz = {
        id: createQuizId(),
        documentId: doc.id,
        mode: "quiz_bank",
        config: { count, style },
        questions: data.questions,
        createdAt: Date.now(),
      };
      await saveQuiz(quiz);
      setBanks((current) => [quiz, ...current.filter((item) => item.id !== quiz.id)].slice(0, 6));
      notify(`Generated ${quiz.questions.length} questions`);
      onQuizReady(quiz);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Quiz generation failed");
    } finally {
      setGenerating(false);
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
        <h1>
          <DocName name={doc.name} className="doc-name-hero" maxWords={4} maxChars={28} />
        </h1>
        <p>
          {doc.category} · {statusLabel(doc)}
          {doc.sourceUrl ? ` · Link` : ""}
        </p>
        {doc.status === "ready" ? (
          <div className="doc-mastery-row">
            <MasteryStars value={doc.mastery} />
            <small>
              {doc.practiceCount
                ? `${doc.practiceCount} practice${doc.practiceCount === 1 ? "" : "s"}`
                : "Take a quiz to start mastery"}
              {doc.nextReviewAt ? ` · ${formatReviewEta(doc.nextReviewAt)}` : ""}
            </small>
          </div>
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

      {(doc.status === "analyzing" || doc.status === "uploaded") && (
        <section className="analyze-card">
          <div className="analyze-orbit" aria-hidden />
          <div>
            <div className="eyebrow">ANALYZING</div>
            <h3>DeepSeek is reading this file</h3>
            <p>Pulling out the summary, category, and key topics for your quiz.</p>
            <ul className="analyze-steps">
              <li className="is-on">Scanning text</li>
              <li className="is-on">Finding key ideas</li>
              <li>Building study summary</li>
            </ul>
          </div>
        </section>
      )}

      {doc.status === "ready" ? (
        <PracticeFocusCard
          count={count}
          setCount={setCount}
          style={style}
          setStyle={setStyle}
          generating={generating}
          showSettings={showSettings}
          setShowSettings={setShowSettings}
          onGenerate={() => void generateQuiz()}
          status={doc.status}
        />
      ) : null}

      {doc.status === "ready" && banks.length > 0 ? (
        <section className="history-card">
          <div className="section-row">
            <h2>Saved quizzes</h2>
          </div>
          <div className="history-list">
            {banks.map((quiz) => (
              <button
                key={quiz.id}
                type="button"
                className="history-row"
                onClick={() => {
                  notify(`Retaking ${quiz.questions.length}-question quiz`);
                  onQuizReady(quiz);
                }}
              >
                <span>
                  <strong>
                    {quiz.questions.length}Q · {quiz.config.style === "mixed" ? "Mixed" : "MCQ"}
                  </strong>
                  <small>{formatRelativeTime(quiz.createdAt)}</small>
                </span>
                <span className="history-go">Retake</span>
              </button>
            ))}
          </div>
        </section>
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
      ) : doc.status === "ready" ? (
        <p className="muted-line history-empty">No attempts yet — finish a quiz to track mastery.</p>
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

      <SummaryPanel
        doc={doc}
        showSummary={showSummary}
        setShowSummary={setShowSummary}
      />
    </div>
  );
}

function QuizSetupModal({
  doc,
  onClose,
  onRetry,
  notify,
  onQuizReady,
}: {
  doc: StoredDocument;
  onClose: () => void;
  onRetry: () => void;
  notify: (m: string) => void;
  onQuizReady: (quiz: StoredQuiz) => void;
}) {
  const [count, setCount] = useState<QuizConfig["count"]>(5);
  const [style, setStyle] = useState<QuizConfig["style"]>("all_mcq");
  const [generating, setGenerating] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  async function generateQuiz() {
    if (doc.status !== "ready") {
      notify("Wait for analysis to finish");
      return;
    }
    setGenerating(true);
    try {
      const response = await fetch("/api/quiz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: doc.name,
          summary: doc.summary,
          excerpt: doc.excerpt,
          keyTopics: doc.keyTopics,
          count,
          style,
          apiKey: loadDeepSeekApiKey() || undefined,
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        questions?: QuizQuestion[];
      };
      if (!response.ok) throw new Error(data.error || "Quiz generation failed");
      if (!data.questions?.length) throw new Error("No questions returned");

      const quiz: StoredQuiz = {
        id: createQuizId(),
        documentId: doc.id,
        mode: "quiz_bank",
        config: { count, style },
        questions: data.questions,
        createdAt: Date.now(),
      };
      await saveQuiz(quiz);
      notify(`Generated ${quiz.questions.length} questions`);
      onQuizReady(quiz);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Quiz generation failed");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="setup-modal" role="dialog" aria-modal="true" aria-label="Quiz setup">
      <button className="setup-backdrop" aria-label="Close" onClick={onClose} />
      <div className="setup-sheet">
        <div className="setup-sheet-handle" aria-hidden />
        <div className="setup-sheet-top">
          <div>
            <div className="eyebrow">UPLOADED</div>
            <h2>
              <DocName name={doc.name} className="doc-name-hero" maxWords={4} maxChars={26} />
            </h2>
            <p>{statusLabel(doc)}</p>
          </div>
          <button className="setup-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        {doc.status === "error" && (
          <section className="continue-sheet">
            <div className="eyebrow">ANALYSIS FAILED</div>
            <h3>Couldn’t analyze this file</h3>
            <p>{doc.analysisError || "Unknown error"}</p>
            <button className="btn-primary" onClick={onRetry}>
              RETRY ANALYSIS
            </button>
          </section>
        )}

        <PracticeFocusCard
          count={count}
          setCount={setCount}
          style={style}
          setStyle={setStyle}
          generating={generating}
          showSettings={showSettings}
          setShowSettings={setShowSettings}
          onGenerate={() => void generateQuiz()}
          disabled={doc.status !== "ready"}
          status={doc.status}
        />

        <SummaryPanel
          doc={doc}
          showSummary={showSummary}
          setShowSummary={setShowSummary}
        />
      </div>
    </div>
  );
}

function PracticeFocusCard({
  count,
  setCount,
  style,
  setStyle,
  generating,
  showSettings,
  setShowSettings,
  onGenerate,
  disabled = false,
  status = "ready",
}: {
  count: QuizConfig["count"];
  setCount: (count: QuizConfig["count"]) => void;
  style: QuizConfig["style"];
  setStyle: (style: QuizConfig["style"]) => void;
  generating: boolean;
  showSettings: boolean;
  setShowSettings: (value: boolean | ((current: boolean) => boolean)) => void;
  onGenerate: () => void;
  disabled?: boolean;
  status?: StoredDocument["status"];
}) {
  const busy = generating || status === "analyzing" || status === "uploaded";
  const styleLabel = style === "all_mcq" ? "Multiple choice" : "Mixed types";

  return (
    <section className="practice-focus">
      <div className="practice-focus-copy">
        <div className="eyebrow">PRACTICE</div>
        <h2>Start a quiz</h2>
        <p>
          {count} questions · {styleLabel}
        </p>
      </div>

      <button
        className="btn-primary practice-focus-cta"
        disabled={disabled || busy}
        onClick={onGenerate}
      >
        {status === "analyzing" || status === "uploaded"
          ? "ANALYZING…"
          : generating
            ? "GENERATING…"
            : "START PRACTICE"}
      </button>

      <button
        className="practice-settings-toggle"
        type="button"
        onClick={() => setShowSettings((value) => !value)}
      >
        {showSettings ? "Hide settings" : "Customize quiz"}
        <span>{showSettings ? "▴" : "▾"}</span>
      </button>

      {showSettings ? (
        <div className="practice-settings">
          <div className="config-block">
            <label>How many questions?</label>
            <div className="chip-row">
              {([5, 10, 15] as const).map((value) => (
                <button
                  key={value}
                  className={count === value ? "chip active" : "chip"}
                  onClick={() => setCount(value)}
                  type="button"
                >
                  {value}
                </button>
              ))}
            </div>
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

  return (
    <section className="summary-card">
      <button className="summary-toggle" onClick={() => setShowSummary((value) => !value)}>
        <span>AI summary</span>
        <span>{showSummary ? "Hide" : "Show"}</span>
      </button>

      {analyzing ? (
        <div className="analyze-inline">
          <div className="analyze-orbit tiny" aria-hidden />
          <div>
            <p className="summary-pending">Reading your document…</p>
            <ul className="analyze-steps">
              <li className="is-on">Scanning text</li>
              <li className="is-on">Finding key ideas</li>
              <li>Building study summary</li>
            </ul>
          </div>
        </div>
      ) : null}

      {doc.status === "ready" && showSummary ? (
        <>
          <p>{doc.summary || "No summary"}</p>
          {doc.keyTopics.length > 0 && (
            <div className="topic-mastery-list">
              {doc.keyTopics.map((topic) => (
                <div className="topic-mastery-row" key={topic}>
                  <span>{topic}</span>
                  <MasteryStars value={doc.topicMastery?.[topic] || 0} size="sm" />
                </div>
              ))}
            </div>
          )}
        </>
      ) : null}

      {doc.status === "ready" && !showSummary ? (
        <p className="summary-pending">Summary ready — tap Show when you want it.</p>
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
    sessionSavedRef.current = true;
    const missedUnique = Array.from(new Set(missedPromptsRef.current));
    const correctUnique = Array.from(new Set(correctPromptsRef.current));
    const accuracy =
      originalCount > 0 ? Math.max(0, (originalCount - missedUnique.length) / originalCount) : 0;
    onSessionComplete?.({
      correct: Math.max(0, originalCount - missedUnique.length),
      total: originalCount,
      accuracy,
      sessionXp,
      bestStreak,
      startedAt: startedAtRef.current,
      correctPrompts: correctUnique,
      missedPrompts: missedUnique,
    });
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
        <button className="quiz-close" onClick={onExit} aria-label="Close">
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
    items.map((item, index) => ({
      ...item.question,
      id: item.question.id || `wrong_${index + 1}`,
    })),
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
