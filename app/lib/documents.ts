export type DocStatus = "uploaded" | "analyzing" | "ready" | "error";
export type BankBuildStatus = "idle" | "building" | "ready" | "error";

export type StoredDocument = {
  id: string;
  name: string;
  type: string;
  size: number;
  addedAt: number;
  category: string;
  summary: string;
  keyTopics: string[];
  status: DocStatus;
  analysisError?: string;
  excerpt?: string;
  sourceUrl?: string;
  /** @deprecated Prefer knowledge tree + bank progress */
  mastery: number;
  topicMastery: Record<string, number>;
  lastPracticedAt?: number;
  nextReviewAt?: number;
  practiceCount?: number;
  knowledge?: import("./bank").KnowledgeNode[];
  bankStatus?: BankBuildStatus;
  bankError?: string;
  bankProgress?: number;
};

export type QuizQuestionType = "mcq" | "fill" | "order";

export type QuizQuestion = {
  id: string;
  type: QuizQuestionType;
  prompt: string;
  options?: string[];
  answer: string | string[];
  explanation?: string;
};

export type QuizConfig = {
  count: number;
  style: "all_mcq" | "mixed";
  pool?: "key" | "all";
};

export type StoredQuiz = {
  id: string;
  documentId: string;
  mode: "quiz_bank";
  config: QuizConfig;
  questions: QuizQuestion[];
  createdAt: number;
};

export type WrongBookItem = {
  id: string;
  documentId: string;
  documentName: string;
  question: QuizQuestion;
  missedAt: number;
  missCount: number;
};

const DB_NAME = "lumio-library";
const DB_VERSION = 2;
const META_STORE = "documents";
const BLOB_STORE = "blobs";
const QUIZ_STORE = "quizzes";
const LOCAL_KEY = "lumio-library-docs-v2";
const LOCAL_QUIZ_KEY = "lumio-library-quizzes-v1";
const LOCAL_WRONG_KEY = "lumio-wrong-book-v1";

type FilePayload = {
  name: string;
  type: string;
  size: number;
  buffer: ArrayBuffer;
};

function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `doc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(QUIZ_STORE)) {
        db.createObjectStore(QUIZ_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open library database"));
    request.onblocked = () => reject(new Error("Library database is blocked"));
  });
}

function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function readPayloads(files: File[]): Promise<FilePayload[]> {
  return Promise.all(
    files.map(async (file) => {
      const buffer = await file.arrayBuffer();
      return {
        name: file.name || "untitled",
        type: file.type || guessMime(file.name),
        size: file.size || buffer.byteLength,
        buffer,
      };
    }),
  );
}

function normalizeDoc(raw: Partial<StoredDocument> & Pick<StoredDocument, "id" | "name">): StoredDocument {
  const keyTopics = Array.isArray(raw.keyTopics) ? raw.keyTopics : [];
  const topicMastery: Record<string, number> = {};
  if (raw.topicMastery && typeof raw.topicMastery === "object") {
    for (const [topic, value] of Object.entries(raw.topicMastery)) {
      const n = Number(value);
      if (Number.isFinite(n)) topicMastery[topic] = Math.max(0, Math.min(5, Math.round(n)));
    }
  }
  for (const topic of keyTopics) {
    if (topicMastery[topic] == null) topicMastery[topic] = 0;
  }

  const knowledge = Array.isArray(raw.knowledge)
    ? raw.knowledge
        .map((node) => ({
          id: String(node.id || ""),
          title: String(node.title || "").trim(),
          point: String(node.point || "").trim(),
          isKey: Boolean(node.isKey),
        }))
        .filter((node) => node.title)
    : undefined;

  return {
    id: raw.id,
    name: raw.name,
    type: raw.type || "application/octet-stream",
    size: raw.size || 0,
    addedAt: raw.addedAt || Date.now(),
    category: raw.category || "Uncategorized",
    summary: raw.summary || "",
    keyTopics,
    status: raw.status || "uploaded",
    analysisError: raw.analysisError,
    excerpt: raw.excerpt,
    sourceUrl: raw.sourceUrl,
    mastery: Math.max(0, Math.min(5, Math.round(Number(raw.mastery) || 0))),
    topicMastery,
    lastPracticedAt: raw.lastPracticedAt,
    nextReviewAt: raw.nextReviewAt,
    practiceCount: Math.max(0, Math.floor(Number(raw.practiceCount) || 0)),
    knowledge,
    bankStatus: raw.bankStatus || "idle",
    bankError: raw.bankError,
    bankProgress: Math.max(0, Math.min(100, Math.round(Number(raw.bankProgress) || 0))),
  };
}

function readLocalMeta(): StoredDocument[] {
  try {
    const raw = localStorage.getItem(LOCAL_KEY) ?? localStorage.getItem("lumio-library-docs-v1");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredDocument>[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Partial<StoredDocument> & Pick<StoredDocument, "id" | "name"> =>
        Boolean(item && item.id && item.name),
      )
      .map(normalizeDoc);
  } catch {
    return [];
  }
}

function writeLocalMeta(docs: StoredDocument[]) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(docs.map(normalizeDoc)));
}

function readLocalQuizzes(): StoredQuiz[] {
  try {
    const raw = localStorage.getItem(LOCAL_QUIZ_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredQuiz[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalQuizzes(quizzes: StoredQuiz[]) {
  localStorage.setItem(LOCAL_QUIZ_KEY, JSON.stringify(quizzes));
}

export async function listDocuments(): Promise<StoredDocument[]> {
  try {
    const db = await openDb();
    try {
      const docs = await reqToPromise(
        db.transaction(META_STORE, "readonly").objectStore(META_STORE).getAll(),
      );
      const normalized = (docs as StoredDocument[]).map(normalizeDoc);
      writeLocalMeta(normalized);
      return normalized.sort((a, b) => b.addedAt - a.addedAt);
    } finally {
      db.close();
    }
  } catch {
    return readLocalMeta().sort((a, b) => b.addedAt - a.addedAt);
  }
}

export async function addDocuments(files: File[]): Promise<StoredDocument[]> {
  if (files.length === 0) return [];

  const payloads = await readPayloads(files);
  const created: StoredDocument[] = payloads.map((payload) =>
    normalizeDoc({
      id: createId(),
      name: payload.name,
      type: payload.type,
      size: payload.size,
      addedAt: Date.now(),
      category: "Uncategorized",
      summary: "",
      keyTopics: [],
      status: "uploaded",
    }),
  );

  try {
    const db = await openDb();
    try {
      const tx = db.transaction([META_STORE, BLOB_STORE], "readwrite");
      const metaStore = tx.objectStore(META_STORE);
      const blobStore = tx.objectStore(BLOB_STORE);

      created.forEach((doc, index) => {
        const payload = payloads[index];
        metaStore.put(doc);
        blobStore.put({
          id: doc.id,
          blob: new Blob([new Uint8Array(payload.buffer)], { type: payload.type }),
        });
      });

      await txDone(tx);
    } finally {
      db.close();
    }

    const existing = readLocalMeta().filter(
      (doc) => !created.some((item) => item.id === doc.id),
    );
    writeLocalMeta([...created, ...existing]);
    return created;
  } catch (error) {
    try {
      const existing = readLocalMeta();
      writeLocalMeta([...created, ...existing]);
      return created;
    } catch {
      const message =
        error instanceof Error ? error.message : "Could not save documents";
      throw new Error(message);
    }
  }
}

export async function addTextDocument(input: {
  name: string;
  text: string;
  mimeType?: string;
  sourceUrl?: string;
}): Promise<StoredDocument> {
  const mimeType = input.mimeType || "text/plain";
  const blob = new Blob([input.text], { type: mimeType });
  const safeName = (input.name || "Imported link").replace(/[\\/:*?"<>|]+/g, " ").trim();
  const displayName = safeName.toLowerCase().endsWith(".txt")
    ? safeName
    : `${safeName.slice(0, 80)}.txt`;

  const created = normalizeDoc({
    id: createId(),
    name: displayName,
    type: mimeType,
    size: blob.size,
    addedAt: Date.now(),
    category: "Uncategorized",
    summary: "",
    keyTopics: [],
    status: "uploaded",
    sourceUrl: input.sourceUrl,
  });

  try {
    const db = await openDb();
    try {
      const tx = db.transaction([META_STORE, BLOB_STORE], "readwrite");
      tx.objectStore(META_STORE).put(created);
      tx.objectStore(BLOB_STORE).put({
        id: created.id,
        blob,
      });
      await txDone(tx);
    } finally {
      db.close();
    }

    writeLocalMeta([created, ...readLocalMeta().filter((doc) => doc.id !== created.id)]);
    return created;
  } catch (error) {
    try {
      writeLocalMeta([created, ...readLocalMeta().filter((doc) => doc.id !== created.id)]);
      return created;
    } catch {
      const message =
        error instanceof Error ? error.message : "Could not save imported link";
      throw new Error(message);
    }
  }
}

export async function updateDocument(
  id: string,
  patch: Partial<StoredDocument>,
): Promise<StoredDocument | null> {
  const currentList = await listDocuments();
  const current = currentList.find((doc) => doc.id === id);
  if (!current) return null;
  const next = normalizeDoc({ ...current, ...patch, id: current.id, name: current.name });

  try {
    const db = await openDb();
    try {
      const tx = db.transaction(META_STORE, "readwrite");
      tx.objectStore(META_STORE).put(next);
      await txDone(tx);
    } finally {
      db.close();
    }
  } catch {
    // fall through to localStorage
  }

  writeLocalMeta(currentList.map((doc) => (doc.id === id ? next : doc)));
  return next;
}

export async function getDocumentBlob(id: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    try {
      const row = await reqToPromise(
        db.transaction(BLOB_STORE, "readonly").objectStore(BLOB_STORE).get(id),
      );
      if (!row || typeof row !== "object" || !("blob" in row)) return null;
      return (row as { blob: Blob }).blob ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function deleteDocument(id: string): Promise<void> {
  writeLocalMeta(readLocalMeta().filter((doc) => doc.id !== id));
  writeLocalQuizzes(readLocalQuizzes().filter((quiz) => quiz.documentId !== id));
  writeWrongBook(readWrongBook().filter((item) => item.documentId !== id));
  try {
    const { clearQuestionBank } = await import("./bank");
    await clearQuestionBank(id);
  } catch {
    // ignore
  }

  try {
    const related = await listQuizzesForDocument(id);
    const db = await openDb();
    try {
      const tx = db.transaction([META_STORE, BLOB_STORE, QUIZ_STORE], "readwrite");
      tx.objectStore(META_STORE).delete(id);
      tx.objectStore(BLOB_STORE).delete(id);
      for (const quiz of related) {
        tx.objectStore(QUIZ_STORE).delete(quiz.id);
      }
      await txDone(tx);
    } finally {
      db.close();
    }
  } catch {
    // Metadata already removed from localStorage.
  }
}

export async function saveQuiz(quiz: StoredQuiz): Promise<StoredQuiz> {
  try {
    const db = await openDb();
    try {
      const tx = db.transaction(QUIZ_STORE, "readwrite");
      tx.objectStore(QUIZ_STORE).put(quiz);
      await txDone(tx);
    } finally {
      db.close();
    }
  } catch {
    // localStorage fallback below
  }

  const existing = readLocalQuizzes().filter((item) => item.id !== quiz.id);
  writeLocalQuizzes([quiz, ...existing]);
  return quiz;
}

export async function listQuizzesForDocument(documentId: string): Promise<StoredQuiz[]> {
  try {
    const db = await openDb();
    try {
      const all = await reqToPromise(
        db.transaction(QUIZ_STORE, "readonly").objectStore(QUIZ_STORE).getAll(),
      );
      return (all as StoredQuiz[])
        .filter((quiz) => quiz.documentId === documentId)
        .sort((a, b) => b.createdAt - a.createdAt);
    } finally {
      db.close();
    }
  } catch {
    return readLocalQuizzes()
      .filter((quiz) => quiz.documentId === documentId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }
}

export async function getQuiz(id: string): Promise<StoredQuiz | null> {
  try {
    const db = await openDb();
    try {
      const quiz = await reqToPromise(
        db.transaction(QUIZ_STORE, "readonly").objectStore(QUIZ_STORE).get(id),
      );
      return (quiz as StoredQuiz) ?? null;
    } finally {
      db.close();
    }
  } catch {
    return readLocalQuizzes().find((quiz) => quiz.id === id) ?? null;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileKind(doc: StoredDocument): string {
  const name = doc.name.toLowerCase();
  if (doc.sourceUrl) return "LINK";
  if (doc.type.includes("pdf") || name.endsWith(".pdf")) return "PDF";
  if (name.endsWith(".doc") || name.endsWith(".docx")) return "DOC";
  if (name.endsWith(".ppt") || name.endsWith(".pptx")) return "PPT";
  if (name.endsWith(".md") || name.endsWith(".txt")) return "TXT";
  if (doc.type.startsWith("image/")) return "IMG";
  return "FILE";
}

export function createQuizId(): string {
  return createId();
}

function wrongFingerprint(documentId: string, question: QuizQuestion): string {
  return `${documentId}::${question.type}::${normalizeKey(question.prompt)}`;
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function readWrongBook(): WrongBookItem[] {
  try {
    const raw = localStorage.getItem(LOCAL_WRONG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as WrongBookItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeWrongBook(items: WrongBookItem[]) {
  localStorage.setItem(LOCAL_WRONG_KEY, JSON.stringify(items));
}

export async function listWrongBook(): Promise<WrongBookItem[]> {
  return readWrongBook().sort((a, b) => b.missedAt - a.missedAt);
}

export async function addWrongBookItem(input: {
  documentId: string;
  documentName: string;
  question: QuizQuestion;
}): Promise<WrongBookItem> {
  const items = readWrongBook();
  const fingerprint = wrongFingerprint(input.documentId, input.question);
  const existing = items.find(
    (item) => wrongFingerprint(item.documentId, item.question) === fingerprint,
  );

  if (existing) {
    const next: WrongBookItem = {
      ...existing,
      question: input.question,
      documentName: input.documentName,
      missedAt: Date.now(),
      missCount: existing.missCount + 1,
    };
    writeWrongBook([next, ...items.filter((item) => item.id !== existing.id)]);
    return next;
  }

  const created: WrongBookItem = {
    id: createId(),
    documentId: input.documentId,
    documentName: input.documentName,
    question: {
      ...input.question,
      id: input.question.id || createId(),
    },
    missedAt: Date.now(),
    missCount: 1,
  };
  writeWrongBook([created, ...items]);
  return created;
}

export async function removeWrongBookItem(id: string): Promise<void> {
  writeWrongBook(readWrongBook().filter((item) => item.id !== id));
}

export async function removeWrongBookByQuestion(
  documentId: string,
  question: QuizQuestion,
): Promise<void> {
  const fingerprint = wrongFingerprint(documentId, question);
  writeWrongBook(
    readWrongBook().filter(
      (item) => wrongFingerprint(item.documentId, item.question) !== fingerprint,
    ),
  );
}

export async function clearWrongBook(): Promise<void> {
  writeWrongBook([]);
}

export async function clearWrongBookForDocument(documentId: string): Promise<void> {
  writeWrongBook(readWrongBook().filter((item) => item.documentId !== documentId));
}

function guessMime(name: string): string {
  const lower = (name || "").toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".ppt")) return "application/vnd.ms-powerpoint";
  if (lower.endsWith(".pptx")) {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  return "application/octet-stream";
}

export const ACCEPT_TYPES =
  ".pdf,.txt,.md,.doc,.docx,.ppt,.pptx,image/*,application/pdf,text/plain,text/markdown";
