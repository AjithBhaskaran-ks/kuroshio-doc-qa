import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  extractPagesFromPDF,
  chunkText,
  getEmbedding,
  cosineSimilarity,
  createGeminiClient,
} from './rag.js';

const app = express();
const PORT = process.env.PORT || 5000;
const ai = createGeminiClient();

app.use(cors());
app.use(express.json());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

let documentChunks = [];
let uploadedFiles = [];

// 1. Upload & APPEND 1–5 PDFs (supports adding one by one or together)
app.post('/api/upload', upload.array('files', 5), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'Please upload at least one PDF.' });
    }

    for (const file of req.files) {
      // If a file with the same name already exists, replace only that file
      documentChunks = documentChunks.filter(
        (c) => c.fileName !== file.originalname
      );
      uploadedFiles = uploadedFiles.filter((f) => f.name !== file.originalname);

      const pages = await extractPagesFromPDF(file.buffer);
      let fileChunkCount = 0;

      for (const page of pages) {
        const chunks = chunkText(page.text);
        for (const text of chunks) {
          const embedding = await getEmbedding(ai, text, 'RETRIEVAL_DOCUMENT');
          documentChunks.push({
            fileName: file.originalname,
            pageNumber: page.pageNumber,
            text,
            embedding,
          });
          fileChunkCount++;
        }
      }

      uploadedFiles.push({
        name: file.originalname,
        pages: pages.length,
        chunks: fileChunkCount,
      });
    }

    res.json({
      message: 'PDFs processed successfully',
      files: uploadedFiles,
      totalChunks: documentChunks.length,
    });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Failed to process PDFs: ' + err.message });
  }
});

// 2. Delete a single indexed PDF
app.delete('/api/files/:name', (req, res) => {
  const fileName = decodeURIComponent(req.params.name);
  documentChunks = documentChunks.filter((c) => c.fileName !== fileName);
  uploadedFiles = uploadedFiles.filter((f) => f.name !== fileName);
  res.json({ files: uploadedFiles, totalChunks: documentChunks.length });
});

// 3. Clear all indexed PDFs
app.delete('/api/files', (req, res) => {
  documentChunks = [];
  uploadedFiles = [];
  res.json({ files: [], totalChunks: 0 });
});

// 4. Ask a question (streamed response)
app.post('/api/ask', async (req, res) => {
  try {
    const { question, history = [] } = req.body;

    if (!question?.trim()) {
      return res.status(400).json({ error: 'Question is required.' });
    }
    if (documentChunks.length === 0) {
      return res.status(400).json({ error: 'Please upload PDFs first.' });
    }

    const queryEmbedding = await getEmbedding(ai, question, 'RETRIEVAL_QUERY');
    const ranked = documentChunks
      .map((chunk) => ({
        ...chunk,
        score: cosineSimilarity(queryEmbedding, chunk.embedding),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    const contextBlock = ranked
      .map(
        (c, i) =>
          `[Chunk ${i + 1} | Source: ${c.fileName}, page ${c.pageNumber}]\n${c.text}`
      )
      .join('\n\n---\n\n');

    const recentHistory = history
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n');

    const systemInstruction = `You are a strict document Q&A assistant.
RULES:
1. Answer ONLY using the provided PDF chunks below. Never use outside knowledge or guess.
2. If the exact answer is not present in the chunks (for example, asking about missing equipment, unmentioned systems, or time periods not covered in the reports), reply clearly: "I could not find this information in the uploaded documents." and briefly note what the documents do cover if helpful, without fabricating data.
3. For every answered question, end with the exact citation format:
   Source: <filename>, page <pageNumber>
4. When answering from a chunk, also include the exact supporting quote under:
   Evidence: "<exact sentence or table row from the chunk>"`;

    const prompt = `${recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : ''}Uploaded PDF Context:\n${contextBlock}\n\nQuestion: ${question}`;

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Transfer-Encoding', 'chunked');

    const stream = await ai.models.generateContentStream({
      model: 'gemini-3.5-flash-lite',
      contents: prompt,
      config: {
        systemInstruction,
        temperature: 0.1,
      },
    });

    for await (const chunk of stream) {
      if (chunk.text) {
        res.write(chunk.text);
      }
    }
    res.end();
  } catch (err) {
    console.error('Ask error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to generate answer: ' + err.message });
    } else {
      res.end('\n[Error generating response]');
    }
  }
});

// 5. Get currently indexed files
app.get('/api/files', (req, res) => {
  res.json({ files: uploadedFiles });
});

// Serve built React app in production
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clientDist = path.join(__dirname, '../client/dist');
app.use(express.static(clientDist));
app.get('/{*splat}', (req, res) => {
  res.sendFile(path.join(clientDist, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});