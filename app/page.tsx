"use client";

import { useState } from "react";

const topics = [
  { icon: "✦", name: "Machine Learning", files: 19, color: "mint" },
  { icon: "↗", name: "Marketing Research", files: 8, color: "purple" },
  { icon: "∑", name: "Microeconomics", files: 12, color: "orange" },
];

const lessons = [
  { n: 1, title: "Supervised Learning", detail: "Core concepts", status: "done", icon: "✓" },
  { n: 2, title: "Linear Regression", detail: "Mastered · 95%", status: "done", icon: "★" },
  { n: 3, title: "Logistic Regression", detail: "Needs review", status: "active", icon: "↻" },
  { n: 4, title: "Decision Trees", detail: "4 lessons", status: "next", icon: "♣" },
  { n: 5, title: "Neural Networks", detail: "Complete Level 4", status: "locked", icon: "⌁" },
];

export default function Home() {
  const [section, setSection] = useState<"learn" | "library">("learn");
  const [xp, setXp] = useState(1240);
  const [toast, setToast] = useState("");
  const [expanded, setExpanded] = useState(false);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }

  function startLesson() {
    setXp((value) => value + 20);
    notify("Lesson started — +20 XP warm-up bonus!");
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">L</span><span>Lumio</span></div>

        <nav className="primary-nav" aria-label="Main navigation">
          <button className={section === "learn" ? "nav-item active" : "nav-item"} onClick={() => setSection("learn")}>
            <span className="nav-icon">◉</span> Learn
          </button>
          <button className={section === "library" ? "nav-item active" : "nav-item"} onClick={() => setSection("library")}>
            <span className="nav-icon">▣</span> My Library
          </button>
          <button className="nav-item" onClick={() => notify("Practice history is coming next")}><span className="nav-icon">◴</span> Practice history</button>
        </nav>

        <div className="sidebar-heading"><span>YOUR TOPICS</span><button aria-label="Add topic" onClick={() => notify("New topic creator opened")}>＋</button></div>
        <div className="topic-list">
          {topics.map((topic, index) => (
            <button className={`topic ${index === 0 ? "selected" : ""}`} key={topic.name} onClick={() => notify(`${topic.name} selected`)}>
              <span className={`topic-icon ${topic.color}`}>{topic.icon}</span>
              <span className="topic-copy"><strong>{topic.name}</strong><small>{topic.files} files</small></span>
              {index === 0 && <span className="topic-dot" />}
            </button>
          ))}
        </div>

        <button className="new-topic" onClick={() => notify("Create your next learning space")}>＋ <span>New topic</span></button>
        <div className="sidebar-foot"><button onClick={() => notify("Settings opened")}>⚙ <span>Settings</span></button><div className="avatar">HM</div></div>
      </aside>

      <section className="main-area">
        <header className="topbar">
          <div className="crumbs"><span>My Library</span><b>/</b><strong>Machine Learning</strong><button>⌄</button></div>
          <div className="stats">
            <div className="stat"><span className="flame">◆</span><b>12</b><small>day streak</small></div>
            <div className="stat"><span className="bolt">ϟ</span><b>{xp.toLocaleString()}</b><small>total XP</small></div>
            <button className="bell" aria-label="Notifications" onClick={() => notify("You’re all caught up")}>♢<i /></button>
          </div>
        </header>

        {section === "learn" ? (
          <div className="content">
            <section className="hero-card">
              <div className="hero-copy">
                <div className="eyebrow"><span>✦</span> YOUR LEARNING PATH</div>
                <h1>Machine Learning Final</h1>
                <p>Built from your 19 files · Updated 2 hours ago</p>
                <div className="progress-row"><div className="progress"><i /></div><strong>42%</strong><span>complete</span></div>
              </div>
              <div className="mascot-scene" aria-label="Lumio mascot studying">
                <span className="spark s1">✦</span><span className="spark s2">✧</span>
                <div className="book"><span>ML</span></div>
                <div className="mascot"><i className="ear left"/><i className="ear right"/><div className="face"><b>•</b><em>◡</em><b>•</b></div><div className="body"/></div>
              </div>
            </section>

            <div className="dashboard-grid">
              <section className="path-panel">
                <div className="section-title"><div><h2>Your path</h2><p>Finish 2 lessons to unlock Neural Networks</p></div><button className="outline-btn" onClick={() => setExpanded(!expanded)}>{expanded ? "Compact view" : "View full path"} <span>→</span></button></div>
                <div className="path-list">
                  {lessons.slice(0, expanded ? 5 : 4).map((lesson, idx) => (
                    <div className={`lesson ${lesson.status}`} key={lesson.title}>
                      {idx < lessons.length - 1 && <span className="path-line" />}
                      <button className="lesson-node" aria-label={lesson.title} onClick={() => lesson.status !== "locked" && notify(`${lesson.title} opened`)}>{lesson.status === "locked" ? "⌕" : lesson.icon}</button>
                      <div className="lesson-copy"><small>LEVEL {lesson.n}</small><h3>{lesson.title}</h3><p>{lesson.detail}</p></div>
                      {lesson.status === "active" && <span className="review-pill">REVIEW</span>}
                      {lesson.status === "next" && <span className="lesson-count">4 <small>lessons</small></span>}
                    </div>
                  ))}
                </div>
              </section>

              <aside className="right-rail">
                <section className="continue-card">
                  <div className="continue-top"><span className="mini-mascot">L</span><div><small>UP NEXT</small><h3>Decision Trees</h3></div><span className="time">◴ 8 min</span></div>
                  <div className="lesson-preview"><span>Lesson 1 of 4</span><b>How trees make decisions</b><div className="tiny-progress"><i /></div></div>
                  <button className="continue-btn" onClick={startLesson}>Continue learning <span>→</span></button>
                </section>

                <section className="review-card">
                  <div className="review-head"><div className="target">◎</div><div><small>SMART REVIEW</small><h3>3 concepts need attention</h3></div></div>
                  <div className="concept-chips"><span>Overfitting</span><span>Precision vs. Recall</span><span>Gradient Descent</span></div>
                  <button onClick={() => notify("Smart review generated from your weak concepts")}>Start 5-min review <span>→</span></button>
                </section>
              </aside>
            </div>

            <section className="organize-card">
              <div className="organize-icon">✦</div>
              <div><small>AI ORGANIZER</small><h3>I found 4 new files in your uploads</h3><p>I can sort them into <b>Neural Networks</b>, <b>Model Evaluation</b>, and <b>Exam Materials</b>.</p></div>
              <div className="file-stack"><i/><i/><i/></div>
              <button className="text-btn" onClick={() => notify("Suggestions dismissed")}>Not now</button>
              <button className="review-btn" onClick={() => setSection("library")}>Review suggestions <span>→</span></button>
            </section>
          </div>
        ) : (
          <LibraryView notify={notify} goLearn={() => setSection("learn")} />
        )}
      </section>
      {toast && <div className="toast" role="status"><span>✓</span>{toast}</div>}
    </main>
  );
}

function LibraryView({ notify, goLearn }: { notify: (m: string) => void; goLearn: () => void }) {
  const [accepted, setAccepted] = useState(false);
  return <div className="library-view">
    <div className="library-title"><div><span className="eyebrow">YOUR KNOWLEDGE SPACE</span><h1>Machine Learning</h1><p>19 files · 6 folders · Last updated today</p></div><button className="upload-btn" onClick={() => notify("Upload dialog opened")}>＋ Upload files</button></div>
    <section className={`suggestion-banner ${accepted ? "accepted" : ""}`}>
      <div className="organize-icon">✦</div><div><small>AI ORGANIZER</small><h3>{accepted ? "Your library is organized" : "4 new files are ready to organize"}</h3><p>{accepted ? "Everything is in the right place." : "Review the suggested names and folders before applying changes."}</p></div>
      {!accepted && <><button className="text-btn" onClick={() => notify("Opening detailed suggestions")}>Review one by one</button><button className="review-btn" onClick={() => { setAccepted(true); notify("4 suggestions applied"); }}>Apply all</button></>}
    </section>
    <div className="folders-grid">
      {[{icon:"▤",name:"Course Lessons",meta:"8 files",tone:"green"},{icon:"◇",name:"Research Papers",meta:"5 files",tone:"purple"},{icon:"✓",name:"Exam Materials",meta:"4 files",tone:"orange"},{icon:"⌁",name:"Model Evaluation",meta:"2 files",tone:"blue"}].map(folder => <button className="folder-card" key={folder.name} onClick={() => notify(`${folder.name} opened`)}><span className={`folder-icon ${folder.tone}`}>{folder.icon}</span><h3>{folder.name}</h3><p>{folder.meta}</p><b>→</b></button>)}
    </div>
    <section className="recent-files"><div className="section-title"><div><h2>Recently added</h2><p>Your latest source material</p></div><button className="outline-btn" onClick={goLearn}>Build a learning path →</button></div>
      {["Week 8 — Decision Trees & Ensembles.pdf","Attention Is All You Need — Vaswani et al. (2017).pdf","Final Exam Study Guide.pdf"].map((file,i)=><button className="file-row" key={file} onClick={()=>notify(`${file} opened`)}><span className={`file-type f${i}`}>{i===1?"PAPER":"PDF"}</span><div><b>{file}</b><small>{i===0?"Course Lessons · 32 pages":i===1?"Research Papers · 15 pages":"Exam Materials · 8 pages"}</small></div><span className="ready">✓ AI READY</span><em>•••</em></button>)}
    </section>
  </div>
}
