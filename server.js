const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const DB_FILE = path.join(DATA_DIR, "holds.json");
const WHATSAPP_DB_FILE = path.join(DATA_DIR, "whatsapp-messages.json");
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const WHATSAPP_VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "truck-hold-verify-token";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml"
};

ensureStorage();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/api/holds") {
      return sendJson(res, 200, readDb());
    }

    if (req.method === "GET" && url.pathname === "/api/whatsapp-messages") {
      return sendJson(res, 200, readJsonFile(WHATSAPP_DB_FILE));
    }

    if (req.method === "POST" && url.pathname === "/api/holds") {
      return createHold(req, res);
    }

    if (req.method === "POST" && url.pathname === "/api/whatsapp/import") {
      return importWhatsappText(req, res);
    }

    if (req.method === "PATCH" && url.pathname.startsWith("/api/holds/")) {
      return updateHold(req, res, url.pathname.split("/").pop());
    }

    if (req.method === "GET" && url.pathname === "/webhooks/whatsapp") {
      return verifyWhatsappWebhook(url, res);
    }

    if (req.method === "POST" && url.pathname === "/webhooks/whatsapp") {
      return receiveWhatsappWebhook(req, res);
    }

    if (req.method === "GET" && url.pathname.startsWith("/uploads/")) {
      return serveUpload(res, url.pathname);
    }

    if (req.method === "GET") {
      return serveStatic(res, url.pathname);
    }

    sendJson(res, 405, { error: "Method not allowed" });
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: "Server error" });
  }
});

server.listen(PORT, () => {
  console.log(`Truck Hold Logistics is running at http://localhost:${PORT}`);
});

function ensureStorage() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, "[]\n");
  }
  if (!fs.existsSync(WHATSAPP_DB_FILE)) {
    fs.writeFileSync(WHATSAPP_DB_FILE, "[]\n");
  }
}

function readDb() {
  return readJsonFile(DB_FILE);
}

function readJsonFile(filePath) {
  try {
    const records = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function writeDb(records) {
  writeJsonFile(DB_FILE, records);
}

function writeJsonFile(filePath, records) {
  fs.writeFileSync(filePath, `${JSON.stringify(records, null, 2)}\n`);
}

async function createHold(req, res) {
  const contentType = req.headers["content-type"] || "";
  if (!contentType.startsWith("multipart/form-data")) {
    return sendJson(res, 400, { error: "Expected multipart form data" });
  }

  const body = await readBody(req, MAX_UPLOAD_BYTES);
  const fields = parseMultipart(body, contentType);
  const image = fields.files.image;

  if (!image || !image.data.length) {
    return sendJson(res, 400, { error: "Truck image is required" });
  }

  const extension = safeImageExtension(image.filename, image.contentType);
  if (!extension) {
    return sendJson(res, 400, { error: "Upload a JPG, PNG, WebP, or GIF image" });
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const storedName = `${id}${extension}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, storedName), image.data);

  const manualReason = clean(fields.values.reason);
  const aiSuggestion = suggestReason({
    filename: image.filename,
    notes: `${fields.values.notes || ""} ${manualReason}`,
    status: fields.values.status
  });

  const record = {
    id,
    truckNumber: clean(fields.values.truckNumber) || "Unassigned truck",
    driverName: clean(fields.values.driverName),
    contactPhone: normalizePhone(fields.values.contactPhone),
    shipmentRef: clean(fields.values.shipmentRef),
    location: clean(fields.values.location),
    status: clean(fields.values.status) || "On hold",
    reason: manualReason || aiSuggestion.reason,
    notes: clean(fields.values.notes),
    priority: clean(fields.values.priority) || aiSuggestion.priority,
    suggestedReason: aiSuggestion.reason,
    confidence: aiSuggestion.confidence,
    imageUrl: `/uploads/${storedName}`,
    imageName: image.filename || "truck-image",
    createdAt,
    updatedAt: createdAt
  };

  const records = readDb();
  records.unshift(record);
  writeDb(records);
  sendJson(res, 201, record);
}

async function updateHold(req, res, id) {
  const body = await readBody(req, 1024 * 1024);
  let payload;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON" });
  }

  const records = readDb();
  const index = records.findIndex((record) => record.id === id);
  if (index === -1) {
    return sendJson(res, 404, { error: "Hold record not found" });
  }

  const allowed = ["reason", "notes", "status", "priority", "location", "driverName", "shipmentRef", "contactPhone"];
  const next = { ...records[index] };
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      next[key] = key === "contactPhone" ? normalizePhone(payload[key]) : clean(payload[key]);
    }
  }
  next.updatedAt = new Date().toISOString();
  records[index] = next;
  writeDb(records);
  sendJson(res, 200, next);
}

async function importWhatsappText(req, res) {
  const body = await readBody(req, 1024 * 1024);
  let payload;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON" });
  }

  const result = saveWhatsappMessage({
    from: normalizePhone(payload.from),
    senderName: clean(payload.senderName),
    text: clean(payload.text),
    messageId: clean(payload.messageId) || crypto.randomUUID(),
    receivedAt: new Date().toISOString(),
    raw: payload
  });
  sendJson(res, 201, result);
}

function verifyWhatsappWebhook(url, res) {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === WHATSAPP_VERIFY_TOKEN) {
    return sendText(res, 200, challenge || "");
  }

  sendText(res, 403, "Webhook verification failed");
}

async function receiveWhatsappWebhook(req, res) {
  const body = await readBody(req, 2 * 1024 * 1024);
  let payload;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON" });
  }

  const imported = extractWhatsappMessages(payload).map((message) => saveWhatsappMessage(message));
  sendJson(res, 200, { received: imported.length, imported });
}

function extractWhatsappMessages(payload) {
  const messages = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const contacts = new Map((value.contacts || []).map((contact) => [contact.wa_id, contact.profile?.name || ""]));
      for (const message of value.messages || []) {
        const text = message.text?.body || message.button?.text || message.interactive?.button_reply?.title || "";
        if (!text) continue;
        messages.push({
          from: normalizePhone(message.from),
          senderName: contacts.get(message.from) || "",
          text: clean(text),
          messageId: clean(message.id) || crypto.randomUUID(),
          receivedAt: message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString(),
          raw: message
        });
      }
    }
  }
  return messages;
}

function saveWhatsappMessage(message) {
  const parsed = parseHoldDetails(message.text);
  const records = readDb();
  const existingIndex = records.findIndex((record) => {
    return parsed.truckNumber && record.truckNumber.toLowerCase() === parsed.truckNumber.toLowerCase();
  });
  const now = new Date().toISOString();
  let holdAction = "created";
  let hold;

  if (existingIndex >= 0) {
    hold = {
      ...records[existingIndex],
      driverName: parsed.driverName || records[existingIndex].driverName,
      contactPhone: message.from || records[existingIndex].contactPhone,
      shipmentRef: parsed.shipmentRef || records[existingIndex].shipmentRef,
      location: parsed.location || records[existingIndex].location,
      status: parsed.status || records[existingIndex].status || "On hold",
      reason: parsed.reason || records[existingIndex].reason,
      notes: appendNote(records[existingIndex].notes, `WhatsApp: ${message.text}`),
      priority: parsed.priority || records[existingIndex].priority || "Normal",
      updatedAt: now
    };
    records[existingIndex] = hold;
    holdAction = "updated";
  } else {
    const aiSuggestion = suggestReason({
      filename: "",
      notes: message.text,
      status: parsed.status
    });
    hold = {
      id: crypto.randomUUID(),
      truckNumber: parsed.truckNumber || "WhatsApp truck",
      driverName: parsed.driverName || message.senderName,
      contactPhone: message.from,
      shipmentRef: parsed.shipmentRef,
      location: parsed.location,
      status: parsed.status || "On hold",
      reason: parsed.reason || aiSuggestion.reason,
      notes: `WhatsApp: ${message.text}`,
      priority: parsed.priority || aiSuggestion.priority,
      suggestedReason: aiSuggestion.reason,
      confidence: parsed.confidence || aiSuggestion.confidence,
      imageUrl: "/truck-placeholder.svg",
      imageName: "WhatsApp message",
      source: "WhatsApp automation",
      createdAt: now,
      updatedAt: now
    };
    records.unshift(hold);
  }
  writeDb(records);

  const messages = readJsonFile(WHATSAPP_DB_FILE);
  const savedMessage = {
    id: crypto.randomUUID(),
    from: message.from,
    senderName: message.senderName,
    text: message.text,
    messageId: message.messageId,
    receivedAt: message.receivedAt || now,
    parsed,
    holdId: hold.id,
    holdAction
  };
  messages.unshift(savedMessage);
  writeJsonFile(WHATSAPP_DB_FILE, messages.slice(0, 300));
  return { message: savedMessage, hold };
}

function parseHoldDetails(text) {
  const value = clean(text);
  const truckNumber = firstMatch(value, [
    /\btruck\s*(?:no|number|#|:)?\s*([a-z]{1,4}[-\s]?\d{2,6})\b/i,
    /\bvehicle\s*(?:no|number|#|:)?\s*([a-z]{1,4}[-\s]?\d{2,6})\b/i,
    /\b([a-z]{1,4}[-\s]?\d{3,6})\b/i
  ]);
  const shipmentRef = firstMatch(value, [
    /\bshipment\s*(?:ref|#|:)?\s*([a-z0-9-]{3,30})\b/i,
    /\b(?:so|job|load|order)[-\s:]?([a-z0-9-]{3,30})\b/i
  ]);
  const driverName = firstMatch(value, [/\bdriver\s*:?\s*([a-z][a-z\s.]{1,40})/i]);
  const location = firstMatch(value, [
    /\blocation\s*:?\s*([^.;\n]+)/i,
    /\bat\s+([a-z0-9\s/-]{3,45})(?:\s+because|\s+reason|[.;\n]|$)/i
  ]);
  const reason = firstMatch(value, [
    /\breason\s*:?\s*([^.;\n]+)/i,
    /\bbecause\s+([^.;\n]+)/i,
    /\bhold\s*(?:for|due to)\s+([^.;\n]+)/i
  ]);
  const status = detectStatus(value);
  const priority = detectPriority(value);

  return {
    truckNumber: clean(truckNumber).toUpperCase(),
    shipmentRef: clean(shipmentRef).toUpperCase(),
    driverName: clean(driverName),
    location: clean(location),
    reason: clean(reason),
    status,
    priority,
    confidence: truckNumber && (reason || status) ? 82 : 58
  };
}

function firstMatch(value, patterns) {
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return match[1];
  }
  return "";
}

function detectStatus(value) {
  const text = value.toLowerCase();
  if (/\breleased|cleared|approved\b/.test(text)) return "Released";
  if (/\bdocument|paper|invoice|permit\b/.test(text)) return "Waiting documents";
  if (/\breview|checking|inspection\b/.test(text)) return "Under review";
  if (/\bhold|stopped|blocked|waiting|delay|damage|accident\b/.test(text)) return "On hold";
  return "";
}

function detectPriority(value) {
  const text = value.toLowerCase();
  if (/\burgent|critical|emergency|accident\b/.test(text)) return "Critical";
  if (/\bdamage|broken|seal|engine|fuel|tyre|tire\b/.test(text)) return "High";
  if (/\bdocument|delay|inspection|custom\b/.test(text)) return "Medium";
  return "Normal";
}

function appendNote(existing, addition) {
  return [existing, addition].filter(Boolean).join("\n").slice(0, 1000);
}

function serveStatic(res, urlPath) {
  const requested = urlPath === "/" ? "/index.html" : urlPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return sendText(res, 403, "Forbidden");
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      return sendText(res, 404, "Not found");
    }
    res.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream" });
    res.end(data);
  });
}

function serveUpload(res, urlPath) {
  const filename = path.basename(urlPath);
  const filePath = path.join(UPLOAD_DIR, filename);
  if (!filePath.startsWith(UPLOAD_DIR)) {
    return sendText(res, 403, "Forbidden");
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      return sendText(res, 404, "Not found");
    }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable"
    });
    res.end(data);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(body, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) {
    throw new Error("Missing multipart boundary");
  }

  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const fields = { values: {}, files: {} };
  let start = body.indexOf(boundary);

  while (start !== -1) {
    start += boundary.length;
    if (body[start] === 45 && body[start + 1] === 45) break;
    if (body[start] === 13 && body[start + 1] === 10) start += 2;

    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), start);
    if (headerEnd === -1) break;

    const header = body.slice(start, headerEnd).toString("utf8");
    const partStart = headerEnd + 4;
    let partEnd = body.indexOf(boundary, partStart);
    if (partEnd === -1) break;
    if (body[partEnd - 2] === 13 && body[partEnd - 1] === 10) partEnd -= 2;

    const name = matchHeader(header, /name="([^"]+)"/i);
    const filename = matchHeader(header, /filename="([^"]*)"/i);
    const contentTypeHeader = matchHeader(header, /content-type:\s*([^\r\n]+)/i);
    const data = body.slice(partStart, partEnd);

    if (name && filename !== null) {
      fields.files[name] = {
        filename: path.basename(filename || "upload"),
        contentType: contentTypeHeader || "application/octet-stream",
        data
      };
    } else if (name) {
      fields.values[name] = data.toString("utf8");
    }

    start = body.indexOf(boundary, partEnd);
  }

  return fields;
}

function matchHeader(header, regex) {
  const match = header.match(regex);
  return match ? match[1] : null;
}

function safeImageExtension(filename, contentType) {
  const fromName = path.extname(filename || "").toLowerCase();
  const allowed = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
  if (allowed.has(fromName)) return fromName;

  const byMime = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif"
  };
  return byMime[(contentType || "").toLowerCase()] || "";
}

function clean(value) {
  return String(value || "").trim().slice(0, 1000);
}

function normalizePhone(value) {
  return String(value || "").replace(/[^\d+]/g, "").slice(0, 20);
}

function suggestReason({ filename, notes, status }) {
  const text = `${filename || ""} ${notes || ""} ${status || ""}`.toLowerCase();
  const rules = [
    { words: ["damage", "dent", "broken", "crack", "accident"], reason: "Visible vehicle damage requires inspection clearance.", priority: "High", confidence: 84 },
    { words: ["seal", "tamper", "lock"], reason: "Cargo seal or lock issue needs security verification.", priority: "High", confidence: 80 },
    { words: ["document", "paper", "invoice", "permit"], reason: "Document mismatch or missing paperwork needs back-office review.", priority: "Medium", confidence: 76 },
    { words: ["late", "delay", "traffic"], reason: "Schedule delay requires dispatch reslotting.", priority: "Medium", confidence: 70 },
    { words: ["fuel", "tyre", "tire", "engine"], reason: "Mechanical condition needs maintenance check before release.", priority: "High", confidence: 78 },
    { words: ["custom", "border", "inspection"], reason: "Regulatory or inspection hold is pending clearance.", priority: "Medium", confidence: 72 }
  ];

  const hit = rules.find((rule) => rule.words.some((word) => text.includes(word)));
  if (hit) {
    return { reason: hit.reason, priority: hit.priority, confidence: hit.confidence };
  }

  return {
    reason: "Awaiting operator review. Add the exact hold reason after checking the uploaded truck image.",
    priority: "Normal",
    confidence: 52
  };
}
