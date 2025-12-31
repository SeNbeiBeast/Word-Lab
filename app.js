const CLOUD = {
  endpointUrl: "https://script.google.com/macros/s/AKfycbxBvfODNvyfBYwv92XfT3pNk5pCqa8LcvFdb_kVDj9o4cnOQVu5w-8_FWOzT_k6Nq1BbQ/exec", // .../exec
  token: "wordlab_sync_9f3a7c2b81e4d0a9e2f6c5a7b8d1e",
  sheetUrl: "https://docs.google.com/spreadsheets/d/1fauuxfSO0hWUp9Mv7qhPLxjB4iPZbwExhiGI44G1vrs/edit?gid=0#gid=0",
  downloadLimit: 1000,
  autoRefreshMs: 20000,
  refreshOnFocus: true,
};

let items = [];        // history (newest first)
let categories = [];   // [{id,name,isActive}]
let activeCategoryId = "";
let selectedCategoryIds = new Set(); // analyzing multi-select (empty = all)
let lastHash = "";
let isDownloading = false;
let refreshTimer = null;

// quiz
let quizQueue = [];
let quizIndex = 0;

// elements
const sidebar = document.getElementById("sidebar");
const hamburger = document.getElementById("hamburger");
const pageTitle = document.getElementById("pageTitle");
const syncStatusEl = document.getElementById("syncStatus");
const sheetLink = document.getElementById("sheetLink");

const navButtons = document.querySelectorAll(".navbtn");
const views = {
  searching: document.getElementById("view-searching"),
  analyzing: document.getElementById("view-analyzing"),
  remembering: document.getElementById("view-remembering"),
};

const categoryTabsEl = document.getElementById("categoryTabs");
const addCategoryBtn = document.getElementById("addCategoryBtn");

const inputTextEl = document.getElementById("inputText");
const searchBtn = document.getElementById("searchBtn");
const detectedTypeEl = document.getElementById("detectedType");

const didYouMeanEl = document.getElementById("didYouMean");

const outMeaning = document.getElementById("outMeaning");
const outExample = document.getElementById("outExample");
const outAffixes = document.getElementById("outAffixes");
const outIPA = document.getElementById("outIPA");
const ipaBlock = document.getElementById("ipaBlock");

const analyzeCategoriesEl = document.getElementById("analyzeCategories");
const repeatWordsEl = document.getElementById("repeatWords");
const topPrefixesEl = document.getElementById("topPrefixes");
const topSuffixesEl = document.getElementById("topSuffixes");

const historyFilter = document.getElementById("historyFilter");
const historyList = document.getElementById("historyList");
const historyDetail = document.getElementById("historyDetail");

// quiz
const startQuizBtn = document.getElementById("startQuizBtn");
const quizArea = document.getElementById("quizArea");
const quizQuestion = document.getElementById("quizQuestion");
const answerBox = document.getElementById("answerBox");
const nextQBtn = document.getElementById("nextQBtn");

// helpers
function setStatus(t){ syncStatusEl.textContent = `Status: ${t}`; }
function escapeHtml(str){
  return String(str).replace(/[&<>"']/g, (m)=>({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;" }[m]));
}
function uid(){
  return (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random();
}
function detectDeviceLabel(){
  const ua = navigator.userAgent.toLowerCase();
  return /android|iphone|ipad|ipod/.test(ua) ? "Phone" : "PC";
}
function detectType(text){
  const t = text.trim();
  const words = t.split(/\s+/).filter(Boolean);
  const ends = /[.!?]$/.test(t);
  if (ends || words.length >= 6) return "sentence";
  if (words.length === 1) return "word";
  return "idiom";
}
function shuffle(arr){
  const a = arr.slice();
  for (let i=a.length-1;i>0;i--){
    const j = Math.floor(Math.random()*(i+1));
    [a[i],a[j]] = [a[j],a[i]];
  }
  return a;
}
function hashState(itemsArr, catsArr){
  const h = itemsArr || [];
  const c = catsArr || [];
  const first = h[0] || {};
  const last = h[h.length-1] || {};
  return `${h.length}|${first.id||""}|${first.timestamp||""}|${last.id||""}|${last.timestamp||""}|C:${c.length}`;
}

// JSONP (GET) for generate/all/category ops
function jsonp(url){
  return new Promise((resolve,reject)=>{
    const cb = "wl_cb_" + Math.random().toString(16).slice(2);
    const s = document.createElement("script");
    const timer = setTimeout(()=>{ cleanup(); reject(new Error("JSONP timeout")); }, 20000);

    function cleanup(){
      clearTimeout(timer);
      s.remove();
      delete window[cb];
    }
    window[cb] = (data)=>{ cleanup(); resolve(data); };
    s.onerror = ()=>{ cleanup(); reject(new Error("JSONP error")); };

    s.src = url + (url.includes("?") ? "&" : "?") + "callback=" + encodeURIComponent(cb);
    document.body.appendChild(s);
  });
}

function apiUrl(kind, params={}){
  const base = `${CLOUD.endpointUrl}?token=${encodeURIComponent(CLOUD.token)}&kind=${encodeURIComponent(kind)}`;
  const q = Object.entries(params).map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
  return q ? `${base}&${q}` : base;
}

// POST via hidden form (for append) to avoid long-URL failures
function postViaForm(url, fields) {
  return new Promise((resolve) => {
    const iframeName = "wl_if_" + Math.random().toString(16).slice(2);
    const iframe = document.createElement("iframe");
    iframe.name = iframeName;
    iframe.style.display = "none";
    document.body.appendChild(iframe);

    const form = document.createElement("form");
    form.method = "POST";
    form.action = url;
    form.target = iframeName;

    Object.entries(fields).forEach(([k, v]) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = k;
      input.value = String(v);
      form.appendChild(input);
    });

    document.body.appendChild(form);

    iframe.onload = () => {
      form.remove();
      iframe.remove();
      resolve(true);
    };

    form.submit();

    setTimeout(() => {
      try { form.remove(); iframe.remove(); } catch {}
      resolve(true);
    }, 5000);
  });
}

// ---------- backend calls ----------
async function downloadAll({silent=false}={}){
  if (isDownloading) return;
  if (!CLOUD.endpointUrl.includes("http")) { setStatus("endpointUrl not set"); return; }
  if (!CLOUD.token || CLOUD.token.includes("PASTE_")) { setStatus("token not set"); return; }

  isDownloading = true;
  if (!silent) setStatus("Downloading...");

  try{
    const data = await jsonp(apiUrl("all", { limit: CLOUD.downloadLimit }));
    if (!data || data.ok !== true) throw new Error(data?.error || "download failed");

    const newCats = Array.isArray(data.categories) ? data.categories : [];
    const newItems = Array.isArray(data.items) ? data.items : [];

    categories = newCats.filter(c=>c && c.id && c.name);
    if (!categories.length) categories = [{id:"", name:"Default", isActive:true}];

    if (!activeCategoryId){
      const def = categories.find(c=>c.name==="Default") || categories[0];
      activeCategoryId = def.id || "";
    } else if (!categories.some(c=>c.id===activeCategoryId)){
      activeCategoryId = (categories[0].id || "");
    }

    items = newItems;

    const h = hashState(items, categories);
    if (h === lastHash){
      if (!silent) setStatus(`Up-to-date ✅ (${items.length})`);
      isDownloading = false;
      return;
    }
    lastHash = h;

    renderAll();
    if (!silent) setStatus(`Updated ✅ (${items.length})`);
  } catch(e){
    console.warn(e);
    setStatus("Download error");
  } finally {
    isDownloading = false;
  }
}

async function generateWithServer(detectedType, inputText){
  const data = await jsonp(apiUrl("generate", { detectedType, inputText }));
  if (!data) throw new Error("No response");
  if (data.ok !== true) throw new Error(data.error || "generate failed");
  return data.result;
}

// append via POST
async function appendHistory(record){
  await postViaForm(CLOUD.endpointUrl, {
    token: CLOUD.token,
    kind: "append",
    payload: JSON.stringify(record),
  });
  return true;
}

// category ops via JSONP
async function catAdd(name){
  const data = await jsonp(apiUrl("cat_add", { name }));
  if (!data || data.ok !== true) throw new Error(data?.error || "cat_add failed");
  return data.category;
}
async function catRename(id, name){
  const data = await jsonp(apiUrl("cat_rename", { id, name }));
  if (!data || data.ok !== true) throw new Error(data?.error || "cat_rename failed");
}
async function catDelete(id){
  const data = await jsonp(apiUrl("cat_delete", { id }));
  if (!data || data.ok !== true) throw new Error(data?.error || "cat_delete failed");
}

// ---------- UI render ----------
function renderTabs(){
  categoryTabsEl.innerHTML = "";

  categories.forEach(cat=>{
    const chip = document.createElement("div");
    chip.className = "tabchip" + (cat.id === activeCategoryId ? " active" : "");

    const nameBtn = document.createElement("button");
    nameBtn.className = "tabnamebtn";
    nameBtn.textContent = cat.name;
    nameBtn.onclick = ()=>{ activeCategoryId = cat.id; renderTabs(); };

    const menuBtn = document.createElement("button");
    menuBtn.className = "tabmenu";
    menuBtn.textContent = "⋮";
    menuBtn.onclick = async (ev)=>{
      ev.stopPropagation();
      const action = prompt(`Category "${cat.name}"\n1: Rename\n2: Delete\n(Cancel = do nothing)`);
      try{
        if (action === "1"){
          const newName = prompt("New name:", cat.name);
          if (!newName || !newName.trim()) return;
          setStatus("Renaming...");
          await catRename(cat.id, newName.trim());
          await downloadAll({silent:true});
          setStatus("Renamed ✅");
        } else if (action === "2"){
          if (cat.name === "Default"){
            alert("Default cannot be deleted.");
            return;
          }
          const ok = confirm(`Delete category "${cat.name}" (hide it)?\nHistory stays.`);
          if (!ok) return;
          setStatus("Deleting...");
          await catDelete(cat.id);
          await downloadAll({silent:true});
          setStatus("Deleted ✅");
        }
      } catch(e){
        console.warn(e);
        alert("Category operation failed.");
        setStatus("Category op failed");
      }
    };

    chip.appendChild(nameBtn);
    chip.appendChild(menuBtn);
    chip.onclick = ()=>{ activeCategoryId = cat.id; renderTabs(); };
    categoryTabsEl.appendChild(chip);
  });
}

function renderAnalyzeCategories(){
  analyzeCategoriesEl.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.className = "tabchip";
  allBtn.textContent = selectedCategoryIds.size === 0 ? "All ✓" : "All";
  allBtn.onclick = ()=>{
    selectedCategoryIds = new Set();
    renderAnalyzeCategories();
    renderAnalyzing();
  };
  analyzeCategoriesEl.appendChild(allBtn);

  categories.forEach(cat=>{
    const on = selectedCategoryIds.has(cat.id);
    const btn = document.createElement("button");
    btn.className = "tabchip";
    btn.textContent = on ? `${cat.name} ✓` : cat.name;
    btn.onclick = ()=>{
      if (selectedCategoryIds.has(cat.id)) selectedCategoryIds.delete(cat.id);
      else selectedCategoryIds.add(cat.id);
      renderAnalyzeCategories();
      renderAnalyzing();
    };
    analyzeCategoriesEl.appendChild(btn);
  });
}

function renderResult(type, {ipaPronunciation, meaningExplanation, exampleUsage, prefixSuffixHints}){
  if (type === "word"){
    ipaBlock.classList.remove("hidden");
    outIPA.textContent = ipaPronunciation || "—";
  } else {
    ipaBlock.classList.add("hidden");
    outIPA.textContent = "—";
  }
  outMeaning.textContent = meaningExplanation || "—";
  outExample.textContent = exampleUsage || "—";
  outAffixes.textContent = prefixSuffixHints || "—";
}

function showDetail(id){
  const it = items.find(x=>x.id===id);
  if (!it) return;

  const catName = (categories.find(c=>c.id===it.categoryId)?.name) || "—";
  const ipa = (it.detectedType==="word") ? `<h4>Pronunciation (IPA)</h4><p>${escapeHtml(it.ipaPronunciation||"—")}</p>` : "";

  historyDetail.innerHTML = `
    <div class="innerCard" style="box-shadow:none;">
      <h3 style="margin-top:0;">${escapeHtml(it.inputText||"")}</h3>
      <p class="muted" style="margin:6px 0 10px;">
        ${escapeHtml(new Date(it.timestamp||"").toLocaleString())} • ${escapeHtml(it.detectedType||"")} • ${escapeHtml(catName)}
      </p>
      ${ipa}
      <h4>Meaning / Explanation</h4><p>${escapeHtml(it.meaningExplanation||"—")}</p>
      <h4>Example Usage</h4><p>${escapeHtml(it.exampleUsage||"—")}</p>
      <h4>Prefix / Suffix</h4><p>${escapeHtml(it.prefixSuffixHints||"—")}</p>
    </div>
  `;
}

function filteredItems(){
  const q = (historyFilter.value||"").toLowerCase();
  return items.filter(it=>{
    if (selectedCategoryIds.size !== 0 && !selectedCategoryIds.has(it.categoryId)) return false;
    const t = (it.inputText||"").toLowerCase();
    const m = (it.meaningExplanation||"").toLowerCase();
    if (q && !t.includes(q) && !m.includes(q)) return false;
    return true;
  });
}

function renderHistoryList(){
  const list = filteredItems();
  historyList.innerHTML = "";
  list.forEach(it=>{
    const catName = (categories.find(c=>c.id===it.categoryId)?.name) || "—";
    const div = document.createElement("div");
    div.className = "hitem";
    div.innerHTML = `
      <div><strong>${escapeHtml(it.inputText||"")}</strong></div>
      <div class="small">${escapeHtml(new Date(it.timestamp||"").toLocaleString())} • ${escapeHtml(it.detectedType||"")} • ${escapeHtml(catName)}</div>
      <div class="small">${escapeHtml(it.meaningExplanation||"")}</div>
    `;
    div.onclick = ()=>showDetail(it.id);
    historyList.appendChild(div);
  });
  if (!list.length){
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.marginTop = "10px";
    empty.textContent = "No results.";
    historyList.appendChild(empty);
  }
}

function parseJsonArray(str){
  try{
    const a = JSON.parse(str||"[]");
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}

// ---- analyzing widgets ----
function renderRepeatWords(list){
  const cnt = new Map();
  list.filter(it=>it.detectedType==="word").forEach(it=>{
    const key = (it.inputText||"").trim().toLowerCase();
    if (!key) return;
    cnt.set(key, (cnt.get(key)||0)+1);
  });
  const rows = [...cnt.entries()].filter(([,v])=>v>=2).sort((a,b)=>b[1]-a[1]).slice(0,10);
  repeatWordsEl.innerHTML = rows.length
    ? `<ol style="margin:8px 0 0; padding-left:18px;">${rows.map(([w,n])=>`<li>${escapeHtml(w)} (${n})</li>`).join("")}</ol>`
    : `<div class="muted">No repeated words yet.</div>`;
}

function renderAffixTop3(list){
  const pCnt = new Map();
  const sCnt = new Map();

  list.forEach(it=>{
    parseJsonArray(it.prefixesJson).forEach(p=>{
      const key = String(p||"").trim().toLowerCase();
      if (!key) return;
      pCnt.set(key, (pCnt.get(key)||0)+1);
    });
    parseJsonArray(it.suffixesJson).forEach(s=>{
      const key = String(s||"").trim().toLowerCase();
      if (!key) return;
      sCnt.set(key, (sCnt.get(key)||0)+1);
    });
  });

  const topP = [...pCnt.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3);
  const topS = [...sCnt.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3);

  topPrefixesEl.innerHTML = topP.length
    ? `<ol style="margin:8px 0 0; padding-left:18px;">${topP.map(([x,n])=>`<li>${escapeHtml(x)} (${n})</li>`).join("")}</ol>`
    : `<div class="muted">No prefix data yet.</div>`;

  topSuffixesEl.innerHTML = topS.length
    ? `<ol style="margin:8px 0 0; padding-left:18px;">${topS.map(([x,n])=>`<li>${escapeHtml(x)} (${n})</li>`).join("")}</ol>`
    : `<div class="muted">No suffix data yet.</div>`;
}

function renderAnalyzing(){
  const list = filteredItems();
  renderRepeatWords(list);
  renderAffixTop3(list);
  renderHistoryList();
}

// ---------- events ----------
addCategoryBtn.addEventListener("click", async ()=>{
  const name = prompt("New category name:");
  if (!name || !name.trim()) return;
  setStatus("Adding...");
  try{
    const cat = await catAdd(name.trim());
    await downloadAll({silent:true});
    activeCategoryId = cat.id;
    renderTabs();
    setStatus("Added ✅");
  } catch(e){
    console.warn(e);
    alert("Failed to add category.");
    setStatus("Add failed");
  }
});

async function runSearch(){
  const rawInput = inputTextEl.value.trim();
  if (!rawInput) { alert("Please type something."); return; }

  const t = detectType(rawInput);
  detectedTypeEl.textContent = `Detected: ${t}`;
  setStatus("Generating...");

  try{
    const result = await generateWithServer(t, rawInput);

    if (result.didCorrect && result.correctionNote) {
      didYouMeanEl.textContent = result.correctionNote; // e.g. Did you mean 'receive'?
      didYouMeanEl.classList.remove("hidden");
    } else {
      didYouMeanEl.textContent = "";
      didYouMeanEl.classList.add("hidden");
    }

    renderResult(t, {
      ipaPronunciation: result.ipaPronunciation || "",
      meaningExplanation: result.meaningExplanation || "",
      exampleUsage: result.exampleUsage || "",
      prefixSuffixHints: result.prefixSuffixHints || "—",
    });

    const correctedInput = (result.correctedInput || rawInput).trim();

    const record = {
      id: uid(),
      timestamp: new Date().toISOString(),
      device: detectDeviceLabel(),
      categoryId: activeCategoryId,
      detectedType: t,
      inputText: correctedInput, // record ONLY corrected input
      meaningExplanation: result.meaningExplanation || "",
      exampleUsage: result.exampleUsage || "",
      prefixSuffixHints: result.prefixSuffixHints || "",
      ipaPronunciation: result.ipaPronunciation || "",
      prefixesJson: JSON.stringify(Array.isArray(result.prefixes) ? result.prefixes : []),
      suffixesJson: JSON.stringify(Array.isArray(result.suffixes) ? result.suffixes : []),
    };

    setStatus("Saving...");
    await appendHistory(record);

    setTimeout(()=>downloadAll({silent:true}), 900);
    setStatus("Saved ✅");
  } catch(e){
    console.warn(e);
    const msg = e?.message ? e.message : String(e);
    alert("Search (generate/save) failed: " + msg);
    setStatus("Failed: " + msg);
  }
}

searchBtn.addEventListener("click", runSearch);

// Enter twice to search (Shift+Enter = newline)
let lastEnterAt = 0;
inputTextEl.addEventListener("keydown", (e)=>{
  if (e.key !== "Enter") return;
  if (e.shiftKey) return;
  const now = Date.now();
  if (now - lastEnterAt < 700){
    e.preventDefault();
    lastEnterAt = 0;
    runSearch();
  } else {
    lastEnterAt = now;
  }
});

// live type detect
inputTextEl.addEventListener("input", ()=>{
  const t = inputTextEl.value.trim();
  detectedTypeEl.textContent = t ? `Detected: ${detectType(t)}` : "Detected: —";
});

// history filter
historyFilter.addEventListener("input", ()=>{
  renderAnalyzing();
});

// quiz (random)
function startQuiz(){
  if (!items.length){ alert("No history."); return; }
  quizQueue = shuffle(items).slice(0, Math.min(50, items.length));
  quizIndex = 0;
  quizArea.classList.remove("hidden");
  loadQuestion();
}
function loadQuestion(){
  const it = quizQueue[quizIndex % quizQueue.length];
  quizQuestion.textContent = it.meaningExplanation || "—";
  answerBox.textContent = it.inputText || "—";
}
startQuizBtn.addEventListener("click", startQuiz);
nextQBtn.addEventListener("click", ()=>{
  quizIndex += 1;
  loadQuestion();
});

// navigation
function showView(name){
  Object.keys(views).forEach(k=>views[k].classList.add("hidden"));
  views[name].classList.remove("hidden");
  navButtons.forEach(b=>b.classList.toggle("active", b.dataset.view===name));
  pageTitle.textContent = (name==="searching") ? "Search" : (name==="analyzing") ? "Analyze" : "Remember";
  if (name==="analyzing"){
    renderAnalyzeCategories();
    renderAnalyzing();
  }
  sidebar.classList.remove("open");
}
navButtons.forEach(btn=>{
  btn.addEventListener("click", ()=>showView(btn.dataset.view));
});
hamburger.addEventListener("click", ()=>sidebar.classList.toggle("open"));

// auto refresh engine
function startAutoRefresh(){
  if (!CLOUD.autoRefreshMs || CLOUD.autoRefreshMs < 3000) return;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(()=>downloadAll({silent:true}), CLOUD.autoRefreshMs);
}
function setupFocusRefresh(){
  if (!CLOUD.refreshOnFocus) return;
  document.addEventListener("visibilitychange", ()=>{
    if (document.visibilityState==="visible") downloadAll({silent:true});
  });
  window.addEventListener("focus", ()=>downloadAll({silent:true}));
}

function renderAll(){
  sheetLink.href = CLOUD.sheetUrl || "#";
  renderTabs();
  if (!views.analyzing.classList.contains("hidden")){
    renderAnalyzeCategories();
    renderAnalyzing();
  }
}

// init
setStatus("Starting...");
showView("searching");
downloadAll().then(()=>{
  startAutoRefresh();
  setupFocusRefresh();
});
