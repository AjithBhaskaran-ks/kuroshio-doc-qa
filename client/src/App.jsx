import { useState, useEffect, useRef } from 'react';
import './index.css';

const DOC_COLORS = ['#0f766e', '#c2410c', '#4338ca', '#b45309', '#9d174d'];

function formatMessage(content) {
  const lines = content.split('\n');
  const mainLines = [];
  const sources = [];
  const evidences = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^Source:/i.test(trimmed)) {
      sources.push(trimmed.replace(/^Source:\s*/i, ''));
    } else if (/^Evidence:/i.test(trimmed)) {
      evidences.push(trimmed.replace(/^Evidence:\s*/i, '').replace(/^"|"$/g, ''));
    } else {
      mainLines.push(line);
    }
  }

  const body = mainLines.join('\n').trim();
  const isNotFound =
    sources.length === 0 &&
    /could not find|not in the uploaded|do not contain|not mentioned/i.test(body);

  return { body, sources, evidences, isNotFound };
}

export default function App() {
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [indexedFiles, setIndexedFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem('folio_chat_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const chatEndRef = useRef(null);

  useEffect(() => {
    localStorage.setItem('folio_chat_history', JSON.stringify(messages));
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    fetch('/api/files')
      .then((res) => res.json())
      .then((data) => {
        if (data.files) setIndexedFiles(data.files);
      })
      .catch(() => {});
  }, []);

  function queueFiles(newFiles) {
    const pdfs = Array.from(newFiles).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfs.length === 0) return;

    setSelectedFiles((prev) => {
      const existingNames = new Set(prev.map((f) => f.name));
      const uniqueNew = pdfs.filter((f) => !existingNames.has(f.name));
      return [...prev, ...uniqueNew];
    });
    setUploadError('');
  }

  function removeQueuedFile(name) {
    setSelectedFiles((prev) => prev.filter((f) => f.name !== name));
  }

  async function handleUpload() {
    if (selectedFiles.length === 0) return;
    setUploading(true);
    setUploadError('');

    try {
      const formData = new FormData();
      selectedFiles.forEach((file) => formData.append('files', file));

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();

      if (!res.ok) throw new Error(data.error || 'Upload failed');
      setIndexedFiles(data.files);
      setSelectedFiles([]);
    } catch (err) {
      setUploadError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteIndexed(name) {
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok) setIndexedFiles(data.files);
    } catch {}
  }

  async function handleClearAllDocs() {
    try {
      await fetch('/api/files', { method: 'DELETE' });
      setIndexedFiles([]);
      setSelectedFiles([]);
    } catch {}
  }

  function getDocColor(sourceText) {
    const idx = indexedFiles.findIndex((f) =>
      sourceText.toLowerCase().includes(f.name.toLowerCase())
    );
    return DOC_COLORS[(idx >= 0 ? idx : 0) % DOC_COLORS.length];
  }

  async function submitQuestion(text) {
    const trimmed = text.trim();
    if (!trimmed || asking || indexedFiles.length === 0) return;

    const userMsg = { role: 'user', content: trimmed };
    const updatedHistory = [...messages, userMsg];
    setMessages([...updatedHistory, { role: 'assistant', content: '' }]);
    setQuestion('');
    setAsking(true);

    try {
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed, history: updatedHistory }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to get answer');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        fullText += decoder.decode(value, { stream: true });

        setMessages((prev) => {
          const copy = [...prev];
          copy[copy.length - 1] = { role: 'assistant', content: fullText };
          return copy;
        });
      }
    } catch (err) {
      setMessages((prev) => {
        const copy = [...prev];
        copy[copy.length - 1] = {
          role: 'assistant',
          content: `Error: ${err.message}`,
        };
        return copy;
      });
    } finally {
      setAsking(false);
    }
  }

  function handleAsk(e) {
    e.preventDefault();
    submitQuestion(question);
  }

  function clearHistory() {
    setMessages([]);
    localStorage.removeItem('folio_chat_history');
  }

  const totalPages = indexedFiles.reduce((sum, f) => sum + f.pages, 0);
  const totalChunks = indexedFiles.reduce((sum, f) => sum + f.chunks, 0);

  return (
    <div className="desk-shell">
      {/* Left Binder / Document Shelf */}
      <aside className="binder">
        <div className="brand-block">
          <div className="brand-mark">F</div>
          <div>
            <h1>Folio</h1>
            <p>Grounded PDF Research Desk</p>
          </div>
        </div>

        <div
          className={`dropzone ${isDragging ? 'dropzone-active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            queueFiles(e.dataTransfer.files);
          }}
        >
          <label className="dropzone-label">
            <span className="drop-icon">↑</span>
            <strong>Drop PDFs or click to add</strong>
            <span className="drop-hint">Add one by one or select multiple</span>
            <input
              type="file"
              accept="application/pdf"
              multiple
              onChange={(e) => {
                queueFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          {selectedFiles.length > 0 && (
            <div className="queue-section">
              <div className="queue-title">Ready to index ({selectedFiles.length})</div>
              <ul className="queue-list">
                {selectedFiles.map((f) => (
                  <li key={f.name}>
                    <span className="queue-name" title={f.name}>
                      {f.name}
                    </span>
                    <button
                      type="button"
                      className="icon-remove"
                      onClick={() => removeQueuedFile(f.name)}
                      title="Remove from queue"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
              <button
                className="btn-index"
                onClick={handleUpload}
                disabled={uploading}
              >
                {uploading ? 'Indexing & Embedding...' : `Index ${selectedFiles.length} PDF${selectedFiles.length > 1 ? 's' : ''}`}
              </button>
            </div>
          )}

          {uploadError && <p className="error-banner">{uploadError}</p>}
        </div>

        <div className="shelf-section">
          <div className="shelf-header">
            <h3>Active Dossier ({indexedFiles.length})</h3>
            {indexedFiles.length > 0 && (
              <button className="link-clear" onClick={handleClearAllDocs}>
                Clear all
              </button>
            )}
          </div>

          {indexedFiles.length === 0 ? (
            <div className="shelf-empty">
              No PDFs on your desk yet. Add 1 or more documents above to start querying.
            </div>
          ) : (
            <>
              <ul className="dossier-list">
                {indexedFiles.map((f, i) => (
                  <li key={f.name} className="dossier-card">
                    <span
                      className="doc-swatch"
                      style={{ backgroundColor: DOC_COLORS[i % DOC_COLORS.length] }}
                    />
                    <div className="dossier-info">
                      <div className="dossier-name" title={f.name}>
                        {f.name}
                      </div>
                      <div className="dossier-meta">
                        {f.pages} pg · {f.chunks} chunks
                      </div>
                    </div>
                    <button
                      className="icon-remove"
                      onClick={() => handleDeleteIndexed(f.name)}
                      title="Remove document"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
              <div className="shelf-stats">
                <span>{totalPages} pages parsed</span>
                <span>{totalChunks} vector chunks</span>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main Research Canvas */}
      <main className="canvas">
        <header className="canvas-header">
          <div>
            <h2>Document Inquiry</h2>
            <p className="canvas-sub">
              Every claim is verified against your uploaded PDFs with page-level provenance.
            </p>
          </div>
          <div className="header-actions">
            <span className={`status-pill ${indexedFiles.length > 0 ? 'status-live' : ''}`}>
              <span className="status-dot" />
              {indexedFiles.length > 0
                ? `${indexedFiles.length} PDF${indexedFiles.length > 1 ? 's' : ''} Grounded`
                : 'Awaiting PDFs'}
            </span>
            {messages.length > 0 && (
              <button className="btn-ghost" onClick={clearHistory}>
                Clear Chat
              </button>
            )}
          </div>
        </header>

        <div className="stream-area">
          {messages.length === 0 ? (
            <div className="welcome-card">
              <div className="welcome-eyebrow">STRICT RAG WORKSPACE</div>
              <h3>Ask anything inside your dossier.</h3>
              <p>
                Add PDFs one at a time or all at once on the left. Folio splits each page into
                overlapping semantic chunks, cites exact page numbers, and refuses to guess when
                facts aren’t in your files.
              </p>
              <div className="pipeline-steps">
                <div className="step-chip">
                  <span>01</span> Page-by-Page Parse
                </div>
                <div className="step-chip">
                  <span>02</span> Cosine Vector Search
                </div>
                <div className="step-chip">
                  <span>03</span> Cited Evidence Stream
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => {
              if (msg.role === 'user') {
                return (
                  <div key={idx} className="entry entry-user">
                    <div className="user-pill">{msg.content}</div>
                  </div>
                );
              }

              const { body, sources, evidences, isNotFound } = formatMessage(msg.content);
              const isStreamingThis = asking && idx === messages.length - 1;

              return (
                <article
                  key={idx}
                  className={`entry entry-assistant ${isNotFound ? 'entry-notfound' : ''}`}
                >
                  <div className="answer-card">
                    <div className="card-topbar">
                      <span
                        className={`verdict-tag ${
                          isStreamingThis
                            ? 'tag-streaming'
                            : isNotFound
                            ? 'tag-missing'
                            : 'tag-grounded'
                        }`}
                      >
                        {isStreamingThis
                          ? '● Searching & Streaming...'
                          : isNotFound
                          ? '○ Not Found in Documents'
                          : '● Grounded Answer'}
                      </span>
                    </div>

                    <div className="answer-text">
                      {body || (isStreamingThis ? 'Reading relevant chunks...' : '')}
                    </div>

                    {evidences.length > 0 && (
                      <div className="evidence-strip">
                        <div className="evidence-heading">Exact Evidence</div>
                        {evidences.map((ev, i) => (
                          <blockquote key={i}>“{ev}”</blockquote>
                        ))}
                      </div>
                    )}

                    {sources.length > 0 && (
                      <div className="citation-bar">
                        {sources.map((src, i) => (
                          <span key={i} className="citation-chip">
                            <span
                              className="cite-dot"
                              style={{ backgroundColor: getDocColor(src) }}
                            />
                            Source: {src}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })
          )}
          <div ref={chatEndRef} />
        </div>

        <form className="composer" onSubmit={handleAsk}>
          <div className="composer-inner">
            <input
              type="text"
              placeholder={
                indexedFiles.length === 0
                  ? 'Add and index PDFs on the left to unlock questions...'
                  : 'Ask a question across your indexed PDFs...'
              }
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={asking || indexedFiles.length === 0}
            />
            <button
              type="submit"
              className="btn-send"
              disabled={asking || indexedFiles.length === 0 || !question.trim()}
            >
              {asking ? 'Working...' : 'Ask →'}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}