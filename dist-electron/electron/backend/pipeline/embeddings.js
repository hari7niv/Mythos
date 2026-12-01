"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.encodeVector = encodeVector;
exports.decodeVector = decodeVector;
exports.cosineSimilarity = cosineSimilarity;
exports.embedChangedParagraphs = embedChangedParagraphs;
function encodeVector(vec) {
    const arr = Float32Array.from(vec);
    return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}
function decodeVector(buf) {
    const view = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
    return Array.from(view);
}
function cosineSimilarity(a, b) {
    const len = Math.min(a.length, b.length);
    if (len === 0)
        return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i++) {
        const va = a[i];
        const vb = b[i];
        dot += va * vb;
        normA += va * va;
        normB += vb * vb;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (denom === 0)
        return 0;
    return dot / denom;
}
/**
 * Generates embeddings in the background ONLY for new or changed paragraphs
 * whose `text_hash` differs from the stored row in `embeddings` for `model`.
 */
async function embedChangedParagraphs(params) {
    const { db, provider, model } = params;
    const candidateRows = (params.paragraphIds && params.paragraphIds.length > 0
        ? db
            .prepare(`SELECT p.id, p.text, p.text_hash, e.text_hash AS embedded_hash
             FROM paragraphs p
             LEFT JOIN embeddings e ON e.paragraph_id = p.id AND e.model = ?
             WHERE p.id IN (${params.paragraphIds.map(() => '?').join(',')})`)
            .all(model, ...params.paragraphIds)
        : db
            .prepare(`SELECT p.id, p.text, p.text_hash, e.text_hash AS embedded_hash
             FROM paragraphs p
             LEFT JOIN embeddings e ON e.paragraph_id = p.id AND e.model = ?`)
            .all(model));
    const toEmbed = candidateRows.filter((r) => r.text.trim().length > 0 && r.embedded_hash !== r.text_hash);
    const skippedUnchangedCount = candidateRows.length - toEmbed.length;
    if (toEmbed.length === 0) {
        return { embeddedCount: 0, skippedUnchangedCount };
    }
    let embeddedCount = 0;
    const BATCH_SIZE = 16;
    const upsertStmt = db.prepare(`
    INSERT INTO embeddings (paragraph_id, model, vector, text_hash)
    VALUES (@paragraph_id, @model, @vector, @text_hash)
    ON CONFLICT(paragraph_id, model) DO UPDATE SET
      vector = excluded.vector,
      text_hash = excluded.text_hash
  `);
    for (let i = 0; i < toEmbed.length; i += BATCH_SIZE) {
        if (params.signal?.aborted)
            break;
        const batch = toEmbed.slice(i, i + BATCH_SIZE);
        const vectors = await provider.embed(batch.map((b) => b.text), { model, signal: params.signal });
        if (!vectors || vectors.length === 0)
            continue;
        const tx = db.transaction(() => {
            for (let j = 0; j < batch.length && j < vectors.length; j++) {
                const vec = vectors[j];
                if (!Array.isArray(vec) || vec.length === 0)
                    continue;
                upsertStmt.run({
                    paragraph_id: batch[j].id,
                    model,
                    vector: encodeVector(vec),
                    text_hash: batch[j].text_hash,
                });
                embeddedCount += 1;
            }
        });
        tx();
    }
    return { embeddedCount, skippedUnchangedCount };
}
