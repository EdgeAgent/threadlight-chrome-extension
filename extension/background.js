import { GRAPH_KEY, SETTINGS_KEY, buildCapture, buildLlmPasteBundle, defaultSettings, emptyGraph, graphToMarkdown, isCaptureableUrl, isSensitiveHost, learnFromCapture, normalizeOrigin } from "./graph-core.js";

async function getState() {
  const stored = await chrome.storage.local.get([GRAPH_KEY, SETTINGS_KEY]);
  return { graph: stored[GRAPH_KEY] ?? emptyGraph(), settings: { ...defaultSettings, ...(stored[SETTINGS_KEY] ?? {}) } };
}

async function saveState(graph, settings) {
  await chrome.storage.local.set({ [GRAPH_KEY]: graph, [SETTINGS_KEY]: settings });
}

function pageExtractor(limit) {
  const text = document.body?.innerText?.replace(/\s+/g, " ").trim().slice(0, limit) ?? "";
  const description = document.querySelector('meta[name="description"]')?.content || document.querySelector('meta[property="og:description"]')?.content || "";
  const headings = [...document.querySelectorAll("h1,h2,h3")].map(element => element.textContent?.trim()).filter(Boolean).slice(0, 16);
  const tags = [...document.querySelectorAll('[rel="tag"], [data-tag], .tag, a[href*="/tag/"]')].map(element => element.dataset.tag || element.textContent?.trim()).filter(Boolean).slice(0, 24);
  return { url: location.href, title: document.title, description, headings, tags, excerpt: text };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !tab.url) throw new Error("No active web page is available to capture.");
  return tab;
}

async function captureTab(tab, reason = "manual") {
  if (!tab?.id || !tab.url || !isCaptureableUrl(tab.url)) throw new Error("Threadlight did not capture this page because the URL is not supported or is on the conservative sensitive-site exclusion list.");
  const { settings, graph } = await getState();
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageExtractor, args: [settings.captureLimit] });
  const capture = buildCapture(result);
  const nextGraph = learnFromCapture(graph, capture);
  await saveState(nextGraph, settings);
  return { capture, graph: nextGraph, reason };
}

async function captureActiveTab() {
  return captureTab(await activeTab(), "manual");
}

async function allowActiveOrigin() {
  const tab = await activeTab();
  if (!isCaptureableUrl(tab.url)) throw new Error("Threadlight cannot enable learning on this page because it is unsupported or protected by the sensitive-site exclusion list.");
  const origin = normalizeOrigin(tab.url);
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) throw new Error("Site learning was not enabled because Chrome permission was not granted.");
  const { graph, settings } = await getState();
  const allowedOrigins = [...new Set([...settings.allowedOrigins, origin])];
  await saveState(graph, { ...settings, allowedOrigins });
  return { origin, settings: { ...settings, allowedOrigins } };
}

async function disableActiveOrigin() {
  const tab = await activeTab();
  const origin = normalizeOrigin(tab.url);
  const { graph, settings } = await getState();
  const allowedOrigins = settings.allowedOrigins.filter(value => value !== origin);
  await chrome.permissions.remove({ origins: [origin] });
  await saveState(graph, { ...settings, allowedOrigins });
  return { origin, settings: { ...settings, allowedOrigins } };
}

async function exportGraph(format) {
  const { graph } = await getState();
  const isMarkdown = format === "markdown";
  const isLlmBundle = format === "llm";
  const content = isMarkdown ? graphToMarkdown(graph) : isLlmBundle ? buildLlmPasteBundle(graph) : JSON.stringify(graph, null, 2);
  const extension = isMarkdown || isLlmBundle ? "md" : "json";
  const mime = isMarkdown || isLlmBundle ? "text/markdown" : "application/json";
  const url = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
  await chrome.downloads.download({ url, filename: isLlmBundle ? `threadlight-chatgpt-claude-context.${extension}` : `threadlight-local-knowledge.${extension}`, saveAs: true });
  return { format, bytes: content.length };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const actions = {
    CAPTURE_ACTIVE: captureActiveTab,
    ALLOW_ACTIVE_ORIGIN: allowActiveOrigin,
    DISABLE_ACTIVE_ORIGIN: disableActiveOrigin,
    EXPORT_GRAPH: () => exportGraph(message.format),
    GET_STATE: getState,
    CLEAR_GRAPH: async () => { const { settings } = await getState(); const graph = emptyGraph(); await saveState(graph, settings); return { graph, settings }; },
  };
  const action = actions[message.type];
  if (!action) return false;
  action().then(result => sendResponse({ ok: true, result })).catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.tabs.onUpdated.addListener(async (_tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab.url || !isCaptureableUrl(tab.url) || isSensitiveHost(tab.url)) return;
  try {
    const { settings } = await getState();
    const origin = normalizeOrigin(tab.url);
    if (!settings.learningEnabled || !settings.allowedOrigins.includes(origin)) return;
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (granted) await captureTab(tab, "allowed-site-learning");
  } catch {
    // Never interrupt the user’s page if automatic local learning cannot run.
  }
});
