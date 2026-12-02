const $ = (sel) => document.querySelector(sel);

const CATEGORIES = {
  income: ["薪資", "兼職／接案", "獎金", "投資收益", "利息", "其他收入"],
  expense: ["餐飲", "交通", "居住", "水電網路", "娛樂", "購物", "醫療", "學習", "其他支出"],
};
const LABEL = { income: "收入", expense: "支出" };
const AUTH_PATHS = new Set(["/api/login", "/api/register", "/api/me", "/api/logout"]);

const now = new Date();
const state = {
  type: "expense",
  month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
  authMode: "login",
  user: null,
  recurring: [],
  editingId: null,
  summary: null,
  pieType: "expense",
};
const THIS_MONTH = state.month;
const REC_HINT_NEW =
  "若選的月份已經過了扣款日，會立刻補記該月那一筆；不想補記就選下個月。沒有 29–31 號的月份會在月底扣款。";
const REC_HINT_EDIT = "修改只會影響之後的扣款，已經記錄的明細不會變。";

const fmt = (n) => Math.round(n).toLocaleString("zh-TW");

async function api(path, options = {}) {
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

/* ---------- 收支比例（圓餅圖） ---------- */
const SVG_NS = "http://www.w3.org/2000/svg";
const PIE_COLORS = 12;
const PIE_R = 48; // 半徑 48、線寬 96，圓周線條會填滿整個圓
const PIE_C = 2 * Math.PI * PIE_R;
let pieCtx = { rows: [], total: 0 };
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
  const { rows, total } = pieCtx;
  $("#pieSvg").classList.toggle("has-active", i >= 0);
  document.querySelectorAll("#pieSvg .slice").forEach((n, k) => n.classList.toggle("on", k === i));
  document.querySelectorAll("#pieLegend .pie-row").forEach((n, k) => n.classList.toggle("on", k === i));
  if (i >= 0 && rows[i]) {
    setPieCaption(`${rows[i].category}（${pctText(rows[i].total, total)}%）`, fmt(rows[i].total));
  } else {
    setPieCaption(`${LABEL[state.pieType]}合計`, fmt(total));
  }
}

function bindPieHover(node, i) {
  node.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") setPieActive(i); });
  node.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") setPieActive(-1); });
  // 觸控裝置沒有 hover：點一下顯示、再點一下取消
  node.addEventListener("click", (e) => {
    if (e.pointerType !== "mouse") setPieActive(pieActive === i ? -1 : i);
  });
}

// 分類超過色盤數量時，把最小的幾項合併成「其他」，避免不同分類共用同一個顏色
function groupPieRows(rows) {
  const sorted = [...rows].sort((a, b) => b.total - a.total);
  if (sorted.length <= PIE_COLORS) return sorted;
  const top = sorted.slice(0, PIE_COLORS - 1);
  const rest = sorted.slice(PIE_COLORS - 1);
  top.push({ category: `其他（${rest.length} 項）`, total: rest.reduce((acc, r) => acc + r.total, 0) });
  return top;
}

function renderPie() {
  const type = state.pieType;
  const s = state.summary;
  const rows = s ? groupPieRows(s[`${type}_by_category`]) : [];
  const total = s ? s[type] : 0;
  pieCtx = { rows, total };
  pieActive = -1;

  document.querySelectorAll("#pieSeg button").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.pie === type))
  );

  const svg = $("#pieSvg");
  const legend = $("#pieLegend");
  svg.classList.remove("has-active");
  setPieCaption(`${LABEL[type]}合計`, fmt(total));

  if (!rows.length || total <= 0) {
    const ring = document.createElementNS(SVG_NS, "circle");
    ring.setAttribute("cx", "100");
    ring.setAttribute("cy", "100");
    ring.setAttribute("r", "96");
    ring.setAttribute("class", "pie-empty");
    svg.replaceChildren(ring);
    legend.replaceChildren(...(s ? [el("li", "empty", `這個月還沒有${LABEL[type]}紀錄`)] : []));
    return;
  }

  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("transform", "rotate(-90 100 100)"); // 從 12 點鐘方向開始
  const gap = rows.length > 1 ? 1.2 : 0;
  let offset = 0;
  const legendRows = [];

  rows.forEach((r, i) => {
    const len = (r.total / total) * PIE_C;
    const shown = Math.max(len - gap, 0.4);
    const color = `var(--pie-${i % PIE_COLORS})`;

    const slice = document.createElementNS(SVG_NS, "circle");
    slice.setAttribute("cx", "100");
    slice.setAttribute("cy", "100");
    slice.setAttribute("r", String(PIE_R));
    slice.setAttribute("class", "slice");
    slice.setAttribute("stroke-width", String(PIE_R * 2));
    slice.setAttribute("stroke-dasharray", `${shown} ${PIE_C - shown}`);
    slice.setAttribute("stroke-dashoffset", String(-(offset + gap / 2)));
    slice.style.stroke = color;
    const tip = document.createElementNS(SVG_NS, "title");
    tip.textContent = `${r.category} ${fmt(r.total)}（${pctText(r.total, total)}%）`;
    slice.append(tip);
    bindPieHover(slice, i);
    group.append(slice);
    offset += len;

    const li = el("li", "pie-row");
    const swatch = el("span", "swatch");
    swatch.style.background = color;
    li.append(
      swatch,
      el("span", "legend-name", r.category),
      el("span", "legend-amt", fmt(r.total)),
      el("span", "legend-pct", `${pctText(r.total, total)}%`)
    );
    bindPieHover(li, i);
    legendRows.push(li);
  });

  svg.replaceChildren(group);
  legend.replaceChildren(...legendRows);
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
document.querySelectorAll("#pieSeg button").forEach((b) =>
  b.addEventListener("click", () => {
    state.pieType = b.dataset.pie;
    renderPie();
  })
);
$("#adviceBtn").addEventListener("click", getAdvice);
$("#month").addEventListener("change", (e) => {
  if (!e.target.value) return;
  state.month = e.target.value;
  refresh();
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