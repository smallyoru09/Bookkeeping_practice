## 動機
本專案為個人練習的記帳系統
透過前後端整合，提供收支紀錄、財務分析、固定扣款、AI規劃
希望透過此專案練習網頁開發、資料庫設計、API串接、GIT控制流程

## 功能
- 會員註冊與登入
- 訪客模式，無須註冊即可體驗
- 新增與刪除收入、支出紀錄
- 收支分類管理
- 每月收支統計
- 月份切換與歷史紀錄查詢
- 財務視覺化
- 固定扣款
- AI規劃

## 環境需求
- PostgreSQL
- Git
- Your own Gemini API Key

## 環境設定
- 建立PostgreSQL資料庫
- 設定資料庫連線資訊
- 須建立.env
- AI API 金鑰（兩者擇一或皆填）
    ANTHROPIC_API_KEY=
    GEMINI_API_KEY=你的_API_KEY
- PostgreSQL 資料庫設定
    DATABASE_URL=postgresql://postgres:你的密碼@localhost:5432/bookkeeping
    POSTGRES_USER=postgres
    POSTGRES_PASSWORD=你的密碼
- 指定 AI 服務供應商（選填）
    AI_PROVIDER=gemini
- 指定 AI 模型（選填）
    GEMINI_MODEL=你的模型名稱
- Session 安全金鑰（選填）
    SECRET_KEY=你的安全金鑰

# 使用 HTTPS 時設為 1
# COOKIE_SECURE=1
