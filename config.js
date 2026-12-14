/* 部署設定。改完重新整理網頁就生效。 */
window.GC_CONFIG = {
  /* Google OAuth 用戶端 ID（Web application）。留空時「接 Google 日曆」按鈕不會出現。申請步驟見 README。 */
  GOOGLE_CLIENT_ID: "",

  /* 「揪團讀行事曆」iPhone 捷徑的 iCloud 分享連結。留空時只顯示自己做捷徑的步驟。 */
  SHORTCUT_URL: "",
  SHORTCUT_NAME: "揪團讀行事曆",

  /* 存放加密資料的公開中繼站。同時連線、任一站收到就算送出。2026-12-14 實測前六站可寫可讀。 */
  RELAYS: [
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://nostr.mom",
    "wss://offchain.pub",
    "wss://relay.nostr.net",
    "wss://nostr.bitcoiner.social",
    "wss://relay.damus.io"
  ]
};
