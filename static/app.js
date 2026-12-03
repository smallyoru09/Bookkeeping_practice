const $ = (sel) => document.querySelector(sel);
const GUEST_KEY = 'bookkeeping_guest_v1';
function guestData() {
  const raw = localStorage.getItem(GUEST_KEY);
  return raw ? JSON.parse(raw) : {transactions: [], recurring: [], nextId: 1};
}
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function shiftMonth(m, n=1) {
  const [y,k] = m.split('-').map(Number);
  const d = new Date(y,k-1+n,1);
  return localDay(d).slice(0,7);
}
function guestDue(m, day) {
  const [y,k] = m.split('-').map(Number);
  return `${m}-${String(Math.min(day,new Date(y,k,0).getDate())).padStart(2,'0')}`;
}
function nextGuestMonth(r) { return r.last_posted ? shiftMonth(r.last_posted) : r.start_month; }
function guestPost(d) {
  const today = localDay();
  for (const r of d.recurring.filter(r=>r.active)) {
    let m = nextGuestMonth(r);
    while (guestDue(m,r.day) <= today) {
      const date = guestDue(m,r.day);
      if (!d.transactions.some(t=>t.recurring_id===r.id && t.date===date))
        d.transactions.push({id:d.nextId++,type:'expense',amount:r.amount,category:r.category,note:r.name,date,recurring_id:r.id});
      r.last_posted=m; m=shiftMonth(m);
    }
  }
}
function guestMoney(v) {
  const n = Math.round(Number(v)*100)/100;
  if (!Number.isFinite(n)||n<=0||n>1e9) throw new Error('金額不正確');
  return n;
}
async function guestApi(path, options={}) {
  const d=guestData(), url=new URL(path,location.href), p=url.pathname, method=options.method||'GET';
  const b=options.body?JSON.parse(options.body):{};
  guestPost(d);
  let result;
  const month=url.searchParams.get('month')||localDay().slice(0,7);
  const items=d.transactions.filter(t=>t.date.startsWith(month+'-')).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id);
  if(p==='/api/transactions' && method==='GET') result=items;
  else if(p==='/api/summary') {
    result={income:0,expense:0,income_by_category:[],expense_by_category:[]};
    for(const type of ['income','expense']) {
      const cats=new Map();
      for(const t of items.filter(t=>t.type===type)) {result[type]+=t.amount; cats.set(t.category,(cats.get(t.category)||0)+t.amount);}
      result[type+'_by_category']=[...cats].map(([category,total])=>({category,total}));
    }
    result.balance=result.income-result.expense;
  } else if(p==='/api/transactions' && method==='POST') {
    if(!['income','expense'].includes(b.type)||!String(b.category||'').trim()||!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) throw new Error('請填寫完整資料');
    const id=d.nextId++; d.transactions.push({id,type:b.type,amount:guestMoney(b.amount),category:b.category.trim().slice(0,30),note:String(b.note||'').slice(0,100),date:b.date,recurring_id:null}); result={id};
  } else if(/^\/api\/transactions\/\d+$/.test(p)&&method==='DELETE') {
    d.transactions=d.transactions.filter(t=>t.id!==Number(p.split('/').pop())); result={ok:true};
  } else if(p==='/api/recurring'&&method==='GET') {
    result=d.recurring.map(r=>({...r,next_due:r.active?guestDue(nextGuestMonth(r),r.day):null})).sort((a,b)=>Number(b.active)-Number(a.active)||a.day-b.day);
  } else if((p==='/api/recurring'&&method==='POST')||(/^\/api\/recurring\/\d+$/.test(p)&&method==='PATCH')) {
    const fresh=method==='POST', r=fresh?{id:d.nextId++,active:true,last_posted:null,start_month:b.start_month||localDay().slice(0,7)}:d.recurring.find(r=>r.id===Number(p.split('/').pop()));
    if(!r) throw new Error('找不到固定扣款');
    if(fresh && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.start_month)||r.start_month<shiftMonth(localDay().slice(0,7),-12)||r.start_month>shiftMonth(localDay().slice(0,7),12))) throw new Error('開始月份請選前後 12 個月以內');
    for(const k of ['name','category']) if(fresh||k in b) {r[k]=String(b[k]||'').trim().slice(0,30); if(!r[k]) throw new Error('請填寫名稱與分類');}
    if(fresh||'amount' in b) r.amount=guestMoney(b.amount);
    if(fresh||'day' in b) {r.day=Number(b.day); if(!Number.isInteger(r.day)||r.day<1||r.day>31) throw new Error('扣款日不正確');}
    if('active' in b) {if(b.active&&!r.active){let m=localDay().slice(0,7); if(guestDue(m,r.day)>localDay())m=shiftMonth(m,-1); if(!r.last_posted||m>r.last_posted)r.last_posted=m;} r.active=!!b.active;}
    if(fresh)d.recurring.push(r); guestPost(d); result={id:r.id,ok:true};
  } else if(/^\/api\/recurring\/\d+$/.test(p)&&method==='DELETE') {
    const id=Number(p.split('/').pop()); d.recurring=d.recurring.filter(r=>r.id!==id); d.transactions.forEach(t=>{if(t.recurring_id===id)t.recurring_id=null;}); result={ok:true};
  } else throw new Error('此功能需要登入');
  localStorage.setItem(GUEST_KEY,JSON.stringify(d)); return result;
}


const CATEGORIES = {
  income: ["薪資", "兼職／接案", "獎金", "投資收益", "利息", "其他收入"],
  expense: ["餐飲", "交通", "居住", "水電網路", "娛樂", "購物", "醫療", "學習", "其他支出"],
};
const LABEL = { income: "收入", expense: "支出" };
const AUTH_PATHS = new Set(["/api/login", "/api/register", "/api/me", "/api/logout"]);

const now = new Date();
const state = {
  guestMode: false,
  type: "expense",
  month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
  authMode: "login",
  user: null,
  recurring: [],
  editingId: null,
  summary: null,
  pieMode: "sum",
};
const THIS_MONTH = state.month;
const REC_HINT_NEW =
  "若選的月份已經過了扣款日，會立刻補記該月那一筆；不想補記就選下個月。沒有 29–31 號的月份會在月底扣款。";
const REC_HINT_EDIT = "修改只會影響之後的扣款，已經記錄的明細不會變。";

const fmt = (n) => Math.round(n).toLocaleString("zh-TW");

async function api(path, options = {}) {
  if (state.guestMode) return guestApi(path, options);
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  // 登入逾時或被登出：回到登入畫面（登入/註冊本身的 401 由表單顯示錯誤）
  if (res.status === 401 && !AUTH_PATHS.has(path)) showAuth();
  if (!res.ok) throw new Error(data.error || "發生錯誤，請稍後再試");
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- 登入 / 註冊 ---------- */
function setAuthMode(mode) {
  state.authMode = mode;
  const isRegister = mode === "register";
  document.querySelectorAll("#authForm .seg button").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  });
  $("#authTitle").textContent = isRegister ? "建立帳號" : "登入";
  $("#authHint").textContent = isRegister
    ? "帳號 3–30 個字元，密碼至少 8 個字元。"
    : "登入後就能看到你自己的收支紀錄。";
  $("#authSubmit").textContent = isRegister ? "註冊並登入" : "登入";
  $("#confirmRow").hidden = !isRegister;
  $("#confirmPassword").value = "";
  $("#password").autocomplete = isRegister ? "new-password" : "current-password";
  $("#authError").textContent = "";
}

function showAuth() {
  state.guestMode = false;
  $("#balance").textContent = $("#totalIncome").textContent = $("#totalExpense").textContent = "0";
  $("#recTotal").hidden = true;
  $("#adviceSummary").textContent = "";
  state.user = null;
  $("#appView").hidden = true;
  $("#userBar").hidden = true;
  $("#authView").hidden = false;
  // 清掉畫面上的資料，避免共用電腦時被下一位使用者看到
  ["#txList", "#adviceBars", "#adviceTips", "#recList"].forEach((s) =>
    $(s).replaceChildren()
  );
  state.recurring = [];
  state.summary = null;
  renderPie();
  resetRecForm();
  $("#adviceResult").hidden = true;
  $("#expectedIncome").value = "";
  $("#savingsGoal").value = "";
  $("#password").value = "";
  $("#confirmPassword").value = "";
}

function showApp(user) {
  state.user = user;
  $("#adviceBtn").disabled = state.guestMode;
  $("#guestAiHint").hidden = !state.guestMode;
  $("#logoutBtn").textContent = state.guestMode ? "返回登入" : "登出";
  $("#who").textContent = user.username;
  $("#authView").hidden = true;
  $("#appView").hidden = false;
  $("#userBar").hidden = false;
  $("#password").value = "";
  $("#confirmPassword").value = "";
  setType("expense");
  $("#recCatList").replaceChildren(
    ...CATEGORIES.expense.map((c) => {
      const o = document.createElement("option");
      o.value = c;
      return o;
    })
  );
  resetRecForm();
  refresh();
}

async function submitAuth(event) {
  event.preventDefault();
  const error = $("#authError");
  error.textContent = "";

  const username = $("#username").value.trim();
  const password = $("#password").value;
  const isRegister = state.authMode === "register";

  if (!username || !password) {
    error.textContent = "請輸入帳號與密碼";
    return;
  }
  if (isRegister && password !== $("#confirmPassword").value) {
    error.textContent = "兩次輸入的密碼不一致";
    return;
  }

  const btn = $("#authSubmit");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = isRegister ? "建立中…" : "登入中…";
  try {
    const data = await api(isRegister ? "/api/register" : "/api/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    showApp(data.user);
  } catch (err) {
    error.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function logout() {
  if (state.guestMode) { showAuth(); setAuthMode("login"); return; }
  try {
    await api("/api/logout", { method: "POST" });
  } finally {
    showAuth();
    setAuthMode("login");
    $("#username").focus();
  }
}

/* ---------- 表單 ---------- */
function setType(type) {
  state.type = type;
  document.querySelectorAll("#txForm .seg button").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.type === type));
  });
  const list = $("#catList");
  list.replaceChildren(
    ...CATEGORIES[type].map((c) => {
      const o = document.createElement("option");
      o.value = c;
      return o;
    })
  );
  $("#category").value = "";
  $("#txForm .primary").textContent = `新增${LABEL[type]}`;
}

function defaultDate() {
  const today = new Date();
  const todayStr = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return todayStr.slice(0, 7) === state.month ? todayStr : `${state.month}-01`;
}

async function submitTx(event) {
  event.preventDefault();
  $("#formError").textContent = "";
  try {
    await api("/api/transactions", {
      method: "POST",
      body: JSON.stringify({
        type: state.type,
        amount: $("#amount").value,
        category: $("#category").value,
        note: $("#note").value,
        date: $("#date").value,
      }),
    });
    $("#amount").value = "";
    $("#note").value = "";
    $("#category").value = "";
    // 若新增的日期不在目前月份，切換到該月份
    const month = $("#date").value.slice(0, 7);
    if (month !== state.month) {
      state.month = month;
      $("#month").value = month;
    }
    await refresh();
  } catch (err) {
    $("#formError").textContent = err.message;
  }
}

/* ---------- 顯示 ---------- */
function renderSummary(s) {
  $("#totalIncome").textContent = fmt(s.income);
  $("#totalExpense").textContent = fmt(s.expense);
  const balance = $("#balance");
  balance.textContent = fmt(s.balance);
  balance.classList.toggle("neg", s.balance < 0);

  state.summary = s;
  renderPie();
}

/* ---------- 收支比例（圓餅圖：收入 vs 支出） ---------- */
const SVG_NS = "http://www.w3.org/2000/svg";
const PIE_R = 48; // 半徑 48、線寬 96，圓周線條會填滿整個圓
const PIE_C = 2 * Math.PI * PIE_R;
let pieCtx = { parts: [], total: 0, balance: 0 };
let pieActive = -1;

function pctText(value, total) {
  const p = total ? (value / total) * 100 : 0;
  return p > 0 && p < 1 ? "<1" : String(Math.round(p));
}

function setPieCaption(label, value) {
  $("#pieCaption").replaceChildren(el("span", "", label), el("strong", "", value));
}

function setPieActive(i) {
  pieActive = i;
  const { parts, total, balance, caption } = pieCtx;
  $("#pieSvg").classList.toggle("has-active", i >= 0);
  document.querySelectorAll("#pieSvg .slice, #pieLegend .pie-row").forEach((n) => {
    n.classList.toggle("on", i >= 0 && Number(n.dataset.i) === i);
  });
  if (i >= 0 && parts[i]) {
    setPieCaption(`${parts[i].label}（${pctText(parts[i].value, total)}%）`, fmt(parts[i].value));
  } else {
    setPieCaption(caption, fmt(balance));
  }
}

function bindPieHover(node, i, tapToggle) {
  node.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") setPieActive(i); });
  node.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") setPieActive(-1); });
  // 觸控裝置沒有 hover：點圓餅圖的那一片，顯示、再點一下取消
  if (tapToggle) {
    node.addEventListener("click", (e) => {
      if (e.pointerType !== "mouse") setPieActive(pieActive === i ? -1 : i);
    });
  }
}

function pieSummaryCells(part, total, withChevron) {
  const swatch = el("span", `swatch ${part.key}`);
  if (part.color) swatch.style.background = part.color;
  const chev = el("span", "chev", withChevron ? "›" : "");
  chev.setAttribute("aria-hidden", "true");
  return [
    swatch,
    el("span", "legend-name", part.label),
    el("span", "legend-amt", fmt(part.value)),
    el("span", "legend-pct", `${pctText(part.value, total)}%`),
    chev,
  ];
}

function setPieMode(mode) {
  if (!["sum", "income", "expense"].includes(mode)) return;
  state.pieMode = mode;
  document.querySelectorAll("#pieSeg button").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.pie === mode));
  });
  renderPie();
}

function renderPie() {
  const s = state.summary;
  const mode = state.pieMode;
  const isSum = mode === "sum";
  const caption = isSum ? "本月結餘" : `本月${LABEL[mode]}`;
  let parts = [];
  if (s && isSum) {
    parts = [
      { key: "income", label: "收入", value: Number(s.income), rows: s.income_by_category || [] },
      { key: "expense", label: "支出", value: Number(s.expense), rows: s.expense_by_category || [] },
    ];
  } else if (s) {
    parts = [...(s[`${mode}_by_category`] || [])]
      .filter(c => Number(c.total) > 0)
      .sort((a, b) => b.total - a.total)
      .map((c, i) => ({ key: "category", label: c.category,
        value: Number(c.total), rows: [], color: `var(--pie-${i % 12})` }));
  }
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  pieCtx = { parts, total, caption, balance: s ? Number(isSum ? s.balance : s[mode]) : 0 };
  pieActive = -1;

  const svg = $("#pieSvg");
  const legend = $("#pieLegend");
  svg.classList.remove("has-active");
  setPieCaption(caption, fmt(pieCtx.balance));

  if (!parts.length || total <= 0) {
    const ring = document.createElementNS(SVG_NS, "circle");
    ring.setAttribute("cx", "100");
    ring.setAttribute("cy", "100");
    ring.setAttribute("r", "96");
    ring.setAttribute("class", "pie-empty");
    svg.replaceChildren(ring);
    legend.replaceChildren(...(s ? [el("li", "empty", `這個月還沒有${isSum ? "收支" : LABEL[mode]}紀錄`)] : []));
    return;
  }

  // 圓餅：收入、支出兩片（金額為 0 的那一片不畫，但圖例仍會列出）
  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("transform", "rotate(-90 100 100)"); // 從 12 點鐘方向開始
  const gap = parts.filter((p) => p.value > 0).length > 1 ? 1.2 : 0;
  let offset = 0;
  parts.forEach((p, i) => {
    if (p.value <= 0) return;
    const len = (p.value / total) * PIE_C;
    const shown = Math.max(len - gap, 0.4);
    const slice = document.createElementNS(SVG_NS, "circle");
    slice.setAttribute("cx", "100");
    slice.setAttribute("cy", "100");
    slice.setAttribute("r", String(PIE_R));
    slice.setAttribute("class", `slice ${p.key}`);
    if (p.color) slice.style.stroke = p.color;
    slice.setAttribute("stroke-width", String(PIE_R * 2));
    slice.setAttribute("stroke-dasharray", `${shown} ${PIE_C - shown}`);
    slice.setAttribute("stroke-dashoffset", String(-(offset + gap / 2)));
    slice.dataset.i = i;
    const tip = document.createElementNS(SVG_NS, "title");
    tip.textContent = `${p.label} ${fmt(p.value)}（${pctText(p.value, total)}%）`;
    slice.append(tip);
    bindPieHover(slice, i, true);
    group.append(slice);
    offset += len;
  });
  svg.replaceChildren(group);

  // 圖例：收入、支出各一列；有分類紀錄的可以展開看明細
  legend.replaceChildren(
    ...parts.map((p, i) => {
      const li = el("li", "pie-row");
      li.dataset.i = i;
      const cats = [...p.rows].sort((a, b) => b.total - a.total);
      if (cats.length) {
        const details = el("details", "pie-group");
        const summary = el("summary", "pie-sum");
        summary.append(...pieSummaryCells(p, total, true));
        const list = el("ul", "pie-cats");
        cats.forEach((c) => {
          const row = el("li");
          row.append(
            el("span", "legend-name", c.category),
            el("span", "legend-amt", fmt(c.total)),
            el("span", "legend-pct", `${pctText(c.total, p.value)}%`)
          );
          list.append(row);
        });
        details.append(summary, list);
        li.append(details);
      } else {
        const row = el("div", "pie-sum");
        row.append(...pieSummaryCells(p, total, false));
        li.append(row);
      }
      bindPieHover(li, i, false);
      return li;
    })
  );
}

function renderList(items) {
  const list = $("#txList");
  if (!items.length) {
    list.replaceChildren(el("li", "empty", "還沒有紀錄，從上方新增第一筆。"));
    list.firstChild.style.display = "block";
    return;
  }
  list.replaceChildren(
    ...items.map((t) => {
      const li = el("li");
      const mid = el("span", "tx-cat", t.category);
      if (t.note || t.recurring_id) {
        mid.append(el("span", "tx-note", t.recurring_id ? `${t.note}${t.note ? "（每月固定）" : "每月固定"}` : t.note));
      }
      const amt = el("span", `tx-amt ${t.type === "income" ? "in" : "out"}`,
        `${t.type === "income" ? "+" : "−"}${fmt(t.amount)}`);
      const del = el("button", "del", "✕");
      del.type = "button";
      del.setAttribute("aria-label", `刪除 ${t.category} ${fmt(t.amount)}`);
      del.addEventListener("click", async () => {
        if (!confirm("確定要刪除這筆紀錄嗎？")) return;
        try {
          await api(`/api/transactions/${t.id}`, { method: "DELETE" });
          refresh();
        } catch (err) {
          alert(err.message);
        }
      });
      li.append(el("span", "tx-date", t.date.slice(5)), mid, amt, del);
      return li;
    })
  );
}

async function refresh() {
  const q = `?month=${state.month}`;
  try {
    await loadRecurring(); // 先處理到期的固定扣款，再讀明細
    const [items, summary] = await Promise.all([
      api(`/api/transactions${q}`),
      api(`/api/summary${q}`),
    ]);
    renderList(items);
    renderSummary(summary);
    $("#date").value = defaultDate();
    $("#adviceResult").hidden = true;
  } catch (err) {
    // 401 已由 api() 切回登入畫面；其他錯誤顯示在表單區
    if (state.user) $("#formError").textContent = err.message;
  }
}

/* ---------- 每月固定扣款 ---------- */
function fmtDue(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const thisYear = new Date().getFullYear();
  return y === thisYear ? `${m}/${d}` : `${y}/${m}/${d}`;
}

async function loadRecurring() {
  state.recurring = await api("/api/recurring");
  renderRecurring();
}

function renderRecurring() {
  const list = $("#recList");
  const total = $("#recTotal");
  if (!state.recurring.length) {
    list.replaceChildren(el("li", "empty", "還沒有固定扣款，從下方新增第一筆。"));
    total.hidden = true;
    return;
  }
  list.replaceChildren(
    ...state.recurring.map((r) => {
      const cls = `rec-item${r.active ? "" : " paused"}${r.id === state.editingId ? " editing" : ""}`;
      const li = el("li", cls);
      const status = r.active ? `下次 ${fmtDue(r.next_due)}` : "已暫停";
      li.append(
        el("span", "rec-name", r.name),
        el("span", "rec-amt", `−${fmt(r.amount)}`),
        el("span", "rec-meta", `${r.category}，每月 ${r.day} 號，${status}`)
      );

      const btns = el("div", "rec-btns");
      const edit = el("button", "mini", "編輯");
      edit.type = "button";
      edit.setAttribute("aria-label", `編輯 ${r.name}`);
      edit.addEventListener("click", () => startRecEdit(r));

      const toggle = el("button", "mini", r.active ? "暫停" : "繼續");
      toggle.type = "button";
      toggle.setAttribute("aria-label", `${r.active ? "暫停" : "繼續"} ${r.name}`);
      toggle.addEventListener("click", () => toggleRecurring(r));

      const del = el("button", "mini danger", "刪除");
      del.type = "button";
      del.setAttribute("aria-label", `刪除 ${r.name}`);
      del.addEventListener("click", () => deleteRecurring(r));

      btns.append(edit, toggle, del);
      li.append(btns);
      return li;
    })
  );

  const active = state.recurring.filter((r) => r.active);
  const sum = active.reduce((acc, r) => acc + r.amount, 0);
  const strong = el("strong", "", fmt(sum));
  total.replaceChildren("每月固定支出合計 ", strong, `（${active.length} 項）`);
  total.hidden = false;
}

function resetRecForm() {
  state.editingId = null;
  ["#recName", "#recAmount", "#recCategory", "#recDay"].forEach((s) => ($(s).value = ""));
  $("#recStart").value = THIS_MONTH;
  $("#recStartRow").hidden = false;
  $("#recHint").textContent = REC_HINT_NEW;
  $("#recSubmit").textContent = "新增固定扣款";
  $("#recCancel").hidden = true;
  $("#recError").textContent = "";
}

function startRecEdit(r) {
  state.editingId = r.id;
  $("#recName").value = r.name;
  $("#recAmount").value = r.amount;
  $("#recCategory").value = r.category;
  $("#recDay").value = r.day;
  $("#recStartRow").hidden = true;
  $("#recHint").textContent = REC_HINT_EDIT;
  $("#recSubmit").textContent = "儲存變更";
  $("#recCancel").hidden = false;
  $("#recError").textContent = "";
  renderRecurring();
  $("#recName").focus();
  $("#recForm").scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelRecEdit() {
  resetRecForm();
  renderRecurring();
}

async function submitRecurring(event) {
  event.preventDefault();
  const error = $("#recError");
  error.textContent = "";
  const editing = state.editingId;
  const payload = {
    name: $("#recName").value,
    amount: $("#recAmount").value,
    category: $("#recCategory").value,
    day: $("#recDay").value,
  };
  if (!editing) payload.start_month = $("#recStart").value || THIS_MONTH;

  const btn = $("#recSubmit");
  btn.disabled = true;
  try {
    await api(editing ? `/api/recurring/${editing}` : "/api/recurring", {
      method: editing ? "PATCH" : "POST",
      body: JSON.stringify(payload),
    });
    resetRecForm();
    await refresh();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

async function toggleRecurring(r) {
  try {
    await api(`/api/recurring/${r.id}`, {
      method: "PATCH",
      body: JSON.stringify({ active: !r.active }),
    });
    await refresh();
  } catch (err) {
    $("#recError").textContent = err.message;
  }
}

async function deleteRecurring(r) {
  if (!confirm(`確定要刪除「${r.name}」嗎？\n已經記錄的明細會保留，之後不再自動扣款。`)) return;
  try {
    await api(`/api/recurring/${r.id}`, { method: "DELETE" });
    if (state.editingId === r.id) resetRecForm();
    await refresh();
  } catch (err) {
    $("#recError").textContent = err.message;
  }
}

/* ---------- AI 預算建議 ---------- */
async function getAdvice() {
  if (state.guestMode) return;
  const btn = $("#adviceBtn");
  $("#adviceError").textContent = "";
  btn.disabled = true;
  btn.textContent = "AI 計算中…";
  try {
    const data = await api("/api/advice", {
      method: "POST",
      body: JSON.stringify({
        month: state.month,
        expected_income: $("#expectedIncome").value,
        savings_goal: $("#savingsGoal").value,
      }),
    });
    renderAdvice(data);
  } catch (err) {
    $("#adviceError").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "產生預算建議";
  }
}

function renderAdvice(data) {
  $("#adviceSummary").textContent = `${data.summary || ""}（可分配金額 ${fmt(data.budget_total)}）`;
  const allocations = data.allocations || [];
  const sum = allocations.reduce((acc, a) => acc + Number(a.amount || 0), 0) || 1;
  $("#adviceBars").replaceChildren(
    ...allocations.map((a) => {
      const pct = (Number(a.amount) / sum) * 100;
      const li = el("li");
      const head = el("div", "bar-head");
      head.append(el("span", "", a.category), el("span", "amt", `${fmt(a.amount)}（${Math.round(pct)}%）`));
      const track = el("div", "track plan");
      const fill = el("div", "fill");
      fill.style.width = `${pct}%`;
      track.append(fill);
      li.append(head, track);
      if (a.reason) li.append(el("p", "bar-reason", a.reason));
      return li;
    })
  );
  $("#adviceTips").replaceChildren(...(data.tips || []).map((t) => el("li", "", t)));
  $("#adviceResult").hidden = false;
}

/* ---------- 初始化 ---------- */
document.querySelectorAll("#pieSeg button").forEach((b) =>
  b.addEventListener("click", () => setPieMode(b.dataset.pie))
);
document.querySelectorAll("#txForm .seg button").forEach((b) =>
  b.addEventListener("click", () => setType(b.dataset.type))
);
document.querySelectorAll("#authForm .seg button").forEach((b) =>
  b.addEventListener("click", () => setAuthMode(b.dataset.mode))
);
$("#authForm").addEventListener("submit", submitAuth);
$("#logoutBtn").addEventListener("click", logout);
$("#txForm").addEventListener("submit", submitTx);
$("#recForm").addEventListener("submit", submitRecurring);
$("#recCancel").addEventListener("click", cancelRecEdit);
$("#adviceBtn").addEventListener("click", getAdvice);
$("#month").addEventListener("change", (e) => {
  if (!e.target.value) return;
  state.month = e.target.value;
  refresh();
});

$("#guestBtn").addEventListener("click", () => {
  state.guestMode = true;
  showApp({username: "訪客"});
});

async function init() {
  $("#month").value = state.month;
  setAuthMode("login");
  try {
    const { user } = await api("/api/me");
    showApp(user);
  } catch {
    showAuth();
  }
}

init();