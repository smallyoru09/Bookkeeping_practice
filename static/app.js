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
};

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
  ["#txList", "#incomeBars", "#expenseBars", "#adviceBars", "#adviceTips"].forEach((s) =>
    $(s).replaceChildren()
  );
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

  renderBars($("#incomeBars"), s.income_by_category, s.income, "income", "這個月還沒有收入紀錄");
  renderBars($("#expenseBars"), s.expense_by_category, s.expense, "expense", "這個月還沒有支出紀錄");
}

function renderBars(container, rows, total, kind, emptyText) {
  if (!rows.length) {
    container.replaceChildren(el("li", "empty", emptyText));
    return;
  }
  container.replaceChildren(
    ...rows.map((r) => {
      const pct = total ? (r.total / total) * 100 : 0;
      const li = el("li");
      const head = el("div", "bar-head");
      head.append(el("span", "", r.category), el("span", "amt", `${fmt(r.total)}（${Math.round(pct)}%）`));
      const track = el("div", `track ${kind}`);
      const fill = el("div", "fill");
      fill.style.width = `${pct}%`;
      track.append(fill);
      li.append(head, track);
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
      if (t.note) mid.append(el("span", "tx-note", t.note));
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