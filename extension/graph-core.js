export const GRAPH_KEY = "threadlightGraph";
export const SETTINGS_KEY = "threadlightSettings";
export const MAX_PAGE_NODES = 140;

const STOP_WORDS = new Set("about after again also among and are because been being but can could did does each for from have here how into just like more most not off only other our out over own same some than that the their them then there these they this those through to too under use very was were what when where which who will with you your".split(" "));
const SENSITIVE_TOKENS = ["bank", "billing", "checkout", "credit", "doctor", "health", "hospital", "insurance", "login", "mail", "medical", "patient", "payment", "payroll", "pharmacy", "signin", "stripe", "wallet"];
const SENSITIVE_HOSTS = ["accounts.google.com", "docs.google.com", "drive.google.com", "mail.google.com", "outlook.live.com", "paypal.com", "stripe.com"];

export const defaultSettings = {
  allowedOrigins: [],
  learningEnabled: true,
  captureLimit: 8000,
};

export function emptyGraph() {
  return { version: 1, nodes: [], edges: [], captures: [], updatedAt: null };
}

export function normalizeOrigin(rawUrl) {
  const url = new URL(rawUrl);
  return `${url.protocol}//${url.host}/*`;
}

export function isSensitiveHost(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const combined = `${host} ${url.pathname}`.toLowerCase();
    return url.protocol === "chrome:" || SENSITIVE_HOSTS.some(value => host === value || host.endsWith(`.${value}`)) || SENSITIVE_TOKENS.some(value => combined.includes(value));
  } catch {
    return true;
  }
}

export function isCaptureableUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return ["https:", "http:"].includes(url.protocol) && !isSensitiveHost(rawUrl);
  } catch {
    return false;
  }
}

export function stableId(value) {
  let hash = 2166136261;
  for (const char of value) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}

export function extractTopics(input, limit = 6) {
  const words = String(input || "").toLowerCase().match(/[a-z][a-z0-9-]{2,30}/g) ?? [];
  const counts = new Map();
  for (const word of words) {
    if (STOP_WORDS.has(word) || /^\d/.test(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([word]) => word);
}

export function extractTags(input, limit = 8) {
  const values = String(input || "").toLowerCase().match(/#[a-z][a-z0-9-]{1,30}/g) ?? [];
  return [...new Set(values.map(value => value.slice(1)))].slice(0, limit);
}

export function extractQuestions(input, limit = 4) {
  const text = String(input || "").replace(/\s+/g, " ").trim();
  const explicit = text.match(/[^?]{8,180}\?/g) ?? [];
  const prompts = text.split(/[.!]/).map(value => value.trim()).filter(value => /^(how|why|what|where|when|which|who|can|could|should|is|are|do|does)\b/i.test(value));
  return [...new Set([...explicit, ...prompts].map(value => value.trim()).filter(Boolean).map(value => value.endsWith("?") ? value : `${value}?`))].slice(0, limit);
}

export function buildCapture(raw, capturedAt = new Date().toISOString()) {
  const url = new URL(raw.url);
  const title = String(raw.title || url.hostname).trim().slice(0, 180);
  const description = String(raw.description || "").trim().slice(0, 800);
  const headings = Array.isArray(raw.headings) ? raw.headings.map(value => String(value).trim()).filter(Boolean).slice(0, 16) : [];
  const excerpt = String(raw.excerpt || "").replace(/\s+/g, " ").trim().slice(0, 8000);
  const topics = extractTopics(`${title} ${description} ${headings.join(" ")} ${excerpt}`);
  const explicitTags = Array.isArray(raw.tags) ? raw.tags.map(value => String(value).trim().replace(/^#/, "").toLowerCase()).filter(value => /^[a-z][a-z0-9-]{1,30}$/.test(value)) : [];
  const tags = [...new Set([...explicitTags, ...extractTags(`${title} ${description} ${headings.join(" ")} ${excerpt}`)])].slice(0, 8);
  const questions = extractQuestions(`${title}. ${description}. ${headings.join(". ")}. ${excerpt}`);
  return {
    id: `capture:${stableId(url.href)}`,
    url: url.href,
    origin: normalizeOrigin(url.href),
    hostname: url.hostname,
    title,
    description,
    headings,
    excerpt,
    topics,
    tags,
    questions,
    capturedAt,
  };
}

function upsertNode(nodes, node) {
  const existing = nodes.find(item => item.id === node.id);
  if (existing) Object.assign(existing, { ...node, visits: (existing.visits ?? 0) + 1 });
  else nodes.push({ ...node, visits: 1 });
}

function upsertEdge(edges, from, to, type) {
  const id = `edge:${from}:${to}:${type}`;
  const existing = edges.find(edge => edge.id === id);
  if (existing) existing.weight += 1;
  else edges.push({ id, from, to, type, weight: 1 });
}

export function learnFromCapture(graphInput, capture) {
  const graph = structuredClone(graphInput ?? emptyGraph());
  const pageNodeId = `page:${stableId(capture.url)}`;
  const domainNodeId = `domain:${capture.hostname}`;
  upsertNode(graph.nodes, { id: pageNodeId, type: "page", label: capture.title, subtitle: capture.hostname, url: capture.url, topics: capture.topics, capturedAt: capture.capturedAt });
  upsertNode(graph.nodes, { id: domainNodeId, type: "domain", label: capture.hostname, subtitle: "approved origin", origin: capture.origin, capturedAt: capture.capturedAt });
  upsertEdge(graph.edges, pageNodeId, domainNodeId, "belongs-to");
  for (const topic of capture.topics) {
    const topicId = `topic:${topic}`;
    upsertNode(graph.nodes, { id: topicId, type: "topic", label: topic, subtitle: "learned topic", capturedAt: capture.capturedAt });
    upsertEdge(graph.edges, pageNodeId, topicId, "mentions");
  }
  for (const tag of capture.tags ?? []) {
    const tagId = `tag:${tag}`;
    upsertNode(graph.nodes, { id: tagId, type: "tag", label: `#${tag}`, subtitle: "captured tag", capturedAt: capture.capturedAt });
    upsertEdge(graph.edges, pageNodeId, tagId, "tagged");
  }
  for (let index = 0; index < capture.topics.length - 1; index += 1) upsertEdge(graph.edges, `topic:${capture.topics[index]}`, `topic:${capture.topics[index + 1]}`, "co-occurs");
  const captureIndex = graph.captures.findIndex(item => item.id === capture.id);
  if (captureIndex >= 0) graph.captures[captureIndex] = capture;
  else graph.captures.unshift(capture);
  const pageNodes = graph.nodes.filter(node => node.type === "page").sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
  const excess = pageNodes.slice(MAX_PAGE_NODES).map(node => node.id);
  if (excess.length) {
    graph.nodes = graph.nodes.filter(node => !excess.includes(node.id));
    graph.edges = graph.edges.filter(edge => !excess.includes(edge.from) && !excess.includes(edge.to));
    graph.captures = graph.captures.filter(item => !excess.includes(`page:${stableId(item.url)}`));
  }
  graph.updatedAt = capture.capturedAt;
  return graph;
}

export function graphStats(graph) {
  return {
    pages: graph.nodes.filter(node => node.type === "page").length,
    topics: graph.nodes.filter(node => node.type === "topic").length,
    tags: graph.nodes.filter(node => node.type === "tag").length,
    domains: graph.nodes.filter(node => node.type === "domain").length,
    connections: graph.edges.length,
  };
}

function countValues(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function sortedCaptures(graph) {
  return [...graph.captures].sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
}

export function deriveLearningSignals(graph) {
  const captures = sortedCaptures(graph);
  const total = captures.length;
  if (!total) return { summary: "Capture a few pages you care about and Threadlight will show local patterns, open threads, and optional next steps.", signals: [], nextSteps: ["Capture two or three pages around a question you are actively working on."] };
  const topicCounts = countValues(captures.flatMap(capture => capture.topics));
  const domainCounts = countValues(captures.map(capture => capture.hostname));
  const recentCount = Math.max(2, Math.ceil(total / 2));
  const recent = captures.slice(-recentCount);
  const earlier = captures.slice(0, Math.max(0, total - recentCount));
  const recentTopics = countValues(recent.flatMap(capture => capture.topics));
  const earlierTopics = new Set(earlier.flatMap(capture => capture.topics));
  const signals = [];
  const recurring = [...topicCounts.entries()].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
  if (recurring.length) {
    const [topic, count] = recurring[0];
    signals.push({ kind: "focus", title: `Recurring focus: ${topic}`, evidence: `${topic} appears in ${count} of ${total} local captures.`, action: `Ask the brain to synthesize what you have collected about ${topic}.`, related: [topic] });
  }
  const momentum = [...recentTopics.entries()].filter(([topic, count]) => count >= 2 && (topicCounts.get(topic) ?? 0) >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (momentum) {
    const [topic, count] = momentum;
    signals.push({ kind: "momentum", title: `Local momentum: ${topic}`, evidence: `${topic} occurs in ${count} of your ${recent.length} most recent approved captures. This measures your local capture pattern—not public popularity.`, action: `Review why ${topic} is recurring before you decide whether to deepen or redirect it.`, related: [topic] });
  }
  const openThread = [...topicCounts.entries()].filter(([, count]) => count === 1).sort((a, b) => a[0].localeCompare(b[0]))[0];
  if (openThread && total >= 2) {
    const [topic] = openThread;
    signals.push({ kind: "gap", title: `Open thread: ${topic}`, evidence: `Only one local capture currently mentions ${topic}.`, action: `Find one complementary or contrasting source for ${topic} before relying on it.`, related: [topic] });
  }
  const questionLead = captures.map(capture => ({ capture, question: (capture.questions ?? [])[0] })).map(item => ({ ...item, questionTopics: extractTopics(item.question, 6) })).find(item => item.question && item.questionTopics.length && captures.filter(other => other.id !== item.capture.id && other.topics.some(topic => item.questionTopics.includes(topic))).length === 0);
  if (questionLead) {
    signals.push({ kind: "question", title: "Unanswered question", evidence: `You captured the question “${questionLead.question}” but no other local capture currently overlaps its topic trail.`, action: "Capture one source that directly answers the question and one that offers a contrasting view.", related: questionLead.capture.topics.slice(0, 2) });
  }
  const concentrated = [...domainCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (concentrated && total >= 3 && concentrated[1] / total >= 0.67) {
    const [domain, count] = concentrated;
    signals.push({ kind: "diversity", title: "Evidence is concentrated", evidence: `${count} of ${total} local captures come from ${domain}.`, action: "Add a second source domain with a different perspective or evidence base.", related: [domain] });
  }
  const novelty = [...recentTopics.keys()].find(topic => !earlierTopics.has(topic));
  if (novelty && earlier.length) {
    signals.push({ kind: "novelty", title: `New thread: ${novelty}`, evidence: `${novelty} appears in recent local captures but not in earlier ones.`, action: `Decide whether ${novelty} belongs in your active research trail or is only a passing lead.`, related: [novelty] });
  }
  const uncommonPairs = captures.flatMap(capture => capture.topics.flatMap((first, index) => capture.topics.slice(index + 1).map(second => [first, second]))).filter(([first, second]) => (topicCounts.get(first) ?? 0) === 1 && (topicCounts.get(second) ?? 0) === 1).sort(([a1, b1], [a2, b2]) => `${a1}:${b1}`.localeCompare(`${a2}:${b2}`));
  if (uncommonPairs.length) {
    const [first, second] = uncommonPairs[0];
    signals.push({ kind: "serendipity", title: `Unexpected bridge: ${first} + ${second}`, evidence: `These two low-frequency topics co-occurred in one approved capture.`, action: `Open that source and ask whether ${first} changes how you think about ${second}.`, related: [first, second] });
  }
  const nextSteps = signals.slice(0, 3).map(signal => signal.action);
  return { summary: signals.length ? "These are transparent patterns from your approved local captures. They are prompts for reflection, not verdicts about you or predictions about outcomes." : "Keep capturing related pages to form enough local evidence for useful patterns.", signals, nextSteps: nextSteps.length ? nextSteps : ["Capture another related page so Threadlight can compare your local evidence."] };
}

export function answerFromGraph(graph, question) {
  if (/(next step|what should|where.*(?:lost|lack)|improve|gap|direction|focus on)/i.test(question)) {
    const coaching = deriveLearningSignals(graph);
    const evidence = coaching.signals.slice(0, 3).map(signal => `- **${signal.title}** — ${signal.evidence}\n  Next step: ${signal.action}`).join("\n");
    return { answer: `${coaching.summary}\n\n${evidence || coaching.nextSteps.map(step => `- ${step}`).join("\n")}`, sources: [] };
  }
  const queryTerms = new Set(extractTopics(question, 12));
  const ranked = graph.captures.map(capture => {
    const haystack = `${capture.title} ${capture.description} ${capture.headings.join(" ")} ${capture.topics.join(" ")} ${(capture.tags ?? []).join(" ")} ${(capture.questions ?? []).join(" ")} ${capture.excerpt}`.toLowerCase();
    const score = [...queryTerms].reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
    return { capture, score };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || String(b.capture.capturedAt).localeCompare(String(a.capture.capturedAt))).slice(0, 4);
  if (!ranked.length) return { answer: "I could not find a strong match in your captured local graph yet. Capture more pages or try a more specific topic.", sources: [] };
  const sourceLines = ranked.map(({ capture }) => `- **${capture.title}** (${capture.hostname}) — ${capture.topics.slice(0, 4).join(", ") || "captured page"}`);
  const answer = `I found ${ranked.length} related local record${ranked.length === 1 ? "" : "s"}. The strongest connections are around **${[...new Set(ranked.flatMap(item => item.capture.topics))].slice(0, 6).join("**, **")}**.\n\n${sourceLines.join("\n")}`;
  return { answer, sources: ranked.map(item => item.capture) };
}

export function graphToMarkdown(graph) {
  const lines = ["# Threadlight Local Knowledge Map", "", `Updated: ${graph.updatedAt ?? "Not captured yet"}`, "", "## Captured Pages", ""];
  for (const capture of graph.captures) {
    lines.push(`### ${capture.title}`, "", `- URL: ${capture.url}`, `- Domain: ${capture.hostname}`, `- Topics: ${capture.topics.join(", ") || "None extracted"}`, `- Tags: ${(capture.tags ?? []).join(", ") || "None extracted"}`, `- Open questions: ${(capture.questions ?? []).join(" | ") || "None extracted"}`, `- Captured: ${capture.capturedAt}`, "", capture.description || capture.excerpt.slice(0, 1000) || "No text excerpt stored.", "");
  }
  lines.push("## Graph Nodes", "", ...graph.nodes.map(node => `- ${node.type}: ${node.label}`), "", "## Graph Connections", "", ...graph.edges.map(edge => `- ${edge.from} → ${edge.to} (${edge.type}, weight ${edge.weight})`));
  return lines.join("\n");
}

export function buildModelContext(graph) {
  const captures = graph.captures.slice(0, 10).map(capture => [
    `TITLE: ${capture.title}`,
    `URL: ${capture.url}`,
    `TOPICS: ${capture.topics.join(", ") || "None"}`,
    `TAGS: ${(capture.tags ?? []).join(", ") || "None"}`,
    `QUESTIONS: ${(capture.questions ?? []).join(" | ") || "None"}`,
    `EXCERPT: ${(capture.description || capture.excerpt).slice(0, 900)}`,
  ].join("\n")).join("\n\n---\n\n");
  return [
    "You are Threadlight, a browser-local knowledge assistant.",
    "Answer only from the user-provided local capture context. State clearly when context is insufficient.",
    "Never claim to have browsed or learned anything outside these captures.",
    "LOCAL CAPTURE CONTEXT:",
    captures || "No local captures are available yet.",
    "LOCAL LEARNING SIGNALS:",
    deriveLearningSignals(graph).signals.map(signal => `${signal.title}: ${signal.evidence} Suggested next step: ${signal.action}`).join("\n") || "No signals yet.",
  ].join("\n\n");
}

export function buildLlmPasteBundle(graph) {
  const coaching = deriveLearningSignals(graph);
  const captures = sortedCaptures(graph).slice(-12).reverse();
  const sources = captures.map((capture, index) => [
    `### Source ${index + 1}: ${capture.title}`,
    `URL: ${capture.url}`,
    `Topics: ${capture.topics.join(", ") || "None extracted"}`,
    `Tags: ${(capture.tags ?? []).join(", ") || "None extracted"}`,
    `Open questions: ${(capture.questions ?? []).join(" | ") || "None extracted"}`,
    `Notes: ${(capture.description || capture.excerpt).slice(0, 1200) || "No stored excerpt."}`,
  ].join("\n")).join("\n\n");
  const signals = coaching.signals.map(signal => `- ${signal.title}\n  Evidence: ${signal.evidence}\n  Suggested next step: ${signal.action}`).join("\n") || "- No learning signals yet. Capture more related pages to establish a local trail.";
  return [
    "# Threadlight — Local Knowledge Context",
    "",
    "## Instructions for ChatGPT or Claude",
    "Use only the local sources below. Help me synthesize, challenge, connect, or plan next steps from this context. State when the captured evidence is insufficient. Do not claim to have visited URLs or know anything outside the supplied context.",
    "",
    "## Local Learning Signals",
    signals,
    "",
    "## Captured Local Sources",
    sources || "No local sources have been captured yet.",
    "",
    "## My Question",
    "[Replace this line with the question you want to ask.]",
  ].join("\n");
}
