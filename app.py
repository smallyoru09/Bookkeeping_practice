import calendar
import json
import os
import re
import secrets
import sqlite3
import time
from datetime import date, timedelta
from functools import wraps

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "ledger.db")
MODEL = "claude-sonnet-5-5"



# ---------- 讀取 .env ----------
def load_env_file(path):
    """讀取 KEY=VALUE 格式的 .env；已存在的環境變數優先，不會被覆蓋。"""
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.removeprefix("export ").strip()
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            if key:
                os.environ.setdefault(key, value)


load_env_file(os.path.join(BASE_DIR, ".env"))
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash")

app = Flask(__name__, static_folder="static", static_url_path="/static")


# ---------- 設定：session 金鑰 ----------
def load_secret_key():
    """優先使用環境變數 SECRET_KEY；否則產生一次並存在 .secret_key。"""
    env_key = os.environ.get("SECRET_KEY")
    if env_key:
        return env_key
    path = os.path.join(BASE_DIR, ".secret_key")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return f.read().strip()
    key = secrets.token_hex(32)
    with open(path, "w", encoding="utf-8") as f:
        f.write(key)
    os.chmod(path, 0o600)
    return key


app.config.update(
    SECRET_KEY=load_secret_key(),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    # 部署在 HTTPS 時，設定環境變數 COOKIE_SECURE=1
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE") == "1",
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)


# ---------- 資料庫 ----------
def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def init_db():
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS recurring (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount > 0),
                day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
                start_month TEXT NOT NULL,
                last_posted TEXT,
                active INTEGER NOT NULL DEFAULT 1
            )"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
                category TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount > 0),
                note TEXT DEFAULT '',
                date TEXT NOT NULL,
                recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL
            )"""
        )
        # 舊版資料庫沒有 user_id 欄位，補上（既有紀錄會在第一位使用者註冊時歸給他）
        cols = {row[1] for row in conn.execute("PRAGMA table_info(transactions)")}
        if "user_id" not in cols:
            conn.execute(
                "ALTER TABLE transactions ADD COLUMN user_id INTEGER REFERENCES users(id)"
            )
        if "recurring_id" not in cols:
            conn.execute(
                "ALTER TABLE transactions ADD COLUMN recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL"
            )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date)"
        )
        # 同一筆固定扣款在同一個月只會有一筆自動紀錄（防止同時請求造成重複）
        conn.execute(
            """CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_recurring_month
               ON transactions(recurring_id, substr(date, 1, 7))
               WHERE recurring_id IS NOT NULL"""
        )


# ---------- 帳號驗證 ----------
USERNAME_RE = re.compile(r"[\w.\-]{3,30}")  # 允許中英文、數字、底線、點、連字號
MIN_PASSWORD, MAX_PASSWORD = 8, 128
DUMMY_HASH = generate_password_hash("not-a-real-password")

# 簡易防暴力破解：同一 IP + 帳號 5 分鐘內最多失敗 5 次（單一程序、重啟後清空）
FAIL_WINDOW, FAIL_LIMIT = 300, 5
_failures = {}


def _fail_key(username):
    return f"{request.remote_addr}|{username.lower()}"


def is_locked(username):
    key = _fail_key(username)
    cutoff = time.time() - FAIL_WINDOW
    recent = [t for t in _failures.get(key, []) if t > cutoff]
    _failures[key] = recent
    return len(recent) >= FAIL_LIMIT


def record_failure(username):
    _failures.setdefault(_fail_key(username), []).append(time.time())


def clear_failures(username):
    _failures.pop(_fail_key(username), None)


def current_user():
    """回傳目前登入的使用者資料列，未登入或帳號已不存在則回傳 None。"""
    if "user" not in g:
        uid = session.get("uid")
        g.user = (
            get_db()
            .execute("SELECT id, username FROM users WHERE id = ?", (uid,))
            .fetchone()
            if uid
            else None
        )
    return g.user


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if current_user() is None:
            session.clear()
            return jsonify(error="請先登入"), 401
        return view(*args, **kwargs)

    return wrapper


@app.after_request
def no_store_api(resp):
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


def credentials_from_request():
    body = request.get_json(silent=True) or {}
    username = str(body.get("username", "")).strip()
    password = str(body.get("password", ""))
    return username, password


def start_session(user_id):
    session.clear()
    session["uid"] = user_id
    session.permanent = True


# ---------- 工具函式 ----------
def valid_month(value):
    if isinstance(value, str) and re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", value):
        return value
    return date.today().strftime("%Y-%m")


def previous_months(month, n):
    year, mon = map(int, month.split("-"))
    result = []
    for _ in range(n):
        mon -= 1
        if mon == 0:
            year, mon = year - 1, 12
        result.append(f"{year:04d}-{mon:02d}")
    return result


def add_month(month, n=1):
    year, mon = map(int, month.split("-"))
    idx = year * 12 + (mon - 1) + n
    return f"{idx // 12:04d}-{idx % 12 + 1:02d}"


def due_date(month, day):
    """該月的扣款日；沒有那一天（如 2 月 30 號）就用月底。"""
    year, mon = map(int, month.split("-"))
    return date(year, mon, min(day, calendar.monthrange(year, mon)[1]))


def latest_due_month(day, today):
    """扣款日已經到（或已過）的最近一個月份。"""
    this_month = today.strftime("%Y-%m")
    return this_month if due_date(this_month, day) <= today else add_month(this_month, -1)


def ensure_recurring(user_id, today=None):
    """把已到期的固定扣款記進明細。每個月只記一次；刪掉自動記的那筆不會被補回來。"""
    today = today or date.today()
    this_month = today.strftime("%Y-%m")
    db = get_db()
    items = db.execute(
        "SELECT * FROM recurring WHERE user_id = ? AND active = 1", (user_id,)
    ).fetchall()
    for item in items:
        month = item["start_month"]
        if item["last_posted"]:
            month = max(month, add_month(item["last_posted"]))
        posted = None
        while month <= this_month:
            due = due_date(month, item["day"])
            if due > today:
                break
            db.execute(
                """INSERT OR IGNORE INTO transactions
                   (user_id, type, category, amount, note, date, recurring_id)
                   VALUES (?, 'expense', ?, ?, ?, ?, ?)""",
                (user_id, item["category"], item["amount"], item["name"],
                 due.isoformat(), item["id"]),
            )
            posted = month
            month = add_month(month)
        if posted:
            db.execute("UPDATE recurring SET last_posted = ? WHERE id = ?", (posted, item["id"]))
    db.commit()


def month_summary(user_id, month):
    rows = get_db().execute(
        """SELECT type, category, SUM(amount) AS total
           FROM transactions WHERE user_id = ? AND substr(date, 1, 7) = ?
           GROUP BY type, category ORDER BY total DESC""",
        (user_id, month),
    ).fetchall()
    summary = {
        "month": month,
        "income": 0,
        "expense": 0,
        "income_by_category": [],
        "expense_by_category": [],
    }
    for r in rows:
        summary[r["type"]] += r["total"]
        summary[f"{r['type']}_by_category"].append(
            {"category": r["category"], "total": r["total"]}
        )
    summary["balance"] = summary["income"] - summary["expense"]
    return summary


# ---------- 路由：頁面 ----------
@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


# ---------- 路由：註冊 / 登入 / 登出 ----------
@app.post("/api/register")
def register():
    username, password = credentials_from_request()
    if not USERNAME_RE.fullmatch(username):
        return jsonify(error="帳號需為 3–30 個字元，可使用文字、數字、底線、點與連字號"), 400
    if not (MIN_PASSWORD <= len(password) <= MAX_PASSWORD):
        return jsonify(error=f"密碼長度需為 {MIN_PASSWORD}–{MAX_PASSWORD} 個字元"), 400

    db = get_db()
    is_first_user = db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    try:
        cur = db.execute(
            "INSERT INTO users (username, password_hash) VALUES (?, ?)",
            (username, generate_password_hash(password)),
        )
    except sqlite3.IntegrityError:
        return jsonify(error="這個帳號已經有人使用，請換一個"), 409

    user_id = cur.lastrowid
    if is_first_user:
        # 升級前就存在的紀錄（沒有擁有者）歸給第一位註冊的使用者
        db.execute("UPDATE transactions SET user_id = ? WHERE user_id IS NULL", (user_id,))
    db.commit()

    start_session(user_id)
    return jsonify(user={"id": user_id, "username": username}), 201


@app.post("/api/login")
def login():
    username, password = credentials_from_request()
    if not username or not password:
        return jsonify(error="請輸入帳號與密碼"), 400
    if is_locked(username):
        return jsonify(error="嘗試次數過多，請 5 分鐘後再試"), 429

    row = get_db().execute(
        "SELECT id, username, password_hash FROM users WHERE username = ?", (username,)
    ).fetchone()
    # 帳號不存在時也做一次雜湊比對，避免從回應時間推測帳號是否存在
    ok = check_password_hash(row["password_hash"] if row else DUMMY_HASH, password)
    if not (row and ok):
        record_failure(username)
        return jsonify(error="帳號或密碼不正確"), 401

    clear_failures(username)
    start_session(row["id"])
    return jsonify(user={"id": row["id"], "username": row["username"]})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
@login_required
def me():
    user = current_user()
    return jsonify(user={"id": user["id"], "username": user["username"]})


# ---------- 路由：收支紀錄 ----------
@app.get("/api/transactions")
@login_required
def list_transactions():
    month = valid_month(request.args.get("month"))
    ensure_recurring(current_user()["id"])
    rows = get_db().execute(
        """SELECT id, type, category, amount, note, date, recurring_id FROM transactions
           WHERE user_id = ? AND substr(date, 1, 7) = ? ORDER BY date DESC, id DESC""",
        (current_user()["id"], month),
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/transactions")
@login_required
def add_transaction():
    body = request.get_json(silent=True) or {}
    t_type = body.get("type")
    category = str(body.get("category", "")).strip()[:30]
    note = str(body.get("note", "")).strip()[:100]
    t_date = str(body.get("date", ""))
    try:
        amount = float(body.get("amount"))
        date.fromisoformat(t_date)
    except (TypeError, ValueError):
        return jsonify(error="金額或日期格式不正確"), 400
    if t_type not in ("income", "expense") or not category or amount <= 0:
        return jsonify(error="請填寫類型、分類與大於 0 的金額"), 400

    db = get_db()
    cur = db.execute(
        """INSERT INTO transactions (user_id, type, category, amount, note, date)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (current_user()["id"], t_type, category, amount, note, t_date),
    )
    db.commit()
    return jsonify(id=cur.lastrowid), 201


@app.delete("/api/transactions/<int:tx_id>")
@login_required
def delete_transaction(tx_id):
    db = get_db()
    db.execute(
        "DELETE FROM transactions WHERE id = ? AND user_id = ?",
        (tx_id, current_user()["id"]),
    )
    db.commit()
    return jsonify(ok=True)


@app.get("/api/summary")
@login_required
def summary():
    ensure_recurring(current_user()["id"])
    return jsonify(month_summary(current_user()["id"], valid_month(request.args.get("month"))))


# ---------- 路由：每月固定扣款 ----------
MONTH_RE = re.compile(r"\d{4}-(0[1-9]|1[0-2])")


def parse_recurring(body, partial=False):
    """驗證輸入。partial=True 時只檢查有傳來的欄位（用於修改）。"""
    out = {}
    if not partial or "name" in body:
        name = str(body.get("name", "")).strip()[:30]
        if not name:
            return None, "請輸入名稱"
        out["name"] = name
    if not partial or "category" in body:
        category = str(body.get("category", "")).strip()[:30]
        if not category:
            return None, "請輸入分類"
        out["category"] = category
    if not partial or "amount" in body:
        try:
            amount = float(body.get("amount"))
        except (TypeError, ValueError):
            return None, "請輸入正確的金額"
        if not 0 < amount <= 1_000_000_000:
            return None, "金額需大於 0"
        out["amount"] = amount
    if not partial or "day" in body:
        try:
            day = int(body.get("day"))
        except (TypeError, ValueError):
            return None, "扣款日請輸入 1 到 31 的整數"
        if not 1 <= day <= 31:
            return None, "扣款日請輸入 1 到 31 的整數"
        out["day"] = day
    return out, None


def recurring_json(row):
    next_due = None
    if row["active"]:
        month = row["start_month"]
        if row["last_posted"]:
            month = max(month, add_month(row["last_posted"]))
        next_due = due_date(month, row["day"]).isoformat()
    return {
        "id": row["id"],
        "name": row["name"],
        "category": row["category"],
        "amount": row["amount"],
        "day": row["day"],
        "start_month": row["start_month"],
        "active": bool(row["active"]),
        "next_due": next_due,
    }


@app.get("/api/recurring")
@login_required
def list_recurring():
    user_id = current_user()["id"]
    ensure_recurring(user_id)
    rows = get_db().execute(
        "SELECT * FROM recurring WHERE user_id = ? ORDER BY active DESC, day, id", (user_id,)
    ).fetchall()
    return jsonify([recurring_json(r) for r in rows])


@app.post("/api/recurring")
@login_required
def add_recurring():
    body = request.get_json(silent=True) or {}
    data, error = parse_recurring(body)
    if error:
        return jsonify(error=error), 400

    this_month = date.today().strftime("%Y-%m")
    start = body.get("start_month") or this_month
    if not isinstance(start, str) or not MONTH_RE.fullmatch(start):
        return jsonify(error="開始月份格式不正確"), 400
    if not add_month(this_month, -12) <= start <= add_month(this_month, 12):
        return jsonify(error="開始月份請選前後 12 個月以內"), 400

    user_id = current_user()["id"]
    db = get_db()
    cur = db.execute(
        """INSERT INTO recurring (user_id, name, category, amount, day, start_month)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (user_id, data["name"], data["category"], data["amount"], data["day"], start),
    )
    db.commit()
    ensure_recurring(user_id)
    return jsonify(id=cur.lastrowid), 201


@app.patch("/api/recurring/<int:rec_id>")
@login_required
def update_recurring(rec_id):
    user_id = current_user()["id"]
    db = get_db()
    row = db.execute(
        "SELECT * FROM recurring WHERE id = ? AND user_id = ?", (rec_id, user_id)
    ).fetchone()
    if row is None:
        return jsonify(error="找不到這筆固定扣款"), 404

    body = request.get_json(silent=True) or {}
    data, error = parse_recurring(body, partial=True)
    if error:
        return jsonify(error=error), 400

    if "active" in body:
        if not isinstance(body["active"], bool):
            return jsonify(error="active 必須是 true 或 false"), 400
        data["active"] = int(body["active"])
        if body["active"] and not row["active"]:
            # 恢復時不補記暫停期間（含已過扣款日的本月）的扣款
            skip = latest_due_month(data.get("day", row["day"]), date.today())
            data["last_posted"] = max(row["last_posted"] or "", skip)

    if data:
        columns = ", ".join(f"{k} = ?" for k in data)  # 欄位名稱來自程式內白名單
        db.execute(
            f"UPDATE recurring SET {columns} WHERE id = ? AND user_id = ?",
            (*data.values(), rec_id, user_id),
        )
        db.commit()
    ensure_recurring(user_id)
    return jsonify(ok=True)


@app.delete("/api/recurring/<int:rec_id>")
@login_required
def delete_recurring(rec_id):
    db = get_db()
    # 已自動記錄的明細會保留（recurring_id 變成空值），只是之後不再自動扣款
    db.execute(
        "DELETE FROM recurring WHERE id = ? AND user_id = ?", (rec_id, current_user()["id"])
    )
    db.commit()
    return jsonify(ok=True)


# ---------- 路由：AI 預算建議 ----------
SYSTEM_PROMPT = """你是一位務實的個人理財顧問，使用繁體中文回答。
根據使用者提供的收支資料，規劃「這個月」的預算分配。
規則：
1. 只輸出 JSON，不要有任何其他文字或 Markdown 符號。
2. allocations 的 amount 加總必須等於 budget_total。
3. 必須包含一個「儲蓄」項目，且金額不低於使用者的儲蓄目標。
4. 分類盡量沿用使用者的支出分類，並參考過去幾個月的平均花費。
5. reason 用一句話說明為什麼這樣分配。
6. pending_fixed_expenses 是這個月還沒扣、但一定會發生的固定支出，必須先預留，
   並在 allocations 中以對應的分類列出，不可低估。
JSON 格式：
{"summary": "整體評估，2-3 句",
 "allocations": [{"category": "分類", "amount": 數字, "reason": "理由"}],
 "tips": ["具體可執行的建議"]}"""


def extract_json(text):
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("AI 回傳內容不是 JSON")
    return json.loads(text[start : end + 1])


def gemini_key():
    return os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")


def pick_provider():
    """AI_PROVIDER 可指定 anthropic / gemini；未指定時看哪一把金鑰有設定。"""
    forced = os.environ.get("AI_PROVIDER", "").strip().lower()
    if forced in ("anthropic", "gemini"):
        return forced
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic"
    if gemini_key():
        return "gemini"
    return None


def ask_anthropic(user_text):
    import anthropic

    resp = anthropic.Anthropic().messages.create(
        model=MODEL,
        max_tokens=1500,
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": user_text}],
    )
    return "".join(b.text for b in resp.content if b.type == "text")


def ask_gemini(user_text):
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=gemini_key())
    resp = client.models.generate_content(
        model=GEMINI_MODEL,
        contents=user_text,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            response_mime_type="application/json",
        ),
    )
    return resp.text or ""


@app.post("/api/advice")
@login_required
def advice():
    provider = pick_provider()
    if provider is None:
        return jsonify(error="尚未設定 API 金鑰（ANTHROPIC_API_KEY 或 GEMINI_API_KEY）"), 503
    if provider == "anthropic" and not os.environ.get("ANTHROPIC_API_KEY"):
        return jsonify(error="尚未設定 ANTHROPIC_API_KEY 環境變數"), 503
    if provider == "gemini" and not gemini_key():
        return jsonify(error="尚未設定 GEMINI_API_KEY 環境變數"), 503

    body = request.get_json(silent=True) or {}
    month = valid_month(body.get("month"))
    try:
        expected_income = float(body.get("expected_income") or 0)
        savings_goal = float(body.get("savings_goal") or 0)
    except ValueError:
        return jsonify(error="金額格式不正確"), 400

    user_id = current_user()["id"]
    ensure_recurring(user_id)
    current = month_summary(user_id, month)
    history = [month_summary(user_id, m) for m in previous_months(month, 3)]
    history = [h for h in history if h["income"] or h["expense"]]

    budget_total = expected_income or current["income"]
    if not budget_total and history:
        budget_total = sum(h["income"] for h in history) / len(history)
    if budget_total <= 0:
        return jsonify(error="請先輸入預計收入，或至少記錄一筆收入"), 400

    pending_fixed = []
    if month >= date.today().strftime("%Y-%m"):
        pending_fixed = [
            dict(r)
            for r in get_db().execute(
                """SELECT name, category, amount, day FROM recurring
                   WHERE user_id = ? AND active = 1 AND start_month <= ?
                     AND (last_posted IS NULL OR last_posted < ?)""",
                (user_id, month, month),
            )
        ]

    context = {
        "month": month,
        "budget_total": round(budget_total),
        "savings_goal": round(savings_goal),
        "this_month_so_far": current,
        "previous_months": history,
        "pending_fixed_expenses": pending_fixed,
    }

    user_text = "以下是我的資料，請幫我規劃這個月的預算：\n" + json.dumps(
        context, ensure_ascii=False
    )
    try:
        text = (ask_gemini if provider == "gemini" else ask_anthropic)(user_text)
        result = extract_json(text)
    except ImportError:
        pkg = "google-genai" if provider == "gemini" else "anthropic"
        return jsonify(error=f"請先執行 pip install {pkg}"), 500
    except Exception as exc:  # noqa: BLE001
        return jsonify(error=f"AI 呼叫失敗：{exc}"), 502

    result["budget_total"] = round(budget_total)
    return jsonify(result)


init_db()

if __name__ == "__main__":
    app.run(debug=True, port=5000)