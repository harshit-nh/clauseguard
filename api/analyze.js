const Groq = require("groq-sdk");
const { MongoClient, ObjectId } = require("mongodb");

let cachedClient = null;

async function getMongoClient() {
  if (cachedClient) return cachedClient;
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  cachedClient = client; 
  return client;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method === "GET") {
    const { action, scan_id } = req.query;
    try {
      const client = await getMongoClient();
      const db = client.db("clauseguard");
      const collection = db.collection("scan_results");

      if (action === "history") {
        const scans = await collection
          .find({})
          .sort({ scanned_at: -1 })
          .limit(50)
          .project({
            document_name: 1,
            document_type: 1,
            scanned_at: 1,
            risk_score: 1,
            verdict: 1,
          })
          .toArray();
        return res.status(200).json({ success: true, data: scans });
      }

      if (action === "scan" && scan_id) {
        const scan = await collection.findOne({ _id: new ObjectId(scan_id) });
        if (!scan) return res.status(404).json({ error: "Scan not found" });
        return res.status(200).json({ success: true, data: scan });
      }

      return res.status(400).json({ error: "Invalid action" });
    } catch (err) {
      console.error("DB error:", err.message);
      return res.status(500).json({ error: "Database error" });
    }
  }

  if (req.method === "DELETE") {
    const { scan_id } = req.query;
    if (!scan_id) return res.status(400).json({ error: "scan_id required" });
    try {
      const client = await getMongoClient();
      const db = client.db("clauseguard");
      await db.collection("scan_results").deleteOne({ _id: new ObjectId(scan_id) });
      return res.status(200).json({ success: true });
    } catch (err) {
      return res.status(500).json({ error: "Delete failed" });
    }
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { contractText, documentType, documentName } = req.body;

  if (!contractText || contractText.trim().length < 100) {
    return res.status(400).json({
      error: "text_too_short",
      message: "Contract text is too short to analyze.",
    });
  }

  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

  const prompt = `You are an expert contract risk analyst. Analyze the 
following ${documentType || "contract"} and return ONLY valid JSON with 
no markdown, no code fences, no extra text.

{
  "risk_score": <number 0.0 to 10.0>,
  "verdict": "<short label max 4 words>",
  "summary": "<2-3 sentence plain English summary of overall risk>",
  "flags": [
    {
      "clause_title": "<clause name>",
      "plain_explanation": "<2-3 sentences explaining the risk>",
      "clause_excerpt": "<direct quote from contract, max 150 chars>",
      "suggested_counter": "<replacement clause user can propose, max 200 chars>",
      "severity": "<exactly one of: high, medium, low>",
      "sort_order": <integer starting from 1>
    }
  ]
}

Rules:
- risk_score: 0-3 low risk, 4-6 moderate, 7-10 high risk
- Return between 3 and 7 flags, sorted high severity first
- verdict is a short label like "Tenant-Unfriendly" or "Balanced"
- If not a contract return: {"error": "not_a_contract", "message": "This does not appear to be a contract."}
- Write all output in the same language as the contract

CONTRACT TEXT:
---
${contractText.substring(0, 12000)}
---

Return ONLY the JSON object. Nothing else.`;

  try {
    const completion = await groq.chat.completions.create({
      messages: [{ role: "user", content: prompt }],
      model: "llama-3.3-70b-versatile",
      temperature: 0.1,
      max_tokens: 2000,
    });

    const rawText = completion.choices[0].message.content.trim();

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) parsed = JSON.parse(match[0]);
      else throw new Error("Could not parse AI response as JSON");
    }

    if (parsed.error) {
      return res.status(422).json({ success: false, error: parsed.error, message: parsed.message });
    }

    const client = await getMongoClient();
    const db = client.db("clauseguard");
    const collection = db.collection("scan_results");

    const scanDoc = {
      document_name: documentName || "Untitled Document",
      document_type: documentType || "Contract",
      scanned_at: new Date(),
      risk_score: parsed.risk_score,
      verdict: parsed.verdict,
      summary: parsed.summary,
      flags: parsed.flags,
    };

    const result = await collection.insertOne(scanDoc);

    return res.status(200).json({
      success: true,
      scan_id: result.insertedId.toString(),
      data: { ...scanDoc, _id: result.insertedId.toString() },
    });
  } catch (err) {
    console.error("Error:", err.message);
    return res.status(500).json({
      success: false,
      error: "analysis_failed",
      message: "Analysis failed. Please try again.",
    });
  }
}; 